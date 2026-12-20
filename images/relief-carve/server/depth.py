"""Monocular depth estimation with Depth Anything V2 Small (ONNX, Apache-2.0).

The model file is baked into the image at build time (see Dockerfile), so nothing is
downloaded at run time. Output is relative inverse depth: larger = closer to the camera,
which is exactly "higher" for a relief.
"""
import io
import math
import os
import threading

import numpy as np
from PIL import Image, ImageOps

MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
PATCH = 14
MAX_SIDE = 2048  # cap the longer side so a panorama can't blow up memory


class DepthModel:
    def __init__(self, path):
        self.path = path
        self._session = None
        self._lock = threading.Lock()
        self.error = None

    @property
    def available(self):
        return os.path.isfile(self.path)

    def _load(self):
        if self._session is None:
            import onnxruntime as ort

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = max(1, (os.cpu_count() or 2))
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            self._session = ort.InferenceSession(self.path, opts, providers=["CPUExecutionProvider"])
            self._input = self._session.get_inputs()[0].name
        return self._session

    @staticmethod
    def target_size(w, h, short_side):
        """Keep aspect ratio, shorter side ~short_side, both sides multiples of 14."""
        s = short_side / min(w, h)
        if max(w, h) * s > MAX_SIDE:
            s = MAX_SIDE / max(w, h)
        nw = max(PATCH, int(round(w * s / PATCH)) * PATCH)
        nh = max(PATCH, int(round(h * s / PATCH)) * PATCH)
        return nw, nh

    def predict(self, image_bytes, short_side=518):
        """Returns (depth float32 array normalised 0..1, width, height)."""
        img = Image.open(io.BytesIO(image_bytes))
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA", "P"):
            # transparent areas become white for the model; the page uses alpha separately
            img = img.convert("RGBA")
            bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
            img = Image.alpha_composite(bg, img)
        img = img.convert("RGB")
        nw, nh = self.target_size(img.width, img.height, short_side)
        arr = np.asarray(img.resize((nw, nh), Image.BICUBIC), dtype=np.float32) / 255.0
        arr = (arr - MEAN) / STD
        x = np.ascontiguousarray(arr.transpose(2, 0, 1)[None])
        with self._lock:  # one inference at a time; the model uses all cores already
            sess = self._load()
            out = sess.run(None, {self._input: x})[0]
        depth = np.asarray(out, dtype=np.float32).reshape(-1)[: nh * nw].reshape(nh, nw)
        lo, hi = float(depth.min()), float(depth.max())
        if not math.isfinite(lo) or hi - lo < 1e-9:
            depth = np.zeros_like(depth)
        else:
            depth = (depth - lo) / (hi - lo)
        return depth.astype("<f4"), nw, nh
