// Hover help: rest the pointer on a control for HELP_DELAY ms and a short explanation
// appears. Texts are keyed by element id; the popup attaches to the control's label so
// hovering the label text or the slider both work. A "Tips" switch turns it off.

export const HELP_DELAY = 2000;

export const HELP = {
  // ---- image and size
  drop: 'Load a picture to turn into a relief, or an STL to carve: drag it here, paste a picture (Ctrl/⌘+V) or click to browse. Photos, logos and drawings all work; PNGs with transparency can use the transparent areas as the floor.',
  modelSide: 'Which side of the model faces up, toward the bit. The names follow Fusion with Z up; if your part was drawn with Y up, its top is under Front.',
  modelTurn: 'Turns the model a quarter turn on the machine bed, for example to run the long side along X.',
  modelView: 'Shows the model in 3D. Drag it until you look straight at the side to carve, then press Carve from this view. Angles within 3° of square snap to square.',
  modelUnits: 'STL files do not say which unit they use. Fusion exports the unit you pick in its export dialog. If the size looks 25.4 or 10 times off, change this.',
  modelMargin: 'Clears this much extra space around the model, down to its lowest point. For Relief mode it becomes flat background around the subject.',
  cutLimit: 'Stops the cut this far below the top of the model. Useful for carving only the face of a tall part. 0 carves the full depth.',
  actualSize: 'Sets the model back to the size it was drawn.',
  useView: 'Carves the side you are looking at right now.',
  widthMm: 'Finished width of the relief in millimetres. With "Keep image proportions" on, the height follows automatically.',
  heightMm: 'Finished height of the relief in millimetres. With "Keep image proportions" on, the width follows automatically.',
  lockAspect: 'Keeps width and height in the same ratio as the image so it isn\u2019t stretched.',
  res: 'Spacing between height samples. Smaller = more detail but slower and bigger files. 0.15 mm suits CNC carving; use 0.1 mm or finer for 3D printing.',

  // ---- height source
  aiModel: 'Which AI estimates depth from the photo. DA3 Large gives the most detailed, accurate shapes but is slower; DA2 Small is quick for previews.',
  aiQuality: 'How hard the AI works. Standard: one pass. High: a larger pass averaged with its mirror image (cleaner). Max: High plus overlapping close-up passes for the finest detail (slowest).',
  runAi: 'Sends the image to your Umbrel and estimates its depth with the chosen model and detail level. Run it again after changing either.',

  // ---- shape
  depthMm: 'Total relief depth, from the lowest point (floor) to the highest. Deeper looks more dramatic but takes longer to carve and needs bits that reach that deep.',
  compress: 'Bas-relief compression. Squeezes big depth jumps (a face against the background, a nose against a cheek) so small detail gets more of the depth. 0 = off; 0.4\u20130.6 is a good start for photos.',
  cliffs: 'Limits the steepest walls in the relief. Higher values turn sheer drops into gentler slopes, which carve cleaner and show less stair-stepping on prints.',
  reliefType: 'Raised: the subject stands up from the background. Sunken: the background stays at the surface and the subject, in its natural shape, is set down into it (good for signs). Intaglio: the subject is hollowed out, like a mold or a wax seal.',
  edgeMm: 'Curves the subject down into the background over this width, so its outline is not a sharp wall. 1\u20134 mm suits most reliefs; strokes narrower than twice this width get lower. Needs a flat background: raise Background cutoff if yours is not.',
  edgeShape: 'Cross-section of the roll-off (and border fade). Soft: eases in and out. Rounded: like a pillow edge. Bevel: a straight slope.',
  borderFadeMm: 'Fades the whole relief into the background level near the outer edge, so it does not stop at a wall. For 3D prints it follows the chosen outline (circle, oval or image outline).',
  invert: 'Flips high and low. In brightness mode this makes dark areas high instead of bright ones; for AI depth it makes near things deep instead of raised.',
  background: 'Everything below this level becomes a flat floor. Raise it to clean up a noisy or busy background behind the subject.',
  gamma: 'Bends the heights. Below 1 lifts the middle heights (fuller, rounder); above 1 pushes them down so only the highest parts stand out.',
  smoothMm: 'Softens the surface by this radius in millimetres. Removes noise and grain; too much blurs fine detail.',
  sharpen: 'Strengthens edges and small features in the height map. Useful for soft depth maps; too much adds halos.',
  photoDetail: 'Adds fine surface texture from the photo\u2019s light and dark (hair, fabric, wood grain) on top of the AI depth. Too much makes colour changes look like bumps.',
  frameMm: 'Adds a flat rim of this width around the edge at full height, like a plaque border.',
  useAlpha: 'For PNGs with transparency: transparent areas become the flat floor of the relief.',

  // ---- viewer
  showPaths: 'Draws the generated toolpaths over the 3D view: cutting moves in colour, rapid moves in faint red.',
  light: 'Turns the light around the model. Low, side-on light shows small detail best.',
  topView: 'Looks straight down on the relief.',
  resetView: 'Returns the camera to the default angled view.',

  // ---- Fusion / files
  stlStep: 'Spacing of the STL mesh. Full uses every sample; coarser spacing makes smaller files that Fusion 360 handles more easily. Keep it no finer than your finishing stepover.',
  stlBase: 'Solid thickness added under the relief\u2019s lowest point, so the STL is a block you can set up as stock in Fusion.',
  dlStl: 'Downloads the relief as an STL mesh (millimetres) for Fusion 360 or any CAM program.',
  dlPng: 'Downloads a 16-bit grayscale height map (white = high) at full resolution for Vectric, Carveco and other image-relief tools.',

  // ---- Artisan job
  material: 'Wood type used to fill in feeds and stepdowns from Snapmaker\u2019s recommended 200W settings. You can still change any number by hand.',
  origin: 'Where X0 Y0 is on the relief. Zero the Artisan at this same point on your stock before running the files.',
  topOffset: 'How far the relief\u2019s highest point sits below the top of the stock. Use it to skim a rough board flat in the same job.',
  safeZ: 'Height above the stock top for moves between cuts. Raise it if clamps or the board stick up.',
  edges: 'Inside: the bit never cuts outside the relief rectangle (leaves a rim as wide as the bit\u2019s radius). Past: the bit runs a radius past the edges for clean borders.',
  roughOn: 'Roughing clears most of the material quickly with a flat end mill, leaving a thin layer for finishing. Turn it off only for shallow reliefs.',
  roughTool: 'Bit for roughing. A flat end mill removes material fastest; bigger is faster.',
  roughStepPct: 'Sideways step between roughing passes as a percentage of the bit diameter. 30\u201450% is typical.',
  roughStepdown: 'How deep each roughing layer cuts. Smaller is gentler on the 200W spindle and the bit.',
  roughAllow: 'Material left on the surface for the finishing pass to clean up. 0.2\u20130.5 mm is typical.',
  roughFeed: 'Cutting speed while the bit moves sideways (mm per minute).',
  roughPlunge: 'Speed when the bit moves down into the material (mm per minute).',
  roughRpm: 'Spindle speed. The 200W module runs 8,000\u201318,000 rpm.',
  finishOn: 'Finishing traces the final surface with a fine bit to bring out the detail.',
  finishTool: 'Bit for finishing. Ball end mills give smooth surfaces; V-bits and tapered ball noses carve much finer detail.',
  finishStep: 'Sideways distance between finishing passes. Smaller = smoother surface and longer run time. About 8\u201315% of a ball bit\u2019s diameter works well.',
  finishDir: 'Direction of the finishing passes. X then Y crosses the surface twice for the smoothest result (about double the time).',
  finishStepdown: 'With roughing off, the finishing bit works down in layers this deep instead of cutting full depth at once.',
  finishFeed: 'Cutting speed for the finishing pass (mm per minute).',
  finishPlunge: 'Speed when the finishing bit moves down (mm per minute).',
  finishRpm: 'Spindle speed for finishing (8,000\u201318,000 rpm).',
  jog: 'Speed of moves through the air between cuts (mm per minute).',
  endZ: 'Height the bit parks at when the file finishes, so you can reach the work.',
  spindleMode: 'How the spindle speed is written. M3 P (percent) matches what Luban writes; M3 S writes rpm directly.',
  dwell: 'Seconds to wait after starting the spindle so it reaches speed before cutting.',
  generate: 'Builds the roughing and finishing toolpaths, simulates the cut and makes the .cnc files for the Artisan.',
  addTool: 'Add your own bit (flat, ball, V-bit or tapered ball nose). It\u2019s saved on your Umbrel for every computer.',

  // ---- 3D print
  pShape: 'Outline of the printed piece: rectangle, circle, oval, or the image\u2019s own outline with transparent areas cut away.',
  pTol: 'How closely the mesh follows the height map. Finer keeps every detail but makes bigger files; ±0.01 mm is well below what a printer can show.',
  pHole: 'Adds a round hole near the top for hanging on a nail or hook.',
  pHoleD: 'Diameter of the hanging hole.',
  pHoleM: 'Distance from the top edge to the hole\u2019s edge.',
  pBase: 'Solid thickness under the relief\u2019s lowest point. With several colors it prints in color 1.',
  lMin: 'Thickness of the brightest parts of the picture. Too thin can print with gaps; 0.6\u20130.8 mm is typical.',
  lMax: 'Thickness of the darkest parts. Thicker blocks more light for deeper blacks; 3 mm is typical.',
  lFrameW: 'Width of a solid border around the lithophane that makes it sturdy and frames the picture.',
  lFrameT: 'Thickness of the border.',
  lGamma: 'Bends the brightness-to-thickness curve. Below 1 brightens the mid-tones; above 1 darkens them.',
  lSmooth: 'Softens the picture to hide pixel noise.',
  lMirror: 'Mirrors the texture so the smooth side faces the viewer and the picture still reads the right way round.',
  pColors: 'How many filament colors to print with. The relief is cut into height bands, one per color: 2 for a dual extruder, up to 4 for a Bambu AMS.',
  pSplit1: 'Height (above the relief floor) where color 1 changes to color 2. Everything below is color 1, including the base.',
  pSplit2: 'Height where color 2 changes to color 3.',
  pSplit3: 'Height where color 3 changes to color 4.',
  pCol1: 'Preview color for color 1 (the base). Only changes the 3D view; pick the real filament in your slicer.',
  pCol2: 'Preview color for color 2. Only changes the 3D view.',
  pCol3: 'Preview color for color 3. Only changes the 3D view.',
  pCol4: 'Preview color for color 4. Only changes the 3D view.',
  pSides: 'What the sides look like. Show the color bands: the sides show every band and each layer is one color (fastest, least purge). All color N wraps the sides in that one color, but most layers then need a filament swap.',
  pSideW: 'Thickness of the one-color skin around the sides. At least two nozzle widths (0.8 mm for a 0.4 mm nozzle) prints cleanly.',
  buildPrint: 'Builds the watertight print model and its preview. Then download the STL or 3MF.',

  // ---- custom bit dialog
  t_type: 'Shape of the bit\u2019s cutting end.',
  t_diameter: 'Cutting diameter. For V-bits and tapered ball noses, the widest diameter of the cutting part.',
  t_tip: 'For V-bits: width of the flat at the point (0 for sharp). For tapered ball noses: twice the tip radius.',
  t_angle: 'Full included angle of the taper, e.g. 30° or 60° for V-bits; a "5° per side" tapered bit is 10°.',
  t_flute: 'Length of the cutting part. The app warns when the relief is deeper than the bit can reach.',
};

// Controls without ids, by selector.
export const HELP_SELECTORS = [
  ['[data-mmode="exact"]', 'Carves the part as drawn: real size and real heights, with nothing smoothed or rescaled. For parts, jigs and finished relief models.'],
  ['[data-mmode="relief"]', 'Flattens a full 3D model, such as a figure, into a relief of the depth you choose, with compression and soft edges.'],
  ['[data-view="model"]', 'Shows the loaded STL so you can pick the side to carve.'],
  ['[data-source="gray"]', 'Heights from brightness: bright = high, dark = low. Best for logos, line art, text and images made for carving.'],
  ['[data-source="depth"]', 'Heights from an AI that estimates the real 3D shape of what\u2019s in the photo: near = high. Best for people, pets and objects.'],
  ['[data-view="relief"]', 'Shows the relief surface as designed.'],
  ['[data-view="sim"]', 'Shows what the bits will actually leave after the generated toolpaths, including what each bit is too big to reach.'],
  ['[data-view="print"]', 'Shows the built 3D print model, in its colors for multi-color prints.'],
  ['.swatches', 'Preview colour for the material. Only changes the 3D view.'],
  ['[data-pmode="relief"]', 'A solid relief with a flat back, printed with full height-map detail, in 1 to 4 colors.'],
  ['[data-pmode="litho"]', 'A thin panel that shows the picture when lit from behind: dark areas thick, bright areas thin.'],
];

// Wire up the popup. isOn() tells whether tips are enabled.
export function installHelp(isOn) {
  const tip = document.createElement('div');
  tip.className = 'helptip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.appendChild(tip);

  const attach = (el, text) => {
    if (!el) return;
    const target = el.closest('label') || el;
    target.dataset.help = text;
  };
  for (const [id, text] of Object.entries(HELP)) attach(document.getElementById(id), text);
  for (const [sel, text] of HELP_SELECTORS) document.querySelectorAll(sel).forEach((el) => attach(el, text));

  let current = null, timer = 0;
  const hide = () => { clearTimeout(timer); timer = 0; tip.hidden = true; current = null; };
  const show = (el) => {
    tip.textContent = el.dataset.help;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = r.left + Math.min(r.width / 2, 120) - 16;
    let y = r.bottom + 8;
    if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 8);
    x = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  };
  const arm = (el) => {
    if (el === current) return;
    hide();
    if (!el || !isOn()) return;
    current = el;
    timer = setTimeout(() => show(el), HELP_DELAY);
  };
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    arm(e.target.closest?.('[data-help]') || null);
  });
  document.addEventListener('pointerout', (e) => {
    if (!current) return;
    const to = e.relatedTarget;
    if (!to || !current.contains(to)) hide();
  });
  // keyboard users: focus and wait
  document.addEventListener('focusin', (e) => arm(e.target.closest?.('[data-help]') || null));
  document.addEventListener('focusout', hide);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  window.addEventListener('scroll', hide, true);
  return { hide };
}
