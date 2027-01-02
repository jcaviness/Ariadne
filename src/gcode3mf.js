import { createHash } from 'node:crypto';
import { readZip, writeZip } from './zip.js';

const PLATE = 'Metadata/plate_1.gcode';
const END = '; EXECUTABLE_BLOCK_END'; // the slicer writes this after the last line the printer runs
const num = (re, t) => { const m = re.exec(t); return m ? Number(m[1]) : null; };

function duration(text) {
  const m = /(?:total estimated time|estimated printing time[^=:]*)\s*[:=]\s*([^\n;]+)/i.exec(text);
  if (!m) return null;
  let s = 0;
  for (const [, n, u] of m[1].matchAll(/(\d+)\s*([dhms])/g)) s += n * { d: 86400, h: 3600, m: 60, s: 1 }[u];
  return s ? Math.round(s / 60) : null;
}

const TRAVEL = { X: [-15, 190], Y: [-5, 190], Z: [0, 186] };

// Last look at the sliced file before it can reach the printer: right printer, right nozzle, right filament, one plate, sane heat, inside the printer.
export function inspectSliced(buf, { filament, nozzle }) {
  const errors = [];
  let text;
  try {
    const zip = readZip(buf);
    if (!zip.has(PLATE)) return { ok: false, errors: ['sliced file has no plate 1'] };
    if ([...zip.keys()].filter((k) => /^Metadata\/plate_\d+\.gcode$/.test(k)).length > 1) errors.push('part needs more than one plate');
    text = zip.get(PLATE)().toString('utf8');
  } catch (e) { return { ok: false, errors: [`sliced file cannot be read: ${e.message}`] }; }
  const setting = (k) => { const m = new RegExp(`^;\\s*${k}\\s*=\\s*(.*)$`, 'm').exec(text); return m ? m[1].trim() : null; };
  const model = setting('printer_model') || '';
  if (!/A1 mini/i.test(model)) errors.push(`sliced for "${model || 'unknown printer'}", not the A1 mini`);
  if (Math.abs(parseFloat(setting('nozzle_diameter')) - nozzle) > 0.01 || setting('nozzle_diameter') === null) errors.push('sliced for another nozzle size');
  const type = (setting('filament_type') || '').split(';')[0];
  const fam = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (fam(type) !== fam(filament)) errors.push(`sliced for ${type || 'unknown filament'}, job needs ${filament}`);
  for (const [, s] of text.matchAll(/^M10[49]\s[^;\n]*S(\d+)/gm)) if (+s > 300) { errors.push('nozzle temperature is too high'); break; }
  for (const [, s] of text.matchAll(/^M1[49]0\s[^;\n]*S(\d+)/gm)) if (+s > 80) { errors.push('bed temperature is too high'); break; }
  if (!/^G[0-3]\s[^;\n]*E-?[\d.]/m.test(text)) errors.push('sliced file prints nothing');
  if (!/^;=+ machine: A1 mini\b/m.test(text)) errors.push("sliced file does not start with the A1 mini's own steps");
  if (!text.includes(`\n${END}`)) errors.push('sliced file has no known end, so a plate swap cannot follow it');
  const far = outside(text);
  if (far) errors.push(`sliced file moves ${far} outside the printer`);
  return {
    ok: !errors.length, errors, minutes: duration(text), layers: num(/total layer number:\s*(\d+)/i, text),
    // OrcaSlicer writes "filament used [g]", BambuStudio "total filament weight [g]".
    grams: num(/^;\s*(?:total )?filament (?:used|weight)[^=:\n]*\[g\]\s*[:=]\s*([\d.]+)/im, text),
    bounds: printBounds(text),
  };
}

// XY bounding box of extruded print moves (skipping start-gcode prime lines before the first layer change when present).
export function printBounds(text) {
  const hasLayers = /^;\s*(?:LAYER_CHANGE|CHANGE_LAYER)\b/m.test(text);
  let inPrint = !hasLayers, relative = false, relE = false;
  let x = 0, y = 0, e = 0, hasX = false, hasY = false;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const raw of text.split('\n')) {
    if (hasLayers && !inPrint && /^;\s*(?:LAYER_CHANGE|CHANGE_LAYER)\b/.test(raw)) { inPrint = true; continue; }
    if (raw.startsWith(END) || /^;\s*MACHINE_END_GCODE\b/.test(raw)) break;
    const line = raw.replace(/;.*/, '').trim();
    if (!line) continue;
    if (/^G90\b/.test(line)) { relative = false; continue; }
    if (/^G91\b/.test(line)) { relative = true; continue; }
    if (/^M82\b/.test(line)) { relE = false; continue; }
    if (/^M83\b/.test(line)) { relE = true; continue; }
    if (/^G92\b/.test(line)) { const em = /E(-?[\d.]+)/.exec(line); if (em) e = +em[1]; continue; }
    if (!/^G0*[0-3]\s/.test(line)) continue;
    const xm = /X(-?[\d.]+)/.exec(line), ym = /Y(-?[\d.]+)/.exec(line), em = /E(-?[\d.]+)/.exec(line);
    const prevX = x, prevY = y;
    if (xm) { x = relative ? x + +xm[1] : +xm[1]; hasX = true; }
    if (ym) { y = relative ? y + +ym[1] : +ym[1]; hasY = true; }
    let extruding = false;
    if (em) {
      const ev = +em[1];
      extruding = relE ? ev > 0 : ev > e;
      if (!relE) e = ev;
    }
    const isArc = /^G0*[23]\s/.test(line);
    if (inPrint && extruding && hasX && hasY) {
      const pts = [[prevX, prevY], [x, y]];
      if (isArc) {
        // Exact swept-arc bounding box: endpoints plus only the cardinal extrema (0/90/180/270 deg) inside the CW/CCW sweep.
        const im = /I(-?[\d.]+)/.exec(line), jm = /J(-?[\d.]+)/.exec(line), rm = /R(-?[\d.]+)/.exec(line);
        if (im || jm) {
          const cx = prevX + (im ? +im[1] : 0), cy = prevY + (jm ? +jm[1] : 0);
          const rad = Math.hypot(prevX - cx, prevY - cy);
          const full = Math.hypot(x - prevX, y - prevY) < 1e-6;
          const twoPi = Math.PI * 2;
          const norm = (a) => ((a % twoPi) + twoPi) % twoPi;
          const ccw = /^G0*3\s/.test(line);
          const a0 = Math.atan2(prevY - cy, prevX - cx);
          const a1 = Math.atan2(y - cy, x - cx);
          const sweep = full ? twoPi : norm(ccw ? a1 - a0 : a0 - a1);
          for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
            const d = norm(ccw ? ang - a0 : a0 - ang);
            if (full || d <= sweep + 1e-9) pts.push([cx + rad * Math.cos(ang), cy + rad * Math.sin(ang)]);
          }
        } else if (rm) {
          const rad = Math.abs(+rm[1]);
          pts.push([prevX - rad, prevY - rad], [prevX + rad, prevY + rad], [x - rad, y - rad], [x + rad, y + rad]);
        } else {
          return null;
        }
      }
      for (const [px, py] of pts) {
        const cx = Math.min(180, Math.max(0, px)), cy = Math.min(180, Math.max(0, py));
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  const r = (v) => Math.round(v * 10) / 10;
  return { minX: r(minX), maxX: r(maxX), minY: r(minY), maxY: r(maxY) };
}

export function boundsFrom3mf(buf) {
  try {
    const zip = readZip(buf);
    if (!zip.has(PLATE)) return null;
    return printBounds(zip.get(PLATE)().toString('utf8'));
  } catch { return null; }
}

// The first absolute move that leaves the A1 mini, if any. The vendor's start steps press the nozzle 1 mm below zero to clean it.
function outside(text) {
  let relative = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/;.*/, '').trim();
    if (/^G9[01]\b/.test(line)) relative = line.startsWith('G91');
    else if (!relative && /^G[0-3]\s/.test(line)) for (const [, l, v] of line.matchAll(/([XYZ])(-?[\d.]+)/g)) if (+v < (l === 'Z' ? -2 : TRAVEL[l][0]) || +v > TRAVEL[l][1]) return l;
  }
  return null;
}

// The swap file comes from the maker of the plate cycler. It is refused if it could heat, extrude, home, move the origin or leave the
// printer's travel. Relative moves are added up; one that starts from an unknown place is refused.
export function checkSwapGcode(text) {
  const errors = [], pos = {};
  let moves = 0, relative = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/;.*/, '').replace(/\([^)]*\)/g, '').replace(/\*\d+\s*$/, '').toUpperCase().replace(/\s+/g, '').replace(/^N\d+/, '');
    if (!line) return;
    const at = `line ${i + 1}`, [, cmd, rest] = /^([A-Z]\d+(?:\.\d+)?)(.*)$/.exec(line) || [];
    if (!cmd) { errors.push(`${at} cannot be read`); return; }
    const args = Object.fromEntries([...rest.matchAll(/([A-Z])([-+]?(?:\d+\.?\d*|\.\d+))?/g)].map(([, l, v]) => [l, v === undefined ? null : Number(v)]));
    const code = cmd.replace(/^([A-Z])0+(?=\d)/, '$1');
    if (/^M(104|109|140|190|141|191)$/.test(code)) { if (args.S > 40 || args.R > 40) errors.push(`${at} heats the printer`); }
    else if (/^G(28|29|30|38)/.test(code)) errors.push(`${at} homes or probes, which would hit a part on the plate`);
    else if (/^G92/.test(code)) errors.push(`${at} changes where the printer thinks it is`);
    else if (code === 'G91') relative = true;
    else if (code === 'G90') relative = false;
    else if (/^G[0-3]$/.test(code)) {
      if (/[GM]\d/.test(rest)) { errors.push(`${at} holds more than one command`); return; }
      moves++;
      if (args.E) errors.push(`${at} pushes filament`);
      for (const [l, [lo, hi]] of Object.entries(TRAVEL)) {
        if (!(l in args)) continue;
        if (args[l] === null) { errors.push(`${at} cannot be read`); continue; }
        if (relative && pos[l] === undefined) { errors.push(`${at} moves ${l} from an unknown place`); continue; }
        pos[l] = relative ? pos[l] + args[l] : args[l];
        if (pos[l] < lo || pos[l] > hi) errors.push(`${at} moves ${l} outside the printer`);
      }
    } else if (/^(M9[789]\d|M50\d|M30|M28|M29|M206|M428|G5\d(\.\d)?|G10|G20|T\d+)$/.test(code)) errors.push(`${at} uses ${cmd}, which is not allowed`);
  });
  if (moves < 4) errors.push('file has almost no movement, so it cannot be a plate swap');
  return { ok: !errors.length, errors, moves, end: pos };
}

// The maker's self-test repeats one plate swap between ";swap start N" and ";swap end". The first one also homes and probes, so
// take the shortest, and only when every block of that length is the same moves. Comments go; positions are made absolute.
export function extractSwap(text) {
  const blocks = [...text.matchAll(/^;\s*swap start \d+\s*$([\s\S]*?)^;\s*swap end\s*$/gim)]
    .map((m) => m[1].split(/\r?\n/).map((l) => l.replace(/;.*/, '').replace(/\\n?\s*$/, '').trim()).filter(Boolean));
  if (blocks.length < 2) throw new Error('no repeated plate swap found in this file');
  const n = Math.min(...blocks.map((b) => b.length)), same = blocks.filter((b) => b.length === n).map((b) => b.join('\n'));
  if (same.length < 2 || new Set(same).size !== 1) throw new Error('the plate swaps in this file differ from each other');
  const out = `G90\n${same[0]}\nM400\n`, v = checkSwapGcode(out);
  if (!v.ok) throw new Error(`the plate swap is not safe: ${v.errors[0]}`);
  return out;
}

export const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// Minutes a finished print stands still before its plate is swapped, so the camera can take its last look.
export const REST_S = 80;

// The approved swap moves, unchanged, at the end of a print's own file. The printer accepts a file that holds only a swap and then does
// nothing (seen three times), but it does run its print to the last line, with the motors on and its position known.
// It does not wait for the plate to cool: a part still sticks to a warm plate, so the two drop as one. It rests just long enough for the
// last look at the part. Meanwhile "minutes left" says 2, then 1: that is how a pass tells the rest from the printing and from the swap.
export function addSwap(buf, swap) {
  const zip = readZip(buf), text = zip.get(PLATE)().toString('utf8'), at = text.lastIndexOf(END);
  if (at < 0 || (at > 0 && text[at - 1] !== '\n')) throw new Error('the end of the sliced file was not found');
  const rest = [2, 1].map((left) => `M73 P100 R${left}\n${'M400 S10\n'.repeat(REST_S / 20)}`).join('');
  const out = `${text.slice(0, at)}; Ariadne: rest, then swap the plate\nM400\n${rest}M73 P100 R0\n${swap.trimEnd()}\nM400\n${text.slice(at)}`;
  const md5 = createHash('md5').update(out).digest('hex').toUpperCase();
  return writeZip([...zip].map(([name, read]) => [name, name === PLATE ? out : name === `${PLATE}.md5` ? md5 : read()]));
}
