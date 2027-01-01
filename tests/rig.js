import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pipeline } from '../src/pipeline.js';
import { LocalStore } from '../src/storage.js';
import { sha256 } from '../src/gcode3mf.js';
import { writeZip } from '../src/zip.js';
import { config, tmp, JOB, IDLE } from './helpers.js';

export const SWAP = 'G90\nG1 Z180 F600\nG1 X-10 F3000\nG1 Y180 F3000\nG1 Y0 F3000\n';

// A pretend printer that records every start command.
export function rig({ verdicts = ['clear'], status = {}, live = true, cycler = true, proven = true, seen = true, job = {}, plates = 3, watched = true } = {}) {
  const dir = tmp(), swap = join(dir, 'swap.gcode');
  writeFileSync(swap, SWAP);
  const cfg = config({ ARIADNE_MODE: live ? 'live' : 'dry_run', ARIADNE_PRINTER_HOST: 'p', ARIADNE_PRINTER_SERIAL: 's', ARIADNE_PRINTER_ACCESS_CODE: 'x', ARIADNE_CAMERA_URL: 'rtsp://c', ARIADNE_WATCH_DIR: watched ? 'w' : '', ARIADNE_WATCH_GAP_MS: '0', ARIADNE_CYCLER_ENABLED: String(cycler), ARIADNE_CYCLER_GCODE: swap, ARIADNE_CYCLER_GCODE_SHA256: sha256(SWAP) });
  const r = { cfg, dir, clock: 1e12, now: { ...IDLE, ...status }, starts: [], steps: [], checks: 0, verdicts, startError: null, swap, lights: 0, loose: 0, pauses: 0, stops: 0, looks: 0, ends: 0, corners: 0, fronts: [] };
  r.store = new LocalStore(dir);
  writeFileSync(join(dir, 'Inbox', 'job.json'), JSON.stringify({ ...JOB, ...job })); writeFileSync(join(dir, 'Inbox', 'part.stl'), 'x');
  r.detector = { open: async () => { if (r.noDetector) throw new Error('the detector is broken'); }, score: async () => { if (r.noDetector) throw new Error('the detector is broken'); r.looks++; return r.loose; } };
  r.printer = {
    light: async () => { r.lights++; if (r.dark) throw new Error('no light'); return true; },
    pause: async (title) => { if (r.now.job !== title) return false; r.pauses++; if (r.pauseFails) return false; r.now = { ...r.now, state: 'PAUSE' }; return true; },
    stop: async (title) => { if (r.now.job !== title) return false; r.stops++; if (r.stopFails) return false; r.now = { ...r.now, state: 'FAILED', idle: true }; return true; },
    // Finds X and Y after the first step and Z after the third, like the real one. r.at[n] changes its status right before step n.
    moves: async (steps, o) => {
      for (const [n, step] of steps.entries()) {
        if (n && r.now.homed === false) r.now.known = n >= 3 ? 7 : 3;
        Object.assign(r.now, r.at?.[n]);
        const why = await o.guard(r.later || r.now, step); if (why) return { refused: why };
        o.onSent?.(step); r.steps.push(step.gcode); if (step.swap) r.starts.push({ gcode: step.gcode });
      }
      if (r.lostLine) throw new Error('The connection to the printer was lost');
      return {};
    },
    status: async () => { if (!r.now) throw new Error('offline'); return r.now; },
    startJob: async (o) => { if (r.startError === 'before') throw new Error('no'); const why = o.guard(r.later || r.now); if (why) return { refused: why }; o.onSent(); if (r.startError === 'after') throw new Error('lost'); r.starts.push(o); r.now = { ...r.now, state: 'RUNNING', idle: false, job: o.title, progress: 0, remainingMin: 30 }; return { confirmed: true }; },
  };
  r.plate = { ready: proven, corner: true, front: true, lookAt: async (spot) => { if (spot === 'front') { const f = r.fronts.shift(); return typeof f === 'object' ? f : { verdict: f || 'clear', why: 'test' }; } r.corners++; const v = Array.isArray(r.cornerSeen) ? (r.cornerSeen.length > 1 ? r.cornerSeen.shift() : r.cornerSeen[0]) : r.cornerSeen; return { verdict: v || 'clear', why: 'test' }; }, forgets: 0, remembered: 0, taught: 0, forgetLastPrint() { this.forgets++; }, teachClear() { this.taught++; return ['plate']; }, rememberLastPrint: async () => { if (r.noPicture) return false; r.plate.remembered++; return true; }, check: async ({ useLastPrint } = {}) => {
    // The look at a finished print, which has its part on the plate unless r.end says otherwise.
    if (useLastPrint === false && r.make().state.active?.type === 'print') { r.ends++; r.onEnd?.(); return { verdict: r.end || 'occupied', why: 'test' }; }
    const v = r.verdicts[Math.min(r.checks++, r.verdicts.length - 1)]; return typeof v === 'object' ? v : { verdict: v, why: 'test' };
  } };
  r.make = () => new Pipeline(cfg, { store: r.store, printer: r.printer, plate: r.plate, detector: r.detector, watchReady: () => seen, frame: async () => Buffer.alloc(3), now: () => r.clock, prepareJob: async (j, _s, work) => { if (r.refuse?.(j)) return { ok: false, stage: 'mesh', errors: ['mesh is not watertight'] }; (r.sliced ||= []).push(j); const file = join(work, 'out.3mf'); writeFileSync(file, writeZip([['Metadata/plate_1.gcode', 'G1 X1 E1\n; EXECUTABLE_BLOCK_END\n']])); return { ok: true, errors: [], file, sliced: { minutes: 30, grams: r.grams === undefined ? 20 : r.grams, bounds: r.bounds ?? null } }; } });
  r.make().setPlates(plates);
  r.tick = async (min = 2) => { r.clock += min * 60000; return r.make().tick(); };
  // The print is over and rests before the plate swap in its own file.
  r.rest = (min = 2) => { r.now = { ...r.now, progress: 100, remainingMin: min }; };
  r.finish = (state = 'FINISH') => { r.now = { ...r.now, state, idle: true }; };
  r.send = (name, o, body) => { writeFileSync(join(dir, 'Inbox', `${name}.json`), body ?? JSON.stringify({ ...JOB, job_id: name, ...o })); };
  r.page = () => readFileSync(join(dir, 'STATUS.txt'), 'utf8');
  r.line = (id) => r.page().split('\n').find((l) => l.startsWith(id));
  r.kinds = () => r.starts.map((s) => (s.gcode ? 'swap' : 'print'));
  return r;
}
