import { usable } from './slicer.js';

// Which slot a print takes its filament from. Plain rules, no AI: the type has to match, then the color, then what is left.
const NAMES = { black: [15, 15, 15], white: [245, 245, 245], gray: [128, 128, 128], 'light gray': [200, 200, 200], 'dark gray': [70, 70, 70], red: [210, 30, 35], orange: [250, 120, 20], yellow: [250, 220, 40], green: [30, 150, 60], 'light green': [150, 215, 90], blue: [20, 75, 200], 'light blue': [110, 185, 235], purple: [120, 50, 160], pink: [240, 120, 175], brown: [115, 70, 40], beige: [225, 205, 165], teal: [0, 140, 140] };
export const COLORS = [...Object.keys(NAMES), 'clear'];
export const family = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// "blue", "grey", "clear", "#1A2B3C" or what the printer reports (RRGGBBAA), as { name, rgb }. Nothing when it is none of these.
export function readColor(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/\bgrey\b/, 'gray');
  if (t === 'clear') return { name: 'clear' };
  if (NAMES[t]) return { name: t, rgb: NAMES[t] };
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/.exec(t);
  if (!m) return null;
  if (m[4] && parseInt(m[4], 16) === 0) return { name: 'clear' };
  const rgb = m.slice(1, 4).map((v) => parseInt(v, 16));
  return { name: Object.keys(NAMES).sort((a, b) => apart(rgb, NAMES[a]) - apart(rgb, NAMES[b]))[0], rgb, hex: `#${m.slice(1, 4).join('').toUpperCase()}` };
}
const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

// The printer gives a color as RRGGBBAA. The nearest everyday name goes with it.
export function colorName(hex) {
  const c = readColor(hex);
  return c?.hex ? `${c.name} (${c.hex})` : c?.name || 'color not known';
}

// 0 the same everyday color, up to 1 close to it, more is another color.
const CLOSE = 90;
export function colorGap(want, has) {
  if (!want || !has) return want ? 9 : 0;
  if (!want.rgb || !has.rgb) return want.name === has.name ? 0 : 9;
  const far = apart(want.rgb, has.rgb) / CLOSE;
  return want.name === has.name ? Math.min(far, 1) / 10 : far;
}

// The same spool, as far as the printer can tell.
export const spool = (t) => (t?.type ? `${t.type}|${t.color}|${t.brand}` : '');

// grams: what this print takes. skip: { slot: why } for slots in trouble. lock: the color its set was started in. prefer: the slot its
// set printed from last. used: { slot: grams } taken by Ariadne since that spool was loaded. rest: grams the whole set still needs.
// Says { slot, why }, or { none: why no loaded filament will do }.
export function pickSlot(job, trays, { grams = 0, skip = {}, lock = null, prefer, used = {}, rest = 0 } = {}) {
  const asked = job.ams_lite?.target_slot, type = job.filament.type;
  if (asked) return skip[asked] ? { none: `slot ${asked} ${skip[asked]}` } : { slot: asked, why: 'the job names this slot' };
  const same = trays.filter((t) => usable(t.type) && family(t.type) === family(type));
  if (!same.length) return { none: `no slot holds ${type}` };
  const left = (t) => (t.left >= 0 ? t.left / 100 * (t.weight || 1000) : null);
  // What is left on a spool is a rough figure, so a tenth is kept back.
  const enough = (t, g) => left(t) === null || left(t) * 0.9 >= g;
  const sound = same.filter((t) => !skip[t.slot]), full = sound.filter((t) => enough(t, grams));
  if (!sound.length) return { none: same.map((t) => `slot ${t.slot} ${skip[t.slot]}`).join(', ') };
  if (!full.length) return { none: `no slot has enough ${type} left for this print (${Math.ceil(grams)} g)` };
  const want = lock ? readColor(lock) : readColor(job.filament.color), strict = lock || job.filament.color_only;
  const all = full.map((t) => ({ t, gap: colorGap(want, readColor(t.color)) })), fit = strict ? all.filter((x) => x.gap <= (lock ? 0.5 : 1)) : all;
  if (!fit.length) return { none: lock ? `its set was started in ${colorName(lock)}, and no slot with enough of that is loaded` : `no slot holds ${want.name} ${type}` };
  // Colors that are nearly the same count as the same, so that what is left can decide.
  const order = [(x) => Math.round(x.gap * 4), (x) => (x.t.slot === prefer ? 0 : 1), (x) => (left(x.t) !== null && !enough(x.t, rest) ? 1 : 0), (x) => used[x.t.slot] || 0, (x) => -(left(x.t) ?? 0), (x) => x.t.slot];
  fit.sort((a, b) => { for (const f of order) if (f(a) !== f(b)) return f(a) - f(b); return 0; });
  const { t, gap } = fit[0], others = fit.length > 1;
  const why = lock ? 'the color its set was started in'
    : want && gap > 1 ? `nothing ${want.name} is loaded, and this is the closest`
      : want ? `the job asks for ${want.name}`
        : !others ? `the only slot with enough ${type}`
          : t.slot === prefer ? 'its set prints from this slot' : 'the job leaves the color open, and least was printed from this spool so far';
  const gone = same.filter((x) => skip[x.slot]).map((x) => `slot ${x.slot} ${skip[x.slot]}`);
  return { slot: t.slot, why: [why, ...gone].join('; ') };
}
