"""Monocular depth for reliefs: model wrappers and a detail-preserving pipeline.

Models (both commercial-use licences, baked into the image at build time):
  da3  Depth Anything 3 Mono-Large (Apache-2.0). Square inputs of 252/364/518/728/1036,
       outputs disparity (near = high, sky = 0). Best detail and geometry.
  da2  Depth Anything V2 Small (Apache-2.0). Any aspect, sides multiple of 14, outputs
       relative inverse depth. Fast.

Pipeline (quality presets):
  standard  one whole-image pass, averaged with its mirror image
  high      the same at a larger model input
  max       'high' for the overall shape, plus overlapping close-up tiles at the model's
            native size for fine detail. Each tile is fitted to the whole-image result
            (scale + offset), the tiles are blended with soft windows, and the merge
            keeps the whole-image result's large shapes and the tiles' fine detail.
Output: float32 relief height 0..1 (1 = nearest), up to 2048 px on the long side.
"""
import io
import math
import os
import threading
import time

import numpy as np
from PIL import Image, ImageOps

MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
PATCH = 14
MAX_SIDE = 2048
DA3_SIZES = (252, 364, 518, 728, 1036)


# ---------------------------------------------------------------- small image helpers

def resize_f(a, w, h):
    """Resize a float32 2-D array with bicubic interpolation."""
    if a.shape[1] == w and a.shape[0] == h:
        return a.astype(np.float32, copy=False)
    return np.asarray(Image.fromarray(a.astype(np.float32), mode="F").resize((w, h), Image.BICUBIC), dtype=np.float32)


def _box1d(a, r, axis):
    if r < 1:
        return a
    n = a.shape[axis]
    pad = [(0, 0), (0, 0)]
    pad[axis] = (r + 1, r)
    c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis, dtype=np.float64)
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis)
    lo = np.take(c, np.arange(0, n), axis=axis)
    return ((hi - lo) / (2 * r + 1)).astype(np.float32)


def blur(a, sigma):
    """Gaussian approximation: three box blurs per axis."""
    if sigma < 0.5:
        return a.astype(np.float32, copy=True)
    w = math.sqrt(12 * sigma * sigma / 3 + 1)
    r = max(1, int(round((w - 1) / 2)))
    out = a.astype(np.float32)
    for _ in range(3):
        out = _box1d(_box1d(out, r, 0), r, 1)
    return out


def robust_normalize(a, lo=0.2, hi=99.8):
    a = np.nan_to_num(a.astype(np.float32), nan=0.0, posinf=0.0, neginf=0.0)
    p0, p1 = np.percentile(a, [lo, hi])
    if p1 - p0 < 1e-9:
        return np.zeros_like(a)
    return np.clip((a - p0) / (p1 - p0), 0, 1).astype(np.float32)


def window2d(t):
    """Soft square window for blending tiles (never exactly zero)."""
    x = np.sin(np.pi * (np.arange(t) + 0.5) / t) ** 2
    x = np.maximum(x, 0.02).astype(np.float32)
    return np.outer(x, x)


def fit_affine(src, dst, weight):
    """a, b minimising sum w (a*src + b - dst)^2."""
    w = weight.ravel().astype(np.float64)
    s = src.ravel().astype(np.float64)
    d = dst.ravel().astype(np.float64)
    sw = w.sum()
    if sw <= 0:
        return 1.0, 0.0
    ms, md = (w * s).sum() / sw, (w * d).sum() / sw
    vs = (w * (s - ms) ** 2).sum()
    if vs < 1e-12:
        return 0.0, md
    a = (w * (s - ms) * (d - md)).sum() / vs
    return a, md - a * ms


# ---------------------------------------------------------------- model wrappers

class OnnxDepth:
    """One ONNX depth network. kind: 'da3' (square sizes) or 'da2' (any aspect)."""

    def __init__(self, path, kind, label):
        self.path, self.kind, self.label = path, kind, label
        self._session = None
        self._lock = threading.Lock()

    @property
    def available(self):
        return os.path.isfile(self.path)

    def _load(self):
        if self._session is None:
            import onnxruntime as ort

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = max(1, os.cpu_count() or 2)
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            self._session = ort.InferenceSession(self.path, opts, providers=["CPUExecutionProvider"])
            inp = self._session.get_inputs()[0]
            self._input = inp.name
            self._half = "float16" in inp.type
        return self._session

    def input_size(self, w, h, size):
        """Model input (width, height) for an image of w x h at a requested size."""
        if self.kind == "da3":
            s = min(DA3_SIZES, key=lambda v: abs(v - size))
            return s, s
        s = size / min(w, h)
        if max(w, h) * s > MAX_SIDE:
            s = MAX_SIDE / max(w, h)
        return (max(PATCH, int(round(w * s / PATCH)) * PATCH), max(PATCH, int(round(h * s / PATCH)) * PATCH))

    def infer(self, rgb, size):
        """rgb: float32 HxWx3 in 0..1. Returns float32 HxW, larger = nearer."""
        h, w = rgb.shape[:2]
        iw, ih = self.input_size(w, h, size)
        img = Image.fromarray((np.clip(rgb, 0, 1) * 255 + 0.5).astype(np.uint8))
        x = np.asarray(img.resize((iw, ih), Image.BICUBIC), dtype=np.float32) / 255.0
        x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
        with self._lock:
            sess = self._load()
            if self._half:
                x = x.astype(np.float16)
            out = sess.run(None, {self._input: np.ascontiguousarray(x)})[0]
        d = np.asarray(out, dtype=np.float32).reshape(-1)[: ih * iw].reshape(ih, iw)
        d = np.nan_to_num(d, nan=0.0, posinf=0.0, neginf=0.0)
        return resize_f(d, w, h)


# ---------------------------------------------------------------- pipeline

PRESETS = {
    # name: (whole-image model size per kind, tiles)
    "standard": ({"da3": 518, "da2": 518}, False),
    "high": ({"da3": 728, "da2": 770}, False),
    "max": ({"da3": 728, "da2": 770}, True),
}


def load_image(image_bytes):
    img = Image.open(io.BytesIO(image_bytes))
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
        img = Image.alpha_composite(bg, img)
    return img.convert("RGB")


def output_size(w, h, quality):
    long_side = max(w, h)
    target = {"standard": 1024, "high": 1536, "max": 2048}[quality]
    target = min(target, max(long_side, 1024 if quality != "standard" else long_side))
    s = target / long_side
    return max(16, int(round(w * s))), max(16, int(round(h * s)))


def predict_whole(model, rgb, size, mirror=True):
    d = model.infer(rgb, size)
    if mirror:
        d = 0.5 * (d + model.infer(rgb[:, ::-1].copy(), size)[:, ::-1])
    return d


def tile_layout(n, t):
    """Start offsets of tiles of size t covering 0..n with about 30% overlap."""
    if t >= n:
        return [0]
    count = int(math.ceil((n - t) / (t * 0.7))) + 1
    return [int(round(v)) for v in np.linspace(0, n - t, count)]


def predict_tiled(model, rgb, whole, tile_size, progress=None, p0=0.0, p1=1.0):
    """Mosaic of close-up predictions, each fitted to `whole` (same size as rgb)."""
    h, w = whole.shape
    long_side = max(w, h)
    n_long = 3 if long_side <= 1400 else 4
    t = int(math.ceil(long_side / (n_long - (n_long - 1) * 0.3)))
    t = max(64, min(t, min(w, h)))
    xs, ys = tile_layout(w, t), tile_layout(h, t)
    acc = np.zeros((h, w), np.float64)
    wsum = np.zeros((h, w), np.float64)
    win = window2d(t)
    total, k = len(xs) * len(ys), 0
    for y in ys:
        for x in xs:
            crop = rgb[y:y + t, x:x + t]
            d = model.infer(crop, tile_size)
            g = whole[y:y + t, x:x + t]
            a, b = fit_affine(d, g, win)
            if a <= 0:  # a tile that disagrees with the whole image is not trusted
                d, a, b = g, 1.0, 0.0
            acc[y:y + t, x:x + t] += (a * d + b) * win
            wsum[y:y + t, x:x + t] += win
            k += 1
            if progress:
                progress(p0 + (p1 - p0) * k / total, "Close-up tile %d of %d" % (k, total))
    return (acc / np.maximum(wsum, 1e-9)).astype(np.float32), t


def merge_detail(whole, tiles, tile_px):
    """Large shapes from `whole`, fine detail from `tiles`."""
    sigma = max(2.0, tile_px / 12.0)
    return blur(whole, sigma) + (tiles - blur(tiles, sigma))


def estimate(model, image_bytes, quality="high", progress=None):
    """Returns (height 0..1 float32, width, height, info dict)."""
    quality = quality if quality in PRESETS else "high"
    t0 = time.time()
    img = load_image(image_bytes)
    ow, oh = output_size(img.width, img.height, quality)
    rgb = np.asarray(img.resize((ow, oh), Image.LANCZOS), dtype=np.float32) / 255.0
    sizes, tiles = PRESETS[quality]
    size = sizes[model.kind]
    if progress:
        progress(0.02, "Whole image")
    whole = predict_whole(model, rgb, size, mirror=True)
    info = {"model": model.label, "quality": quality, "input": size}
    if tiles:
        if progress:
            progress(0.25, "Close-up tiles")
        mosaic, t = predict_tiled(model, rgb, whole, 518, progress, 0.25, 0.97)
        depth = merge_detail(whole, mosaic, t)
        info["tile_px"] = t
    else:
        depth = whole
    out = robust_normalize(depth)
    info["seconds"] = round(time.time() - t0, 2)
    if progress:
        progress(1.0, "Done")
    return out, ow, oh, info
