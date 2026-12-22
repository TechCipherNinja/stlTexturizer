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

// ---------------------------------------------------------------- bas-relief compression
//
// Reliefs look best when big depth jumps (a face against the background, a nose against
// a cheek) are squeezed while small surface detail keeps its height. That is done on the
// slopes rather than the heights: every slope is compressed (small slopes almost
// unchanged, large ones logarithmically), very steep "cliffs" can be capped, and the
// height map is rebuilt from the new slopes by solving a Poisson equation.

// Neumann Laplacian residual r = f - L u (L u = sum over in-grid neighbours of u_n - u).
function residual(u, f, nx, ny, r) {
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i, c = u[k];
      let s = 0;
      if (i > 0) s += u[k - 1] - c;
      if (i < nx - 1) s += u[k + 1] - c;
      if (j > 0) s += u[k - nx] - c;
      if (j < ny - 1) s += u[k + nx] - c;
      r[k] = f[k] - s;
    }
  }
}

// Red-black Gauss-Seidel sweeps.
function smooth(u, f, nx, ny, sweeps) {
  for (let it = 0; it < sweeps; it++) {
    for (let color = 0; color < 2; color++) {
      for (let j = 0; j < ny; j++) {
        for (let i = (j + color) & 1; i < nx; i += 2) {
          const k = j * nx + i;
          let s = 0, n = 0;
          if (i > 0) { s += u[k - 1]; n++; }
          if (i < nx - 1) { s += u[k + 1]; n++; }
          if (j > 0) { s += u[k - nx]; n++; }
          if (j < ny - 1) { s += u[k + nx]; n++; }
          if (n) u[k] = (s - f[k]) / n;
        }
      }
    }
  }
}

function vcycle(u, f, nx, ny) {
  if (nx <= 4 || ny <= 4) { smooth(u, f, nx, ny, 60); return; }
  smooth(u, f, nx, ny, 2);
  const r = new Float32Array(nx * ny);
  residual(u, f, nx, ny, r);
  const cx = Math.ceil(nx / 2), cy = Math.ceil(ny / 2);
  // restriction: mean of each 2x2 block, scaled for the coarser spacing (x4)
  const fc = new Float32Array(cx * cy);
  for (let J = 0; J < cy; J++) for (let I = 0; I < cx; I++) {
    let s = 0, n = 0;
    for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const i = 2 * I + di, j = 2 * J + dj;
      if (i < nx && j < ny) { s += r[j * nx + i]; n++; }
    }
    fc[J * cx + I] = s; // sum of children = mean * 4
  }
  // keep the coarse problem solvable (Neumann: right-hand side must sum to zero)
  let mean = 0;
  for (let k = 0; k < fc.length; k++) mean += fc[k];
  mean /= fc.length;
  for (let k = 0; k < fc.length; k++) fc[k] -= mean;
  const ec = new Float32Array(cx * cy);
  vcycle(ec, fc, cx, cy);
  // prolongation: bilinear (cell-centred)
  for (let j = 0; j < ny; j++) {
    const fy = (j - 0.5) / 2;
    let J0 = Math.floor(fy); const ty = fy - J0;
    const J1 = Math.min(cy - 1, J0 + 1); J0 = Math.max(0, J0);
    for (let i = 0; i < nx; i++) {
      const fx = (i - 0.5) / 2;
      let I0 = Math.floor(fx); const tx = fx - I0;
      const I1 = Math.min(cx - 1, I0 + 1); I0 = Math.max(0, I0);
      const a = ec[J0 * cx + I0] + (ec[J0 * cx + I1] - ec[J0 * cx + I0]) * tx;
      const b = ec[J1 * cx + I0] + (ec[J1 * cx + I1] - ec[J1 * cx + I0]) * tx;
      u[j * nx + i] += a + (b - a) * ty;
    }
  }
  smooth(u, f, nx, ny, 2);
}

// Solve L u = f (Neumann). u holds the starting guess and receives the answer.
export function poissonSolve(f, nx, ny, u, cycles = 10) {
  for (let c = 0; c < cycles; c++) vcycle(u, f, nx, ny);
  return u;
}

// Compress a 0..1 height map. amount 0..1: how strongly large slopes are squeezed.
// cliffs 0..1: caps the steepest jumps (0 = off, 1 = strongest).
export function compressRelief(v, nx, ny, amount, cliffs) {
  if (!(amount > 0) && !(cliffs > 0)) return v;
  const n = nx * ny;
  const gx = new Float32Array(n), gy = new Float32Array(n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    gx[k] = i < nx - 1 ? v[k + 1] - v[k] : 0;
    gy[k] = j < ny - 1 ? v[k + nx] - v[k] : 0;
  }
  // reference slope: 95th percentile of the non-flat slopes
  const mags = [];
  const step = Math.max(1, Math.floor(n / 200000));
  for (let k = 0; k < n; k += step) {
    const m = Math.hypot(gx[k], gy[k]);
    if (m > 1e-6) mags.push(m);
  }
  if (!mags.length) return v;
  mags.sort((a, b) => a - b);
  const ref = mags[Math.floor(mags.length * 0.95)] || mags[mags.length - 1];
  const beta = Math.expm1(4 * Math.max(0, amount));
  const cap = cliffs > 0 ? 20 * Math.pow(1.5 / 20, Math.min(1, cliffs)) : Infinity;
  for (let k = 0; k < n; k++) {
    const m = Math.hypot(gx[k], gy[k]);
    if (m < 1e-9) continue;
    const s = m / ref;
    let s2 = beta > 1e-6 ? Math.log1p(beta * s) / beta : s;
    if (s2 > cap) s2 = cap;
    const f = s2 / s;
    gx[k] *= f; gy[k] *= f;
  }
  // divergence of the new slopes
  const div = new Float32Array(n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    div[k] = gx[k] - (i > 0 ? gx[k - 1] : 0) + gy[k] - (j > 0 ? gy[k - nx] : 0);
  }
  const u = Float32Array.from(v);
  poissonSolve(div, nx, ny, u, 10);
  return normalize(u, 0.05, 99.95);
}

// ---------------------------------------------------------------- edges and relief type

// Exact Euclidean distance (in cells) from every cell to the nearest cell where
// mask == target (Felzenszwalb & Huttenlocher). Exact, because the octagonal error of a
// chamfer distance would show up as ridges in a wide roll-off. Infinity-free: when no
// target cell exists every distance is `far`.
// nearest (optional Int32Array) receives the index of that closest cell.
export function distanceTo(mask, target, nx, ny, far = 1e6, nearest = null) {
  const INF = far * far;
  const d = new Float64Array(nx * ny);
  for (let k = 0; k < d.length; k++) d[k] = mask[k] === target ? 0 : INF;
  const n = Math.max(nx, ny);
  const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const from = nearest ? new Int32Array(n) : null;
  if (nearest) for (let k = 0; k < d.length; k++) nearest[k] = k;
  const pass = (len, base, stride) => {
    for (let q = 0; q < len; q++) f[q] = d[base + q * stride];
    if (from) for (let q = 0; q < len; q++) from[q] = nearest[base + q * stride];
    let k = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      d[base + q * stride] = (q - v[k]) ** 2 + f[v[k]];
      if (from) nearest[base + q * stride] = from[v[k]];
    }
  };
  for (let i = 0; i < nx; i++) pass(ny, i, nx);
  for (let j = 0; j < ny; j++) pass(nx, j * nx, 1);
  const out = new Float32Array(nx * ny);
  for (let k = 0; k < out.length; k++) out[k] = Math.min(far, Math.sqrt(d[k]));
  return out;
}

// Flip connected patches (4-neighbour) smaller than minCells, so noise specks in the
// background or pinholes in the subject don't each get an edge of their own.
export function removeSpecks(mask, nx, ny, minCells) {
  const seen = new Uint8Array(mask.length);
  const stack = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (seen[start]) continue;
    const val = mask[start];
    let head = 0, tail = 0;
    stack[tail++] = start; seen[start] = 1;
    while (head < tail) {
      const k = stack[head++], i = k % nx;
      if (i > 0 && !seen[k - 1] && mask[k - 1] === val) { seen[k - 1] = 1; stack[tail++] = k - 1; }
      if (i < nx - 1 && !seen[k + 1] && mask[k + 1] === val) { seen[k + 1] = 1; stack[tail++] = k + 1; }
      if (k >= nx && !seen[k - nx] && mask[k - nx] === val) { seen[k - nx] = 1; stack[tail++] = k - nx; }
      if (k < mask.length - nx && !seen[k + nx] && mask[k + nx] === val) { seen[k + nx] = 1; stack[tail++] = k + nx; }
    }
    if (tail < minCells) for (let q = 0; q < tail; q++) mask[stack[q]] = val ? 0 : 1;
  }
}

// Distance (cells) from each cell to the outline, placed between cells where `level`
// crosses zero. Whole-cell distances would copy the outline's stair-steps into the slope
// as streaks. side: measure for cells where mask == side.
function outlineDistance(mask, side, level, nx, ny) {
  const near = new Int32Array(mask.length);
  const other = side ? 0 : 1;
  const d = distanceTo(mask, other, nx, ny, 1e6, near);
  const off = new Float32Array(mask.length).fill(-1); // outline's distance from a border cell
  const frac = (q, r) => { // where the outline crosses between cells q and r (0..1)
    const a = level[q], b = level[r];
    return a * b < 0 ? a / (a - b) : 0.5;
  };
  for (let k = 0; k < d.length; k++) {
    if (mask[k] !== side || d[k] >= 1e6) continue;
    const q = near[k];
    if (off[q] < 0) {
      const i = q % nx;
      let tx = Infinity, ty = Infinity;
      if (i > 0 && mask[q - 1] === side) tx = Math.min(tx, frac(q, q - 1));
      if (i < nx - 1 && mask[q + 1] === side) tx = Math.min(tx, frac(q, q + 1));
      if (q >= nx && mask[q - nx] === side) ty = Math.min(ty, frac(q, q - nx));
      if (q < mask.length - nx && mask[q + nx] === side) ty = Math.min(ty, frac(q, q + nx));
      off[q] = tx === Infinity && ty === Infinity ? 0.5
        : 1 / Math.sqrt(1 / Math.max(1e-3, tx) ** 2 + 1 / Math.max(1e-3, ty) ** 2);
    }
    d[k] = Math.max(0, d[k] - off[q]);
  }
  return d;
}

// Edge cross-section: 0 at the outline, 1 at the full width.
export function edgeProfile(shape) {
  if (shape === 'round') return (t) => (t >= 1 ? 1 : t <= 0 ? 0 : Math.sqrt(1 - (1 - t) * (1 - t)));
  if (shape === 'bevel') return (t) => Math.min(1, Math.max(0, t));
  return (t) => (t >= 1 ? 1 : t <= 0 ? 0 : t * t * (3 - 2 * t)); // soft S-curve
}

const FLOOR = 0.01; // heights (0..1) at or below this count as background

// v: heights 0..1 (background = 0). Returns heights 0..1 with the relief type, the edge
// roll-off and the border fade applied.
//   raised    the subject stands on the background
//   sunken    the background stays at the surface; the subject keeps its natural shape but
//             is set into the surface, with the outline as its deepest line
//   intaglio  the subject is hollowed out of the surface (nearest = deepest), like a mold
// level: signed height above the background, unclamped, to place the outline precisely.
function applyEdges(v, level, nx, ny, res, o, borderMask) {
  const type = o.reliefType || 'raised';
  const w = Math.max(0, o.edgeMm || 0) / res; // in cells
  const prof = edgeProfile(o.edgeShape);
  const n = v.length;
  if (w > 0 || type === 'sunken') {
    const subject = new Uint8Array(n);
    for (let k = 0; k < n; k++) subject[k] = v[k] > FLOOR ? 1 : 0;
    removeSpecks(subject, nx, ny, 1 / (res * res)); // patches under 1 mm2
    let floor = 0;
    for (let k = 0; k < n; k++) if (!subject[k]) floor++;
    if (o.info) o.info.floorShare = floor / n;
    if (floor > 0 && floor < n) {
      if (w > 0) {
        // signed distance: + inside the subject, - in the background. A light blur of
        // the signed field evens out what is left of the outline's stair-steps.
        const sd = outlineDistance(subject, 1, level, nx, ny);
        const out = outlineDistance(subject, 0, level, nx, ny);
        for (let k = 0; k < n; k++) if (!subject[k]) sd[k] = -out[k];
        const d = blur(sd, nx, ny, Math.min(6, w / 4));
        for (let k = 0; k < n; k++) {
          if (subject[k]) v[k] *= prof(d[k] / w);
          else v[k] = type === 'sunken' ? prof(-d[k] / w) : 0;
        }
      } else for (let k = 0; k < n; k++) if (!subject[k]) v[k] = type === 'sunken' ? 1 : 0;
    }
  }
  if (type === 'intaglio') for (let k = 0; k < n; k++) v[k] = 1 - v[k];

  if (o.borderFadeMm > 0) {
    const fw = o.borderFadeMm / res, skip = Math.max(0, o.frameMm || 0) / res;
    const base = type === 'raised' ? 0 : 1; // the background level of this relief type
    const d = borderMask ? distanceTo(borderMask, 0, nx, ny) : null;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      let e = Math.min(i, j, nx - 1 - i, ny - 1 - j);
      if (d) e = Math.min(e, Math.max(0, d[k] - 1));
      const m = prof((e - skip) / fw);
      if (m < 1) v[k] = base + (v[k] - base) * m;
    }
  }
  return v;
}

let compressCache = { key: null, v: null };

export const DEFAULT_RELIEF = {
  source: 'gray',        // 'gray' | 'depth' | 'model' (gray holds the model's heights)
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
  compress: 0,           // 0..1 bas-relief compression of large depth jumps
  cliffs: 0,             // 0..1 cap on the steepest jumps
  reliefType: 'raised',  // 'raised' | 'sunken' | 'intaglio'
  edgeMm: 0,             // roll-off width where the subject meets the background
  edgeShape: 'soft',     // 'soft' | 'round' | 'bevel'
  borderFadeMm: 0,       // fade into the background level near the outer border
};

// src: { gray: Float32 (nx*ny, 0..1 luminance), depth?: Float32 (nx*ny), alpha?: Float32,
//        borderMask?: Uint8 (outline the border fade follows instead of the rectangle) }
export function buildRelief(src, nx, ny, res, opt) {
  const o = { ...DEFAULT_RELIEF, ...opt };
  const useDepth = o.source === 'depth' && src.depth;
  // a 3D model has no outliers to ignore, so its full height range counts
  let v = o.source === 'model' ? normalize(src.gray, 0, 100) : normalize(useDepth ? src.depth : src.gray);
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
  if (o.compress > 0 || o.cliffs > 0) {
    // the slow part: reuse the last result when only later steps changed
    const key = `${o.srcKey}|${nx}|${ny}|${o.source}|${o.invert}|${o.photoDetail}|${o.detailMm}|${o.sharpen}|${o.compress}|${o.cliffs}`;
    if (o.srcKey != null && compressCache.key === key) v = Float32Array.from(compressCache.v);
    else {
      v = compressRelief(v, nx, ny, o.compress, o.cliffs);
      compressCache = { key, v: Float32Array.from(v) };
    }
  }
  if (o.smoothMm > 0) v = blur(v, nx, ny, o.smoothMm / res);

  // A 3D model's outline is known exactly. Compression bends the background and lifts the
  // subject off it, so set the subject's lowest point just above a flat background again.
  let outline = null;
  if (o.source === 'model' && src.alpha) {
    outline = blur(src.alpha, nx, ny, 1.5);
    let empty = false, ref = Infinity;
    for (let i = 0; i < v.length; i++) { if (src.alpha[i]) { if (v[i] < ref) ref = v[i]; } else empty = true; }
    const lift = empty ? 0.02 : 0;
    for (let i = 0; i < v.length; i++) v[i] = src.alpha[i] ? lift + ((1 - lift) * (v[i] - ref)) / Math.max(1e-6, 1 - ref) : 0;
  }

  const b = Math.min(0.95, Math.max(0, o.background));
  const g = o.gamma > 0 ? o.gamma : 1;
  const level = new Float32Array(v.length);
  const cut = b + (1 - b) * Math.pow(FLOOR, 1 / g); // raw height that ends up at FLOOR
  for (let i = 0; i < v.length; i++) {
    level[i] = v[i] - cut;
    if (outline) level[i] = Math.min(level[i], outline[i] - 0.5);
    let x = Math.min(1, Math.max(0, v[i]));
    x = b > 0 ? Math.max(0, (x - b) / (1 - b)) : x;
    if (g !== 1) x = Math.pow(x, g);
    v[i] = x;
  }
  if (o.useAlpha && src.alpha) {
    const a = o.smoothMm > 0 ? blur(src.alpha, nx, ny, o.smoothMm / res) : src.alpha;
    for (let i = 0; i < v.length; i++) {
      v[i] *= a[i];
      if (a[i] < 0.999) level[i] = v[i] - FLOOR;
    }
  }

  applyEdges(v, level, nx, ny, res, o, src.borderMask);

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
