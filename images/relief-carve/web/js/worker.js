// Background worker: relief building, toolpaths, simulation, G-code and file exports.
import { buildRelief, resample } from './relief.js';
import { planOperation, moveStats, originOffset, simulate, writeGcode, toolReach } from './toolpath.js';
import { reliefSTL, grayPNG } from './export.js';
import { zipSync, strToU8 } from '../vendor/fflate.mjs';

let relief = null; // { H, nx, ny, res, depth }
let lastOps = null;

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'relief') return doRelief(m);
    if (m.type === 'toolpaths') return doToolpaths(m);
    if (m.type === 'stl') return doSTL(m);
    if (m.type === 'png') return doPNG(m);
    if (m.type === 'zip') return doZip(m);
  } catch (err) {
    post({ type: 'error', id: m.id, message: err?.message || String(err) });
  }
};

function doRelief(m) {
  const { nx, ny, res, opt } = m;
  const src = { gray: m.gray, alpha: m.alpha };
  if (m.depth) src.depth = resample(m.depth, m.dw, m.dh, nx, ny);
  const H = buildRelief(src, nx, ny, res, opt);
  relief = { H, nx, ny, res, depth: opt.depthMm };
  lastOps = null;
  const copy = H.slice();
  post({ type: 'relief', id: m.id, H: copy, nx, ny, res }, [copy.buffer]);
}

function doToolpaths(m) {
  if (!relief) throw new Error('Build the relief first.');
  const { H, nx, ny, res, depth } = relief;
  const W = (nx - 1) * res, Hh = (ny - 1) * res;
  const offset = originOffset(m.job.origin, W, Hh);
  const results = [];
  const total = m.ops.length;
  m.ops.forEach((op, k) => {
    const t0 = performance.now();
    const plan = planOperation(H, nx, ny, res, depth, op, m.job, (p) =>
      post({ type: 'progress', id: m.id, value: (k + p) / (total + 0.3), label: op.label }));
    const stats = moveStats(plan.moves, op.feed, op.plunge, m.job.jog);
    const notes = [
      `${op.label}: ${op.toolName}`,
      `Bit: ${op.toolDesc}`,
      `Z0 = top of stock. Origin: ${m.job.origin}. Relief ${W.toFixed(1)} x ${Hh.toFixed(1)} mm, ${depth} mm deep.`,
      `Stepover ${plan.stepoverActual.toFixed(3)} mm, feed ${op.feed}, plunge ${op.plunge} mm/min, ${op.rpm} rpm.`,
    ];
    const gcode = writeGcode(plan.moves, {
      offset, safeZ: m.job.safeZ, endZ: m.job.endZ, jog: m.job.jog, feed: op.feed, plunge: op.plunge,
      rpm: op.rpm, spindleMode: m.job.spindleMode, dwell: m.job.dwell, box: stats.box,
      seconds: stats.seconds, originName: m.job.origin, thumbnail: m.thumbnail,
      title: m.title, version: m.version, notes,
    });
    const warnings = [];
    const reach = toolReach(op.tool);
    if (depth + (m.job.topOffset || 0) > reach + 1e-6) {
      warnings.push(`This bit only cuts ${reach.toFixed(1)} mm deep with its ${op.tool.type === 'vbit' || op.tool.type === 'taperedball' ? 'taper' : 'flutes'}; the relief is ${(depth + (m.job.topOffset || 0)).toFixed(1)} mm deep, so the shank could rub on the steepest walls.`);
    }
    results.push({
      label: op.label, file: op.file, gcode, moves: plan.moves, tool: op.tool,
      seconds: stats.seconds, cutLength: stats.cutLength, bytes: gcode.length,
      stepoverActual: plan.stepoverActual, layers: plan.layers, ms: performance.now() - t0, warnings,
    });
  });
  post({ type: 'progress', id: m.id, value: total / (total + 0.3), label: 'Simulating the cut' });
  const cell = Math.max(res, Math.sqrt((W * Hh) / 400000));
  const sim = simulate(results.map((r) => ({ moves: r.moves, tool: r.tool })), W, Hh, cell);
  lastOps = results;
  const out = results.map(({ moves, tool, ...rest }) => ({ ...rest, moves: moves.slice() }));
  post({ type: 'toolpaths', id: m.id, ops: out, sim: sim.sim, simNx: sim.nx, simNy: sim.ny, offset },
    [sim.sim.buffer, ...out.map((o) => o.moves.buffer)]);
}

function doSTL(m) {
  if (!relief) throw new Error('Build the relief first.');
  const { H, nx, ny, res } = relief;
  const bytes = reliefSTL(H, nx, ny, res, m.base, m.step);
  post({ type: 'file', id: m.id, bytes }, [bytes.buffer]);
}

function doPNG(m) {
  if (!relief) throw new Error('Build the relief first.');
  const { H, nx, ny, res, depth } = relief;
  const v = new Float32Array(H.length);
  for (let k = 0; k < H.length; k++) v[k] = H[k] / depth;
  const bytes = grayPNG(v, nx, ny, 16, 1 / res);
  post({ type: 'file', id: m.id, bytes }, [bytes.buffer]);
}

function doZip(m) {
  if (!lastOps) throw new Error('Generate toolpaths first.');
  const files = {};
  for (const op of lastOps) files[op.file] = strToU8(op.gcode);
  if (m.readme) files['README.txt'] = strToU8(m.readme);
  const bytes = zipSync(files, { level: 6 });
  post({ type: 'file', id: m.id, bytes }, [bytes.buffer]);
}
