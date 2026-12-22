// Toolpath engine for 3-axis relief carving (Snapmaker Artisan 200W CNC).
// Pure JS, no DOM: runs in a Web Worker and in Node tests.
//
// Coordinates: Z0 = top of the stock, cutting goes negative. The relief grid (see
// relief.js) has heights in mm above its floor; the relief top sits at Z = -topOffset.
// XY: grid column i -> x = i*res, row j -> y = (ny-1-j)*res (row 0 is the image top).
// The origin option then shifts XY (center, bottom-left, ...).

export const MOVE_RAPID = 0, MOVE_FEED = 1, MOVE_PLUNGE = 2;
const NEG = -1e9;

// ---------------------------------------------------------------- tool geometry

// Height of the cutting edge above the tool tip at radial distance d (mm).
export function toolProfile(tool) {
  const R = tool.diameter / 2;
  const deg = Math.PI / 180;
  switch (tool.type) {
    case 'ball':
      return (d) => R - Math.sqrt(Math.max(0, R * R - d * d));
    case 'vbit': {
      const rt = (tool.tipDiameter || 0) / 2;
      const ta = Math.tan(((tool.angle || 30) / 2) * deg);
      return (d) => (d <= rt ? 0 : (d - rt) / ta);
    }
    case 'taperedball': {
      const rb = (tool.tipDiameter || 0.5) / 2;
      const a = ((tool.angle || 10) / 2) * deg;
      const dt = rb * Math.cos(a);
      const f0 = rb - Math.sqrt(rb * rb - dt * dt);
      return (d) => (d <= dt ? rb - Math.sqrt(Math.max(0, rb * rb - d * d)) : f0 + (d - dt) / Math.tan(a));
    }
    default:
      return () => 0; // flat end mill
  }
}

// Height of the tapered part, for warnings (depth the bit can reach with its cone/ball).
export function toolReach(tool) {
  if (tool.type === 'flat' || tool.type === 'ball') return tool.fluteLength || 12;
  return toolProfile(tool)(tool.diameter / 2);
}

// Kernel of grid offsets under the tool, sorted by profile height (lowest first) so the
// drop-cutter can stop early.
export function buildKernel(tool, res) {
  const R = tool.diameter / 2;
  const r = Math.max(0, Math.floor(R / res + 1e-6));
  const prof = toolProfile(tool);
  const items = [];
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const d = Math.hypot(dx, dy) * res;
      if (d <= R + 1e-6) items.push([dx, dy, prof(Math.min(d, R))]);
    }
  }
  items.sort((a, b) => a[2] - b[2]);
  return {
    r,
    n: items.length,
    dx: Int32Array.from(items, (t) => t[0]),
    dy: Int32Array.from(items, (t) => t[1]),
    f: Float32Array.from(items, (t) => t[2]),
  };
}

// ---------------------------------------------------------------- grid helpers

// Machine-Z grid with a border of `pad` cells filled with `fill`.
function padGrid(z, nx, ny, pad, fill) {
  const pw = nx + 2 * pad, ph = ny + 2 * pad;
  const P = new Float32Array(pw * ph).fill(fill);
  for (let j = 0; j < ny; j++) P.set(z.subarray(j * nx, j * nx + nx), (j + pad) * pw + pad);
  return { P, pw, ph };
}

function transpose(P, pw, ph) {
  const T = new Float32Array(pw * ph);
  for (let j = 0; j < ph; j++) for (let i = 0; i < pw; i++) T[i * ph + j] = P[j * pw + i];
  return T;
}

// Square max filter (window 2r+1), separable, van Herk/Gil-Werman O(n).
function maxFilter1D(src, dst, len, lines, stride, lineStep, r) {
  const w = 2 * r + 1;
  const g = new Float32Array(len + w), h = new Float32Array(len + w);
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    const at = (k) => (k < 0 || k >= len ? NEG : src[base + k * stride]);
    const n = len + 2 * r;
    for (let k = 0; k < n; k++) {
      const v = at(k - r);
      g[k] = k % w === 0 ? v : Math.max(g[k - 1], v);
    }
    for (let k = n - 1; k >= 0; k--) {
      const v = at(k - r);
      h[k] = k === n - 1 || (k + 1) % w === 0 ? v : Math.max(h[k + 1], v);
    }
    for (let k = 0; k < len; k++) dst[base + k * stride] = Math.max(h[k], g[k + 2 * r] ?? NEG);
  }
}
function maxFilter(P, pw, ph, r) {
  if (r <= 0) return Float32Array.from(P);
  const tmp = new Float32Array(P.length), out = new Float32Array(P.length);
  maxFilter1D(P, tmp, pw, ph, 1, pw, r);
  maxFilter1D(tmp, out, ph, pw, pw, 1, r);
  return out;
}

// Conservative downsample (max of each k x k neighbourhood) for coarse roughing.
function downsampleMax(z, nx, ny, k) {
  const mx = Math.floor((nx - 1) / k) + 1, my = Math.floor((ny - 1) / k) + 1;
  const out = new Float32Array(mx * my);
  const h = Math.ceil(k / 2);
  for (let J = 0; J < my; J++) {
    for (let I = 0; I < mx; I++) {
      let m = NEG;
      const ci = I * k, cj = J * k;
      for (let j = Math.max(0, cj - h); j <= Math.min(ny - 1, cj + h); j++)
        for (let i = Math.max(0, ci - h); i <= Math.min(nx - 1, ci + h); i++) {
          const v = z[j * nx + i];
          if (v > m) m = v;
        }
      out[J * mx + I] = m;
    }
  }
  return { z: out, nx: mx, ny: my };
}

// ---------------------------------------------------------------- drop cutter

function makeSurface(P, pw, ph, kernel) {
  const offs = new Int32Array(kernel.n);
  for (let k = 0; k < kernel.n; k++) offs[k] = kernel.dy[k] * pw + kernel.dx[k];
  const M = maxFilter(P, pw, ph, kernel.r);
  const f = kernel.f, n = kernel.n;
  // Lowest tool-tip Z at cell idx that touches no material.
  function dc(idx) {
    const bound = M[idx];
    let best = NEG;
    for (let k = 0; k < n; k++) {
      const fk = f[k];
      if (best >= bound - fk) break;
      const v = P[idx + offs[k]] - fk;
      if (v > best) best = v;
    }
    return best;
  }
  return { P, pw, ph, dc };
}

// ---------------------------------------------------------------- path building

// Collects moves as a flat array [type, x, y, z, ...] in relief millimetres.
class PathWriter {
  constructor(toMM, safeZ) {
    this.toMM = toMM;   // machine cell (padded, untransposed) -> [x, y]
    this.safeZ = safeZ;
    this.m = [];
    this.cur = null;    // { cell:[ci,cj], z, sc:[si,sj] (surface-space cell) }
  }
  push(type, cell, z, sc) {
    const [x, y] = this.toMM(cell[0], cell[1]);
    this.m.push(type, x, y, z);
    this.cur = { cell, z, sc };
  }
  pushZ(type, z) {
    if (!this.cur) { this.m.push(type, NaN, NaN, z); return; }
    this.push(type, this.cur.cell, z, this.cur.sc);
  }
  // Get to (cell, z) without gouging. direct: the straight hop is safe to cut at feed.
  travel(cell, z, sc, direct, liftZ) {
    const c = this.cur;
    if (!c) {
      this.pushZ(MOVE_RAPID, this.safeZ);
      this.push(MOVE_RAPID, cell, this.safeZ, sc);
      this.push(MOVE_PLUNGE, cell, z, sc);
      return;
    }
    if (c.cell[0] === cell[0] && c.cell[1] === cell[1]) {
      if (z !== c.z) this.push(z < c.z ? MOVE_PLUNGE : MOVE_RAPID, cell, z, sc);
      else this.cur.sc = sc;
      return;
    }
    if (direct) { this.push(MOVE_FEED, cell, z, sc); return; }
    const hz = Math.min(this.safeZ, Math.max(liftZ, z));
    if (hz > c.z) this.pushZ(MOVE_RAPID, hz);
    this.push(MOVE_RAPID, cell, Math.max(hz, c.z), sc);
    if (z < Math.max(hz, c.z)) this.push(MOVE_PLUNGE, cell, z, sc);
  }
  feed(cell, z, sc) { this.push(MOVE_FEED, cell, z, sc); }
  finish() {
    if (this.cur) this.pushZ(MOVE_RAPID, this.safeZ);
    return Float64Array.from(this.m);
  }
}

// Keep only the points needed so Z stays within tol of the full-resolution line.
// xs are evenly spaced, so a slope window does it in O(n).
function simplifyRun(zs, tol) {
  const n = zs.length;
  const keep = [0];
  if (n === 1) return keep;
  let a = 0, lo = -Infinity, hi = Infinity;
  for (let k = 1; k < n; k++) {
    const dx = k - a;
    const s = (zs[k] - zs[a]) / dx;
    if (s < lo || s > hi) {
      a = k - 1;
      keep.push(a);
      lo = zs[k] - zs[a] - tol;
      hi = zs[k] - zs[a] + tol;
      continue;
    }
    lo = Math.max(lo, (zs[k] - zs[a] - tol) / dx);
    hi = Math.min(hi, (zs[k] - zs[a] + tol) / dx);
  }
  if (keep[keep.length - 1] !== n - 1) keep.push(n - 1);
  return keep;
}

// Path points for one run as a flat list [k, z, k, z, ...]. Where Z changes by more than
// `steep` between neighbouring cells (the bit's side meeting a wall), a straight line
// would cut into the wall, so the path climbs before moving over or moves over before
// dropping. Smooth stretches are thinned with simplifyRun.
function stairPoints(zs, tol, steep) {
  const out = [0, zs[0]];
  const n = zs.length;
  let s = 0;
  const flush = (a, b) => { // simplify zs[a..b], a already emitted
    if (b <= a) return;
    const keep = simplifyRun(zs.subarray(a, b + 1), tol);
    for (let q = 1; q < keep.length; q++) out.push(a + keep[q], zs[a + keep[q]]);
  };
  for (let k = 0; k < n - 1; k++) {
    const dz = zs[k + 1] - zs[k];
    if (Math.abs(dz) <= steep) continue;
    flush(s, k);
    if (dz > 0) out.push(k, zs[k + 1], k + 1, zs[k + 1]);
    else out.push(k + 1, zs[k], k + 1, zs[k + 1]);
    s = k + 1;
  }
  flush(s, n - 1);
  return out;
}

// One raster pass (all layers) over a padded surface. Lines run along index i of the
// surface; cellOf maps a surface cell back to the untransposed machine cell.
function rasterOperation(S, opt, progress) {
  const { i0, i1, j0, j1, step, layers, allow, clearance, linkExtra, mergeCells,
    tol, writer, cellOf, topZ, zFloor, firstTop, steep } = opt;
  const { pw, dc } = S;
  const dcc = (idx) => Math.max(zFloor, dc(idx));

  const lineJs = [];
  for (let j = j0; j <= j1; j += step) lineJs.push(j);
  if (lineJs[lineJs.length - 1] !== j1) lineJs.push(j1);

  const width = i1 - i0 + 1;
  const dcs = lineJs.map((j, li) => {
    const row = new Float32Array(width);
    const base = j * pw;
    for (let i = i0; i <= i1; i++) row[i - i0] = dcc(base + i);
    if (progress && li % 8 === 0) progress(0.8 * (li / lineJs.length));
    return row;
  });

  // Highest surface (+allowance) along the straight hop between two surface cells.
  const hopMax = (a, b) => {
    const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    let m = NEG;
    for (let s = 0; s <= n; s++) {
      const t = n ? s / n : 0;
      const i = Math.round(a[0] + (b[0] - a[0]) * t), j = Math.round(a[1] + (b[1] - a[1]) * t);
      const v = dcc(j * pw + i) + allow;
      if (v > m) m = v;
    }
    return m;
  };

  // Stock left between raster lines stands as high as the higher of the two lines beside
  // it, not as low as the surface right under the hop. Rapids must clear that.
  const stockMax = (a, b) => {
    const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    let m = NEG;
    for (let s = 0; s <= n; s++) {
      const t = n ? s / n : 0;
      const i = Math.round(a[0] + (b[0] - a[0]) * t), j = Math.round(a[1] + (b[1] - a[1]) * t);
      const lower = j0 + Math.floor((j - j0) / step) * step;
      const upper = Math.min(j1, lower + step);
      // two cells either way: slivers at the rim of the bit's footprint
      for (let ii = Math.max(i0, i - 2); ii <= Math.min(i1, i + 2); ii++) {
        m = Math.max(m, dcc(lower * pw + ii) + allow, dcc(upper * pw + ii) + allow);
      }
    }
    return m;
  };

  let fresh = true;   // first move of this pass: come in from safe height
  let forward = true;
  let prevTop = firstTop;
  for (let L = 0; L < layers.length; L++) {
    const z = layers[L];
    const top = prevTop;                 // material top before this layer
    const matTop = Number.isFinite(top) ? top : NEG;
    for (let li = 0; li < lineJs.length; li++) {
      const j = lineJs[li], row = dcs[li];
      const target = new Float32Array(width);
      for (let k = 0; k < width; k++) target[k] = Math.max(z, row[k] + allow);
      const runs = [];
      let s = -1;
      for (let k = 0; k < width; k++) {
        const has = target[k] < top - 1e-4;
        if (has && s < 0) s = k;
        if (!has && s >= 0) { runs.push([s, k - 1]); s = -1; }
      }
      if (s >= 0) runs.push([s, width - 1]);
      if (!runs.length) continue;
      // Short islands between runs: follow their surface instead of lifting.
      const merged = [runs[0]];
      for (let r = 1; r < runs.length; r++) {
        const last = merged[merged.length - 1];
        if (runs[r][0] - last[1] - 1 <= mergeCells) last[1] = runs[r][1];
        else merged.push(runs[r]);
      }
      const order = forward ? merged : merged.slice().reverse();
      for (const [a, b] of order) {
        const from = forward ? a : b, to = forward ? b : a;
        const len = Math.abs(to - from) + 1;
        const zs = new Float32Array(len);
        for (let k = 0; k < len; k++) zs[k] = target[forward ? from + k : from - k];
        const pts = stairPoints(zs, tol, steep);
        const sc0 = [i0 + from, j];
        const c = writer.cur;
        zs[0] = pts[1];
        if (fresh || !c) {
          writer.travel(cellOf(sc0[0], sc0[1]), zs[0], sc0, false, writer.safeZ);
          fresh = false;
        } else {
          const hm = hopMax(c.sc, sc0);
          const dist = Math.max(Math.abs(c.sc[0] - sc0[0]), Math.abs(c.sc[1] - sc0[1]));
          const direct = dist <= mergeCells && hm <= Math.min(c.z, zs[0]) + 0.002;
          const lift = direct ? 0 : Math.max(Math.max(hm, stockMax(c.sc, sc0)) + linkExtra, matTop) + clearance;
          writer.travel(cellOf(sc0[0], sc0[1]), zs[0], sc0, direct, Math.min(lift, topZ + clearance));
        }
        for (let q = 2; q < pts.length; q += 2) {
          const k = pts[q], zk = pts[q + 1];
          const ii = i0 + (forward ? from + k : from - k);
          writer.feed(cellOf(ii, j), zk, [ii, j]);
        }
      }
      forward = !forward;
    }
    prevTop = z;
    if (progress) progress(0.8 + 0.2 * ((L + 1) / layers.length));
  }
}

function makeLayers(zMin, stepdown, firstTop) {
  const layers = [];
  if (stepdown > 0) {
    for (let z = firstTop - stepdown; z > zMin + 1e-4; z -= stepdown) layers.push(z);
  }
  layers.push(-Infinity);
  return layers;
}

// ---------------------------------------------------------------- public API

export const DEFAULT_JOB = {
  topOffset: 0,       // relief top below stock top (mm)
  edges: 'inside',    // 'inside': keep the bit inside the relief; 'past': run past the edges
  safeZ: 5,
  clearance: 1,
  jog: 1500,
  tol: 0.005,
  origin: 'center',
};

// Builds one operation. op: { kind:'rough'|'finish', tool, stepover (mm), stepdown,
// allowance, direction:'x'|'y'|'xy', roughAllowance (finish after rough) }
export function planOperation(H, nx, ny, res, depth, op, job, progress) {
  const j = { ...DEFAULT_JOB, ...job };
  const topZ = 0;
  // machine-Z grid
  let z = new Float32Array(H.length);
  for (let k = 0; k < H.length; k++) z[k] = H[k] - depth - j.topOffset;
  let gnx = nx, gny = ny, gres = res, k = 1;
  if (op.kind === 'rough') {
    k = Math.max(1, Math.floor(op.tool.diameter / 8 / res));
    if (k > 1) {
      const d = downsampleMax(z, nx, ny, k);
      z = d.z; gnx = d.nx; gny = d.ny; gres = res * k;
    }
  }
  const kernel = buildKernel(op.tool, gres);
  const r = kernel.r;
  const pad = 2 * r + 2;
  const fill = j.edges === 'past' ? NEG : topZ;
  const base = padGrid(z, gnx, gny, pad, fill);
  const ext = j.edges === 'past' ? r : 0;
  const range = { i0: pad - ext, i1: pad + gnx - 1 + ext, j0: pad - ext, j1: pad + gny - 1 + ext };

  const step = Math.max(1, Math.round(op.stepover / gres));
  const mergeCells = Math.max(2, Math.round((op.tool.diameter * 3) / gres));
  const allow = op.kind === 'rough' ? op.allowance || 0 : 0;
  // overall lowest target, to know how many layers we need
  let zMin = 0;
  for (let q = 0; q < z.length; q++) if (z[q] < zMin) zMin = z[q];
  const layers = op.kind === 'rough' || op.layered ? makeLayers(zMin + allow, op.stepdown, topZ) : [-Infinity];

  const toMMGrid = (ci, cj) => [(ci - pad) * gres, (gny - 1 - (cj - pad)) * gres];
  const dirs = op.direction === 'xy' ? ['x', 'y'] : [op.direction === 'y' ? 'y' : 'x'];
  const writer = new PathWriter(toMMGrid, j.safeZ);
  const rough = op.kind === 'rough';
  const layered = rough || op.layered;
  const common = {
    step, layers, allow, clearance: j.clearance, mergeCells, tol: j.tol, writer, topZ, steep: gres * 0.5,
    // skipSurface (sunken reliefs): finishing leaves areas at the stock surface alone
    // instead of tracing back and forth over uncut background
    zFloor: zMin, firstTop: layered || j.skipSurface ? topZ : Infinity,
    // finishing after roughing: leftover stock (allowance + stair steps) sits above the
    // final surface, so hops lift that much higher
    linkExtra: rough ? 0 : (op.roughAllowance || 0),
  };
  dirs.forEach((dir, di) => {
    const prog = progress ? (p) => progress((di + p) / dirs.length) : null;
    if (dir === 'x') {
      const S = makeSurface(base.P, base.pw, base.ph, kernel);
      rasterOperation(S, { ...common, ...range, cellOf: (i, jj) => [i, jj] }, prog);
    } else {
      const T = transpose(base.P, base.pw, base.ph);
      const S = makeSurface(T, base.ph, base.pw, kernel);
      rasterOperation(S, {
        ...common, i0: range.j0, i1: range.j1, j0: range.i0, j1: range.i1,
        cellOf: (i, jj) => [jj, i],
      }, prog);
    }
  });
  const moves = writer.finish();
  return { moves, gridRes: gres, stepoverActual: step * gres, layers: layers.length };
}

// Shift XY to the chosen origin. Relief spans x 0..W, y 0..Hh.
export function originOffset(origin, W, Hh) {
  switch (origin) {
    case 'bottom-left': return [0, 0];
    case 'bottom-right': return [-W, 0];
    case 'top-left': return [0, -Hh];
    case 'top-right': return [-W, -Hh];
    default: return [-W / 2, -Hh / 2];
  }
}

export function moveStats(moves, feed, plunge, jog) {
  let t = 0, cut = 0, px = NaN, py = NaN, pz = NaN;
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let q = 0; q < moves.length; q += 4) {
    const type = moves[q], x = moves[q + 1], y = moves[q + 2], z = moves[q + 3];
    if (!Number.isNaN(x)) {
      box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x);
      box.minY = Math.min(box.minY, y); box.maxY = Math.max(box.maxY, y);
    }
    box.minZ = Math.min(box.minZ, z); box.maxZ = Math.max(box.maxZ, z);
    if (!Number.isNaN(px) && !Number.isNaN(x)) {
      const d = Math.hypot(x - px, y - py, z - pz);
      const f = type === MOVE_RAPID ? jog : type === MOVE_PLUNGE ? plunge : feed;
      t += (d / f) * 60;
      if (type !== MOVE_RAPID) cut += d;
    }
    px = Number.isNaN(x) ? px : x; py = Number.isNaN(y) ? py : y; pz = z;
  }
  return { seconds: t, cutLength: cut, box };
}

// Material left after running `ops` (list of {moves, tool}) on a preview grid.
// Returns machine Z per cell (0 = untouched stock top).
export function simulate(ops, W, Hh, cell) {
  const nx = Math.max(2, Math.round(W / cell) + 1), ny = Math.max(2, Math.round(Hh / cell) + 1);
  const sim = new Float32Array(nx * ny).fill(0);
  for (const { moves, tool } of ops) {
    const kn = buildKernel(tool, cell);
    let px = NaN, py = NaN, pz = NaN;
    const stamp = (x, y, z) => {
      const ci = Math.round(x / cell), cj = Math.round((Hh - y) / cell);
      for (let k = 0; k < kn.n; k++) {
        const i = ci + kn.dx[k], j = cj + kn.dy[k];
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        const v = z + kn.f[k], idx = j * nx + i;
        if (v < sim[idx]) sim[idx] = v;
      }
    };
    for (let q = 0; q < moves.length; q += 4) {
      const type = moves[q], x = moves[q + 1], y = moves[q + 2], z = moves[q + 3];
      if (Number.isNaN(x)) { pz = z; continue; }
      if (type !== MOVE_RAPID && !Number.isNaN(px) && z < 0) {
        const d = Math.hypot(x - px, y - py);
        const n = Math.max(1, Math.ceil(d / (cell * 0.5)));
        for (let s = 1; s <= n; s++) {
          const t = s / n;
          stamp(px + (x - px) * t, py + (y - py) * t, pz + (z - pz) * t);
        }
      } else if (type !== MOVE_RAPID && z < 0) stamp(x, y, z);
      px = x; py = y; pz = z;
    }
  }
  return { sim, nx, ny };
}

// ---------------------------------------------------------------- G-code

const fmt = (v) => {
  const s = (Math.round(v * 1000) / 1000).toFixed(3);
  return s.replace(/\.?0+$/, '') || '0';
};

// moves are in relief XY (0..W, 0..H); g.offset shifts them to the chosen origin.
export function writeGcode(moves, g) {
  const [ox, oy] = g.offset || [0, 0];
  const body = [];
  const spindle = g.spindleMode === 'rpm'
    ? `M3 S${Math.round(g.rpm)}`
    : `M3 P${Math.max(1, Math.min(100, Math.round((g.rpm / 18000) * 100)))}`;
  body.push('G90', 'G21', `G0 Z${fmt(g.safeZ)} F${g.jog}`, spindle);
  if (g.dwell > 0) body.push(`G4 S${g.dwell}`);
  let lx = NaN, ly = NaN, lz = g.safeZ, lf = g.jog, lg = 0;
  for (let q = 0; q < moves.length; q += 4) {
    const type = moves[q];
    const x = moves[q + 1] + ox, y = moves[q + 2] + oy, z = moves[q + 3];
    const gcode = type === MOVE_RAPID ? 0 : 1;
    const f = type === MOVE_RAPID ? g.jog : type === MOVE_PLUNGE ? g.plunge : g.feed;
    let line = `G${gcode}`;
    let any = false;
    if (!Number.isNaN(x) && fmt(x) !== fmt(lx)) { line += ` X${fmt(x)}`; lx = x; any = true; }
    if (!Number.isNaN(y) && fmt(y) !== fmt(ly)) { line += ` Y${fmt(y)}`; ly = y; any = true; }
    if (fmt(z) !== fmt(lz)) { line += ` Z${fmt(z)}`; lz = z; any = true; }
    if (!any) continue;
    if (f !== lf || gcode !== lg) { line += ` F${f}`; lf = f; }
    lg = gcode;
    body.push(line);
  }
  if (fmt(lz) !== fmt(g.safeZ)) body.push(`G0 Z${fmt(g.safeZ)} F${g.jog}`);
  body.push('M5');
  if (g.endZ > g.safeZ) body.push(`G0 Z${fmt(g.endZ)}`);

  const b = g.box;
  const head = [
    ';Header Start',
    ';header_type: cnc',
    ';tool_head: levelTwoCNCToolheadForSM2',
    ';machine: A400',
    ';gcode_flavor: marlin',
    ';renderMethod: line',
    ';max_power: 255',
    ';file_total_lines: __LINES__',
    `;estimated_time(s): ${Math.round(g.seconds)}`,
    ';is_rotate: false',
    ';diameter: 0',
    `;max_x(mm): ${fmt(b.maxX + ox)}`,
    `;max_y(mm): ${fmt(b.maxY + oy)}`,
    `;max_z(mm): ${fmt(Math.max(b.maxZ, g.safeZ))}`,
    ';max_b(mm): 0',
    `;min_x(mm): ${fmt(b.minX + ox)}`,
    `;min_y(mm): ${fmt(b.minY + oy)}`,
    ';min_b(mm): 0',
    `;min_z(mm): ${fmt(b.minZ)}`,
    `;work_speed(mm/minute): ${g.feed}`,
    `;jog_speed(mm/minute): ${g.jog}`,
    ';power(%): 0',
    ';work_size_x: 400',
    ';work_size_y: 400',
    `;origin: ${g.originName || 'center'}`,
  ];
  if (g.thumbnail) head.push(`;thumbnail: ${g.thumbnail}`);
  head.push(';Header End', `;Relief Carve ${g.version || ''} - ${g.title || ''}`.trim());
  if (g.notes) for (const n of g.notes) head.push(`; ${n}`);
  head.push('');
  const total = head.length + body.length;
  return head.join('\n').replace('__LINES__', String(total)) + body.join('\n') + '\n';
}
