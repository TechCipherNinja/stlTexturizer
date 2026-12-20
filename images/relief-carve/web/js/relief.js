// Relief pipeline: turns a source map (brightness or AI depth) into a height grid in mm.
// Pure functions on Float32Arrays so they run in a worker and in Node tests.
//
// Grid convention: nx columns by ny rows, row 0 is the TOP of the image (max Y on the
// machine). Sample spacing is `res` mm, so the relief is (nx-1)*res wide.
// Heights are mm above the relief floor: 0 = deepest point, depth = stock top.

export function gridSize(widthMm, heightMm, res) {
  return {
    nx: Math.max(2, Math.round(widthMm / res) + 1),
    ny: Math.max(2, Math.round(heightMm / res) + 1),
  };
}

// Bilinear resample of a float map (sw x sh) to (nx x ny), corner-aligned.
export function resample(src, sw, sh, nx, ny) {
  const out = new Float32Array(nx * ny);
  const sx = (sw - 1) / Math.max(1, nx - 1);
  const sy = (sh - 1) / Math.max(1, ny - 1);
  for (let j = 0; j < ny; j++) {
    const fy = j * sy;
    const y0 = Math.min(sh - 1, Math.floor(fy));
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    const r0 = y0 * sw, r1 = y1 * sw;
    for (let i = 0; i < nx; i++) {
      const fx = i * sx;
      const x0 = Math.min(sw - 1, Math.floor(fx));
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const a = src[r0 + x0] + (src[r0 + x1] - src[r0 + x0]) * tx;
      const b = src[r1 + x0] + (src[r1 + x1] - src[r1 + x0]) * tx;
      out[j * nx + i] = a + (b - a) * ty;
    }
  }
  return out;
}

// Luminance 0..1 from RGBA bytes. Transparent pixels count as black (the floor).
export function luminance(rgba, n) {
  const out = new Float32Array(n);
  for (let p = 0, q = 0; p < n; p++, q += 4) {
    const a = rgba[q + 3] / 255;
    out[p] = ((0.2126 * rgba[q] + 0.7152 * rgba[q + 1] + 0.0722 * rgba[q + 2]) / 255) * a;
  }
  return out;
}

export function alphaMask(rgba, n) {
  const out = new Float32Array(n);
  for (let p = 0, q = 3; p < n; p++, q += 4) out[p] = rgba[q] / 255;
  return out;
}

// Stretch so the lo/hi percentiles map to 0..1 (ignores outliers).
export function normalize(a, loPct = 0.5, hiPct = 99.5) {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < a.length; i++) { const v = a[i]; if (v < min) min = v; if (v > max) max = v; }
  const out = new Float32Array(a.length);
  if (!(max > min)) return out;
  const bins = 4096, hist = new Uint32Array(bins), scale = (bins - 1) / (max - min);
  for (let i = 0; i < a.length; i++) hist[((a[i] - min) * scale) | 0]++;
  const find = (pct) => {
    const target = (a.length * pct) / 100;
    let acc = 0;
    for (let b = 0; b < bins; b++) { acc += hist[b]; if (acc >= target) return min + b / scale; }
    return max;
  };
  const lo = find(loPct), hi = Math.max(find(hiPct), lo + 1e-6);
  const k = 1 / (hi - lo);
  for (let i = 0; i < a.length; i++) out[i] = Math.min(1, Math.max(0, (a[i] - lo) * k));
  return out;
}

// One separable box blur pass with clamped edges (running sum, O(n)).
function boxPass(src, dst, nx, ny, r, horizontal) {
  if (r < 1) { dst.set(src); return; }
  const len = horizontal ? nx : ny, lines = horizontal ? ny : nx;
  const stride = horizontal ? 1 : nx, lineStep = horizontal ? nx : 1;
  const inv = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    const at = (k) => src[base + Math.min(len - 1, Math.max(0, k)) * stride];
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += at(k);
    for (let k = 0; k < len; k++) {
      dst[base + k * stride] = sum * inv;
      sum += at(k + r + 1) - at(k - r);
    }
  }
}

// Gaussian approximation: three box blurs (sigma in grid cells).
export function blur(a, nx, ny, sigma) {
  if (!(sigma > 0.3)) return Float32Array.from(a);
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  let cur = Float32Array.from(a);
  const tmp = new Float32Array(a.length);
  for (let i = 0; i < n; i++) {
    const r = ((i < m ? wl : wu) - 1) / 2;
    boxPass(cur, tmp, nx, ny, r, true);
    boxPass(tmp, cur, nx, ny, r, false);
  }
  return cur;
}

export const DEFAULT_RELIEF = {
  source: 'gray',        // 'gray' | 'depth'
  invert: false,
  background: 0,         // 0..0.9: values below this become the flat floor
  useAlpha: true,        // transparent pixels become floor
  smoothMm: 0.2,         // gaussian smoothing radius in mm
  photoDetail: 0.25,     // depth mode: add fine texture from the photo's brightness
  detailMm: 1.5,         // size of features counted as "fine texture"
  sharpen: 0,            // 0..2 unsharp amount on the height map
  gamma: 1,              // >1 pushes mid heights down, <1 lifts them
  depthMm: 6,            // relief depth: floor to top
  frameMm: 0,            // flat rim at full height around the edge
};

// src: { gray: Float32 (nx*ny, 0..1 luminance), depth?: Float32 (nx*ny), alpha?: Float32 }
export function buildRelief(src, nx, ny, res, opt) {
  const o = { ...DEFAULT_RELIEF, ...opt };
  const useDepth = o.source === 'depth' && src.depth;
  let v = normalize(useDepth ? src.depth : src.gray);
  if (o.invert) for (let i = 0; i < v.length; i++) v[i] = 1 - v[i];

  if (useDepth && o.photoDetail > 0) {
    const g = src.gray;
    const low = blur(g, nx, ny, o.detailMm / res);
    const amt = o.photoDetail * 0.25;
    for (let i = 0; i < v.length; i++) v[i] += (g[i] - low[i]) * amt * (o.invert ? -1 : 1);
  }
  if (o.sharpen > 0) {
    const low = blur(v, nx, ny, 0.6 / res + 1);
    for (let i = 0; i < v.length; i++) v[i] += (v[i] - low[i]) * o.sharpen;
  }
  if (o.smoothMm > 0) v = blur(v, nx, ny, o.smoothMm / res);

  const b = Math.min(0.95, Math.max(0, o.background));
  const g = o.gamma > 0 ? o.gamma : 1;
  for (let i = 0; i < v.length; i++) {
    let x = Math.min(1, Math.max(0, v[i]));
    x = b > 0 ? Math.max(0, (x - b) / (1 - b)) : x;
    if (g !== 1) x = Math.pow(x, g);
    v[i] = x;
  }
  if (o.useAlpha && src.alpha) {
    const a = o.smoothMm > 0 ? blur(src.alpha, nx, ny, o.smoothMm / res) : src.alpha;
    for (let i = 0; i < v.length; i++) v[i] *= a[i];
  }

  const h = new Float32Array(nx * ny);
  for (let i = 0; i < h.length; i++) h[i] = v[i] * o.depthMm;

  const fr = Math.round(o.frameMm / res);
  if (fr > 0) {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (i < fr || j < fr || i >= nx - fr || j >= ny - fr) h[j * nx + i] = o.depthMm;
    }
  }
  return h;
}
