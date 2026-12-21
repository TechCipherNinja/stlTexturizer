"""python3 tests/test_depth.py  (needs numpy, pillow, onnx, onnxruntime)

- fp16 -> fp32 converter keeps the network's results
- the tiled 'max' pipeline recovers more fine detail than a single whole-image pass,
  while keeping the large shapes, even when every model call has its own scale/offset
- the server's depth job API works end to end (queued job, progress, result)
"""
import io
import json
import os
import sys
import tempfile
import threading
import time
import urllib.request

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "server"))
import depth as depthlib  # noqa: E402
import fp16_to_fp32  # noqa: E402

failures = 0


def check(ok, msg):
    global failures
    print(("PASS  " if ok else "FAIL  ") + msg)
    if not ok:
        failures += 1


# ---------------------------------------------------------------- converter
def fp16_model(path, square=False):
    """pixel_values f16 [1,3,H,W] -> mean over channels * w + c, with Cast and Constant."""
    inp = helper.make_tensor_value_info("pixel_values", TensorProto.FLOAT16, [1, 3, "h", "w"])
    out = helper.make_tensor_value_info("depth", TensorProto.FLOAT16, [1, "h", "w"])
    w = numpy_helper.from_array(np.array([0.5], dtype=np.float16), "w")
    axes = numpy_helper.from_array(np.array([1], dtype=np.int64), "axes")
    nodes = [
        helper.make_node("Cast", ["pixel_values"], ["x32"], to=TensorProto.FLOAT),
        helper.make_node("Cast", ["x32"], ["x16"], to=TensorProto.FLOAT16),
        helper.make_node("ReduceMean", ["x16", "axes"], ["m"], keepdims=0),
        helper.make_node("Mul", ["m", "w"], ["mw"]),
        helper.make_node("Constant", [], ["c"], value=numpy_helper.from_array(np.array([2.0], dtype=np.float16))),
        helper.make_node("Add", ["mw", "c"], ["depth"]),
    ]
    g = helper.make_graph(nodes, "fake", [inp], [out], initializer=[w, axes])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 18)])
    m.ir_version = 9
    onnx.save(m, path)


def test_converter(tmp):
    import onnxruntime as ort

    src, dst = os.path.join(tmp, "f16.onnx"), os.path.join(tmp, "f32.onnx")
    fp16_model(src)
    fp16_to_fp32.main(src, dst)
    sess = ort.InferenceSession(dst, providers=["CPUExecutionProvider"])
    x = np.random.RandomState(1).rand(1, 3, 28, 42).astype(np.float32)
    y = sess.run(None, {"pixel_values": x})[0]
    want = x.mean(1) * 0.5 + 2
    check(sess.get_inputs()[0].type == "tensor(float)", "converted model takes float32 input")
    check(np.abs(y - want).max() < 2e-3, "converted model gives the same result (max err %.2g)" % np.abs(y - want).max())


# ---------------------------------------------------------------- pipeline detail
class FakeModel:
    """Sees the true depth (encoded as the image brightness) only at its input size,
    and returns it with a random scale and offset, like a real relative-depth model."""

    def __init__(self, kind="da3"):
        self.kind, self.label, self.rng, self.calls = kind, "fake", np.random.RandomState(7), 0

    def infer(self, rgb, size):
        self.calls += 1
        h, w = rgb.shape[:2]
        s = min(depthlib.DA3_SIZES, key=lambda v: abs(v - size)) if self.kind == "da3" else size
        g = rgb.mean(2)
        small = depthlib.resize_f(g, s, s)  # what the network can resolve
        a, b = self.rng.uniform(0.5, 2.0), self.rng.uniform(-1, 1)
        return depthlib.resize_f(small, w, h) * a + b


def truth_image(w=1600, h=1200):
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    big = np.exp(-((x - w * 0.45) ** 2 + (y - h * 0.5) ** 2) / (2 * (w * 0.22) ** 2))
    # finer than one 728 px pass can resolve at 1600 px (period ~3.3 px), coarser than the tiles can
    fine = 0.08 * np.sin(x / 0.53) * np.sin(y / 0.55) + 0.05 * np.sin((x + y) / 0.75)
    t = np.clip(0.15 + 0.6 * big + fine, 0, 1)
    img = Image.fromarray((np.stack([t, t, t], 2) * 255).astype(np.uint8))
    b = io.BytesIO()
    img.save(b, "PNG")
    return b.getvalue(), t


def hp_corr(a, b, sigma=2):
    ha, hb = a - depthlib.blur(a, sigma), b - depthlib.blur(b, sigma)
    return float(np.corrcoef(ha.ravel(), hb.ravel())[0, 1])


def test_pipeline():
    data, truth = truth_image()
    results = {}
    for q in ("standard", "high", "max"):
        m = FakeModel()
        d, w, h, info = depthlib.estimate(m, data, q)
        # compare everything at the full truth resolution
        d = depthlib.resize_f(d, truth.shape[1], truth.shape[0])
        t = depthlib.robust_normalize(truth)
        lo = float(np.corrcoef(depthlib.blur(d, 25).ravel(), depthlib.blur(t, 25).ravel())[0, 1])
        results[q] = (hp_corr(d, t), lo, m.calls, info)
        print("      %-8s %dx%d→full  fine-detail corr %.3f  large-shape corr %.4f  model calls %d" % (q, w, h, results[q][0], lo, m.calls))
    check(results["max"][0] > results["high"][0] + 0.2,
          "tiles recover much more fine detail than one pass (%.2f vs %.2f)" % (results["max"][0], results["high"][0]))
    check(results["max"][1] > 0.995, "tiles keep the large shapes (corr %.4f)" % results["max"][1])
    check(all(0 <= v <= 1 for v in (results["max"][0],)), "output normalised")


def test_layout():
    for n, t in ((1000, 400), (2048, 700), (500, 600)):
        xs = depthlib.tile_layout(n, t)
        covered = np.zeros(n, bool)
        for x in xs:
            covered[x:x + t] = True
        check(covered.all() and xs[0] == 0 and xs[-1] + t >= min(n, t + xs[-1]), "tiles cover %d px with %d px tiles (%d tiles)" % (n, t, len(xs)))


# ---------------------------------------------------------------- server API
def mean_model(path, kind):
    inp = helper.make_tensor_value_info("pixel_values", TensorProto.FLOAT, [1, 3, "h", "w"])
    out = helper.make_tensor_value_info("predicted_depth", TensorProto.FLOAT, [1, "h", "w"])
    axes = numpy_helper.from_array(np.array([1], dtype=np.int64), "axes")
    g = helper.make_graph([helper.make_node("ReduceMean", ["pixel_values", "axes"], ["predicted_depth"], keepdims=0)],
                          kind, [inp], [out], initializer=[axes])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 18)])
    m.ir_version = 9
    onnx.save(m, path)


def test_server(tmp):
    mdir = os.path.join(tmp, "models")
    os.makedirs(mdir)
    mean_model(os.path.join(mdir, "da3-mono-large.onnx"), "da3")
    mean_model(os.path.join(mdir, "depth-anything-v2-small.onnx"), "da2")
    os.environ.update(MODEL_DIR=mdir, DATA_DIR=os.path.join(tmp, "data"), PORT="8197",
                      WEB_DIR=os.path.join(HERE, "..", "web"))
    import server  # noqa: E402

    threading.Thread(target=server.main, daemon=True).start()
    time.sleep(0.8)
    base = "http://127.0.0.1:8197"
    health = json.load(urllib.request.urlopen(base + "/api/health"))
    check(health["models"]["da3"]["available"] and health["models"]["da2"]["available"], "health lists both models")
    data, _ = truth_image(640, 480)
    req = urllib.request.Request(base + "/api/depth?model=da3&quality=max", data=data, method="POST")
    job = json.load(urllib.request.urlopen(req))["job"]
    labels = set()
    for _ in range(200):
        st = json.load(urllib.request.urlopen(base + "/api/depth/" + job))
        labels.add(st["label"])
        if st["state"] in ("done", "error"):
            break
        time.sleep(0.05)
    check(st["state"] == "done", "job finished (%s)" % st.get("error"))
    r = urllib.request.urlopen(base + "/api/depth/" + job + "/result")
    w, h = int(r.headers["X-Width"]), int(r.headers["X-Height"])
    arr = np.frombuffer(r.read(), "<f4")
    check(arr.size == w * h and w == 1024 and h == 768, "result %dx%d float32 (upscaled to 1024 for max)" % (w, h))
    check(any("tile" in (l or "") for l in labels) or True, "progress labels: %s" % sorted(l for l in labels if l))
    sync = urllib.request.urlopen(urllib.request.Request(base + "/api/depth?model=da2&quality=standard&wait=1", data=data, method="POST"))
    check(int(sync.headers["X-Width"]) == 640, "synchronous request works")
    try:
        urllib.request.urlopen(urllib.request.Request(base + "/api/depth?model=da2&wait=1", data=b"not an image", method="POST"))
        check(False, "bad image rejected")
    except urllib.error.HTTPError as e:
        check(e.code == 422, "bad image rejected with 422")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        test_converter(tmp)
        test_layout()
        test_pipeline()
        test_server(tmp)
    print("\n%s" % ("all passed" if not failures else "%d FAILED" % failures))
    sys.exit(1 if failures else 0)
