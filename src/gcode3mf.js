import { createHash } from 'node:crypto';
import { readZip, writeZip } from './zip.js';

const PLATE = 'Metadata/plate_1.gcode';
const num = (re, t) => { const m = re.exec(t); return m ? Number(m[1]) : null; };

function duration(text) {
  const m = /(?:total estimated time|estimated printing time[^=:]*)\s*[:=]\s*([^\n;]+)/i.exec(text);
  if (!m) return null;
  let s = 0;
  for (const [, n, u] of m[1].matchAll(/(\d+)\s*([dhms])/g)) s += n * { d: 86400, h: 3600, m: 60, s: 1 }[u];
  return s ? Math.round(s / 60) : null;
}

// Last look at the sliced file before it can reach the printer: right printer, right nozzle, right filament, one plate, sane heat.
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
  return {
    ok: !errors.length, errors, minutes: duration(text), layers: num(/total layer number:\s*(\d+)/i, text),
    grams: num(/total filament (?:used|weight)[^=:]*\[g\]\s*[:=]\s*([\d.]+)/i, text),
  };
}

// The swap file comes from the maker of the plate cycler. It is refused if it could heat, extrude, home or leave the printer's travel.
export function checkSwapGcode(text) {
  const errors = [];
  let moves = 0, relative = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/;.*/, '').trim().toUpperCase();
    if (!line) return;
    const at = `line ${i + 1}`, cmd = line.split(/\s+/)[0], arg = (l) => num(new RegExp(`\\s${l}(-?[\\d.]+)`), line);
    if (/^M(104|109|140|190|141|191)$/.test(cmd) && (arg('S') > 40 || arg('R') > 40)) errors.push(`${at} heats the printer`);
    else if (/^G(28|29|30|38)/.test(cmd)) errors.push(`${at} homes or probes, which would hit a part on the plate`);
    else if (cmd === 'G91') relative = true;
    else if (cmd === 'G90') relative = false;
    else if (/^G[0-3]$/.test(cmd)) {
      moves++;
      if (arg('E')) errors.push(`${at} pushes filament`);
      if (!relative) for (const [l, lo, hi] of [['X', -15, 190], ['Y', -5, 190], ['Z', 0, 186]]) {
        const v = arg(l);
        if (v !== null && (v < lo || v > hi)) errors.push(`${at} moves ${l} outside the printer`);
      }
    } else if (/^(M9[789]\d|M50[0-9]|M30|M28|M29)$/.test(cmd)) errors.push(`${at} uses ${cmd}, which is not allowed`);
  });
  if (moves < 4) errors.push('file has almost no movement, so it cannot be a plate swap');
  return { ok: !errors.length, errors, moves };
}

export const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// Wrap plain G-code the way the printer expects a sliced project.
export function packGcode(gcode) {
  const md5 = createHash('md5').update(gcode).digest('hex').toUpperCase();
  return writeZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="gcode" ContentType="text/x.gcode"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'],
    ['3D/3dmodel.model', '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources/><build/></model>'],
    [PLATE, gcode], [`${PLATE}.md5`, md5],
    ['Metadata/slice_info.config', '<?xml version="1.0" encoding="UTF-8"?>\n<config><plate><metadata key="index" value="1"/></plate></config>'],
  ]);
}
