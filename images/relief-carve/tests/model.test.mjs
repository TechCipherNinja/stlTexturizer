// node tests/model.test.mjs
// STL input: parsing, orientation, exact heights, and G-code-ready toolpaths from a part.
import { parseSTL, poseBounds, modelGrid, heightMap, exactRelief, POSES, TURN90, multiply } from '../web/js/model.js';
import { buildRelief } from '../web/js/relief.js';
import { planOperation, buildKernel, MOVE_RAPID } from '../web/js/toolpath.js';
import { buildSolid, meshSTL } from '../web/js/printmesh.js';

const reliefSTL = (H, nx, ny, res, base) => meshSTL(buildSolid({ top: H.map((h) => h + base), nx, ny, res, mask: new Uint8Array(nx * ny).fill(1), tol: 0 }));

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
const box = (x0, y0, z0, x1, y1, z1) => [
  ...quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]), ...quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]),
  ...quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]), ...quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]),
  ...quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]), ...quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
];
function binary(tris, header = 'binary') {
  const n = tris.length / 9, b = new ArrayBuffer(84 + 50 * n), dv = new DataView(b);
  [...header].forEach((c, k) => dv.setUint8(k, c.charCodeAt(0)));
  dv.setUint32(80, n, true);
  for (let t = 0; t < n; t++) for (let c = 0; c < 9; c++) dv.setFloat32(84 + 50 * t + 12 + 4 * c, tris[t * 9 + c], true);
  return b;
}
const ascii = (tris) => {
  let s = 'solid part\n';
  for (let t = 0; t < tris.length; t += 9) s += `facet normal 0 0 0\nouter loop\n${[0, 3, 6].map((o) => `vertex ${tris[t + o]} ${tris[t + o + 1].toExponential(6)} ${tris[t + o + 2]}`).join('\n')}\nendloop\nendfacet\n`;
  return new TextEncoder().encode(`${s}endsolid part\n`).buffer;
};
const throws = (f) => { try { f(); return null; } catch (e) { return e.message; } };

// --- parsing
const plate = [...box(-10, 5, 2, 30, 35, 6), ...box(0, 10, 6, 8, 18, 11)]; // 40x30x4 plate + 8x8x5 boss
{
  const a = parseSTL(binary(plate)), b = parseSTL(ascii(plate)), c = parseSTL(binary(plate, 'solid exported by CAD'));
  check(a.length === plate.length && a.every((v, k) => v === plate[k]), 'binary STL');
  check(b.length === plate.length && b.every((v, k) => Math.abs(v - plate[k]) < 1e-5), 'text STL');
  check(c.length === plate.length, 'binary STL whose header starts with "solid"');
  check(!!throws(() => parseSTL(new TextEncoder().encode('hello').buffer)), 'junk is refused');
  check(!!throws(() => parseSTL(binary(plate).slice(0, 400))), 'cut-off file is refused');
  const bad = plate.slice(); bad[4] = NaN;
  check(parseSTL(binary(bad)).length === plate.length - 9, 'broken triangles are dropped');
}

// --- exact heights and size
const T = parseSTL(binary(plate));
for (const res of [0.1, 0.15, 0.3]) {
  const B = poseBounds(T, POSES.top), g = modelGrid(B.size, 1, 0, res);
  const { H, depth, coverage } = exactRelief(heightMap(T, POSES.top, B, 1, g.nx, g.ny, res));
  let boss = 0, wrong = 0;
  for (const v of H) { if (Math.abs(v - 5) < 1e-5) boss++; else if (Math.abs(v) > 1e-5) wrong++; }
  check(Math.abs(depth - 5) < 1e-5 && wrong === 0, `plate at ${res} mm: heights exact, cut only down to the plate's face (depth ${depth.toFixed(4)})`);
  check(coverage.every((v) => v === 1), `plate at ${res} mm: no empty samples along the plate's edge`);
  check(Math.abs(Math.sqrt(boss) * res - 8) <= res, `boss measures ${(Math.sqrt(boss) * res).toFixed(2)} mm (8 mm)`);
}
{ // boss position: 14 mm from the left, 9 mm from the front
  const res = 0.1, B = poseBounds(T, POSES.top), g = modelGrid(B.size, 1, 0, res);
  const { H } = exactRelief(heightMap(T, POSES.top, B, 1, g.nx, g.ny, res));
  const at = (x, y) => H[(g.ny - 1 - Math.round(y / res)) * g.nx + Math.round(x / res)];
  check(at(14, 9) > 4.9 && at(26, 21) === 0 && at(14, 21) === 0, 'boss is in the right place, not mirrored');
}
{ // slope + margin + scale + limit
  const wedge = parseSTL(binary([...quad([0, 0, 0], [20, 0, 10], [20, 20, 10], [0, 20, 0])]));
  const B = poseBounds(wedge, POSES.top), res = 0.2, g = modelGrid(B.size, 2, 4, res);
  const raw = heightMap(wedge, POSES.top, B, 2, g.nx, g.ny, res);
  let worst = 0, inside = 0;
  for (let i = 0; i < g.nx; i++) { const v = raw[Math.floor(g.ny / 2) * g.nx + i]; if (Number.isNaN(v)) continue; inside++; worst = Math.max(worst, Math.abs(v - (i * res - 4) / 2)); }
  check(worst < 1e-3 && Math.abs((inside - 1) * res - 40) <= res, `slope at 200% with a 4 mm margin is exact (worst ${worst.toExponential(1)} mm)`);
  const L = exactRelief(raw, 6);
  check(Math.abs(L.depth - 6) < 1e-6 && Math.abs(Math.max(...L.H) - 6) < 1e-4 && L.H[0] === 0, 'depth limit keeps the top and stops at 6 mm');
}
{ // plate with a through hole and round part: around the part goes to the bottom
  const post = parseSTL(binary(box(0, 0, 0, 10, 10, 7)));
  const B = poseBounds(post, POSES.top), g = modelGrid(B.size, 1, 5, 0.2);
  const e = exactRelief(heightMap(post, POSES.top, B, 1, g.nx, g.ny, 0.2));
  check(e.H[0] === 0 && Math.abs(e.depth - 7) < 1e-6, 'with a margin, the cut around the part goes to its bottom');
  check(!!throws(() => exactRelief(heightMap(post, POSES.top, B, 1, ...Object.values(modelGrid(B.size, 1, 0, 0.2)), 0.2))), 'a plain block from above says there is nothing to carve');
}

// --- orientation: a block 1x2x3 with a mark on each face
{
  const dims = { top: [1, 2, 3], bottom: [1, 2, 3], front: [1, 3, 2], back: [1, 3, 2], left: [2, 3, 1], right: [2, 3, 1] };
  const b = parseSTL(binary(box(0, 0, 0, 1, 2, 3)));
  let ok = true;
  for (const [n, want] of Object.entries(dims)) {
    const R = POSES[n], s = poseBounds(b, R).size;
    const det = R[0] * (R[4] * R[8] - R[5] * R[7]) - R[1] * (R[3] * R[8] - R[5] * R[6]) + R[2] * (R[3] * R[7] - R[4] * R[6]);
    if (det !== 1 || s.some((v, k) => Math.abs(v - want[k]) > 1e-6)) ok = false;
  }
  check(ok, 'all six sides: right size, never mirrored');
  const front = parseSTL(binary([...box(0, 0, 0, 10, 10, 10), ...box(1, -2, 7, 3, 0, 9)])); // peg on the front, upper left
  const B = poseBounds(front, POSES.front), g = modelGrid(B.size, 1, 0, 0.1);
  const { H } = exactRelief(heightMap(front, POSES.front, B, 1, g.nx, g.ny, 0.1));
  check(H[20 * g.nx + 20] > 1.99 && H[80 * g.nx + 80] === 0, 'front view shows the front face, upright');
  const R2 = multiply(TURN90, multiply(TURN90, multiply(TURN90, multiply(TURN90, POSES.left))));
  check(R2.every((v, k) => v === POSES.left[k]), 'four quarter turns come back to the start');
}

// --- round trip through our own STL export
{
  const nx = 201, ny = 151, res = 0.2, A = new Float32Array(nx * ny);
  for (let k = 0; k < A.length; k++) A[k] = 3 + 2 * Math.sin((k % nx) / 17) * Math.cos(Math.floor(k / nx) / 13);
  const t = parseSTL(reliefSTL(A, nx, ny, res, 2, 1).buffer), B = poseBounds(t, POSES.top), g = modelGrid(B.size, 1, 0, res);
  const { H } = exactRelief(heightMap(t, POSES.top, B, 1, g.nx, g.ny, res));
  let lo = Infinity, worst = 0;
  for (const v of A) lo = Math.min(lo, v);
  for (let k = 0; k < A.length; k++) worst = Math.max(worst, Math.abs(H[k] - (A[k] - lo)));
  check(g.nx === nx && g.ny === ny && worst < 2e-3, `a relief exported as STL and loaded back is the same (worst ${(worst * 1000).toFixed(2)} µm)`);
}

// --- toolpaths for a part: plate with boss, 3.175 flat, roughed and finished to the edge
for (const [name, margin] of [['plate', 0], ['plate + 5 mm margin', 5]]) {
  const res = 0.15, B = poseBounds(T, POSES.top), g = modelGrid(B.size, 1, margin, res), { nx, ny } = g;
  const { H, depth } = exactRelief(heightMap(T, POSES.top, B, 1, nx, ny, res));
  const tool = { type: 'flat', diameter: 3.175 }, job = { edges: 'past', skipSurface: true };
  const rough = planOperation(H, nx, ny, res, depth, { kind: 'rough', tool, stepover: 1.27, stepdown: 1, allowance: 0.3, direction: 'x' }, job);
  const fin = planOperation(H, nx, ny, res, depth, { kind: 'finish', tool, stepover: 0.6, direction: 'xy', roughAllowance: 1.3 }, job);
  const mat = new Float32Array(nx * ny); let gouge = 0, hits = 0;
  const kn = buildKernel(tool, res);
  for (const mv of [rough.moves, fin.moves]) {
    let p = [NaN];
    for (let q = 0; q < mv.length; q += 4) {
      const c = [mv[q + 1], mv[q + 2], mv[q + 3]];
      if (!Number.isNaN(p[0]) && !Number.isNaN(c[0])) {
        const n = Math.max(1, Math.round(Math.hypot(c[0] - p[0], c[1] - p[1]) / res));
        for (let s = 1; s <= n; s++) {
          const u = s / n, ci = Math.round((p[0] + (c[0] - p[0]) * u) / res), cj = ny - 1 - Math.round((p[1] + (c[1] - p[1]) * u) / res), z = p[2] + (c[2] - p[2]) * u;
          for (let k = 0; k < kn.n; k++) {
            const i = ci + kn.dx[k], j = cj + kn.dy[k];
            if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
            const id = j * nx + i;
            if (z < mat[id] - 1e-3) { if (mv[q] === MOVE_RAPID) hits++; else mat[id] = z; }
            if (z < H[id] - depth - 0.01) gouge++;
          }
        }
      }
      p = c;
    }
  }
  let left = 0; for (let k = 0; k < mat.length; k++) if (mat[k] - (H[k] - depth) > 0.02) left++;
  check(gouge === 0 && hits === 0, `${name}: no gouges, rapids clear (${gouge}, ${hits})`);
  check(left / mat.length < 0.005, `${name}: finished to the drawing everywhere (${(100 * left / mat.length).toFixed(2)}% left over)`);
}

{ // relief mode: a ball floating above nothing doesn't stand on a wall
  const raw = new Float32Array(101 * 101).fill(NaN);
  for (let k = 0; k < raw.length; k++) { const d = Math.hypot(k % 101 - 50, Math.floor(k / 101) - 50) / 5; if (d <= 9) raw[k] = 9 + Math.sqrt(81 - d * d); }
  const a = exactRelief(raw), b = exactRelief(raw, 0, false);
  for (const o of [{}, { compress: 0.6, cliffs: 0.5 }, { compress: 0.6, reliefType: 'sunken', edgeMm: 0.6 }]) {
    const info = {}, h = buildRelief({ gray: b.H.map((v) => v / b.depth), alpha: b.coverage }, 101, 101, 0.2, { source: 'model', useAlpha: false, depthMm: 4, smoothMm: 0.2, edgeMm: 1, info, ...o });
    const bg = o.reliefType ? 4 : 0;
    check(h[0] === bg && Math.abs(h[100 * 101 + 50] - bg) < 0.05 && Math.abs(h[50 * 101 + 50] - 4) < 0.1 && info.floorShare > 0.3, `relief mode ${JSON.stringify(o)}: flat background, full height subject`);
  }
  check(a.H[50 * 101 + 6] > 9 && b.H[50 * 101 + 6] > 0 && b.H[50 * 101 + 6] < 3 && b.H[0] === 0, 'relief mode drops the hidden pedestal');
}
{ // speed: 1.4 M triangles
  const nx = 1001, ny = 701, A = new Float32Array(nx * ny).map((_, k) => 2 + Math.sin(k / 300));
  const t = parseSTL(reliefSTL(A, nx, ny, 0.2, 1, 1).buffer), t0 = Date.now(), B = poseBounds(t, POSES.top), g = modelGrid(B.size, 1, 0, 0.1);
  heightMap(t, POSES.top, B, 1, g.nx, g.ny, 0.1);
  console.log(`      ${(t.length / 9e6).toFixed(1)} M triangles onto ${g.nx}x${g.ny}: ${Date.now() - t0} ms`);
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
