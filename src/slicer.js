import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { run } from './util.js';
import { parseStl, checkMesh } from './mesh.js';
import { inspectSliced } from './gcode3mf.js';

const PROFILES = {
  A1M_0_4_PLA: { machine: 'Bambu Lab A1 mini 0.4 nozzle', process: '0.20mm Standard @BBL A1M', filament: 'Bambu PLA Basic @BBL A1M' },
  A1M_0_4_PETG: { machine: 'Bambu Lab A1 mini 0.4 nozzle', process: '0.20mm Standard @BBL A1M', filament: 'Generic PETG @BBL A1M' },
};

export function pickProfile(job) {
  const type = job.filament.type.toUpperCase();
  if (type.startsWith('PLA')) return PROFILES.A1M_0_4_PLA;
  if (type.startsWith('PETG')) return PROFILES.A1M_0_4_PETG;
  throw new Error(`no print settings for ${job.filament.type}`);
}

// The slicer's command line does not follow "inherits", so a bare vendor profile loses most settings. Flatten the chain first.
export function flattenProfile(dir, kind, name) {
  const folder = join(dir, kind), index = new Map();
  for (const f of readdirSync(folder, { recursive: true })) {
    if (!String(f).endsWith('.json')) continue;
    const j = JSON.parse(readFileSync(join(folder, String(f)), 'utf8'));
    if (j.name) index.set(j.name, j);
  }
  const chain = [];
  for (let n = name; n; n = index.get(n).inherits) {
    if (!index.has(n)) throw new Error(`slicer profile not found: ${n}`);
    if (chain.length > 20) throw new Error('slicer profiles inherit in a loop');
    chain.unshift(index.get(n));
  }
  const out = Object.assign({}, ...chain);
  delete out.inherits; delete out.instantiation; delete out.setting_id;
  return { ...out, name, from: 'system' };
}

export function buildSettings(dir, job) {
  const p = pickProfile(job);
  const machine = flattenProfile(dir, 'machine', p.machine);
  const proc = flattenProfile(dir, 'process', p.process);
  const filament = flattenProfile(dir, 'filament', p.filament);
  // Relative extrusion needs a reset every layer, or the slicer stops with return code -51.
  const before = String(machine.before_layer_change_gcode || '');
  if (!/G92 E0/.test(before)) machine.before_layer_change_gcode = `${before}${before && !before.endsWith('\n') ? '\n' : ''}G92 E0\n`;
  if (job.layer_height_mm) proc.layer_height = String(job.layer_height_mm);
  if (job.infill_pct !== undefined) proc.sparse_infill_density = `${job.infill_pct}%`;
  proc.enable_support = job.supports && job.supports !== 'none' ? '1' : '0';
  if (job.brim) proc.brim_type = { auto: 'auto_brim', none: 'no_brim', outer: 'outer_only' }[job.brim] || 'auto_brim';
  proc.curr_bed_type = job.plate_type === 'cool' ? 'Cool Plate' : 'Textured PEI Plate';
  return { machine, process: proc, filament };
}

export async function toStl(source, work, cfg) {
  const ext = extname(source).toLowerCase();
  if (ext === '.stl') return source;
  if (ext !== '.scad') throw new Error(`cannot use ${ext || 'this'} files, only .stl and .scad`);
  const text = readFileSync(source, 'utf8');
  if (/^\s*(use|include)\s*</m.test(text) || /\b(import|surface)\s*\(/.test(text)) throw new Error('model loads other files, which is not allowed');
  const out = join(work, 'model.stl');
  const r = await run(cfg.slicer.openscad, ['-o', out, source], { timeoutMs: cfg.slicer.timeoutMs, cwd: work });
  if (r.code !== 0 || !existsSync(out)) throw new Error('model could not be turned into a mesh');
  return out;
}

export async function prepare(job, source, work, cfg) {
  mkdirSync(work, { recursive: true });
  const stl = await toStl(source, work, cfg);
  const mesh = checkMesh(parseStl(readFileSync(stl)));
  if (!mesh.ok) return { ok: false, stage: 'mesh', errors: mesh.errors, mesh };
  const settings = buildSettings(cfg.slicer.profilesDir, job), paths = {};
  for (const [k, v] of Object.entries(settings)) writeFileSync((paths[k] = join(work, `${k}.json`)), JSON.stringify(v));
  const name = `${job.job_id}.gcode.3mf`;
  const r = await run(cfg.slicer.bin, ['--load-settings', `${paths.machine};${paths.process}`, '--load-filaments', paths.filament,
    '--arrange', '1', '--slice', '0', '--outputdir', work, '--export-3mf', name, stl], { timeoutMs: cfg.slicer.timeoutMs, cwd: work });
  const file = join(work, name);
  if (r.code !== 0 || !existsSync(file)) return { ok: false, stage: 'slice', errors: [`slicer stopped with code ${r.code}`], mesh };
  const sliced = inspectSliced(readFileSync(file), { filament: job.filament.type, nozzle: cfg.limits.nozzle });
  return { ok: sliced.ok, stage: 'inspect', errors: sliced.errors, mesh, sliced, file };
}
