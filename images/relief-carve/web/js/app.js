import { Viewer } from './viewer.js';
import { installHelp } from './help.js';
import { gridSize, luminance, alphaMask } from './relief.js';
import { stlTriangles } from './export.js';
import { POSES, TURN90, multiply, modelGrid } from './model.js';
import {
  MATERIALS, TYPE_LABELS, allTools, toolById, customTools, loadCustomTools, saveCustomTools,
  feedsFor, describeTool, detailRadius, validateTool,
} from './tools.js';

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 1) => Number(v).toFixed(d);
const fmtTime = (s) => {
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
};
const fmtBytes = (b) => (b > 1e6 ? `${fmt(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

// ------------------------------------------------------------------ state
const state = {
  version: 'dev',
  depthAvailable: false,
  image: null,       // ImageBitmap
  model: null,       // { tris, count, pose, bounds, scale, id } when an STL is loaded
  mmode: 'exact',    // 'exact' | 'relief': how an STL is carved
  imageBlob: null,   // what we send to the depth model
  imageName: 'relief',
  source: 'gray',
  depth: null,       // { data, w, h, model, quality, image, seconds }
  imageId: 0,        // bumps when a new image loads (for the compression cache)
  depthId: 0,
  models: {},
  relief: null,      // { H, nx, ny, res, depth }
  toolpaths: null,   // { ops, sim, simNx, simNy }
  view: 'relief',
  pmode: 'relief',   // 3D print mode: relief (1-4 colours) | litho
  print: null,       // last built print model (stats + preview)
};

// ------------------------------------------------------------------ worker
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let nextId = 1;
const pending = new Map();
worker.onmessage = (e) => {
  const m = e.data;
  const p = pending.get(m.id);
  if (!p) return;
  if (m.type === 'progress') { p.onProgress?.(m.value, m.label); return; }
  pending.delete(m.id);
  if (m.type === 'error') p.reject(new Error(m.message));
  else p.resolve(m);
};
worker.onerror = (e) => setStatus(`Worker error: ${e.message}`, true);
function call(type, payload = {}, transfer = [], onProgress) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ type, id, ...payload }, transfer);
  });
}

// ------------------------------------------------------------------ UI helpers
function setStatus(text, err = false) {
  const el = $('status');
  el.textContent = text || '';
  el.classList.toggle('err', !!err);
}
function showProgress(value, label) {
  const el = $('progress');
  if (value == null) { el.hidden = true; return; }
  el.hidden = false;
  el.querySelector('span').style.width = `${Math.round(value * 100)}%`;
  el.querySelector('em').textContent = label || '';
}
function download(bytes, name, type) {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
const safeName = (s) => (s || 'relief').replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} _.-]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'relief';
const num = (id) => parseFloat($(id).value);

// ------------------------------------------------------------------ settings persistence
const PERSIST = [
  'widthMm', 'res', 'aiModel', 'aiQuality', 'depthMm', 'compress', 'cliffs', 'reliefType', 'edgeMm', 'edgeShape', 'borderFadeMm', 'invert', 'background', 'gamma', 'smoothMm', 'sharpen',
  'photoDetail', 'frameMm', 'useAlpha', 'stlBase', 'material', 'origin', 'topOffset', 'safeZ',
  'edges', 'roughOn', 'roughTool', 'roughStepPct', 'roughStepdown', 'roughAllow', 'roughFeed',
  'roughPlunge', 'roughRpm', 'finishOn', 'finishTool', 'finishStep', 'finishDir', 'finishStepdown',
  'finishFeed', 'finishPlunge', 'finishRpm', 'jog', 'endZ', 'spindleMode', 'dwell', 'theme', 'lockAspect',
  'pShape', 'pTol', 'pHole', 'pHoleD', 'pHoleM', 'pBase', 'lMin', 'lMax', 'lFrameW', 'lFrameT', 'lGamma',
  'lSmooth', 'lMirror', 'pColors', 'pSplit1', 'pSplit2', 'pSplit3', 'pCol1', 'pCol2', 'pCol3', 'pCol4',
  'pSides', 'pSideW', 'helpOn', 'modelUnits',
];
let saveTimer = 0;
function collectSettings() {
  const s = {};
  for (const id of PERSIST) {
    const el = $(id);
    if (!el) continue;
    s[id] = el.type === 'checkbox' ? el.checked : el.value;
  }
  s.pMode = state.pmode;
  s.mMode = state.mmode;
  if (state.model) { delete s.widthMm; s.edges = state.edgesBefore; s.finishDir = state.dirBefore; } // the part's own size, not a preference
  return s;
}
function applySettings(s) {
  if (s.pMode) state.pmode = s.pMode;
  if (s.mMode === 'relief') state.mmode = 'relief';
  if (state.pmode === 'twocolor') { // settings from 1.2 and earlier
    state.pmode = 'relief';
    if (!s.pColors) s = { ...s, pColors: '2', pSplit1: s.pSplit, pCol1: s.pColA, pCol2: s.pColB,
      pBase: s.pBase2 ?? s.pBase, pSides: s.pSides === 'top' ? '1' : s.pSides === 'base' ? '0' : 'bands' };
  }
  for (const id of PERSIST) {
    if (!(id in s)) continue;
    const el = $(id);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!s[id];
    else if (el.tagName === 'SELECT') {
      if ([...el.options].some((o) => o.value === String(s[id]))) el.value = s[id];
    } else el.value = s[id];
  }
}
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const s = collectSettings();
    try { localStorage.setItem('reliefCarve', JSON.stringify(s)); } catch { /* storage off */ }
    fetch('api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) }).catch(() => {});
  }, 600);
}
async function loadSettings() {
  let s = null;
  try { const r = await fetch('api/settings'); if (r.ok) s = await r.json(); } catch { /* no server */ }
  if (!s || !Object.keys(s).length) {
    try { s = JSON.parse(localStorage.getItem('reliefCarve') || 'null'); } catch { s = null; }
  }
  if (s) applySettings(s);
}

// ------------------------------------------------------------------ viewer
const viewer = new Viewer($('viewer'));
function applyTheme() {
  const t = $('theme').value;
  document.documentElement.dataset.theme = t;
  viewer.setBackground(t === 'dark');
}

function refreshView(frame = false) {
  $('pickBar').hidden = state.view !== 'model';
  if (state.view === 'model' && state.model) {
    const m = state.model;
    viewer.clearToolpaths();
    viewer.showModel(m.tris, m.pose, m.bounds, m.scale);
    return;
  }
  const r = state.relief;
  if (!r) return;
  const W = (r.nx - 1) * r.res, Hh = (r.ny - 1) * r.res;
  const zTop = r.depth + num('topOffset');
  if (state.view === 'print' && state.print) {
    const pr = state.print;
    const split = pr.colorIndex ? { index: pr.colorIndex, colors: ['pCol1', 'pCol2', 'pCol3', 'pCol4'].map((id) => $(id).value) } : null;
    viewer.showSurface(pr.preview, r.nx, r.ny, r.res, 0, frame, split);
    viewer.clearToolpaths();
    return;
  }
  if (state.view === 'sim' && state.toolpaths) {
    const t = state.toolpaths;
    viewer.showSurface(t.sim, t.simNx, t.simNy, W / (t.simNx - 1), zTop, frame);
  } else {
    viewer.showSurface(r.H, r.nx, r.ny, r.res, 0, frame);
  }
  if ($('showPaths').checked && state.toolpaths) {
    viewer.showToolpaths(state.toolpaths.ops.map((o) => shiftZ(o.moves, zTop)));
  } else viewer.clearToolpaths();
  void Hh;
}
function shiftZ(moves, dz) {
  const m = moves.slice();
  for (let q = 3; q < m.length; q += 4) m[q] += dz;
  return m;
}

// ------------------------------------------------------------------ image loading
function loadFile(file) {
  if (!file) return;
  if (/\.stl$/i.test(file.name || '') || /stl/i.test(file.type)) loadModel(file);
  else loadImage(file);
}

async function loadImage(file) {
  if (!file || !file.type.startsWith('image/')) { setStatus('That file is not an image or an STL.', true); return; }
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    setStatus('Could not read that image.', true);
    return;
  }
  clearModel();
  state.image = bmp;
  state.imageId++;
  state.imageName = file.name || 'pasted';
  state.depth = null;
  state.imageBlob = await shrinkForModel(bmp, file);
  $('thumb').src = URL.createObjectURL(file);
  $('thumb').hidden = false;
  $('dropText').textContent = 'Drop or click to replace';
  $('imgInfo').textContent = `${state.imageName} · ${bmp.width} × ${bmp.height} px`;
  $('viewEmpty').hidden = true;
  if ($('lockAspect').checked) syncSize('widthMm');
  updateAiStatus();
  if (state.source === 'depth') await runDepth();
  else scheduleRelief(true);
}

// ------------------------------------------------------------------ 3D model (STL)
const exactMode = () => !!state.model && state.mmode === 'exact';

async function loadModel(file) {
  setStatus('Reading the STL…');
  let r;
  const pose = POSES.top.slice();
  try {
    const buffer = await file.arrayBuffer();
    r = await call('model', { buffer, pose }, [buffer]);
  } catch (err) { setStatus(`STL failed: ${err.message}`, true); return; }
  if (!state.model) {
    state.edgesBefore = $('edges').value;
    $('edges').value = 'past'; // parts are cut to their edge, not left with a rim
    state.dirBefore = $('finishDir').value;
    $('finishDir').value = 'xy'; // one direction leaves lumps on walls that run along it
    describeOps();
  }
  dropRelief();
  state.image = null; state.imageBlob = null; state.depth = null;
  state.imageId++;
  state.imageName = file.name || 'model.stl';
  state.model = { tris: r.tris, count: r.count, bounds: r.bounds, pose, scale: Number($('modelUnits').value), id: state.imageId };
  $('modelSide').value = 'top';
  $('cutLimit').value = 0;
  $('modelMargin').value = 0;
  $('thumb').hidden = true;
  $('dropText').textContent = 'Drop or click to replace';
  $('imgInfo').textContent = `${state.imageName} · ${r.count.toLocaleString()} triangles`;
  $('viewEmpty').hidden = true;
  updateModelUi();
  setView('relief');
  scheduleRelief(true);
}

function clearModel() {
  if (!state.model) return;
  state.model = null;
  $('edges').value = state.edgesBefore || 'inside';
  $('finishDir').value = state.dirBefore || 'x';
  describeOps();
  if (state.view === 'model') setView('relief');
  updateModelUi();
}

// Show the controls that make sense for a picture, an exact part or a model relief.
function updateModelUi() {
  const m = state.model, exact = exactMode();
  $('modelBox').hidden = !m;
  $('sourceBox').hidden = !!m;
  $('shapeBox').hidden = exact;
  $('cutLimitRow').hidden = !exact;
  document.querySelector('[data-view="model"]').hidden = !m;
  $('lockAspect').disabled = !!m;
  $('photoDetailRow').hidden = !!m || state.source !== 'depth';
  $('useAlpha').closest('label').hidden = !!m;
  document.querySelectorAll('[data-mmode]').forEach((b) => {
    const on = b.dataset.mmode === state.mmode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  });
  $('mmodeHint').textContent = exact
    ? 'Carves the part as drawn: real size, real heights, no smoothing. Undercuts can’t be reached from above and are left solid. Finish flat-faced parts with a flat end mill, curved ones with a ball.'
    : 'Flattens the model to the relief depth in step 4, with compression and soft edges.';
  if (m) syncModelSize(); else { $('actualSize').hidden = true; $('gridInfo').classList.remove('warn'); syncSize('widthMm'); }
}

function syncModelSize(changed) {
  const m = state.model, [sx, sy, sz] = m.bounds.size, unit = Number($('modelUnits').value);
  if (changed === 'widthMm' && num('widthMm') > 0) m.scale = num('widthMm') / sx;
  if (changed === 'heightMm' && num('heightMm') > 0) m.scale = num('heightMm') / sy;
  $('widthMm').value = +(sx * m.scale).toFixed(2);
  $('heightMm').value = +(sy * m.scale).toFixed(2);
  const pct = (m.scale / unit) * 100;
  $('actualSize').hidden = Math.abs(pct - 100) < 0.05;
  const full = [sx, sy, sz].map((v) => fmt(v * m.scale, 2)).join(' × ');
  $('modelInfo').textContent = `Model ${full} mm at ${fmt(pct, pct < 10 ? 1 : 0)}%.`;
  updateGridInfo();
}

const modelMargin = () => Math.max(0, num('modelMargin') || 0);

async function setPose(pose, side) {
  const m = state.model;
  if (!m) return;
  const { bounds } = await call('pose', { pose });
  if (m !== state.model) return;
  m.pose = pose; m.bounds = bounds;
  $('modelSide').value = side;
  syncModelSize();
  if (state.view === 'model') refreshView();
  scheduleRelief(true);
}

// Views within 3° of square snap to square, so a flat face stays flat.
function snapRotation(R) {
  const rows = [0, 3, 6].map((o) => [0, 1, 2].findIndex((a) => Math.abs(R[o + a]) > Math.cos((3 * Math.PI) / 180)));
  if (rows.includes(-1)) return R;
  const S = new Array(9).fill(0);
  rows.forEach((a, r) => { S[r * 3 + a] = Math.sign(R[r * 3 + a]); });
  return S;
}

function useView() {
  const pose = snapRotation(multiply(viewer.viewRotation(), state.model.pose));
  const side = Object.keys(POSES).find((k) => POSES[k].every((v, i) => v === pose[i])) || 'custom';
  setView('relief');
  setPose(pose, side);
}

// The model never needs more than 2048 px; big phone photos are shrunk before upload.
async function shrinkForModel(bmp, file) {
  const max = 2048;
  if (Math.max(bmp.width, bmp.height) <= max && file.size < 12e6) return file;
  const s = max / Math.max(bmp.width, bmp.height);
  const c = new OffscreenCanvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.convertToBlob({ type: 'image/png' });
}

function syncSize(changed) {
  if (state.model) { syncModelSize(changed); return; }
  const img = state.image;
  if (!img || !$('lockAspect').checked) { updateGridInfo(); return; }
  const aspect = img.height / img.width;
  if (changed === 'widthMm') $('heightMm').value = fmt(num('widthMm') * aspect, 1);
  else $('widthMm').value = fmt(num('heightMm') / aspect, 1);
  updateGridInfo();
}

function currentGrid() {
  const res = num('res');
  if (state.model) {
    const g = modelGrid(state.model.bounds.size, state.model.scale, modelMargin(), res);
    return { res, W: (g.nx - 1) * res, H: (g.ny - 1) * res, ...g };
  }
  const W = Math.min(400, Math.max(5, num('widthMm') || 150));
  const H = Math.min(400, Math.max(5, num('heightMm') || 100));
  return { res, W, H, ...gridSize(W, H, res) };
}

function updateGridInfo() {
  const g = currentGrid();
  const mp = (g.nx * g.ny) / 1e6;
  $('gridInfo').textContent = `${g.nx} × ${g.ny} samples (${fmt(mp, 1)} M). The Artisan's work area is about 400 × 400 mm.`;
  const tooBig = g.W > 400.5 || g.H > 400.5;
  if (tooBig) $('gridInfo').textContent = `${fmt(g.W, 0)} × ${fmt(g.H, 0)} mm is larger than the Artisan's 400 × 400 mm work area. Check the STL units or make it smaller.`;
  $('gridInfo').classList.toggle('warn', mp > 16 || tooBig);
  // STL spacing options: multiples of the grid
  const sel = $('stlStep');
  const prev = sel.value;
  sel.innerHTML = '';
  for (const k of [1, 2, 3, 4, 6, 8]) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = `${fmt(g.res * k, 2)} mm${k === 1 ? ' (full)' : ''}`;
    sel.appendChild(o);
  }
  sel.value = [...sel.options].some((o) => o.value === prev) ? prev : String(Math.max(1, Math.round(0.2 / g.res)) > 8 ? 8 : Math.max(1, Math.round(0.2 / g.res)));
  updateStlInfo();
}

function updateStlInfo() {
  const r = state.relief;
  const g = r || currentGrid();
  const tris = stlTriangles(g.nx, g.ny, Number($('stlStep').value) || 1);
  $('stlInfo').textContent = `${(tris / 1e6).toFixed(2)} M triangles, about ${fmtBytes(84 + tris * 50)}.` +
    (tris > 4e6 ? ' Large for Fusion; a coarser spacing will import faster.' : '');
  $('stlInfo').classList.toggle('warn', tris > 4e6);
}

// ------------------------------------------------------------------ height source + AI depth
function setSource(src) {
  state.source = src;
  document.querySelectorAll('[data-source]').forEach((b) => {
    const on = b.dataset.source === src;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  });
  $('aiBox').hidden = src !== 'depth';
  $('photoDetailRow').hidden = src !== 'depth';
  $('sourceHint').textContent = src === 'depth'
    ? 'An AI model estimates the 3D shape from the photo (near = high). Best for photos of people, pets and objects.'
    : 'Bright = high, dark = low. Best for logos, line art and images made for carving.';
  if (src === 'depth' && state.image && !depthMatches()) runDepth();
  else scheduleRelief();
}
const depthMatches = () => state.depth && state.depth.image === state.image && state.depth.model === $('aiModel').value && state.depth.quality === $('aiQuality').value;

function updateAiStatus(text) {
  const btn = $('runAi');
  btn.disabled = !state.image || !state.depthAvailable || state.depthBusy;
  if (!state.depthAvailable) { $('aiStatus').textContent = 'No AI depth model is installed on this server.'; return; }
  if (text) { $('aiStatus').textContent = text; return; }
  if (depthMatches()) {
    $('aiStatus').textContent = `Depth ready: ${state.depth.w} × ${state.depth.h}, ${state.depth.seconds} s on your Umbrel.`;
    return;
  }
  const q = $('aiQuality').value, m = $('aiModel').value;
  const hint = {
    standard: 'one pass (fastest)',
    high: 'one larger pass, averaged with its mirror image',
    max: 'whole image plus overlapping close-up tiles for the finest detail (slowest: about 5–15× Standard)',
  }[q];
  $('aiStatus').textContent = state.image ? `Runs on your Umbrel: ${hint}.${m === 'da3' ? ' Depth Anything 3 is the most detailed and also the slowest.' : ''}` : 'Load an image first.';
}

async function runDepth() {
  if (!state.image || !state.depthAvailable || state.depthBusy) { updateAiStatus(); return; }
  const model = $('aiModel').value, quality = $('aiQuality').value;
  const image = state.image;
  state.depthBusy = true;
  updateAiStatus('Sending the image to your Umbrel…');
  showProgress(0.01, 'AI depth: uploading');
  const t0 = performance.now();
  try {
    const r = await fetch(`api/depth?model=${model}&quality=${quality}`, { method: 'POST', body: state.imageBlob });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    const { job } = await r.json();
    let st;
    for (;;) {
      await new Promise((res) => setTimeout(res, 700));
      const s = await fetch(`api/depth/${job}`);
      if (!s.ok) throw new Error((await s.json().catch(() => ({}))).error || `HTTP ${s.status}`);
      st = await s.json();
      const secs = Math.round((performance.now() - t0) / 1000);
      const label = st.state === 'queued' ? 'waiting for the depth model' : st.label;
      showProgress(Math.max(0.02, st.progress || 0), `AI depth: ${label} · ${secs} s`);
      updateAiStatus(`Working: ${label} (${secs} s)…`);
      if (st.state === 'done' || st.state === 'error') break;
    }
    if (st.state === 'error') throw new Error(st.error || 'failed');
    const res = await fetch(`api/depth/${job}/result`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    const w = Number(res.headers.get('X-Width')), h = Number(res.headers.get('X-Height'));
    const data = new Float32Array(await res.arrayBuffer());
    if (data.length !== w * h) throw new Error('Unexpected depth size');
    if (image !== state.image) return; // a new image arrived meanwhile
    state.depth = { data, w, h, model, quality, image, seconds: fmt((performance.now() - t0) / 1000, 0) };
    state.depthId++;
    state.depthBusy = false;
    updateAiStatus();
    scheduleRelief(true);
  } catch (err) {
    state.depthBusy = false;
    updateAiStatus(`AI depth failed: ${err.message}`);
    setStatus('AI depth failed', true);
  } finally {
    state.depthBusy = false;
    showProgress(null);
    $('runAi').disabled = !state.image || !state.depthAvailable;
  }
}

// ------------------------------------------------------------------ relief build
let reliefTimer = 0, reliefBusy = false, reliefAgain = false;
function scheduleRelief(frame = false) {
  clearTimeout(reliefTimer);
  reliefTimer = setTimeout(() => buildRelief(frame), 120);
}

function sampleImage(nx, ny) {
  const c = new OffscreenCanvas(nx, ny);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(state.image, 0, 0, nx, ny);
  const px = ctx.getImageData(0, 0, nx, ny).data;
  return { gray: luminance(px, nx * ny), alpha: alphaMask(px, nx * ny) };
}

function reliefOptions() {
  return {
    source: state.source === 'depth' && depthMatches() ? 'depth' : 'gray',
    invert: $('invert').checked,
    background: num('background'),
    useAlpha: $('useAlpha').checked,
    smoothMm: num('smoothMm'),
    photoDetail: num('photoDetail'),
    sharpen: num('sharpen'),
    gamma: num('gamma'),
    depthMm: num('depthMm'),
    frameMm: num('frameMm'),
    compress: num('compress'),
    cliffs: num('cliffs'),
    reliefType: $('reliefType').value,
    edgeMm: num('edgeMm'),
    edgeShape: $('edgeShape').value,
    borderFadeMm: num('borderFadeMm'),
    srcKey: `${state.imageId}|${state.depthId}|${state.source}`,
  };
}

// Roll-off and sunken mode need a flat background to work against; say so when there is none.
function showEdgeNote(opt, info) {
  const wants = opt.edgeMm > 0 || opt.reliefType === 'sunken';
  const none = wants && info?.floorShare != null && info.floorShare < 0.03;
  const all = wants && info?.floorShare > 0.995;
  $('edgeNote').hidden = !(none || all);
  $('edgeNote').textContent = none
    ? 'No flat background found, so there is no outline to work on. Raise Background cutoff until the background is flat.'
    : 'Everything counts as background. Lower Background cutoff.';
}

// Forget the current relief, so nothing can be exported or carved from an old one.
function dropRelief() {
  state.relief = null;
  invalidateToolpaths();
  invalidatePrint();
  for (const id of ['generate', 'dlStl', 'dlPng', 'buildPrint']) $(id).disabled = true;
}

async function buildRelief(frame) {
  if (!state.image && !state.model) return;
  if (reliefBusy) { reliefAgain = true; return; }
  reliefBusy = true;
  const g = currentGrid();
  if (state.model && (g.W > 400.5 || g.H > 400.5)) {
    dropRelief();
    setStatus('Too large for the Artisan: check the STL units or the size.', true);
    reliefBusy = false;
    return;
  }
  if (g.nx * g.ny > 40e6) {
    setStatus('That size and resolution is too large; pick a coarser resolution.', true);
    reliefBusy = false;
    return;
  }
  setStatus('Building relief…');
  try {
    let payload, transfer = [];
    if (state.model) {
      const m = state.model;
      payload = { res: g.res, opt: reliefOptions(), model: { id: m.id, pose: m.pose, scale: m.scale, margin: modelMargin(), exact: exactMode(), limit: num('cutLimit') || 0 } };
    } else {
      const { gray, alpha } = sampleImage(g.nx, g.ny);
      payload = { nx: g.nx, ny: g.ny, res: g.res, opt: reliefOptions(), gray, alpha };
      transfer = [gray.buffer, alpha.buffer];
      if (payload.opt.source === 'depth') {
        payload.depth = state.depth.data.slice();
        payload.dw = state.depth.w; payload.dh = state.depth.h;
        transfer.push(payload.depth.buffer);
      }
    }
    const r = await call('relief', payload, transfer);
    state.relief = { H: r.H, nx: r.nx, ny: r.ny, res: r.res, depth: r.depth };
    if (!exactMode()) showEdgeNote(payload.opt, r.info);
    else $('modelInfo').textContent = `${$('modelInfo').textContent.split(' Carved')[0]} Carved ${fmt(r.depth, 2)} mm deep, so the stock must be thicker than that.`;
    invalidateToolpaths();
    invalidatePrint();
    $('buildPrint').disabled = false;
    updateSplitLabel();
    refreshView(frame);
    $('dlStl').disabled = $('dlPng').disabled = false;
    $('generate').disabled = !(($('roughOn').checked) || $('finishOn').checked);
    updateStlInfo();
    const dims = state.model
      ? state.model.bounds.size.slice(0, 2).map((v) => v * state.model.scale + 2 * modelMargin())
      : [(r.nx - 1) * r.res, (r.ny - 1) * r.res];
    setStatus(`Relief ${dims.map((v) => fmt(v)).join(' × ')} × ${fmt(r.depth, exactMode() ? 2 : 1)} mm`);
  } catch (err) {
    dropRelief();
    setStatus(err.message, true);
  } finally {
    reliefBusy = false;
    if (reliefAgain) { reliefAgain = false; buildRelief(false); }
  }
}

function invalidateToolpaths() {
  if (!state.toolpaths) return;
  state.toolpaths = null;
  $('results').innerHTML = '<p class="hint">Settings changed: generate the toolpaths again.</p>';
  const simBtn = document.querySelector('[data-view="sim"]');
  simBtn.disabled = true;
  $('showPaths').disabled = true;
  $('showPaths').checked = false;
  if (state.view === 'sim') setView('relief');
  viewer.clearToolpaths();
}

function setView(v) {
  state.view = v;
  document.querySelectorAll('[data-view]').forEach((b) => {
    const on = b.dataset.view === v;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  });
  refreshView();
}

// ------------------------------------------------------------------ bits / tools UI
function fillToolSelect(sel, filter) {
  const prev = sel.value;
  sel.innerHTML = '';
  const groups = [['Snapmaker standard', allTools().filter((t) => !t.custom && filter(t))], ['My bits', allTools().filter((t) => t.custom && filter(t))]];
  for (const [label, list] of groups) {
    if (!list.length) continue;
    const og = document.createElement('optgroup');
    og.label = label;
    for (const t of list) {
      const o = document.createElement('option');
      o.value = t.id;
      o.textContent = t.name;
      og.appendChild(o);
    }
    sel.appendChild(og);
  }
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}
function refreshToolSelects() {
  fillToolSelect($('roughTool'), (t) => t.type === 'flat' || t.type === 'ball');
  fillToolSelect($('finishTool'), () => true);
  if (!$('roughTool').value) $('roughTool').value = 'sm-flat-3.175';
  if (!$('finishTool').value) $('finishTool').value = 'sm-ball-3.175';
  renderCustomList();
}

function applyFeeds(prefix) {
  const t = toolById($(`${prefix}Tool`).value);
  if (!t) return;
  const f = feedsFor(t, $('material').value);
  $(`${prefix}Feed`).value = f.feed;
  $(`${prefix}Plunge`).value = f.plunge;
  $(`${prefix}Rpm`).value = f.rpm;
  if (prefix === 'rough') $('roughStepdown').value = f.stepdown;
  else $('finishStepdown').value = f.stepdown;
  if (prefix === 'finish') {
    // sensible finishing stepover: ~8% of a ball, the tip size for pointed bits
    const d = t.type === 'ball' || t.type === 'flat' ? t.diameter * 0.08 : Math.max(0.08, (t.tipDiameter || 0.2) * 0.6);
    $('finishStep').value = fmt(Math.max(d, 0.05), 2);
  }
  describeOps();
}

function describeOps() {
  for (const p of ['rough', 'finish']) {
    const t = toolById($(`${p}Tool`).value);
    const el = $(`${p}Desc`);
    if (!t) { el.textContent = ''; continue; }
    el.textContent = describeTool(t) + (t.estimated ? ' · feeds are a cautious starting point' : '') +
      (t.custom ? ' · your bit' : '');
  }
  $('roughCard').classList.toggle('off', !$('roughOn').checked);
  $('finishCard').classList.toggle('off', !$('finishOn').checked);
  $('finishStepdownRow').hidden = $('roughOn').checked;
  const t = toolById($('finishTool').value);
  const s = num('finishStep');
  let msg = '';
  if (t && s > 0) {
    if (t.type === 'ball') {
      const R = t.diameter / 2;
      msg = `Scallop height on flat areas ≈ ${fmt(R - Math.sqrt(Math.max(0, R * R - (s / 2) ** 2)), 3)} mm. `;
    }
    msg += `Smallest detail this bit can carve ≈ ${fmt(detailRadius(t) * 2, 2)} mm wide.`;
    const res = state.relief?.res ?? num('res');
    if (s < res - 1e-9) msg += ` Stepover is below the ${res} mm resolution, so it will be ${res} mm.`;
  }
  $('scallop').textContent = msg;
  $('generate').disabled = !state.relief || !($('roughOn').checked || $('finishOn').checked);
}

function renderCustomList() {
  const ul = $('customList');
  ul.innerHTML = '';
  const list = customTools();
  if (!list.length) {
    const li = document.createElement('li');
    li.innerHTML = '<small>No custom bits yet.</small>';
    ul.appendChild(li);
    return;
  }
  for (const t of list) {
    const li = document.createElement('li');
    const info = document.createElement('div');
    const name = document.createElement('span');
    name.textContent = t.name;
    const small = document.createElement('small');
    small.textContent = describeTool(t);
    info.append(name, small);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'small';
    btn.textContent = 'Edit';
    btn.onclick = () => openToolDialog(t);
    li.append(info, btn);
    ul.appendChild(li);
  }
}

let editingTool = null;
function openToolDialog(t) {
  editingTool = t || null;
  $('toolDialogTitle').textContent = t ? 'Edit bit' : 'Add a custom bit';
  const f = t ? feedsFor(t, 'beech') : { feed: 300, plunge: 150, stepdown: 0.5, rpm: 18000 };
  $('t_name').value = t?.name || '';
  $('t_type').value = t?.type || 'taperedball';
  $('t_diameter').value = t?.diameter ?? 3.175;
  $('t_tip').value = t?.tipDiameter ?? 0.5;
  $('t_angle').value = t?.angle ?? 10;
  $('t_flute').value = t?.fluteLength ?? 12;
  $('t_feed').value = f.feed; $('t_plunge').value = f.plunge; $('t_stepdown').value = f.stepdown; $('t_rpm').value = f.rpm;
  $('t_delete').hidden = !t;
  $('t_error').textContent = '';
  toolTypeChanged();
  $('toolDialog').showModal();
}
function toolTypeChanged() {
  const type = $('t_type').value;
  const tapered = type === 'vbit' || type === 'taperedball';
  document.querySelectorAll('#toolForm .tapered').forEach((el) => { el.hidden = !tapered; });
  $('t_diaLabel').textContent = tapered ? 'Max cutting diameter (mm)' : 'Cutting diameter (mm)';
  $('t_help').textContent = {
    flat: 'Square-ended bit. Good for roughing.',
    ball: 'Round-ended bit. The standard choice for relief finishing.',
    vbit: 'Pointed bit. Tip diameter is the flat at the point (0 for sharp). Angle is the full included angle, e.g. 30° or 60°.',
    taperedball: 'Cone with a ball tip, the best bit for fine relief detail. Tip diameter is twice the tip radius (a "0.25 mm tip radius" bit is 0.5 mm). Angle is the full included angle (a "5° per side" bit is 10°).',
  }[type];
}
async function saveToolFromDialog(e) {
  e.preventDefault();
  const type = $('t_type').value;
  const tapered = type === 'vbit' || type === 'taperedball';
  const t = {
    id: editingTool?.id || `custom-${Date.now().toString(36)}`,
    custom: true,
    name: $('t_name').value.trim(),
    type,
    diameter: num('t_diameter'),
    fluteLength: num('t_flute'),
    rpm: num('t_rpm'),
  };
  if (tapered) { t.tipDiameter = num('t_tip'); t.angle = num('t_angle'); }
  const f = [num('t_feed'), num('t_plunge'), num('t_stepdown')];
  t.feeds = { beech: f, walnut: f, soft: f };
  const errs = validateTool(t);
  if (errs.length) { $('t_error').textContent = errs.join(' '); return; }
  const list = customTools().filter((x) => x.id !== t.id).concat(t);
  try {
    await saveCustomTools(list);
    $('toolDialog').close();
    refreshToolSelects();
    describeOps();
  } catch (err) {
    $('t_error').textContent = `Could not save: ${err.message}`;
  }
}
async function deleteTool() {
  if (!editingTool) return;
  if (!confirm(`Delete "${editingTool.name}" from the bit library?`)) return;
  try {
    await saveCustomTools(customTools().filter((x) => x.id !== editingTool.id));
    $('toolDialog').close();
    refreshToolSelects();
    describeOps();
  } catch (err) {
    $('t_error').textContent = `Could not delete: ${err.message}`;
  }
}

// ------------------------------------------------------------------ toolpaths
function buildOps() {
  const ops = [];
  const base = safeName(state.imageName);
  const rough = $('roughOn').checked;
  if (rough) {
    const t = toolById($('roughTool').value);
    ops.push({
      kind: 'rough', label: 'Roughing', file: `${base}-1-roughing.cnc`, tool: t, toolName: t.name, toolDesc: describeTool(t),
      stepover: t.diameter * num('roughStepPct') / 100, stepdown: num('roughStepdown'), allowance: num('roughAllow'),
      direction: 'x', feed: num('roughFeed'), plunge: num('roughPlunge'), rpm: num('roughRpm'),
    });
  }
  if ($('finishOn').checked) {
    const t = toolById($('finishTool').value);
    ops.push({
      kind: 'finish', label: 'Finishing', file: `${base}-${rough ? 2 : 1}-finishing.cnc`, tool: t, toolName: t.name, toolDesc: describeTool(t),
      stepover: num('finishStep'), direction: $('finishDir').value, layered: !rough, stepdown: num('finishStepdown'),
      roughAllowance: rough ? num('roughAllow') + num('roughStepdown') : 0,
      feed: num('finishFeed'), plunge: num('finishPlunge'), rpm: num('finishRpm'),
    });
  }
  return ops;
}

function jobSettings() {
  return {
    origin: $('origin').value, edges: $('edges').value, topOffset: num('topOffset'), safeZ: num('safeZ'),
    endZ: num('endZ'), jog: num('jog'), spindleMode: $('spindleMode').value, dwell: num('dwell'),
    clearance: 1, tol: 0.005,
  };
}

function validateJob(ops, job) {
  const errs = [];
  for (const op of ops) {
    if (!op.tool) errs.push(`${op.label}: pick a bit.`);
    for (const k of ['feed', 'plunge', 'rpm', 'stepover']) if (!(op[k] > 0)) errs.push(`${op.label}: ${k} must be above 0.`);
    if (op.kind === 'rough' && !(op.stepdown > 0)) errs.push('Roughing: stepdown must be above 0.');
    if (op.kind === 'finish' && op.layered && !(op.stepdown > 0)) errs.push('Finishing: stepdown must be above 0.');
    if (op.rpm < 8000 || op.rpm > 18000) errs.push(`${op.label}: the 200W spindle runs 8,000–18,000 rpm.`);
  }
  if (!(job.safeZ > 0)) errs.push('Safe height must be above the stock.');
  return errs;
}

async function generate() {
  if (!state.relief) return;
  const ops = buildOps();
  const job = jobSettings();
  const errs = validateJob(ops, job);
  if (errs.length) { $('results').innerHTML = ''; const p = document.createElement('p'); p.className = 'error'; p.textContent = errs.join(' '); $('results').appendChild(p); return; }
  $('generate').disabled = true;
  setStatus('Generating toolpaths…');
  if (state.view === 'sim') setView('relief');
  const thumbnail = viewer.snapshot(240);
  try {
    const t0 = performance.now();
    const r = await call('toolpaths', { ops, job, thumbnail, title: state.imageName, version: state.version }, [], (v, label) =>
      showProgress(v, label ? `${label}…` : 'Working…'));
    state.toolpaths = r;
    renderResults(r, performance.now() - t0);
    document.querySelector('[data-view="sim"]').disabled = false;
    $('showPaths').disabled = false;
    setView('sim');
    setStatus('Toolpaths ready');
  } catch (err) {
    setStatus(`Toolpaths failed: ${err.message}`, true);
    $('results').innerHTML = '';
  } finally {
    showProgress(null);
    $('generate').disabled = false;
  }
}

function renderResults(r, ms) {
  const box = $('results');
  box.innerHTML = '';
  const total = r.ops.reduce((s, o) => s + o.seconds, 0);
  const sum = document.createElement('p');
  sum.className = 'summary';
  sum.textContent = `Estimated machine time ${fmtTime(total)} (feeds only, the Artisan's accelerations add some). Built in ${fmt(ms / 1000, 1)} s.`;
  box.appendChild(sum);
  r.ops.forEach((op, k) => {
    const div = document.createElement('div');
    div.className = 'result';
    const h = document.createElement('h3');
    h.textContent = `${k + 1}. ${op.label}`;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${fmtTime(op.seconds)} · ${fmtBytes(op.bytes)} · stepover ${fmt(op.stepoverActual, 3)} mm` +
      (op.layers > 1 ? ` · ${op.layers} layers` : '');
    div.append(h, meta);
    for (const w of op.warnings) {
      const p = document.createElement('p');
      p.className = 'warn';
      p.textContent = w;
      div.appendChild(p);
    }
    const btns = document.createElement('div');
    btns.className = 'btns';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'primary';
    b.textContent = `Download ${op.file}`;
    b.onclick = () => download(op.gcode, op.file, 'text/plain');
    btns.appendChild(b);
    div.appendChild(btns);
    box.appendChild(div);
  });
  if (r.ops.length > 1) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wide';
    b.textContent = 'Download all as ZIP';
    b.onclick = downloadZip;
    box.appendChild(b);
  }
  const p = document.createElement('p');
  p.className = 'hint';
  p.textContent = 'Run the files in order. Each starts with the spindle off at safe height: change the bit, re-zero Z on the top of the stock (keep the same XY zero), then start the next file.';
  box.appendChild(p);
}

async function downloadZip() {
  const ops = state.toolpaths?.ops || [];
  const readme = [
    `Relief Carve ${state.version} – ${state.imageName}`,
    `Relief ${fmt((state.relief.nx - 1) * state.relief.res)} x ${fmt((state.relief.ny - 1) * state.relief.res)} mm, ${state.relief.depth} mm deep.`,
    `XY zero: ${$('origin').value}. Z zero: top of the stock.`,
    '',
    ...ops.map((o, k) => `${k + 1}. ${o.file} – ${o.label}, ${fmtTime(o.seconds)}`),
    '',
    'Change the bit between files and re-zero Z each time.',
  ].join('\n');
  try {
    const r = await call('zip', { readme });
    download(r.bytes, `${safeName(state.imageName)}-artisan.zip`, 'application/zip');
  } catch (err) {
    setStatus(`ZIP failed: ${err.message}`, true);
  }
}

// ------------------------------------------------------------------ downloads (Fusion tab)
async function downloadSTL() {
  setStatus('Building STL…');
  try {
    const r = await call('stl', { base: num('stlBase') || 0, step: Number($('stlStep').value) || 1 });
    download(r.bytes, `${safeName(state.imageName)}-relief.stl`, 'model/stl');
    setStatus('STL downloaded');
  } catch (err) { setStatus(`STL failed: ${err.message}`, true); }
}
async function downloadPNG() {
  try {
    const r = await call('png');
    download(r.bytes, `${safeName(state.imageName)}-heightmap-16bit.png`, 'image/png');
  } catch (err) { setStatus(`PNG failed: ${err.message}`, true); }
}

// ------------------------------------------------------------------ 3D printing
const PRINT_HINTS = {
  relief: 'A solid relief with a flat back. With no bit in the way, a print keeps detail down to the nozzle width.',
  litho: 'A thin panel that shows the picture when light shines through it: dark areas are thick, bright areas thin.',
};
const COLOR_TIPS = [
  'Bambu Studio + AMS: open the 3MF. It should come in as one object with a part per color (if asked, load it as a single object with multiple parts); give each part its AMS filament.',
  'With "Show the color bands" every layer is a single color, so the AMS swaps only at the change heights: fast, with little purge. One-color sides put two colors on most layers and swap every layer (much slower, more waste).',
  'Or skip the parts: print the one-body STL and add filament changes in the slicer at the heights listed above (Bambu Studio: right-click the layer slider at that height).',
  'Artisan dual extruder (2 colors): import the color STLs into Luban, give each its own extruder, select both and use Align; or import the 3MF on its own.',
  'Print face-up so each color change is a flat layer.',
];
const PRINT_TIPS = {
  relief: [
    'Easiest: print face-up. Smoothest: stand it on edge with a brim, so gentle slopes don\u2019t show contour steps.',
    'Use 0.08\u20130.12 mm layers. A 0.4 mm nozzle resolves about 0.4 mm detail; a 0.2 mm nozzle goes finer.',
    'Face-up: give it 4\u20135 top layers, and keep ironing off, since it flattens fine detail.',
  ],
  litho: [
    'Print it standing upright with a brim, in white PLA, at 100% infill and 0.1 mm layers.',
    'Slow the outer walls (about 30 mm/s); thickness differences are the picture.',
    'Light it from behind with an even, diffuse source a few centimetres away.',
  ],
};

function setPrintMode(mode) {
  state.pmode = mode;
  document.querySelectorAll('[data-pmode]').forEach((b) => {
    const on = b.dataset.pmode === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  });
  $('pReliefBox').hidden = mode !== 'relief';
  $('pLithoBox').hidden = mode !== 'litho';
  $('pmodeHint').textContent = PRINT_HINTS[mode];
  updateColorUi();
  invalidatePrint();
}

function showTips() {
  const ul = $('printTips');
  ul.innerHTML = '';
  const multi = state.pmode === 'relief' && Number($('pColors').value) > 1;
  for (const t of multi ? COLOR_TIPS : PRINT_TIPS[state.pmode]) {
    const li = document.createElement('li'); li.textContent = t; ul.appendChild(li);
  }
}

// Show the controls for the chosen number of colours.
function updateColorUi() {
  const n = Number($('pColors').value) || 1;
  $('pColorBox').hidden = n < 2;
  document.querySelectorAll('#pColorBox [data-band]').forEach((el) => { el.hidden = Number(el.dataset.band) > n - 1; });
  for (const o of $('pSides').options) {
    const off = o.value !== 'bands' && Number(o.value) > n - 1;
    o.hidden = off; o.disabled = off;
  }
  if ($('pSides').selectedOptions[0]?.disabled) $('pSides').value = 'bands';
  $('pSideWRow').hidden = $('pSides').value === 'bands';
  updateSplitLabel();
  showTips();
}

// Keep change heights in order (each at least 2% of the depth above the one below).
function orderSplits(changed) {
  const ids = ['pSplit1', 'pSplit2', 'pSplit3'];
  const v = ids.map((id) => num(id));
  const k = ids.indexOf(changed);
  for (let i = k + 1; i < 3; i++) v[i] = Math.max(v[i], v[i - 1] + 0.02);
  for (let i = k - 1; i >= 0; i--) v[i] = Math.min(v[i], v[i + 1] - 0.02);
  ids.forEach((id, i) => { $(id).value = Math.min(1, Math.max(0, v[i])); });
}

// Even spacing for a new colour count.
function spreadSplits() {
  const n = Number($('pColors').value) || 1;
  for (let i = 1; i <= 3; i++) $(`pSplit${i}`).value = n > 1 && i < n ? (i / n).toFixed(3) : (0.95).toFixed(3);
}

function updateSplitLabel() {
  const depth = state.relief?.depth ?? num('depthMm');
  for (let i = 1; i <= 3; i++) $(`o_pSplit${i}`).textContent = `${fmt(num(`pSplit${i}`) * depth, 2)} mm`;
}

function invalidatePrint() {
  if (!state.print) return;
  state.print = null;
  $('printResults').innerHTML = '<p class="hint">Settings changed: build the print model again.</p>';
  $('lPreview').hidden = true;
  document.querySelector('[data-view="print"]').disabled = true;
  if (state.view === 'print') setView('relief');
}

function printParams() {
  const mode = state.pmode;
  const depth = state.relief.depth;
  return {
    mode,
    shape: $('pShape').value,
    tol: Number($('pTol').value),
    hole: $('pHole').checked ? { d: num('pHoleD'), margin: num('pHoleM') } : null,
    base: num('pBase'),
    colors: Number($('pColors').value) || 1,
    splits: [1, 2, 3].slice(0, (Number($('pColors').value) || 1) - 1).map((i) => num(`pSplit${i}`) * depth),
    sides: $('pSides').value,
    sideWidth: num('pSideW'),
    litho: {
      min: num('lMin'), max: num('lMax'), frameW: num('lFrameW'), frameT: num('lFrameT'),
      gamma: num('lGamma'), smooth: num('lSmooth'), mirror: $('lMirror').checked,
    },
  };
}

function validatePrint(p) {
  const e = [];
  if (!(p.base > 0) && p.mode !== 'litho') e.push('The base needs some thickness.');
  if (p.mode === 'litho') {
    if (!(p.litho.min > 0)) e.push('Thinnest must be above 0.');
    if (!(p.litho.max > p.litho.min)) e.push('Thickest must be more than thinnest.');
  }
  if (p.hole && !(p.hole.d > 0)) e.push('Pick a hole diameter.');
  return e;
}

async function buildPrint() {
  if (!state.relief) return;
  const params = printParams();
  const errs = validatePrint(params);
  if (errs.length) { $('printResults').innerHTML = ''; const pe = document.createElement('p'); pe.className = 'error'; pe.textContent = errs.join(' '); $('printResults').appendChild(pe); return; }
  $('buildPrint').disabled = true;
  setStatus('Building print model…');
  try {
    const t0 = performance.now();
    const r = await call('print', { params }, [], (v, label) => showProgress(v, label ? `${label}…` : 'Working…'));
    state.print = { ...r, params, ms: performance.now() - t0 };
    renderPrintResults();
    document.querySelector('[data-view="print"]').disabled = false;
    setView('print');
    setStatus('Print model ready');
  } catch (err) {
    setStatus(`Print model failed: ${err.message}`, true);
    $('printResults').innerHTML = '';
    const pe = document.createElement('p'); pe.className = 'error'; pe.textContent = err.message; $('printResults').appendChild(pe);
  } finally {
    showProgress(null);
    $('buildPrint').disabled = false;
  }
}

function renderPrintResults() {
  const pr = state.print;
  const box = $('printResults');
  box.innerHTML = '';
  const base = safeName(state.imageName);
  const nCol = pr.params.mode === 'relief' ? pr.params.colors : 1;
  const modeName = pr.params.mode === 'litho' ? 'lithophane' : nCol > 1 ? `${nCol}-color` : 'relief';
  const div = document.createElement('div');
  div.className = 'result';
  const h = document.createElement('h3');
  h.textContent = `Print model: ${fmt(pr.size[0])} × ${fmt(pr.size[1])} × ${fmt(pr.size[2], 2)} mm`;
  const meta = document.createElement('div');
  meta.className = 'meta';
  const tris = pr.bodies.reduce((n, b) => n + b.triangles, 0);
  meta.textContent = `${(tris / 1e6).toFixed(2)} M triangles · built in ${fmt(pr.ms / 1000, 1)} s`;
  div.append(h, meta);
  const note = (text) => { const p = document.createElement('p'); p.className = 'summary'; p.textContent = text; div.appendChild(p); };
  if (pr.changeZs?.length) {
    note(`Filament changes at Z = ${pr.changeZs.map((z) => `${fmt(z, 2)} mm`).join(', ')} (bottom of each new color). ` +
      'For height-based changes in the slicer, put each change at the first layer at or above that height.');
  }
  if (pr.oneColorSides) note('One-color sides: most layers have two colors, so the printer swaps filament every layer (slower, more purge).');
  if (pr.skipped?.length) note(`Color ${pr.skipped.join(' and ')} ended up empty (no part of the relief reaches that band), so ${pr.skipped.length > 1 ? 'they are' : 'it is'} left out.`);
  const btns = document.createElement('div');
  btns.className = 'btns';
  pr.bodies.forEach((b, k) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'primary';
    const file = pr.bodies.length > 1 ? `${base}-${b.name.toLowerCase().replace(/\s+/g, '-')}.stl` : `${base}-${modeName}.stl`;
    btn.textContent = `${b.name} STL (${fmtBytes(b.stlBytes)})`;
    if (pr.bodies.length > 1) {
      const sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.background = $(`pCol${b.color + 1}`).value;
      btn.prepend(sw);
    }
    btn.onclick = () => printFile({ kind: 'stl', body: k }, file, 'model/stl');
    btns.appendChild(btn);
  });
  const b3 = document.createElement('button');
  b3.type = 'button';
  b3.className = pr.bodies.length > 1 ? 'primary' : '';
  b3.textContent = pr.bodies.length > 1 ? `3MF (all ${pr.bodies.length} colors, aligned)` : '3MF';
  b3.onclick = () => printFile({ kind: '3mf', title: `${state.imageName} ${modeName}` }, `${base}-${modeName}.3mf`, 'model/3mf');
  btns.appendChild(b3);
  if (pr.single) {
    const b1 = document.createElement('button');
    b1.type = 'button';
    b1.textContent = `One-body STL for slicer color changes (${fmtBytes(pr.single.stlBytes)})`;
    b1.onclick = () => printFile({ kind: 'single' }, `${base}-one-body.stl`, 'model/stl');
    btns.appendChild(b1);
  }
  div.appendChild(btns);
  box.appendChild(div);

  const cv = $('lPreview');
  if (pr.litho) {
    cv.width = pr.litho.w; cv.height = pr.litho.h;
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pr.litho.img), pr.litho.w, pr.litho.h), 0, 0);
    cv.hidden = false;
  } else cv.hidden = true;
}

async function printFile(req, name, type) {
  setStatus('Writing file…');
  try {
    const r = await call('printfile', req);
    download(r.bytes, name, type);
    setStatus('Downloaded');
  } catch (err) { setStatus(`Export failed: ${err.message}`, true); }
}

function bindPrintRange(id, unit, digits) {
  const el = $(id), out = $(`o_${id}`);
  const show = () => { out.textContent = `${Number(el.value).toFixed(digits)}${unit}`; };
  el.addEventListener('input', () => { show(); invalidatePrint(); saveSettings(); });
  show();
}

// ------------------------------------------------------------------ wiring
function bindRange(id, unit = '', digits = 2) {
  const el = $(id), out = $(`o_${id}`);
  const show = () => { out.textContent = `${Number(el.value).toFixed(digits)}${unit}`; };
  el.addEventListener('input', () => { show(); scheduleRelief(); saveSettings(); });
  show();
  return show;
}

async function init() {
  // material list
  for (const m of MATERIALS) {
    const o = document.createElement('option');
    o.value = m.id; o.textContent = m.name;
    $('material').appendChild(o);
  }
  await loadCustomTools();
  refreshToolSelects();
  $('roughTool').value = 'sm-flat-3.175';
  $('finishTool').value = 'sm-ball-3.175';
  applyFeeds('rough');
  applyFeeds('finish');
  await loadSettings();
  refreshToolSelects();
  applyTheme();
  const helpUi = installHelp(() => $('helpOn').checked);
  $('helpOn').addEventListener('change', () => { if (!$('helpOn').checked) helpUi.hide(); saveSettings(); });

  try {
    const h = await (await fetch('api/health')).json();
    state.version = h.version; state.depthAvailable = !!h.depth;
    state.models = h.models || {};
    for (const o of $('aiModel').options) {
      const m = state.models[o.value];
      if (m && !m.available) { o.disabled = true; o.textContent += ' (not installed)'; }
    }
    if ($('aiModel').selectedOptions[0]?.disabled) {
      const ok = [...$('aiModel').options].find((o) => !o.disabled);
      if (ok) $('aiModel').value = ok.value;
    }
    $('version').textContent = `v${h.version}`;
  } catch { state.depthAvailable = false; }
  updateAiStatus();

  const shows = [
    bindRange('depthMm', ' mm', 1), bindRange('background', '', 2), bindRange('gamma', '', 2),
    bindRange('smoothMm', ' mm', 2), bindRange('sharpen', '', 2), bindRange('photoDetail', '', 2),
    bindRange('frameMm', ' mm', 1), bindRange('compress', '', 2), bindRange('cliffs', '', 2),
    bindRange('edgeMm', ' mm', 1), bindRange('borderFadeMm', ' mm', 1),
  ];
  shows.forEach((s) => s());
  $('edgeShape').addEventListener('change', () => { scheduleRelief(); saveSettings(); });
  $('reliefType').addEventListener('change', () => {
    // without a roll-off, a subject at full height would sit flush and vanish
    if ($('reliefType').value === 'sunken' && !(num('edgeMm') > 0)) {
      $('edgeMm').value = 2;
      $('edgeMm').dispatchEvent(new Event('input'));
    }
    scheduleRelief(); saveSettings();
  });
  for (const id of ['invert', 'useAlpha']) $(id).addEventListener('change', () => { scheduleRelief(); saveSettings(); });
  $('widthMm').addEventListener('change', () => { syncSize('widthMm'); scheduleRelief(true); saveSettings(); });
  $('heightMm').addEventListener('change', () => { syncSize('heightMm'); scheduleRelief(true); saveSettings(); });
  $('lockAspect').addEventListener('change', () => { syncSize('widthMm'); scheduleRelief(true); saveSettings(); });
  $('res').addEventListener('change', () => { updateGridInfo(); describeOps(); scheduleRelief(); saveSettings(); });
  $('stlStep').addEventListener('change', updateStlInfo);
  $('topOffset').addEventListener('change', () => { invalidateToolpaths(); refreshView(); });

  // image input
  const drop = $('drop');
  // clearing the value lets the same file be loaded again after an edit in CAD
  $('file').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { e.preventDefault(); loadFile(e.dataTransfer.files[0]); });
  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) loadImage(item.getAsFile());
  });

  document.querySelectorAll('[data-source]').forEach((b) => b.addEventListener('click', () => setSource(b.dataset.source)));
  $('runAi').addEventListener('click', runDepth);
  for (const id of ['aiModel', 'aiQuality']) $(id).addEventListener('change', () => { updateAiStatus(); saveSettings(); });

  // 3D model
  document.querySelectorAll('[data-mmode]').forEach((b) => b.addEventListener('click', () => {
    state.mmode = b.dataset.mmode; updateModelUi(); scheduleRelief(true); saveSettings();
  }));
  $('modelSide').addEventListener('change', () => { if (POSES[$('modelSide').value]) setPose(POSES[$('modelSide').value].slice(), $('modelSide').value); });
  $('modelTurn').addEventListener('click', () => setPose(multiply(TURN90, state.model.pose), 'custom'));
  $('modelView').addEventListener('click', () => setView('model'));
  $('useView').addEventListener('click', useView);
  const actualSize = () => { state.model.scale = Number($('modelUnits').value); syncModelSize(); scheduleRelief(true); };
  $('actualSize').addEventListener('click', actualSize);
  $('modelUnits').addEventListener('change', () => { actualSize(); saveSettings(); });
  for (const id of ['modelMargin', 'cutLimit']) $(id).addEventListener('change', () => { syncModelSize(); scheduleRelief(true); });

  // viewer controls
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { if (!b.disabled) setView(b.dataset.view); }));
  $('showPaths').addEventListener('change', () => refreshView());
  $('light').addEventListener('input', () => viewer.setLight(num('light')));
  document.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => viewer.setColor(b.dataset.color)));
  $('topView').addEventListener('click', () => viewer.topView());
  $('resetView').addEventListener('click', () => viewer.frame());
  $('theme').addEventListener('change', () => { applyTheme(); saveSettings(); });

  // tabs
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', x === b));
    for (const t of ['fusion', 'artisan', 'print']) $(`tab-${t}`).hidden = b.dataset.tab !== t;
  }));

  // Fusion downloads
  $('dlStl').addEventListener('click', downloadSTL);
  $('dlPng').addEventListener('click', downloadPNG);

  // Artisan job inputs
  $('material').addEventListener('change', () => { applyFeeds('rough'); applyFeeds('finish'); saveSettings(); });
  $('roughTool').addEventListener('change', () => { applyFeeds('rough'); saveSettings(); });
  $('finishTool').addEventListener('change', () => { applyFeeds('finish'); saveSettings(); });
  for (const id of ['roughOn', 'finishOn']) $(id).addEventListener('change', () => { describeOps(); saveSettings(); });
  document.querySelectorAll('#tab-artisan input, #tab-artisan select').forEach((el) => {
    el.addEventListener('change', () => { describeOps(); saveSettings(); });
  });
  $('finishStep').addEventListener('input', describeOps);
  $('generate').addEventListener('click', generate);

  // 3D print
  document.querySelectorAll('[data-pmode]').forEach((b) => b.addEventListener('click', () => { setPrintMode(b.dataset.pmode); saveSettings(); }));
  document.querySelectorAll('#tab-print input, #tab-print select').forEach((el) => {
    if (el.type === 'color') { el.addEventListener('change', saveSettings); return; }
    el.addEventListener('change', () => { invalidatePrint(); saveSettings(); });
  });
  bindPrintRange('lGamma', '', 2);
  bindPrintRange('lSmooth', ' mm', 2);
  for (const id of ['pSplit1', 'pSplit2', 'pSplit3']) {
    $(id).addEventListener('input', () => { orderSplits(id); updateSplitLabel(); invalidatePrint(); saveSettings(); });
  }
  $('pColors').addEventListener('change', () => { spreadSplits(); updateColorUi(); });
  $('pHole').addEventListener('change', () => { $('pHoleRow').hidden = !$('pHole').checked; });
  $('pSides').addEventListener('change', () => { $('pSideWRow').hidden = $('pSides').value === 'bands'; });
  for (const id of ['pCol1', 'pCol2', 'pCol3', 'pCol4']) $(id).addEventListener('input', () => {
    if (state.view === 'print') refreshView();
    if (state.print) renderPrintResults();
  });
  $('buildPrint').addEventListener('click', buildPrint);
  $('pHoleRow').hidden = !$('pHole').checked;
  setPrintMode(state.pmode);
  updateSplitLabel();

  // bit dialog
  $('addTool').addEventListener('click', () => openToolDialog(null));
  $('t_type').addEventListener('change', toolTypeChanged);
  $('toolForm').addEventListener('submit', saveToolFromDialog);
  $('t_cancel').addEventListener('click', () => $('toolDialog').close());
  $('t_delete').addEventListener('click', deleteTool);

  updateGridInfo();
  describeOps();
  setSource('gray');
  void TYPE_LABELS;
}

init();
