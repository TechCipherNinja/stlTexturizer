// node tests/toolpath.test.mjs
// Checks the toolpath engine on synthetic reliefs:
//  - no move (feed or rapid) cuts below the design surface (+ allowance for roughing)
//  - no rapid move touches material that is still there
//  - finishing gets close to the design surface
//  - G-code has a valid Artisan header and parses back to the same moves
import { planOperation, buildKernel, MOVE_RAPID, writeGcode, moveStats, originOffset } from '../web/js/toolpath.js';
import { buildRelief, gridSize } from '../web/js/relief.js';

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

const TOOLS = {
  flat3: { type: 'flat', diameter: 3.175 },
  ball3: { type: 'ball', diameter: 3.175 },
  ball2: { type: 'ball', diameter: 2 },
  v30: { type: 'vbit', diameter: 3.175, tipDiameter: 0.2, angle: 30 },
  tball: { type: 'taperedball', diameter: 3.175, tipDiameter: 0.5, angle: 10 },
};

function makeRelief(W, Hh, res, depth) {
  const { nx, ny } = gridSize(W, Hh, res);
  const H = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = i * res, y = (ny - 1 - j) * res;
    // dome + ridge + a sharp-walled square boss + noise-ish ripples
    const d = Math.hypot(x - W * 0.35, y - Hh * 0.5);
    let h = Math.max(0, 1 - (d / (Hh * 0.4)) ** 2) * depth;
    h = Math.max(h, (Math.abs(x - W * 0.7) < 1 ? depth * 0.8 : 0));
    if (Math.abs(x - W * 0.8) < 4 && Math.abs(y - Hh * 0.3) < 4) h = Math.max(h, depth * 0.6);
    h += Math.sin(x * 1.3) * Math.cos(y * 0.9) * 0.2;
    H[j * nx + i] = Math.min(depth, Math.max(0, h));
  }
  return { H, nx, ny };
}

// Sequential material simulation on the design grid with collision checks.
function verify(label, H, nx, ny, res, depth, ops, { roughOnly = false, allowance = 0 } = {}) {
  const W = (nx - 1) * res, Hh = (ny - 1) * res;
  const design = new Float32Array(H.length);
  for (let k = 0; k < H.length; k++) design[k] = H[k] - depth;
  const mat = new Float32Array(H.length).fill(0); // stock top
  let gouge = 0, rapidHit = 0, worstGouge = 0;
  for (const { moves, tool } of ops) {
    const kn = buildKernel(tool, res);
    const visit = (x, y, z, rapid) => {
      const ci = Math.round(x / res), cj = Math.round((Hh - y) / res);
      for (let k = 0; k < kn.n; k++) {
        const i = ci + kn.dx[k], j = cj + kn.dy[k];
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        const idx = j * nx + i, v = z + kn.f[k];
        if (v < mat[idx] - 1e-3) {
          if (rapid) rapidHit++;
          else mat[idx] = v;
        }
        const limit = design[idx] + (roughOnly ? allowance : 0);
        if (v < limit - 0.01) { gouge++; worstGouge = Math.max(worstGouge, limit - v); }
      }
    };
    let px = NaN, py = NaN, pz = NaN;
    for (let q = 0; q < moves.length; q += 4) {
      const t = moves[q], x = moves[q + 1], y = moves[q + 2], z = moves[q + 3];
      if (Number.isNaN(x)) { pz = z; continue; }
      if (!Number.isNaN(px)) {
        const n = Math.max(1, Math.max(1, Math.round(Math.hypot(x - px, y - py) / res)));
        for (let s = 1; s <= n; s++) {
          const u = s / n;
          visit(px + (x - px) * u, py + (y - py) * u, pz + (z - pz) * u, t === MOVE_RAPID);
        }
      }
      px = x; py = y; pz = z;
    }
  }
  // residual: how far the result sits above the design (inside the area the bit can reach)
  let sum = 0, cnt = 0, max = 0;
  const m = Math.ceil(2 / res);
  for (let j = m; j < ny - m; j++) for (let i = m; i < nx - m; i++) {
    const e = mat[j * nx + i] - design[j * nx + i];
    sum += e; cnt++; if (e > max) max = e;
  }
  check(gouge === 0, `${label}: no gouges (worst ${worstGouge.toFixed(3)} mm)`);
  check(rapidHit === 0, `${label}: rapids clear of material (${rapidHit} hits)`);
  return { meanLeft: sum / cnt, maxLeft: max };
}

const res = 0.2, W = 40, Hh = 30, depth = 5;
const { H, nx, ny } = makeRelief(W, Hh, res, depth);
const job = { safeZ: 5, clearance: 1, edges: 'inside' };

// 1. roughing only
let t0 = Date.now();
const rough = planOperation(H, nx, ny, res, depth,
  { kind: 'rough', tool: TOOLS.flat3, stepover: 1.2, stepdown: 1, allowance: 0.3, direction: 'x' }, job);
console.log(`rough: ${rough.moves.length / 4} moves, ${Date.now() - t0} ms, ${rough.layers} layers`);
const r1 = verify('rough flat 3.175', H, nx, ny, res, depth, [{ moves: rough.moves, tool: TOOLS.flat3 }], { roughOnly: true, allowance: 0.3 });
console.log(`   left after rough: mean ${r1.meanLeft.toFixed(2)} mm, max ${r1.maxLeft.toFixed(2)} mm`);

// 2. rough + finish with each finishing bit
for (const [name, tool] of Object.entries({ ball3: TOOLS.ball3, ball2: TOOLS.ball2, v30: TOOLS.v30, tball: TOOLS.tball })) {
  t0 = Date.now();
  const fin = planOperation(H, nx, ny, res, depth,
    { kind: 'finish', tool, stepover: 0.2, direction: 'x', roughAllowance: 0.3 + 1 }, job);
  const ms = Date.now() - t0;
  const r = verify(`rough + finish ${name}`, H, nx, ny, res, depth,
    [{ moves: rough.moves, tool: TOOLS.flat3 }, { moves: fin.moves, tool }]);
  console.log(`   finish ${name}: ${fin.moves.length / 4} moves, ${ms} ms, left mean ${r.meanLeft.toFixed(3)} max ${r.maxLeft.toFixed(2)} mm`);
  if (name === 'tball' || name === 'v30') check(r.meanLeft < 0.15, `${name} finish mean leftover < 0.15 mm`);
}

// 3. finish only, layered (no roughing), cross hatch, edges past
const finL = planOperation(H, nx, ny, res, depth,
  { kind: 'finish', layered: true, tool: TOOLS.ball2, stepover: 0.3, stepdown: 1.5, direction: 'xy' },
  { ...job, edges: 'past' });
verify('finish-only layered xy, past edges', H, nx, ny, res, depth, [{ moves: finL.moves, tool: TOOLS.ball2 }]);

// 4. G-code round trip
const stats = moveStats(rough.moves, 600, 200, 1500);
const off = originOffset('center', W, Hh);
const g = writeGcode(rough.moves, { offset: off, safeZ: 5, endZ: 10, jog: 1500, feed: 600, plunge: 200, rpm: 18000, dwell: 3, box: stats.box, seconds: stats.seconds, originName: 'center', thumbnail: 'data:image/png;base64,AAAA', title: 'test' });
const lines = g.split('\n');
check(lines[0] === ';Header Start' && g.includes(';header_type: cnc') && g.includes(';tool_head: levelTwoCNCToolheadForSM2') && g.includes(';machine: A400'), 'G-code has Artisan CNC header');
const total = Number(/;file_total_lines: (\d+)/.exec(g)[1]);
check(Math.abs(total - (lines.length - 1)) <= 1, `file_total_lines matches (${total} vs ${lines.length - 1})`);
check(g.includes('M3 P100') && g.trimEnd().split('\n').includes('M5'), 'spindle on (P100) and off');
// parse back and compare final positions
let x = 0, y = 0, z = 0, minZ = Infinity;
for (const l of lines) {
  if (!/^G[01]/.test(l)) continue;
  for (const [, a, v] of l.matchAll(/([XYZ])(-?[\d.]+)/g)) { if (a === 'X') x = +v; if (a === 'Y') y = +v; if (a === 'Z') z = +v; }
  minZ = Math.min(minZ, z);
}
check(Math.abs(minZ - stats.box.minZ) < 0.002, `parsed min Z ${minZ} = planned ${stats.box.minZ.toFixed(3)}`);
const relief = buildRelief({ gray: Float32Array.from({ length: 100 }, (_, i) => i / 99) }, 10, 10, 0.5, { depthMm: 4, smoothMm: 0 });
check(Math.abs(Math.max(...relief) - 4) < 1e-4 && Math.min(...relief) === 0, 'relief spans 0..depth');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
