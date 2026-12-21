// node tests/relief.test.mjs
// Poisson solver accuracy and speed; bas-relief compression keeps fine detail while
// squeezing large depth jumps.
import { poissonSolve, compressRelief, blur, buildRelief } from '../web/js/relief.js';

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

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
