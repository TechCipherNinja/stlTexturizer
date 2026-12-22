// 3D model input: STL parsing, orientation, and an exact top-down height map.
// Everything is computed on the CPU in float64, so heights are exact on flat and sloped
// faces; outlines and vertical walls are placed to within one grid step.

export const POSES = { // rows: machine X, Y and Z (up, toward the bit) in model axes
  top: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  bottom: [1, 0, 0, 0, -1, 0, 0, 0, -1],
  front: [1, 0, 0, 0, 0, 1, 0, -1, 0],
  back: [-1, 0, 0, 0, 0, 1, 0, 1, 0],
  right: [0, 1, 0, 0, 0, 1, 1, 0, 0],
  left: [0, -1, 0, 0, 0, 1, -1, 0, 0],
};

export function multiply(a, b) { // 3x3, row-major: a after b
  const r = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  }
  return r;
}
export const TURN90 = [0, -1, 0, 1, 0, 0, 0, 0, 1];

// Returns Float32Array of triangle corners (9 numbers per triangle).
export function parseSTL(buffer) {
  const bytes = new Uint8Array(buffer);
  let tris = null;
  if (bytes.length >= 84) {
    const n = new DataView(buffer).getUint32(80, true);
    // Trust the count when the size fits it: many binary files also start with "solid".
    if (n > 0 && bytes.length >= 84 + 50 * n && (bytes.length - 84 - 50 * n < 50 * n || n > 1)) {
      const isText = new TextDecoder().decode(bytes.subarray(0, 5)) === 'solid' && bytes.length !== 84 + 50 * n
        && /facet/.test(new TextDecoder().decode(bytes.subarray(0, 2000)));
      if (!isText) {
        tris = new Float32Array(n * 9);
        const dv = new DataView(buffer);
        for (let t = 0, o = 96, k = 0; t < n; t++, o += 50) {
          for (let c = 0; c < 9; c++) tris[k++] = dv.getFloat32(o + c * 4, true);
        }
      }
    }
  }
  if (!tris) {
    const text = new TextDecoder().decode(bytes);
    if (!/^\s*solid/.test(text) || !/vertex/.test(text)) throw new Error('This does not look like a complete STL file.');
    const out = [];
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push(+m[1], +m[2], +m[3]);
    tris = Float32Array.from(out.slice(0, out.length - (out.length % 9)));
  }
  // drop broken triangles
  let k = 0;
  for (let t = 0; t < tris.length; t += 9) {
    let ok = true;
    for (let c = 0; c < 9; c++) if (!Number.isFinite(tris[t + c])) ok = false;
    if (!ok) continue;
    if (k !== t) tris.copyWithin(k, t, t + 9);
    k += 9;
  }
  if (!k) throw new Error('No triangles found in that STL file.');
  return k === tris.length ? tris : tris.slice(0, k);
}

// Bounding box after rotation: { min: [x,y,z], size: [x,y,z] }.
export function poseBounds(tris, R) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < tris.length; t += 3) {
    const x = tris[t], y = tris[t + 1], z = tris[t + 2];
    for (let a = 0; a < 3; a++) {
      const v = R[a * 3] * x + R[a * 3 + 1] * y + R[a * 3 + 2] * z;
      if (v < lo[a]) lo[a] = v;
      if (v > hi[a]) hi[a] = v;
    }
  }
  return { min: lo, size: hi.map((v, a) => v - lo[a]) };
}

// Grid for a posed model: every sample lies on or inside the model's box plus margin, so a
// plate's own edge never reads as empty space.
export function modelGrid(size, scale, margin, res) {
  const cells = (len) => Math.max(1, Math.floor((len * scale + 2 * margin) / res + 1e-6));
  return { nx: cells(size[0]) + 1, ny: cells(size[1]) + 1 };
}

// Highest surface seen from above, in mm above the model's lowest point; NaN where there
// is no model. Row 0 is the top (max Y), as in relief.js.
export function heightMap(tris, R, bounds, scale, nx, ny, res) {
  const H = new Float32Array(nx * ny).fill(NaN);
  const k = scale / res;
  const cx = bounds.min[0] + bounds.size[0] / 2, cy = bounds.min[1] + bounds.size[1] / 2, z0 = bounds.min[2];
  const X = [0, 0, 0], Y = [0, 0, 0], Z = [0, 0, 0];
  const len = (a, b) => Math.sqrt(a * a + b * b);
  const TOL = 1e-3; // cells: keeps shared edges closed
  for (let t = 0; t < tris.length; t += 9) {
    for (let c = 0; c < 3; c++) {
      const x = tris[t + c * 3], y = tris[t + c * 3 + 1], z = tris[t + c * 3 + 2];
      X[c] = (R[0] * x + R[1] * y + R[2] * z - cx) * k + (nx - 1) / 2;
      Y[c] = (ny - 1) / 2 - (R[3] * x + R[4] * y + R[5] * z - cy) * k;
      Z[c] = (R[6] * x + R[7] * y + R[8] * z - z0) * scale;
    }
    const area = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]);
    if (Math.abs(area) < 1e-9) continue; // seen edge-on
    const i0 = Math.max(0, Math.ceil(Math.min(X[0], X[1], X[2]) - TOL)), i1 = Math.min(nx - 1, Math.floor(Math.max(X[0], X[1], X[2]) + TOL));
    const j0 = Math.max(0, Math.ceil(Math.min(Y[0], Y[1], Y[2]) - TOL)), j1 = Math.min(ny - 1, Math.floor(Math.max(Y[0], Y[1], Y[2]) + TOL));
    if (i0 > i1 || j0 > j1) continue;
    const s = Math.sign(area), inv = 1 / area;
    const zlo = Math.min(Z[0], Z[1], Z[2]), zhi = Math.max(Z[0], Z[1], Z[2]);
    const t0 = -TOL * len(X[2] - X[1], Y[2] - Y[1]), t1 = -TOL * len(X[0] - X[2], Y[0] - Y[2]), t2 = -TOL * len(X[1] - X[0], Y[1] - Y[0]);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const w0 = (X[1] - i) * (Y[2] - j) - (X[2] - i) * (Y[1] - j);
        const w1 = (X[2] - i) * (Y[0] - j) - (X[0] - i) * (Y[2] - j);
        const w2 = area - w0 - w1;
        if (w0 * s < t0 || w1 * s < t1 || w2 * s < t2) continue;
        let z = (w0 * Z[0] + w1 * Z[1] + w2 * Z[2]) * inv;
        if (z < zlo) z = zlo; else if (z > zhi) z = zhi;
        const q = j * nx + i;
        if (!(H[q] >= z)) H[q] = z;
      }
    }
  }
  return H;
}

// Turns a raw height map into { H, depth, coverage }: heights in mm above the deepest cut.
// Around the model (and through holes) the cut goes down to the model's lowest point.
// With pedestal off (reliefs), the model's lowest visible point sits just above the
// background instead of standing on a wall as tall as whatever is hidden below it.
// limit > 0 stops the cut that many mm below the top; anything deeper is left at that level.
export function exactRelief(raw, limit = 0, pedestal = true) {
  let lo = Infinity, hi = -Infinity, empty = 0;
  for (let k = 0; k < raw.length; k++) {
    const v = raw[k];
    if (Number.isNaN(v)) { empty++; continue; }
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (hi === -Infinity) throw new Error('Nothing of the model is visible from this side at this resolution.');
  if (empty) lo = pedestal ? 0 : lo - 0.02 * (hi - lo);
  let depth = hi - lo;
  if (limit > 0 && limit < depth) { lo = hi - limit; depth = limit; }
  if (depth < 0.01) throw new Error('The model is flat from this side, so there is nothing to carve. Try another side.');
  const H = new Float32Array(raw.length), coverage = new Float32Array(raw.length);
  for (let k = 0; k < raw.length; k++) {
    if (Number.isNaN(raw[k])) continue;
    coverage[k] = 1;
    H[k] = Math.max(0, raw[k] - lo);
  }
  return { H, depth, coverage };
}
