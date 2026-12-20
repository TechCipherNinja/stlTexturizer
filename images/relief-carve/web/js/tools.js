// Bit library: Snapmaker's standard Artisan bits plus the user's own (saved on the Umbrel).
//
// Feeds come from Snapmaker's "Recommended parameters for 200W CNC module" (carving
// table, beech and walnut, 18,000 rpm, jog 1500 mm/min). Bits the table doesn't list get
// cautious starting values, marked `estimated` in the UI.

export const MATERIALS = [
  { id: 'beech', name: 'Beech (hardwood)' },
  { id: 'walnut', name: 'Walnut (hardwood)' },
  { id: 'soft', name: 'Softwood / MDF (start here, then tune)' },
];

export const TYPE_LABELS = {
  flat: 'Flat end mill',
  ball: 'Ball end mill',
  vbit: 'V-bit',
  taperedball: 'Tapered ball nose',
};

// feeds: { material: [workSpeed, plungeSpeed, stepDown] } in mm/min, mm/min, mm
export const STANDARD_TOOLS = [
  {
    id: 'sm-flat-3.175', name: 'Snapmaker Flat End Mill 3.175 mm (double flute)', type: 'flat',
    diameter: 3.175, fluteLength: 12, shank: 3.175, rpm: 18000,
    feeds: { beech: [900, 200, 1], walnut: [600, 200, 1], soft: [900, 200, 1] },
  },
  {
    id: 'sm-flat-1.5', name: 'Snapmaker Flat End Mill 1.5 mm (single flute)', type: 'flat',
    diameter: 1.5, fluteLength: 6, shank: 3.175, rpm: 18000, estimated: true,
    feeds: { beech: [300, 100, 0.5], walnut: [300, 100, 0.5], soft: [400, 150, 0.5] },
  },
  {
    id: 'sm-ball-3.175', name: 'Snapmaker Ball End Mill 3.175 mm', type: 'ball',
    diameter: 3.175, fluteLength: 17, shank: 3.175, rpm: 18000,
    feeds: { beech: [900, 200, 1], walnut: [600, 200, 1], soft: [900, 200, 1] },
  },
  {
    id: 'sm-vbit-30', name: 'Snapmaker Carving V-Bit 30°, 0.2 mm tip', type: 'vbit',
    diameter: 3.175, tipDiameter: 0.2, angle: 30, shank: 3.175, rpm: 18000,
    feeds: { beech: [300, 200, 1], walnut: [300, 200, 0.5], soft: [300, 200, 1] },
  },
  {
    id: 'sm4-flat-4', name: 'Snapmaker 4 mm set: Flat End Mill 4 mm (3 flute)', type: 'flat',
    diameter: 4, fluteLength: 12, shank: 4, rpm: 18000,
    feeds: { beech: [900, 200, 2], walnut: [900, 200, 1], soft: [900, 200, 2] },
  },
  {
    id: 'sm4-ball-2', name: 'Snapmaker 4 mm set: Ball End Mill 2 mm', type: 'ball',
    diameter: 2, fluteLength: 8, shank: 4, rpm: 18000,
    feeds: { beech: [900, 200, 1], walnut: [300, 200, 1], soft: [900, 200, 1] },
  },
  {
    id: 'sm4-vbit-60', name: 'Snapmaker 4 mm set: V-Bit 60°, 0.2 mm tip', type: 'vbit',
    diameter: 4, tipDiameter: 0.2, angle: 60, shank: 4, rpm: 18000,
    feeds: { beech: [900, 200, 1], walnut: [300, 200, 1], soft: [900, 200, 1] },
  },
];

export function describeTool(t) {
  const parts = [TYPE_LABELS[t.type] || t.type];
  if (t.type === 'vbit') parts.push(`${t.angle}°`, `tip ${t.tipDiameter} mm`, `max Ø${t.diameter} mm`);
  else if (t.type === 'taperedball') parts.push(`tip Ø${t.tipDiameter} mm (R${(t.tipDiameter / 2).toFixed(3)})`, `${t.angle}° included`, `max Ø${t.diameter} mm`);
  else parts.push(`Ø${t.diameter} mm`);
  return parts.join(', ');
}

// The size of detail a bit can resolve: tip radius for pointed bits, radius otherwise.
export function detailRadius(t) {
  if (t.type === 'vbit') return Math.max(0.05, (t.tipDiameter || 0) / 2);
  if (t.type === 'taperedball') return (t.tipDiameter || 0.5) / 2;
  return t.diameter / 2;
}

export function feedsFor(tool, material) {
  const f = tool.feeds?.[material] || tool.feeds?.beech || null;
  if (f) return { feed: f[0], plunge: f[1], stepdown: f[2], rpm: tool.rpm || 18000 };
  // custom bits without saved feeds: scale a cautious default by size
  const d = tool.type === 'vbit' || tool.type === 'taperedball' ? Math.max(0.5, tool.tipDiameter || 0.5) : tool.diameter;
  return {
    feed: Math.round(Math.min(900, 200 + d * 120)),
    plunge: 150,
    stepdown: Math.min(1, Math.max(0.3, d / 3)),
    rpm: tool.rpm || 18000,
  };
}

export function validateTool(t) {
  const errs = [];
  if (!t.name?.trim()) errs.push('Give the bit a name.');
  if (!TYPE_LABELS[t.type]) errs.push('Pick a bit type.');
  if (!(t.diameter > 0.1 && t.diameter <= 25)) errs.push('Diameter must be between 0.1 and 25 mm.');
  if (t.type === 'vbit' || t.type === 'taperedball') {
    if (!(t.angle > 1 && t.angle < 179)) errs.push('Angle must be between 1° and 179°.');
    if (!(t.tipDiameter >= 0 && t.tipDiameter < t.diameter)) errs.push('Tip diameter must be smaller than the max diameter.');
    if (t.type === 'taperedball' && !(t.tipDiameter > 0)) errs.push('A tapered ball nose needs a tip diameter.');
  }
  return errs;
}

let custom = [];

export async function loadCustomTools() {
  try {
    const r = await fetch('api/tools');
    if (r.ok) custom = (await r.json()).filter((t) => t && t.id && validateTool(t).length === 0);
  } catch { /* offline preview: no custom bits */ }
  return custom;
}

export async function saveCustomTools(list) {
  const r = await fetch('api/tools', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(list) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  custom = list;
}

export const allTools = () => [...STANDARD_TOOLS, ...custom];
export const customTools = () => custom;
export const toolById = (id) => allTools().find((t) => t.id === id);
