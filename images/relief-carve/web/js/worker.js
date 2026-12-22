// Background worker: relief building, toolpaths, simulation, G-code and file exports.
import { buildRelief, resample } from './relief.js';
import { planOperation, moveStats, originOffset, simulate, writeGcode, toolReach } from './toolpath.js';
import { reliefSTL, grayPNG } from './export.js';
import { buildSolid, makeMask, meshSTL, mesh3MF, edgeDistance, colorBodies } from './printmesh.js';
import { buildRelief as buildHeights } from './relief.js';
import { parseSTL, poseBounds, modelGrid, heightMap, exactRelief } from './model.js';
import { zipSync, strToU8 } from '../vendor/fflate.mjs';

let relief = null; // { H, nx, ny, res, depth }
let lastOps = null;
let lastSrc = null;   // { gray, alpha, depth } on the relief grid
let lastOpt = null;   // options the relief was built with
let model = null;     // Float32Array of STL triangle corners
let rawCache = { key: null, raw: null };
let printBodies = null;
let printSingle = null;   // one-body model for height-based colour changes

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'model') return doModel(m);
    if (m.type === 'pose') return doPose(m);
    if (m.type === 'relief') return doRelief(m);
    if (m.type === 'toolpaths') return doToolpaths(m);
    if (m.type === 'stl') return doSTL(m);
    if (m.type === 'png') return doPNG(m);
    if (m.type === 'zip') return doZip(m);
    if (m.type === 'print') return doPrint(m);
    if (m.type === 'printfile') return doPrintFile(m);
  } catch (err) {
    post({ type: 'error', id: m.id, message: err?.message || String(err) });
  }
};

// Load an STL. The page gets its own copy of the triangles for the 3D view.
function doModel(m) {
  const tris = parseSTL(m.buffer);
  model = tris;
  rawCache = { key: null, raw: null };
  const copy = tris.slice();
  post({ type: 'model', id: m.id, tris: copy, count: tris.length / 9, bounds: poseBounds(tris, m.pose) }, [copy.buffer]);
}

function doPose(m) {
  if (!model) throw new Error('Load an STL first.');
  post({ type: 'pose', id: m.id, bounds: poseBounds(model, m.pose) });
}

function doModelRelief(m) {
  if (!model) throw new Error('Load an STL first.');
  const { res, opt } = m, { pose, scale, margin, exact, limit } = m.model;
  const bounds = poseBounds(model, pose);
  const { nx, ny } = modelGrid(bounds.size, scale, margin, res);
  if (nx * ny > 40e6) throw new Error('that size and resolution is too large; pick a coarser resolution');
  const key = [pose, scale, margin, res].join('|');
  if (rawCache.key !== key) rawCache = { key, raw: heightMap(model, pose, bounds, scale, nx, ny, res) };
  const e = exactRelief(rawCache.raw, exact ? limit : 0, exact);
  const gray = new Float32Array(e.H.length);
  for (let k = 0; k < gray.length; k++) gray[k] = e.H[k] / e.depth;
  const src = { gray, alpha: e.coverage };
  opt.info = {};
  let H = e.H, depth = e.depth, type = 'exact';
  if (!exact) {
    Object.assign(opt, { source: 'model', useAlpha: false, srcKey: `model|${m.model.id}|${key}` });
    H = buildRelief(src, nx, ny, res, opt);
    depth = opt.depthMm;
    type = opt.reliefType || 'raised';
  }
  finishRelief(m, src, exact ? {} : opt, { H, nx, ny, res, depth, type }, opt.info);
}

function doRelief(m) {
  relief = null; lastOps = null; printBodies = null; // never carve an old relief if this one fails
  if (m.model) { doModelRelief(m); return; }
  const { nx, ny, res, opt } = m;
  const src = { gray: m.gray, alpha: m.alpha };
  if (m.depth) src.depth = resample(m.depth, m.dw, m.dh, nx, ny);
  opt.info = {};
  const H = buildRelief(src, nx, ny, res, opt);
  finishRelief(m, src, opt, { H, nx, ny, res, depth: opt.depthMm, type: opt.reliefType || 'raised' }, opt.info);
}

function finishRelief(m, src, opt, r, info) {
  relief = r;
  lastSrc = src;
  lastOpt = opt;
  lastOps = null;
  printBodies = null;
  const copy = r.H.slice();
  post({ type: 'relief', id: m.id, H: copy, nx: r.nx, ny: r.ny, res: r.res, depth: r.depth, info }, [copy.buffer]);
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
    const job = { ...m.job, skipSurface: relief.type !== 'raised' };
    const plan = planOperation(H, nx, ny, res, depth, op, job, (p) =>
      post({ type: 'progress', id: m.id, value: (k + p) / (total + 0.3), label: op.label }));
    const stats = moveStats(plan.moves, op.feed, op.plunge, m.job.jog);
    const notes = [
      `${op.label}: ${op.toolName}`,
      `Bit: ${op.toolDesc}`,
      `Z0 = top of stock. Origin: ${m.job.origin}. Relief ${W.toFixed(2)} x ${Hh.toFixed(2)} mm, ${+depth.toFixed(3)} mm deep.`,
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

// ---------------------------------------------------------------- 3D printing

function doPrint(m) {
  if (!relief) throw new Error('Build the relief first.');
  const { nx, ny, res, depth } = relief;
  let H = relief.H;
  const p = m.params;
  const progress = (v, label) => post({ type: 'progress', id: m.id, value: v, label });
  const hole = p.hole ? { d: p.hole.d, margin: p.hole.margin } : null;
  const mask = makeMask(nx, ny, res, p.shape, lastSrc?.alpha, hole);
  if (p.mode !== 'litho' && p.shape !== 'rect' && lastOpt.borderFadeMm > 0) {
    // the border fade follows the printed outline, not the image rectangle
    const borderMask = makeMask(nx, ny, res, p.shape, lastSrc.alpha, null);
    H = buildRelief({ ...lastSrc, borderMask }, nx, ny, res, lastOpt);
  }
  const bodies = [];
  let preview, colorIndex = null, litho = null, changeZs = [], oneColorSides = false, skipped = [];
  printSingle = null;

  if (p.mode === 'litho') {
    const L = p.litho;
    const span = Math.max(0.1, L.max - L.min);
    const h = buildHeights({ gray: lastSrc.gray }, nx, ny, res, {
      source: 'gray', invert: true, background: 0, useAlpha: false, smoothMm: L.smooth,
      photoDetail: 0, sharpen: 0, gamma: L.gamma, depthMm: span, frameMm: 0,
    });
    const top = new Float32Array(nx * ny);
    for (let k = 0; k < top.length; k++) top[k] = L.min + h[k];
    if (L.frameW > 0) {
      const dist = edgeDistance(mask, nx, ny, res);
      for (let k = 0; k < top.length; k++) if (mask[k] && dist[k] <= L.frameW) top[k] = Math.max(top[k], L.frameT);
    }
    progress(0.2, 'Meshing the lithophane');
    bodies.push({ name: 'Lithophane', mesh: buildSolid({ top, zBottom: 0, nx, ny, res, mask, tol: p.tol, mirror: L.mirror }) });
    preview = top;
    // backlit look: light falls off roughly exponentially with thickness
    const step = Math.max(1, Math.ceil(Math.max(nx, ny) / 480));
    const w = Math.ceil(nx / step), hgt = Math.ceil(ny / step);
    const img = new Uint8ClampedArray(w * hgt * 4);
    const kAtt = 1.6;
    for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) {
      const sx = L.mirror ? nx - 1 - Math.min(nx - 1, x * step) : Math.min(nx - 1, x * step);
      const k = Math.min(ny - 1, y * step) * nx + sx;
      const o = (y * w + x) * 4;
      if (!mask[k]) { img[o + 3] = 0; continue; }
      const t = Math.exp(-kAtt * (top[k] - L.min));
      img[o] = 255 * t; img[o + 1] = 236 * t; img[o + 2] = 200 * t; img[o + 3] = 255;
    }
    litho = { img, w, h: hgt };
  } else {
    const colors = Math.max(1, Math.min(4, p.colors || 1));
    if (colors > 1) {
      progress(0.1, `Meshing ${colors} colors`);
      const r = colorBodies(H, mask, nx, ny, res, depth, p);
      bodies.push(...r.bodies);
      preview = r.preview;
      colorIndex = r.colorIndex;
      changeZs = r.changeZs;
      oneColorSides = r.oneColorSides;
      skipped = r.skipped;
      if (!oneColorSides) {
        // the same shape as one body, for slicers' "change filament at height" instead
        progress(0.85, 'Meshing the single-body version');
        const top = new Float32Array(nx * ny);
        for (let k = 0; k < top.length; k++) top[k] = p.base + H[k];
        printSingle = { name: 'Relief (one body)', mesh: buildSolid({ top, zBottom: 0, nx, ny, res, mask, tol: p.tol }) };
      }
    } else {
      const top = new Float32Array(nx * ny);
      for (let k = 0; k < top.length; k++) top[k] = p.base + H[k];
      progress(0.2, 'Meshing the relief');
      bodies.push({ name: 'Relief', mesh: buildSolid({ top, zBottom: 0, nx, ny, res, mask, tol: p.tol }) });
      preview = top;
    }
  }
  printBodies = bodies;
  const out = preview.slice();
  // cut-away areas are left out of the preview mesh
  for (let k = 0; k < out.length; k++) if (!mask[k]) out[k] = NaN;
  const transfer = [out.buffer];
  if (litho) transfer.push(litho.img.buffer);
  if (colorIndex) transfer.push(colorIndex.buffer);
  post({
    type: 'print', id: m.id, preview: out, colorIndex, litho, changeZs, oneColorSides, skipped,
    bodies: bodies.map((b) => ({ name: b.name, color: b.color ?? 0, ...b.mesh.stats, stlBytes: 84 + 50 * b.mesh.stats.triangles })),
    single: printSingle ? { name: printSingle.name, stlBytes: 84 + 50 * printSingle.mesh.stats.triangles } : null,
    size: [(nx - 1) * res, (ny - 1) * res, out.reduce((a, v) => (v > a ? v : a), 0)],
  }, transfer);
}

function doPrintFile(m) {
  if (!printBodies) throw new Error('Build the print model first.');
  let bytes;
  if (m.kind === '3mf') bytes = mesh3MF(printBodies, m.title || 'Relief Carve', strToU8, zipSync);
  else if (m.kind === 'single') {
    if (!printSingle) throw new Error('No single-body version for this model.');
    bytes = meshSTL(printSingle.mesh, printSingle.name);
  } else bytes = meshSTL(printBodies[m.body].mesh, printBodies[m.body].name);
  post({ type: 'file', id: m.id, bytes }, [bytes.buffer]);
}
