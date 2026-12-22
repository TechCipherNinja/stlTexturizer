// node tests/relief.test.mjs
// Poisson solver accuracy and speed; bas-relief compression keeps fine detail while
// squeezing large depth jumps.
import { poissonSolve, compressRelief, blur, buildRelief, distanceTo } from '../web/js/relief.js';
import { planOperation, buildKernel, MOVE_RAPID } from '../web/js/toolpath.js';

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

function laplacian(u, nx, ny) {
  const f = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, c = u[k];
    let s = 0;
    if (i > 0) s += u[k - 1] - c;
    if (i < nx - 1) s += u[k + 1] - c;
    if (j > 0) s += u[k - nx] - c;
    if (j < ny - 1) s += u[k + nx] - c;
    f[k] = s;
  }
  return f;
}
const meanOf = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// 1. solver recovers a known surface from its Laplacian (up to a constant)
{
  const nx = 301, ny = 227;
  const u = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    u[j * nx + i] = Math.sin(i / 23) * Math.cos(j / 17) + 0.3 * Math.exp(-((i - 150) ** 2 + (j - 110) ** 2) / 800) + 0.05 * Math.sin(i / 2.3 + j / 3.1);
  }
  const f = laplacian(u, nx, ny);
  for (const cycles of [3, 6, 10]) {
    const x = new Float32Array(nx * ny);
    poissonSolve(f, nx, ny, x, cycles);
    const off = meanOf(u) - meanOf(x);
    let err = 0;
    for (let k = 0; k < u.length; k++) err = Math.max(err, Math.abs(x[k] + off - u[k]));
    console.log(`      ${cycles} V-cycles from zero: max error ${err.toExponential(2)} (surface range ~2.6)`);
    if (cycles === 10) check(err < 1e-3, `Poisson solver converges (max error ${err.toExponential(2)})`);
  }
}

// 2. compression: a raised disc (big cliff) with fine ripples on it
{
  const nx = 600, ny = 450;
  const v = new Float32Array(nx * ny);
  const disc = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const d = Math.hypot(i - 300, j - 225);
    const inside = d < 150;
    disc[j * nx + i] = d < 120 ? 1 : 0;
    v[j * nx + i] = (inside ? 0.7 + 0.25 * (1 - (d / 150) ** 2) : 0) + (inside ? 0.015 * Math.sin(i / 2.5) * Math.sin(j / 3) : 0);
  }
  const ripple = (a) => {
    const hp = blur(a, nx, ny, 3).map((lo, k) => a[k] - lo);
    let s = 0, n = 0;
    for (let k = 0; k < a.length; k++) if (disc[k]) { s += hp[k] * hp[k]; n++; }
    return Math.sqrt(s / n);
  };
  const range = (a) => { let lo = Infinity, hi = -Infinity; for (const x of a) { lo = Math.min(lo, x); hi = Math.max(hi, x); } return hi - lo; };
  const r0 = ripple(v) / range(v);
  const t0 = Date.now();
  const c = compressRelief(v, nx, ny, 0.7, 0.7);
  const ms = Date.now() - t0;
  const r1 = ripple(c) / range(c);
  console.log(`      ripple / total height: ${r0.toFixed(4)} -> ${r1.toFixed(4)} (${(r1 / r0).toFixed(1)}x), ${ms} ms for ${nx}x${ny}`);
  check(r1 > 3 * r0, 'compression makes fine detail a much bigger share of the relief');
  // still a raised disc: centre above background
  check(c[225 * nx + 300] > c[10 * nx + 10] + 0.3, 'large shapes keep their order (disc stays raised)');
  // no compression -> unchanged
  check(compressRelief(v, nx, ny, 0, 0) === v, 'off = unchanged');
}

// 3. speed at a typical relief size, and caching in buildRelief
{
  const nx = 1501, ny = 1126;
  const g = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) g[j * nx + i] = 0.5 + 0.4 * Math.sin(i / 90) * Math.cos(j / 70) + 0.03 * Math.sin(i / 2);
  let t = Date.now();
  buildRelief({ gray: g }, nx, ny, 0.1, { compress: 0.5, cliffs: 0.3, srcKey: 'a' });
  const first = Date.now() - t;
  t = Date.now();
  buildRelief({ gray: g }, nx, ny, 0.1, { compress: 0.5, cliffs: 0.3, srcKey: 'a', gamma: 1.3, depthMm: 8 });
  const second = Date.now() - t;
  console.log(`      1501x1126: first build ${first} ms, changing a later slider ${second} ms`);
  check(first < 15000, 'compression at 1.7 MP finishes in reasonable time');
  check(second < first / 3, 'later sliders reuse the compressed result');
}

// 4. edges and relief types: a bright disc (radius 15 mm) and a bar on a black background
{
  const res = 0.2, nx = 301, ny = 251, depth = 5; // 60 x 50 mm
  const gray = new Float32Array(nx * ny);
  const inDisc = (i, j) => Math.hypot(i - 120, j - 125) * res;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (inDisc(i, j) <= 15 || (i > 230 && i < 270 && j > 40 && j < 210)) gray[j * nx + i] = 1;
  }
  gray[20 * nx + 20] = 1; // a noise speck
  const make = (o, extra) => buildRelief({ gray, ...extra }, nx, ny, res, { depthMm: depth, smoothMm: 0, ...o });
  const at = (h, r) => h[125 * nx + 120 + Math.round(r / res)]; // r mm from the disc centre
  const steepest = (h) => {
    let m = 0;
    for (let j = 0; j < ny; j++) for (let i = 1; i < nx; i++) m = Math.max(m, Math.abs(h[j * nx + i] - h[j * nx + i - 1]));
    return m / res;
  };

  // distance transform against brute force
  {
    const w = 47, hh = 39, m = new Uint8Array(w * hh);
    let seed = 7; for (let k = 0; k < m.length; k++) { seed = (seed * 16807) % 2147483647; m[k] = seed % 40 === 0 ? 1 : 0; }
    const d = distanceTo(m, 1, w, hh);
    let worst = 0;
    for (let j = 0; j < hh; j++) for (let i = 0; i < w; i++) {
      let b = Infinity;
      for (let q = 0; q < m.length; q++) if (m[q]) b = Math.min(b, Math.hypot(i - (q % w), j - Math.floor(q / w)));
      worst = Math.max(worst, Math.abs(b - d[j * w + i]));
    }
    check(worst < 1e-4, `distance transform is exact (worst ${worst.toExponential(1)})`);
  }

  const plain = make({});
  check(steepest(plain) > 20, 'without roll-off the outline is a wall');
  for (const shape of ['soft', 'round', 'bevel']) {
    const h = make({ edgeMm: 4, edgeShape: shape });
    check(at(h, 0) > depth - 0.01 && at(h, 10) > depth - 0.05 && at(h, 16) === 0, `${shape}: centre stays full height, background stays flat`);
    let mono = true;
    for (let r = 10; r < 15; r += res) if (at(h, r + res) > at(h, r) + 1e-4) mono = false;
    check(mono && steepest(h) < steepest(plain) / 2, `${shape}: falls steadily to the background (steepest ${steepest(h).toFixed(1)} vs ${steepest(plain).toFixed(0)} mm/mm)`);
    check(h[20 * nx + 20] === 0, `${shape}: noise speck is cleaned up`);
  }
  // same roll-off all the way round (no octagon ridges)
  {
    const h = make({ edgeMm: 4 });
    let lo = Infinity, hi = -Infinity;
    for (let a = 0; a < 360; a += 3) {
      const x = 120 + 13 / res * Math.cos(a * Math.PI / 180), y = 125 + 13 / res * Math.sin(a * Math.PI / 180);
      const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
      const z = (h[j * nx + i] * (1 - u) + h[j * nx + i + 1] * u) * (1 - v) + (h[(j + 1) * nx + i] * (1 - u) + h[(j + 1) * nx + i + 1] * u) * v;
      lo = Math.min(lo, z); hi = Math.max(hi, z);
    }
    check(hi - lo < 0.45, `roll-off is even around the circle (spread ${(hi - lo).toFixed(2)} mm of ${depth})`);
  }

  // a slightly tilted, anti-aliased straight edge: its stair-steps must not show in the slope
  {
    const g = new Float32Array(nx * ny), slope = 0.07;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) g[j * nx + i] = Math.min(1, Math.max(0, (i - 100 - j * slope) / Math.hypot(1, slope) + 0.5));
    for (const type of ['raised', 'sunken']) {
      const h = buildRelief({ gray: g }, nx, ny, res, { depthMm: depth, smoothMm: 0.2, edgeMm: 4, edgeShape: 'bevel', reliefType: type });
      let worst = 0;
      for (const side of type === 'raised' ? [1] : [1, -1]) {
        const zs = [];
        for (let j = 30; j < ny - 30; j++) { // height exactly 2 mm from the edge, along it
          const x = 100 + j * slope + side * 10 * Math.hypot(1, slope), i = Math.floor(x), u = x - i;
          zs.push(h[j * nx + i] * (1 - u) + h[j * nx + i + 1] * u);
        }
        worst = Math.max(worst, Math.max(...zs) - Math.min(...zs));
      }
      check(worst < 0.04, `${type}: no streaks along a tilted edge (ripple ${worst.toFixed(3)} mm)`);
    }
  }

  const sunk = make({ reliefType: 'sunken', edgeMm: 3 });
  check(sunk[10 * nx + 285] === depth && at(sunk, 0) > depth - 0.01 && at(sunk, 15) < 0.8, 'sunken: background at the surface, subject natural, outline deepest');
  check(sunk[20 * nx + 20] === depth, 'sunken: noise speck does not become a pit');
  check(steepest(sunk) < 6, `sunken: both sides of the outline slope (${steepest(sunk).toFixed(1)} mm/mm)`);
  const inta = make({ reliefType: 'intaglio', edgeMm: 3 }), raised = make({ edgeMm: 3 });
  let mirror = 0; for (let k = 0; k < inta.length; k++) mirror = Math.max(mirror, Math.abs(inta[k] + raised[k] - depth));
  check(mirror < 1e-4, 'intaglio is the exact mold of the raised relief');

  const fade = buildRelief({ gray: new Float32Array(nx * ny).map((_, k) => 0.5 + (k % 2) / 2) }, nx, ny, res, { depthMm: depth, borderFadeMm: 5 });
  check(fade[125 * nx] === 0 && fade[0] === 0 && fade[125 * nx + 150] > 1, 'border fade reaches the background level at the edge only');
  const bm = new Uint8Array(nx * ny); for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) bm[j * nx + i] = Math.hypot(i - 150, j - 125) * res <= 25 ? 1 : 0;
  const cf = buildRelief({ gray: new Float32Array(nx * ny).map((_, k) => 0.5 + (k % 2) / 2), borderMask: bm }, nx, ny, res, { depthMm: depth, borderFadeMm: 5 });
  check(cf[125 * nx + 150 + 124] < 0.1 && cf[125 * nx + 150] > 1, 'border fade follows a circular print outline');
  const info = {}; buildRelief({ gray: new Float32Array(nx * ny).map((_, k) => 0.5 + ((k * 7919) % 100) / 200) }, nx, ny, res, { depthMm: depth, edgeMm: 2, background: 0, invert: false, info });
  console.log(`      floor share reported for a busy image: ${info.floorShare}`);

  // toolpaths on the sunken relief: safe, and no time wasted on the uncut surface
  const flat = { type: 'flat', diameter: 3.175 }, ball = { type: 'ball', diameter: 2 };
  const job = { safeZ: 5, clearance: 1, edges: 'inside', skipSurface: true };
  const rough = planOperation(sunk, nx, ny, res, depth, { kind: 'rough', tool: flat, stepover: 1.2, stepdown: 1, allowance: 0.3, direction: 'x' }, job);
  const fin = { kind: 'finish', tool: ball, stepover: 0.2, direction: 'x', roughAllowance: 1.3 };
  const f1 = planOperation(sunk, nx, ny, res, depth, fin, job), f0 = planOperation(sunk, nx, ny, res, depth, fin, { ...job, skipSurface: false });
  const cutLen = (m) => { let s = 0; for (let q = 4; q < m.length; q += 4) if (m[q] !== MOVE_RAPID && !Number.isNaN(m[q - 3])) s += Math.hypot(m[q + 1] - m[q - 3], m[q + 2] - m[q - 2]); return s; };
  const mat = new Float32Array(nx * ny); let gouge = 0, hits = 0;
  for (const [mv, tool] of [[rough.moves, flat], [f1.moves, ball]]) {
    const kn = buildKernel(tool, res); let px = NaN, py = NaN, pz = NaN;
    for (let q = 0; q < mv.length; q += 4) {
      const x = mv[q + 1], y = mv[q + 2], z = mv[q + 3];
      if (Number.isNaN(x)) { pz = z; continue; }
      if (!Number.isNaN(px)) {
        const n = Math.max(1, Math.round(Math.hypot(x - px, y - py) / res));
        for (let s = 1; s <= n; s++) {
          const u = s / n, ci = Math.round((px + (x - px) * u) / res), cj = ny - 1 - Math.round((py + (y - py) * u) / res), cz = pz + (z - pz) * u;
          for (let k = 0; k < kn.n; k++) {
            const i = ci + kn.dx[k], j = cj + kn.dy[k];
            if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
            const c = j * nx + i, b = cz + kn.f[k];
            if (b < mat[c] - 1e-3) { if (mv[q] === MOVE_RAPID) { hits++; if (process.env.DBG) console.log('rapid', [px, py, pz, x, y, z].map((t) => +t.toFixed(3)), 'u', u, 'into', (mat[c] - b).toFixed(4), tool.type); } else mat[c] = b; }
            if (b < sunk[c] - depth - 0.02) { gouge++; if (process.env.DBG) console.log('gouge', mv[q], [px, py, pz, x, y, z].map((t) => +t.toFixed(3)), 'u', u, 'by', (sunk[c] - depth - b).toFixed(3)); }
          }
        }
      }
      px = x; py = y; pz = z;
    }
  }
  let left = 0; for (let k = 0; k < mat.length; k++) left += mat[k] - (sunk[k] - depth);
  check(gouge === 0 && hits === 0, `sunken toolpaths: no gouges, rapids clear (${gouge}, ${hits})`);
  check(left / mat.length < 0.1, `sunken toolpaths: finished to ${(left / mat.length).toFixed(3)} mm on average`);
  check(cutLen(f1.moves) < 0.8 * cutLen(f0.moves), `finishing skips the uncut surface (${(cutLen(f1.moves) / 1000).toFixed(1)} m vs ${(cutLen(f0.moves) / 1000).toFixed(1)} m)`);

  const big = new Float32Array(2001 * 1501); for (let k = 0; k < big.length; k++) big[k] = Math.hypot((k % 2001) - 1000, Math.floor(k / 2001) - 750) < 600 ? 1 : 0;
  const t0 = Date.now(); buildRelief({ gray: big }, 2001, 1501, 0.1, { edgeMm: 3, reliefType: 'sunken' });
  console.log(`      3 MP sunken relief with roll-off: ${Date.now() - t0} ms`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
