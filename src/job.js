import { COLORS, readColor } from './filament.js';

const oneOf = (v, list) => list.includes(v);

// job.json comes from a shared folder, so nothing in it is trusted until it passes here.
export function parseJob(text) {
  let j;
  try { j = JSON.parse(text); } catch { return { ok: false, errors: ['job file is not valid JSON'] }; }
  const errors = [];
  if (!j || typeof j !== 'object') return { ok: false, errors: ['job file is empty'] };
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,60}$/.test(j.job_id || '')) errors.push('job_id is missing or has odd characters');
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,100}\.(stl|scad)$/i.test(j.source_file || '') || String(j.source_file).includes('..')) errors.push('source_file must be a plain .stl or .scad name');
  if (!oneOf(j.mode, ['lan_dev_direct', 'dry_run_fallback'])) errors.push('mode must be lan_dev_direct or dry_run_fallback');
  if (!j.filament || typeof j.filament.type !== 'string' || !j.filament.type) errors.push('filament type is missing');
  const slot = j.ams_lite?.target_slot;
  if (slot !== undefined && slot !== null && !oneOf(slot, [1, 2, 3, 4])) errors.push('filament slot must be 1 to 4, or left out so that Ariadne picks one');
  if (j.filament?.color !== undefined && !readColor(j.filament.color)) errors.push(`filament color must be #RRGGBB or one of ${COLORS.join(', ')}`);
  if (j.filament?.color_only !== undefined && typeof j.filament.color_only !== 'boolean') errors.push('color_only must be true or false');
  if (j.filament?.color_only && !j.filament.color) errors.push('color_only needs a filament color');
  if (j.set !== undefined) {
    const { id, plate, of } = j.set || {};
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,60}$/.test(id || '')) errors.push('set needs an id of plain letters, digits and dashes');
    if (!Number.isInteger(of) || of < 2 || of > 20) errors.push('set.of must be the number of plates, 2 to 20');
    else if (!Number.isInteger(plate) || plate < 1 || plate > of) errors.push(`set.plate must be 1 to ${of}`);
  }
  if (j.layer_height_mm !== undefined && !(j.layer_height_mm >= 0.08 && j.layer_height_mm <= 0.28)) errors.push('layer height must be 0.08 to 0.28 mm');
  if (j.infill_pct !== undefined && !(j.infill_pct >= 0 && j.infill_pct <= 100)) errors.push('infill must be 0 to 100');
  for (const [k, v] of [['supports', ['none', 'auto']], ['brim', ['none', 'auto', 'outer']]]) if (j[k] !== undefined && !oneOf(j[k], v)) errors.push(`${k} must be ${v.join(' or ')}`);
  if (j.replaces !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{2,60}$/.test(j.replaces)) errors.push('replaces must be the number of an earlier job');
  if (j.priority !== undefined && (!Number.isInteger(j.priority) || j.priority < -100 || j.priority > 100)) errors.push('priority must be an integer from -100 to 100');
  if (j.max_minutes !== undefined && (typeof j.max_minutes !== 'number' || !(j.max_minutes >= 1 && j.max_minutes <= 1440))) errors.push('max_minutes must be 1 to 1440');
  return errors.length ? { ok: false, errors, id: j.job_id } : { ok: true, job: j };
}
