// Watertight, adaptively simplified solids from height fields, for 3D printing.
//
// The top surface is triangulated with a right-triangulated irregular network (the RTIN
// scheme used by Mapbox's Martini): triangles split only where the surface departs from
// them by more than `tol` mm, so flat areas get big triangles and detail keeps full
// resolution. The outline (any shape, with holes) is always kept at full resolution, and
// the flat bottom is triangulated with the same rule, so its edge matches the top's edge
// exactly and side walls close the solid with no gaps.
//
// Grid convention as in relief.js: nx x ny samples, row 0 = top of the image, spacing res.

// ---------------------------------------------------------------- masks

// shape: 'rect' | 'circle' | 'oval' | 'alpha'. hole: { d, margin } (mm) or null.
export function makeMask(nx, ny, res, shape, alpha, hole) {
  const m = new Uint8Array(nx * ny);
  const W = (nx - 1) * res, H = (ny - 1) * res;
  const cx = W / 2, cy = H / 2;
  const rx = shape === 'circle' ? Math.min(W, H) / 2 : W / 2;
  const ry = shape === 'circle' ? Math.min(W, H) / 2 : H / 2;
  for (let j = 0; j < ny; j++) {
    const y = (ny - 1 - j) * res;
    for (let i = 0; i < nx; i++) {
      const x = i * res;
      let inside = true;
      if (shape === 'circle' || shape === 'oval') {
        const u = (x - cx) / rx, v = (y - cy) / ry;
        inside = u * u + v * v <= 1 + 1e-9;
      } else if (shape === 'alpha' && alpha) {
        inside = alpha[j * nx + i] >= 0.5;
      }
      m[j * nx + i] = inside ? 1 : 0;
    }
  }
  if (hole && hole.d > 0) {
    // centred near the top edge of the shape's bounding box
    let topY = H;
    if (shape === 'circle') topY = cy + ry;
    else if (shape === 'alpha') {
      topY = -1;
      for (let j = 0; j < ny && topY < 0; j++) {
        if (m[j * nx + Math.round((nx - 1) / 2)]) topY = (ny - 1 - j) * res;
      }
      if (topY < 0) topY = H;
    }
    const hy = topY - hole.margin - hole.d / 2, r = hole.d / 2;
    for (let j = 0; j < ny; j++) {
      const y = (ny - 1 - j) * res;
      if (Math.abs(y - hy) > r + res) continue;
      for (let i = 0; i < nx; i++) {
        const x = i * res;
        if ((x - cx) ** 2 + (y - hy) ** 2 <= r * r) m[j * nx + i] = 0;
      }
    }
  }
  return m;
}

// ---------------------------------------------------------------- RTIN core

function nextGrid(n) {
  let t = 1;
  while (t < n - 1) t *= 2;
  return t + 1;
}

// Errors per grid point (Infinity where the outline forces full resolution).
function rtinErrors(terrain, forced, G) {
  const T = G - 1;
  const errors = new Float32Array(G * G);
  for (let p = 0; p < G * G; p++) if (forced[p]) errors[p] = Infinity;
  const numTriangles = T * T * 2 - 2;
  const numParent = numTriangles - T * T;
  for (let i = numTriangles - 1; i >= 0; i--) {
    // decode triangle i (same scheme as Martini, without the lookup table)
    let id = i + 2, ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0;
    if (id & 1) { bx = by = cx = T; } else { ax = ay = cy = T; }
    while ((id >>= 1) > 1) {
      const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
      if (id & 1) { bx = ax; by = ay; ax = cx; ay = cy; } else { ax = bx; ay = by; bx = cx; by = cy; }
      cx = mx; cy = my;
    }
    const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
    const mid = my * G + mx;
    if (terrain) {
      const e = Math.abs((terrain[ay * G + ax] + terrain[by * G + bx]) / 2 - terrain[mid]);
      if (e > errors[mid]) errors[mid] = e;
    }
    if (i < numParent) {
      const l = ((ay + cy) >> 1) * G + ((ax + cx) >> 1);
      const r = ((by + cy) >> 1) * G + ((bx + cx) >> 1);
      const v = Math.max(errors[l], errors[r]);
      if (v > errors[mid]) errors[mid] = v;
    }
  }
  return errors;
}

// Emits triangles [a,b,c] as grid indices; split(m) decides whether to subdivide.
function rtinTriangles(G, split, inside, emit) {
  const T = G - 1;
  const rec = (ax, ay, bx, by, cx, cy) => {
    const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
    if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && split(my * G + mx)) {
      rec(cx, cy, ax, ay, mx, my);
      rec(bx, by, cx, cy, mx, my);
      return;
    }
    const a = ay * G + ax, b = by * G + bx, c = cy * G + cx;
    if (inside[a] && inside[b] && inside[c]) emit(a, b, c);
  };
  rec(0, 0, T, T, T, 0);
  rec(T, T, 0, 0, 0, T);
}

// A solid point whose 8 neighbours hold two or more separate solid arcs joins two parts
// of the outline at a single corner (a "pinch"). Meshed as is, the side walls there share
// one vertical edge four ways, which slicers report as non-manifold. Clearing such points
// (repeated until none are left) changes the outline by at most a sample.
const RING = [[1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1], [1, 1]];
function removePinches(inside, G) {
  for (let pass = 0; pass < 20; pass++) {
    let changed = 0;
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const p = j * G + i;
        if (!inside[p]) continue;
        const at = (k) => {
          const ii = i + RING[k][0], jj = j + RING[k][1];
          return ii >= 0 && jj >= 0 && ii < G && jj < G && inside[jj * G + ii] === 1;
        };
        let arcs = 0, prev = at(7), all = true;
        for (let k = 0; k < 8; k++) {
          const cur = at(k);
          if (cur && !prev) arcs++;
          if (!cur) all = false;
          prev = cur;
        }
        if (!all && arcs > 1) { inside[p] = 0; changed++; }
      }
    }
    if (!changed) return;
  }
}

// ---------------------------------------------------------------- solids

class MeshBuilder {
  constructor() {
    this.pos = [];
    this.idx = [];
    this.n = 0;
  }
  vertex(x, y, z) { this.pos.push(x, y, z); return this.n++; }
  tri(a, b, c) { this.idx.push(a, b, c); }
  finish() { return { positions: Float32Array.from(this.pos), indices: Uint32Array.from(this.idx) }; }
}

// top: Float32 nx*ny absolute Z of the top surface (mm). zBottom: flat bottom Z, or
// bottom: Float32 nx*ny bottom Z per sample (for bodies that step down, e.g. a side skin).
// mask: Uint8 nx*ny (1 = solid). mirror: flip left-right.
export function buildSolid({ top, zBottom = 0, bottom = null, nx, ny, res, mask, tol = 0.01, mirror = false }) {
  const G = nextGrid(Math.max(nx, ny));
  if (G > 4097) throw new Error('The model is too large to mesh at this resolution; choose a coarser resolution.');
  const inside = new Uint8Array(G * G);
  const terrain = new Float32Array(G * G);
  const bterrain = bottom ? new Float32Array(G * G) : null;
  let count = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const src = j * nx + (mirror ? nx - 1 - i : i);
    if (!mask[src]) continue;
    const p = j * G + i;
    inside[p] = 1;
    terrain[p] = top[src];
    if (bterrain) bterrain[p] = bottom[src];
    count++;
  }
  removePinches(inside, G);
  if (!count || !inside.some((v) => v)) throw new Error('Nothing to print: the outline is empty.');
  // outline band: inside points next to any outside point (or the grid edge)
  const forced = new Uint8Array(G * G);
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const p = j * G + i;
    if (!inside[p]) { forced[p] = 1; continue; }
    let edge = false;
    for (let dj = -1; dj <= 1 && !edge; dj++) for (let di = -1; di <= 1; di++) {
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= G || jj >= G || !inside[jj * G + ii]) { edge = true; break; }
    }
    if (edge) forced[p] = 1;
  }
  const errors = rtinErrors(terrain, forced, G);
  const berrors = bterrain ? rtinErrors(bterrain, forced, G) : null;

  const mb = new MeshBuilder();
  const H = (ny - 1) * res;
  const xy = (p) => [(p % G) * res, H - Math.floor(p / G) * res];
  const topV = new Int32Array(G * G).fill(-1);
  const botV = new Int32Array(G * G).fill(-1);
  const tv = (p) => { if (topV[p] < 0) { const [x, y] = xy(p); topV[p] = mb.vertex(x, y, terrain[p]); } return topV[p]; };
  const bv = (p) => { if (botV[p] < 0) { const [x, y] = xy(p); botV[p] = mb.vertex(x, y, bterrain ? bterrain[p] : zBottom); } return botV[p]; };
  // counter-clockwise seen from above (+Z) in world XY (grid rows run downwards)
  const ccw = (a, b, c) => {
    const ax = a % G, ay = -Math.floor(a / G), bx = b % G, by = -Math.floor(b / G), cx = c % G, cy = -Math.floor(c / G);
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0;
  };

  // top surface + collect outline edges
  const edgeMap = new Map();
  const noteEdge = (a, b) => {
    if (!forced[a] || !forced[b]) return;
    const key = a < b ? a * 16777216 + b : b * 16777216 + a;
    const e = edgeMap.get(key);
    if (e) e[2]++;
    else edgeMap.set(key, [a, b, 1]);
  };
  let topTris = 0;
  rtinTriangles(G, (m) => errors[m] > tol, inside, (a, b, c) => {
    if (!ccw(a, b, c)) [b, c] = [c, b];
    mb.tri(tv(a), tv(b), tv(c));
    noteEdge(a, b); noteEdge(b, c); noteEdge(c, a);
    topTris++;
  });
  // bottom: only the forced outline subdivides, so the edge matches the top
  const splitBottom = berrors ? (m) => berrors[m] > tol : (m) => errors[m] === Infinity;
  rtinTriangles(G, splitBottom, inside, (a, b, c) => {
    if (ccw(a, b, c)) [b, c] = [c, b]; // facing down
    mb.tri(bv(a), bv(b), bv(c));
  });
  // side walls along every outline edge (a->b runs with the solid on its left)
  let walls = 0;
  for (const [a, b, n] of edgeMap.values()) {
    if (n !== 1) continue;
    mb.tri(tv(a), bv(a), bv(b));
    mb.tri(tv(a), bv(b), tv(b));
    walls++;
  }
  const mesh = mb.finish();
  mesh.stats = { triangles: mesh.indices.length / 3, vertices: mb.n, topTriangles: topTris, wallEdges: walls };
  return mesh;
}

export // Distance (mm) from each solid cell to the nearest non-solid cell or grid edge.
function edgeDistance(mask, nx, ny, res) {
  const INF = 1e9, d = new Float32Array(nx * ny);
  for (let k = 0; k < d.length; k++) d[k] = mask[k] ? INF : 0;
  const a = 1, b = Math.SQRT2;
  const at = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny ? 0 : d[j * nx + i]);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    if (!d[k]) continue;
    d[k] = Math.min(d[k], at(i - 1, j) + a, at(i, j - 1) + a, at(i - 1, j - 1) + b, at(i + 1, j - 1) + b);
  }
  for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i;
    if (!d[k]) continue;
    d[k] = Math.min(d[k], at(i + 1, j) + a, at(i, j + 1) + a, at(i + 1, j + 1) + b, at(i - 1, j + 1) + b);
  }
  for (let k = 0; k < d.length; k++) d[k] *= res;
  return d;
}

// Multi-colour split by height (1-4 colours, e.g. Bambu AMS or dual extrusion).
// Colour c fills the height band between splits[c-1] and splits[c] (mm above the relief
// floor); colour 0 also holds the base. Because each band is a horizontal slice, every
// printed layer is a single colour and the printer only swaps filament at the change
// heights.
// p: { base, splits: [mm, ...] (colours - 1 values), sides: 'bands' | colour index,
//      sideWidth, tol }
// sides = colour index wraps that colour round the outline (and any hole) as a skin
// `sideWidth` mm thick, full height. That puts two colours on most layers, so the
// printer swaps filament on every layer: much slower, more purge.
export function colorBodies(H, mask, nx, ny, res, depth, p) {
  const splits = [];
  for (const v of [...(p.splits || [])].sort((x, y) => x - y)) {
    const s = Math.min(depth - 0.05, Math.max(0.05, v));
    if (!splits.length || s > splits[splits.length - 1] + 0.05) splits.push(s);
  }
  const N = splits.length + 1;
  const lo = [-Infinity, ...splits], hi = [...splits, Infinity];
  const skinColor = p.sides === 'bands' || p.sides == null || p.sides === '' ? -1
    : Math.min(N - 1, Math.max(0, Number(p.sides)));
  const dist = skinColor >= 0 ? edgeDistance(mask, nx, ny, res) : null;
  const skinW = Math.max(res, p.sideWidth || 0.8);
  const inSkin = (k) => dist !== null && dist[k] <= skinW;
  // other colours reach 1.5 samples into the skin (diagonal neighbours are 1.41 samples
  // apart), so the parts always overlap and never leave a hairline gap
  const pastSkin = (k) => dist === null || dist[k] > skinW - 1.5 * res;
  const band = (h) => { let c = 0; while (c < N - 1 && h > hi[c] + 0.02) c++; return c; };

  const index = new Uint8Array(nx * ny);   // colour seen on the top face
  const preview = new Float32Array(nx * ny);
  for (let k = 0; k < H.length; k++) {
    preview[k] = p.base + H[k];
    if (mask[k]) index[k] = skinColor >= 0 && inSkin(k) ? skinColor : band(H[k]);
  }
  const bodies = [];
  const skipped = [];
  for (let c = 0; c < N; c++) {
    const top = new Float32Array(nx * ny);
    const m = new Uint8Array(nx * ny);
    const bottom = c === skinColor && c > 0 ? new Float32Array(nx * ny) : null;
    const zb = c === 0 ? 0 : p.base + lo[c];
    let count = 0;
    for (let k = 0; k < H.length; k++) {
      if (!mask[k]) continue;
      const h = H[k];
      if (c === skinColor && inSkin(k)) {
        m[k] = 1; top[k] = p.base + h; if (bottom) bottom[k] = 0; count++;
        continue;
      }
      const present = c === 0 || h > lo[c] + 0.02;
      if (present && (skinColor < 0 || c === skinColor || pastSkin(k))) {
        m[k] = 1; top[k] = p.base + Math.min(h, hi[c]); if (bottom) bottom[k] = zb; count++;
      }
    }
    if (!count) { skipped.push(c + 1); continue; }
    bodies.push({
      name: `Color ${c + 1}`, color: c,
      mesh: buildSolid({ top, bottom, zBottom: zb, nx, ny, res, mask: m, tol: p.tol }),
    });
  }
  return {
    bodies,
    preview,
    colorIndex: index,
    changeZs: skinColor < 0 ? splits.map((s) => p.base + s) : [],
    skipped,
    oneColorSides: skinColor >= 0,
  };
}

// Two colours (kept for older callers): sides 'split' | 'top' | 'base'.
export function twoColorBodies(H, mask, nx, ny, res, depth, p) {
  const sides = p.sides === 'top' ? 1 : p.sides === 'base' ? 0 : 'bands';
  const r = colorBodies(H, mask, nx, ny, res, depth, { ...p, splits: [p.split], sides });
  return { ...r, colorMask: r.colorIndex, colorChangeZ: r.changeZs[0] ?? null };
}

// ---------------------------------------------------------------- file writers

export function meshSTL(mesh, name = 'Relief Carve') {
  const { positions: P, indices: I } = mesh;
  const n = I.length / 3;
  const buf = new ArrayBuffer(84 + 50 * n);
  const dv = new DataView(buf);
  const head = `${name} (mm)`.slice(0, 79);
  for (let k = 0; k < head.length; k++) dv.setUint8(k, head.charCodeAt(k) & 127);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    const a = I[3 * t] * 3, b = I[3 * t + 1] * 3, c = I[3 * t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
    o += 12;
    for (const q of [a, b, c]) {
      dv.setFloat32(o, P[q], true); dv.setFloat32(o + 4, P[q + 1], true); dv.setFloat32(o + 8, P[q + 2], true);
      o += 12;
    }
    o += 2;
  }
  return new Uint8Array(buf);
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

// 3MF with one object made of several parts (one per body), positions kept as built,
// so slicers keep the bodies aligned and can give each part its own filament.
export function mesh3MF(bodies, title, strToU8, zipSync) {
  const enc = (s) => strToU8(s);
  const chunks = [];
  chunks.push(enc('<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'));
  chunks.push(enc(`<metadata name="Title">${esc(title)}</metadata>\n<metadata name="Application">Relief Carve</metadata>\n<resources>\n`));
  bodies.forEach((b, k) => {
    const { positions: P, indices: I } = b.mesh;
    chunks.push(enc(`<object id="${k + 1}" name="${esc(b.name)}" type="model">\n<mesh>\n<vertices>\n`));
    let s = '';
    for (let v = 0; v < P.length; v += 3) {
      s += `<vertex x="${P[v].toFixed(4)}" y="${P[v + 1].toFixed(4)}" z="${P[v + 2].toFixed(4)}"/>\n`;
      if (s.length > 1 << 20) { chunks.push(enc(s)); s = ''; }
    }
    s += '</vertices>\n<triangles>\n';
    for (let t = 0; t < I.length; t += 3) {
      s += `<triangle v1="${I[t]}" v2="${I[t + 1]}" v3="${I[t + 2]}"/>\n`;
      if (s.length > 1 << 20) { chunks.push(enc(s)); s = ''; }
    }
    s += '</triangles>\n</mesh>\n</object>\n';
    chunks.push(enc(s));
  });
  const groupId = bodies.length + 1;
  let tail = '';
  if (bodies.length > 1) {
    tail += `<object id="${groupId}" name="${esc(title)}" type="model">\n<components>\n`;
    bodies.forEach((_, k) => { tail += `<component objectid="${k + 1}"/>\n`; });
    tail += '</components>\n</object>\n</resources>\n<build>\n';
    tail += `<item objectid="${groupId}"/>\n`;
  } else {
    tail += '</resources>\n<build>\n<item objectid="1"/>\n';
  }
  tail += '</build>\n</model>\n';
  chunks.push(enc(tail));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const model = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { model.set(c, off); off += c.length; }
  return zipSync({
    '[Content_Types].xml': enc('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': enc('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': model,
  }, { level: 6 });
}
