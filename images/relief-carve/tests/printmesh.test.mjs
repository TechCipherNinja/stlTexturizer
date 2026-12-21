// node tests/printmesh.test.mjs
// Watertightness, orientation, accuracy and size of the 3D-print meshes.
import { buildSolid, makeMask, meshSTL, twoColorBodies, colorBodies } from '../web/js/printmesh.js';

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

function analyse(mesh) {
  const P = mesh.positions, I = mesh.indices;
  const dir = new Map();
  let bad = 0, degenerate = 0, vol = 0;
  for (let t = 0; t < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) degenerate++;
    for (let k = 0; k < 3; k++) {
      const key = `${v[k]},${v[(k + 1) % 3]}`;
      dir.set(key, (dir.get(key) || 0) + 1);
    }
    const a = v[0] * 3, b = v[1] * 3, c = v[2] * 3;
    vol += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1])
      - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c])
      + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  for (const [key, n] of dir) {
    const [a, b] = key.split(',');
    if (n !== 1 || dir.get(`${b},${a}`) !== 1) bad++;
  }
  return { bad, degenerate, vol };
}

// Sum of cell volumes (bilinear-ish reference) over cells whose 4 corners are solid
function refVolume(top, zb, nx, ny, res, mask) {
  let v = 0;
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const p = [j * nx + i, j * nx + i + 1, (j + 1) * nx + i, (j + 1) * nx + i + 1];
    if (!p.every((q) => mask[q])) continue;
    v += ((top[p[0]] + top[p[1]] + top[p[2]] + top[p[3]]) / 4 - zb) * res * res;
  }
  return v;
}

const res = 0.1, W = 60, Hh = 40;
const nx = Math.round(W / res) + 1, ny = Math.round(Hh / res) + 1;
const H = new Float32Array(nx * ny);
for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
  const x = i * res, y = (ny - 1 - j) * res;
  const d = Math.hypot(x - 30, y - 20);
  H[j * nx + i] = 4 * Math.max(0, 1 - (d / 15) ** 2) + (Math.abs(x - 48) < 2 && Math.abs(y - 12) < 6 ? 2.5 : 0)
    + 0.15 * Math.sin(x * 2) * Math.sin(y * 1.7) * (x > 40 ? 1 : 0);
}
const base = 2;
const top = H.map((h) => h + base);
const alpha = new Float32Array(nx * ny);
for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) alpha[j * nx + i] = H[j * nx + i] > 0.3 ? 1 : 0;

const cases = [
  ['rectangle', makeMask(nx, ny, res, 'rect', null, null), false],
  ['circle + hanging hole', makeMask(nx, ny, res, 'circle', null, { d: 4, margin: 3 }), false],
  ['oval, mirrored', makeMask(nx, ny, res, 'oval', null, null), true],
  ['image outline (islands)', makeMask(nx, ny, res, 'alpha', alpha, null), false],
];
for (const tol of [0.01, 0.03]) {
  for (const [name, mask, mirror] of cases) {
    const t0 = Date.now();
    const mesh = buildSolid({ top, zBottom: 0, nx, ny, res, mask, tol, mirror });
    const ms = Date.now() - t0;
    const a = analyse(mesh);
    const ref = refVolume(top, 0, nx, ny, res, mask);
    const full = 2 * (nx - 1) * (ny - 1);
    check(a.bad === 0 && a.degenerate === 0, `${name} tol ${tol}: watertight (${a.bad} bad edges, ${a.degenerate} degenerate)`);
    check(a.vol > 0 && Math.abs(a.vol - ref) / ref < 0.01, `${name} tol ${tol}: outward and volume ${a.vol.toFixed(0)} ≈ ${ref.toFixed(0)} mm³`);
    console.log(`      ${mesh.stats.topTriangles} top triangles (${(100 * mesh.stats.topTriangles / full).toFixed(0)}% of full grid), ${ms} ms`);
  }
}

// accuracy: a fine mesh must stay within tol of every grid sample (check by re-rasterising)
{
  const mask = makeMask(nx, ny, res, 'rect', null, null);
  const tol = 0.02;
  const mesh = buildSolid({ top, nx, ny, res, mask, tol });
  const P = mesh.positions, I = mesh.indices;
  let worst = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    if (P[a + 2] === 0 && P[b + 2] === 0 && P[c + 2] === 0) continue; // bottom
    if (P[a] === P[b] && P[b] === P[c]) continue;
    const xs = [P[a], P[b], P[c]], ys = [P[a + 1], P[b + 1], P[c + 1]], zs = [P[a + 2], P[b + 2], P[c + 2]];
    const det = (ys[1] - ys[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (ys[0] - ys[2]);
    if (Math.abs(det) < 1e-12) continue; // wall
    const i0 = Math.round(Math.min(...xs) / res), i1 = Math.round(Math.max(...xs) / res);
    const j0 = Math.round((Hh - Math.max(...ys)) / res), j1 = Math.round((Hh - Math.min(...ys)) / res);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = i * res, y = Hh - j * res;
      const l1 = ((ys[1] - ys[2]) * (x - xs[2]) + (xs[2] - xs[1]) * (y - ys[2])) / det;
      const l2 = ((ys[2] - ys[0]) * (x - xs[2]) + (xs[0] - xs[2]) * (y - ys[2])) / det;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
      const z = l1 * zs[0] + l2 * zs[1] + l3 * zs[2];
      worst = Math.max(worst, Math.abs(z - top[j * nx + i]));
    }
  }
  check(worst <= tol * 2 + 1e-4, `surface within tolerance: worst ${worst.toFixed(4)} mm (tol ${tol})`);
}

// two-color split: lower + upper bodies fill the same volume as the single solid
{
  const mask = makeMask(nx, ny, res, 'rect', null, null);
  const s = 1.2;
  const lower = buildSolid({ top: H.map((h) => base + Math.min(h, s)), zBottom: 0, nx, ny, res, mask, tol: 0.01 });
  const upMask = mask.map((m, k) => (m && H[k] > s + 0.02 ? 1 : 0));
  const upper = buildSolid({ top, zBottom: base + s, nx, ny, res, mask: upMask, tol: 0.01 });
  const single = buildSolid({ top, zBottom: 0, nx, ny, res, mask, tol: 0.01 });
  const [la, ua, sa] = [analyse(lower), analyse(upper), analyse(single)];
  check(la.bad === 0 && ua.bad === 0, `two-color bodies watertight (${la.bad}, ${ua.bad})`);
  const diff = Math.abs(la.vol + ua.vol - sa.vol) / sa.vol;
  check(diff < 0.01, `two-color volumes add up: ${la.vol.toFixed(0)} + ${ua.vol.toFixed(0)} vs ${sa.vol.toFixed(0)} mm³ (${(diff * 100).toFixed(2)}%)`);
}


// two-color side walls: one color wrapped round the outline
{
  const bbox = (m) => {
    const P = m.positions, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < P.length; v += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[v + k]); hi[k] = Math.max(hi[k], P[v + k]); }
    return { lo, hi };
  };
  for (const shape of ['rect', 'circle']) {
    const mask = makeMask(nx, ny, res, shape, null, shape === 'circle' ? { d: 4, margin: 3 } : null);
    const single = analyse(buildSolid({ top, zBottom: 0, nx, ny, res, mask, tol: 0.01 }));
    for (const sides of ['split', 'top', 'base']) {
      const tc = twoColorBodies(H, mask, nx, ny, res, 6.5, { base, split: 1.2, sides, sideWidth: 0.8, tol: 0.01 });
      const [A, B] = tc.bodies.map((b) => b.mesh);
      const [a, b] = [analyse(A), analyse(B)];
      check(a.bad === 0 && b.bad === 0 && a.vol > 0 && b.vol > 0, `${shape} sides=${sides}: both bodies watertight and outward (${a.bad}, ${b.bad})`);
      const sum = a.vol + b.vol;
      check(sum >= single.vol * 0.999 && sum <= single.vol * 1.03, `${shape} sides=${sides}: bodies fill the solid (${sum.toFixed(0)} vs ${single.vol.toFixed(0)} mm³, overlap ${(100 * (sum / single.vol - 1)).toFixed(2)}%)`);
      const ba = bbox(A), bb = bbox(B);
      if (sides === 'top') {
        check(bb.lo[2] === 0 && ba.lo[0] > bb.lo[0] + 0.5, `${shape} top-color skin reaches the bed and wraps the base (base inset ${(ba.lo[0] - bb.lo[0]).toFixed(2)} mm)`);
        check(tc.colorChangeZ === null, `${shape} side skin: no single-extruder change height offered`);
      }
      if (sides === 'base') {
        // no top-colour vertex may sit inside the base-colour skin
        const P = B.positions, W = (nx - 1) * res, Hh = (ny - 1) * res;
        let minEdge = Infinity;
        for (let v = 0; v < P.length; v += 3) {
          const x = P[v], y = P[v + 1];
          const e = shape === 'rect' ? Math.min(x, y, W - x, Hh - y)
            : Math.min(W, Hh) / 2 - Math.hypot(x - W / 2, y - Hh / 2);
          minEdge = Math.min(minEdge, e);
        }
        check(minEdge >= 0.8 - 2.5 * res, `${shape} base-color skin keeps the top color ${minEdge.toFixed(2)} mm from the outline`);
      }
      if (sides === 'split') check(Math.abs(tc.colorChangeZ - (base + 1.2)) < 1e-6, `${shape} split: change height ${tc.colorChangeZ} mm`);
    }
  }
}


// 1-4 colours by height (Bambu AMS etc.)
{
  const zr = (m) => { const P = m.positions; let lo = Infinity, hi = -Infinity; for (let v = 2; v < P.length; v += 3) { lo = Math.min(lo, P[v]); hi = Math.max(hi, P[v]); } return [lo, hi]; };
  const mask = makeMask(nx, ny, res, 'circle', null, { d: 4, margin: 3 });
  const single = analyse(buildSolid({ top, zBottom: 0, nx, ny, res, mask, tol: 0.01 }));
  const depth = 6.5;
  for (const N of [1, 2, 3, 4]) {
    const splits = Array.from({ length: N - 1 }, (_, k) => ((k + 1) * 4.5) / N);
    for (const sides of ['bands', ...Array.from({ length: N }, (_, c) => c)]) {
      if (N === 1 && sides !== 'bands') continue;
      const r = colorBodies(H, mask, nx, ny, res, depth, { base, splits, sides, sideWidth: 0.8, tol: 0.01 });
      const stats = r.bodies.map((b) => analyse(b.mesh));
      const vol = stats.reduce((v, a) => v + a.vol, 0);
      const tag = `${N} colour${N > 1 ? 's' : ''}, sides=${sides}`;
      check(r.bodies.length === N && stats.every((a) => a.bad === 0 && a.degenerate === 0 && a.vol > 0),
        `${tag}: ${r.bodies.length} watertight bodies`);
      check(vol >= single.vol * 0.998 && vol <= single.vol * 1.03,
        `${tag}: bodies fill the solid (${(100 * (vol / single.vol - 1)).toFixed(2)}%)`);
      if (sides === 'bands') {
        // each layer is a single colour: the bodies' height ranges only touch
        let ok = true;
        r.bodies.forEach((b, c) => {
          const [lo, hi] = zr(b.mesh);
          if (c > 0 && Math.abs(lo - (base + splits[c - 1])) > 1e-4) ok = false;
          if (c < N - 1 && hi > base + splits[c] + 1e-4) ok = false;
        });
        check(ok, `${tag}: colour bands stack without overlap (one colour per layer)`);
        check(r.changeZs.length === N - 1 && r.changeZs.every((z, k) => Math.abs(z - (base + splits[k])) < 1e-6),
          `${tag}: filament change heights ${r.changeZs.map((z) => z.toFixed(2)).join(', ') || 'none'}`);
      } else {
        const [lo] = zr(r.bodies[sides].mesh);
        check(lo === 0 && r.changeZs.length === 0, `${tag}: the side colour reaches the bed`);
      }
    }
  }
}


// pinch points: a noisy surface split into bands makes many shapes that touch at one corner
{
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const n2x = 301, n2y = 241;
  const Hn = new Float32Array(n2x * n2y);
  for (let k = 0; k < Hn.length; k++) Hn[k] = rnd() * 6;
  const mask = makeMask(n2x, n2y, 0.15, 'oval', null, null);
  for (const sides of ['bands', 2]) {
    const r = colorBodies(Hn, mask, n2x, n2y, 0.15, 6, { base: 1, splits: [1.5, 3, 4.5], sides, sideWidth: 0.8, tol: 0.01 });
    const bad = r.bodies.map((b) => analyse(b.mesh).bad);
    check(bad.every((v) => v === 0), `noisy 4-colour split (sides=${sides}): every body manifold (${bad.join(', ')} bad edges)`);
  }
}

// STL size
{
  const mesh = buildSolid({ top, nx, ny, res, mask: makeMask(nx, ny, res, 'rect', null, null), tol: 0.01 });
  const stl = meshSTL(mesh);
  check(stl.length === 84 + 50 * mesh.indices.length / 3, `STL size consistent (${(stl.length / 1e6).toFixed(1)} MB)`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
