import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Pipeline } from '../src/pipeline.js';
import { LocalStore } from '../src/storage.js';
import { sha256 } from '../src/gcode3mf.js';
import { config, tmp, JOB, IDLE } from './helpers.js';

const SWAP = 'G90\nG1 Z180 F600\nG1 X-10 F3000\nG1 Y180 F3000\nG1 Y0 F3000\n';

// A pretend printer that records every start command.
function rig({ verdicts = ['clear'], status = {}, live = true, cycler = true, proven = true, job = {}, plates = 3, watched = true } = {}) {
  const dir = tmp(), swap = join(dir, 'swap.gcode');
  writeFileSync(swap, SWAP);
  const cfg = config({ ARIADNE_MODE: live ? 'live' : 'dry_run', ARIADNE_PRINTER_HOST: 'p', ARIADNE_PRINTER_SERIAL: 's', ARIADNE_PRINTER_ACCESS_CODE: 'x', ARIADNE_CAMERA_URL: 'rtsp://c', ARIADNE_WATCH_DIR: watched ? 'w' : '', ARIADNE_WATCH_GAP_MS: '0', ARIADNE_CYCLER_ENABLED: String(cycler), ARIADNE_CYCLER_GCODE: swap, ARIADNE_CYCLER_GCODE_SHA256: sha256(SWAP) });
  const r = { cfg, dir, clock: 1e12, now: { ...IDLE, ...status }, starts: [], checks: 0, verdicts, startError: null, swap, lights: 0, loose: 0, pauses: 0, looks: 0, ends: 0 };
  r.store = new LocalStore(dir);
  writeFileSync(join(dir, 'Inbox', 'job.json'), JSON.stringify({ ...JOB, ...job })); writeFileSync(join(dir, 'Inbox', 'part.stl'), 'x');
  r.detector = { open: async () => { if (r.noDetector) throw new Error('the detector is broken'); }, score: async () => { if (r.noDetector) throw new Error('the detector is broken'); r.looks++; return r.loose; } };
  r.printer = {
    light: async () => { r.lights++; if (r.dark) throw new Error('no light'); return true; },
    pause: async (title) => { if (r.now.job !== title) return false; r.pauses++; if (r.pauseFails) return false; r.now = { ...r.now, state: 'PAUSE' }; return true; },
    status: async () => { if (!r.now) throw new Error('offline'); return r.now; },
    startJob: async (o) => { if (r.startError === 'before') throw new Error('no'); const why = o.guard(r.later || r.now); if (why) return { refused: why }; o.onSent(); if (r.startError === 'after') throw new Error('lost'); r.starts.push(o); r.now = { ...r.now, state: 'RUNNING', idle: false, job: o.title }; return { confirmed: true }; },
  };
  r.plate = { ready: proven, forgets: 0, remembered: 0, forgetLastPrint() { this.forgets++; }, rememberLastPrint: async () => { if (r.noPicture) return false; r.plate.remembered++; return true; }, check: async ({ useLastPrint } = {}) => {
    // The look at a finished print, which has its part on the plate unless r.end says otherwise.
    if (useLastPrint === false && !/-swap-/.test(r.now.job)) { r.ends++; return { verdict: r.end || 'occupied', why: 'test' }; }
    return { verdict: r.verdicts[Math.min(r.checks++, r.verdicts.length - 1)], why: 'test' };
  } };
  r.make = () => new Pipeline(cfg, { store: r.store, printer: r.printer, plate: r.plate, detector: r.detector, frame: async () => Buffer.alloc(3), now: () => r.clock, prepareJob: async (j, _s, work) => { if (r.refuse?.(j)) return { ok: false, stage: 'mesh', errors: ['mesh is not watertight'] }; const file = join(work, 'out.3mf'); writeFileSync(file, 'sliced'); return { ok: true, errors: [], file, sliced: { minutes: 30 } }; } });
  r.make().setPlates(plates);
  r.tick = async (min = 2) => { r.clock += min * 60000; return r.make().tick(); };
  r.finish = (state = 'FINISH') => { r.now = { ...r.now, state, idle: true }; };
  r.send = (name, o, body) => { writeFileSync(join(dir, 'Inbox', `${name}.json`), body ?? JSON.stringify({ ...JOB, job_id: name, ...o })); };
  r.page = () => readFileSync(join(dir, 'STATUS.txt'), 'utf8');
  r.line = (id) => r.page().split('\n').find((l) => l.startsWith(id));
  r.kinds = () => r.starts.map((s) => (s.tray === false ? 'swap' : 'print'));
  return r;
}

test('clear plate prints with no tap, then files the job away', async () => {
  const r = rig(); await r.tick();
  assert.deepEqual(r.kinds(), ['print']); assert.equal(r.starts[0].slot, 1);
  await r.tick(); assert.equal(r.starts.length, 1);
  r.finish(); const t = await r.tick();
  assert.equal(t.state.jobs[JOB.job_id].phase, 'done'); assert.equal(r.plate.remembered, 1);
  assert.deepEqual(readdirSync(join(r.dir, 'Inbox')), []); assert.equal(readdirSync(join(r.dir, 'Done')).length, 2);
  await r.tick(); assert.equal(r.starts.length, 1);
});
test('plate not clear: swap once, look again, print on the new plate', async () => {
  const r = rig({ verdicts: ['occupied', 'occupied', 'clear'] });
  await r.tick(); assert.deepEqual(r.kinds(), []);
  await r.tick(); assert.deepEqual(r.kinds(), ['swap']);
  await r.tick(); assert.equal(r.starts.length, 1);
  r.finish(); const t = await r.tick();
  assert.deepEqual(r.kinds(), ['swap', 'print']); assert.equal(t.state.plates, 2);
});
for (const second of ['occupied', 'unknown']) test(`new plate ${second}: stop, never swap again`, async () => {
  const r = rig({ verdicts: ['occupied', 'occupied', second] });
  await r.tick(); await r.tick(); r.finish(); const t = await r.tick();
  assert.match(t.state.alert, /new plate did not pass/); await r.tick(); await r.tick();
  assert.deepEqual(r.kinds(), ['swap']);
});
test('camera unsure: no print, no swap, alert', async () => {
  const r = rig({ verdicts: ['unknown'] }); let t;
  for (let i = 0; i < 4; i++) t = await r.tick();
  assert.deepEqual(r.starts, []); assert.ok(t.state.alert);
});
test('the printer light comes on before the plate is looked at; without it nothing prints, swaps or is remembered', async () => {
  const r = rig({ verdicts: ['occupied'] }), order = [], { light } = r.printer, { check } = r.plate;
  r.printer.light = async () => { order.push('light'); return light(); }; r.plate.check = async () => { order.push('look'); return check(); };
  await r.tick(); assert.deepEqual(order, ['light', 'look']);
  r.dark = true; let t; for (let i = 0; i < 4; i++) t = await r.tick();
  assert.deepEqual(r.starts, []); assert.equal(r.checks, 1); assert.match(t.state.alert, /light could not be confirmed on/); assert.match(r.line(JOB.job_id), /light could not be confirmed on/);
  const p = rig(); await p.tick(); p.send('ZZ-2'); await p.tick(); p.dark = true; p.finish(); await p.tick(); await p.tick(); assert.equal(p.plate.remembered, 0); assert.deepEqual(p.kinds(), ['print']);
  p.dark = false; await p.tick(); assert.equal(p.plate.remembered, 1); assert.deepEqual(p.kinds(), ['print', 'print']);
});
test('one glimpse of something is not enough to dump a plate', async () => {
  const r = rig({ verdicts: ['occupied', 'clear'] }); await r.tick(); await r.tick();
  assert.deepEqual(r.kinds(), ['print']);
});
const noSwap = { 'no plates left': [{ plates: 0 }, /no spare plates/], 'changer off': [{ cycler: false }, /not switched on/], 'position unknown': [{ status: { homed: false } }, /lost its position/] };
for (const [name, [o, re]] of Object.entries(noSwap)) test(`no swap: ${name}`, async () => {
  const r = rig({ verdicts: ['occupied'], ...o }); await r.tick(); await r.tick(); const t = await r.tick();
  assert.deepEqual(r.starts, []); assert.match(t.state.alert, re);
});
test('no swap with a file that was changed', async () => {
  const r = rig({ verdicts: ['occupied'] }); writeFileSync(r.swap, SWAP + 'G28\n'); await r.tick(); await r.tick(); const t = await r.tick();
  assert.deepEqual(r.starts, []); assert.match(t.state.alert, /not the approved one/);
});
const notReady = { running: { state: 'RUNNING', idle: false }, paused: { state: 'PAUSE', idle: false }, 'warm bed': { bedC: 50 }, 'wrong nozzle': { nozzleMm: 0.6 }, 'wrong filament': { trays: [{ slot: 1, type: 'PETG' }] }, 'empty slot': { trays: [] }, error: { error: 5 }, warning: { seriousHms: 1 }, 'no card': { sdcard: false } };
for (const [name, status] of Object.entries(notReady)) test(`printer not ready (${name}): nothing is sent, not even a swap`, async () => {
  const r = rig({ status, verdicts: ['occupied'] }); await r.tick(); await r.tick(); await r.tick();
  assert.deepEqual(r.starts, []);
});
test('printer offline sends nothing', async () => { const r = rig(); r.now = null; const t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /cannot be reached/); });
test('dry run and unproven camera never send', async () => {
  for (const o of [{ live: false }, { proven: false }, { live: false, job: { mode: 'dry_run_fallback' } }, { job: { mode: 'dry_run_fallback' } }]) { const r = rig(o); await r.tick(); await r.tick(); assert.deepEqual(r.starts, []); }
});
test('lost reply after the start command never starts a second print', async () => {
  const r = rig(); r.startError = 'after'; await r.tick(); r.startError = null;
  for (let i = 0; i < 4; i++) await r.tick();
  assert.deepEqual(r.starts, []);
  r.make().resume(); await r.tick(); assert.deepEqual(r.starts, []);
});
test('upload that keeps failing stops after three tries', async () => {
  const r = rig(); r.startError = 'before'; let t; for (let i = 0; i < 4; i++) t = await r.tick();
  assert.match(t.state.alert, /three times/);
});
test('failed print and failed swap stop everything until Resume', async () => {
  const a = rig(); await a.tick(); a.finish('FAILED'); let t = await a.tick(); assert.match(t.state.alert, /did not finish/);
  const b = rig({ verdicts: ['occupied'] }); await b.tick(); await b.tick(); b.finish('FAILED'); t = await b.tick();
  assert.match(t.state.alert, /swap did not finish/); await b.tick(); assert.equal(b.starts.length, 1);
});
test('swap that takes too long stops', async () => {
  const r = rig({ verdicts: ['occupied'] }); await r.tick(); await r.tick(); const t = await r.tick(20); assert.match(t.state.alert, /too long/);
});
test('sliced file changed on disk is refused', async () => {
  const r = rig({ verdicts: ['unknown', 'clear'] }); await r.tick(); writeFileSync(join(r.cfg.stateDir, 'jobs', JOB.job_id, 'out.3mf'), 'other');
  const t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /changed/);
});
test('bad job files are refused', async () => {
  for (const job of [{ source_file: '../../etc/passwd' }, { job_id: '../x' }, { ams_lite: { target_slot: 9 } }, { mode: 'cloud' }]) { const r = rig({ job }); await r.tick(); const t = await r.tick(25); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /rejected/); }
});
test('Resume with nothing stopped leaves a running print alone', async () => {
  const r = rig(); await r.tick(); r.make().resume(); const t = await r.tick();
  assert.equal(t.state.jobs[JOB.job_id].phase, 'printing'); assert.ok(t.state.active);
  r.finish(); assert.equal((await r.tick()).state.jobs[JOB.job_id].phase, 'done');
});
test('the job is on record as printing before the start command goes out', async () => {
  const r = rig(), p = r.make(); let saved; r.printer.startJob = async (o) => { o.onSent(); saved = r.make().state; return { confirmed: true }; };
  await p.tick(); assert.equal(saved.jobs[JOB.job_id].phase, 'printing'); assert.ok(saved.active); assert.equal(saved.needPicture, true);
});
test('a printer that changed while the file was sent gets no start command', async () => {
  for (const [later, verdict, why] of [[{ bedC: 60 }, 'clear', /bed is still warm/], [{ trays: [] }, 'clear', /slot 1 is empty/], [{ homed: false }, 'occupied', /lost its position/]]) {
    const r = rig({ verdicts: [verdict] }); r.later = { ...r.now, ...later }; await r.tick(); const t = await r.tick();
    assert.deepEqual(r.starts, []); assert.match(t.state.alert, why); assert.equal(t.state.plates, 3); assert.equal(t.state.active, null);
  }
});
test('no print until the picture of the last print is taken, also after a failed one', async () => {
  const r = rig(); r.noPicture = true; await r.tick(); r.finish('FAILED'); let t = await r.tick(); assert.equal(t.state.needPicture, true);
  writeFileSync(join(r.dir, 'Inbox', 'job.json'), JSON.stringify({ ...JOB, job_id: 'ZZ-2' })); r.make().resume();
  t = await r.tick(); assert.equal(r.starts.length, 1); assert.match(t.state.alert, /picture of the last print/);
  r.noPicture = false; t = await r.tick(); assert.equal(r.plate.remembered, 1); assert.equal(r.starts.length, 2); assert.equal(t.state.alert, '');
  const f = rig(); await f.tick(); f.finish('FAILED'); await f.tick(); await f.tick(); assert.equal(f.plate.remembered, 1);
});
test('an alert goes away with its cause and is said again when it comes back', async () => {
  const r = rig({ verdicts: ['unknown', 'unknown', 'clear'] }), said = async () => (await r.tick()).messages.filter((m) => m.event === 'alert').length;
  assert.equal(await said(), 1); assert.equal(await said(), 0); await r.tick(); assert.equal(r.make().state.alert, '');
  r.now = { ...r.now, state: 'PAUSE', idle: false }; assert.equal(await said(), 1); r.now.state = 'RUNNING'; assert.equal(await said(), 0); assert.equal(r.make().state.alert, '');
  r.now.state = 'PAUSE'; assert.equal(await said(), 1);
});
test('a rejected job is said for as long as its file is there', async () => {
  const r = rig({ job: { mode: 'cloud' } }); await r.tick(); assert.equal((await r.tick()).state.alert, '', 'its sender gets time to put it right'); assert.match((await r.tick(20)).state.alert, /rejected/);
  rmSync(join(r.dir, 'Inbox', 'job.json')); assert.equal((await r.tick()).state.alert, '');
});
test('an old look at a plate does not count toward a swap', async () => {
  const r = rig({ verdicts: ['occupied'] }); await r.tick(); await r.tick(30); assert.deepEqual(r.kinds(), []); await r.tick(); assert.deepEqual(r.kinds(), ['swap']);
});
test('a job prepared in test mode does not print once live printing is on', async () => {
  const r = rig({ live: false }); await r.tick(); r.cfg.mode = 'live'; await r.tick(); await r.tick(); assert.deepEqual(r.starts, []);
  const s = r.make(); s.state.jobs[JOB.job_id].phase = 'ready'; s.save(); await r.tick(); assert.deepEqual(r.starts, [], 'one saved by an earlier version');
  writeFileSync(join(r.dir, 'Inbox', 'job.json'), JSON.stringify({ ...JOB, job_id: 'ZZ-2' })); await r.tick(); assert.deepEqual(r.kinds(), ['print']);
});
test('damaged notes stop everything and say so', async () => {
  const r = rig(); writeFileSync(join(r.cfg.stateDir, 'state.json'), '{"jobs": {'); let t = await r.tick(); t = await r.tick();
  assert.deepEqual(r.starts, []); assert.match(t.state.alert, /^Stopped: its saved notes were damaged/); assert.ok(readdirSync(r.cfg.stateDir).includes('state.json.damaged'));
});
test('a fault in a pass raises an alert', async () => {
  const r = rig(); r.plate.check = async () => { throw new Error('disk'); }; await assert.rejects(r.tick(), /disk/); assert.match(r.make().state.alert, /ran into a fault/);
});
test('missing slicer does not reject the job', async () => {
  const r = rig(), p = r.make(); p.prepareJob = async () => { throw new Error('orca-slicer could not start: ENOENT'); };
  const t = await p.tick(); assert.match(t.state.alert, /slicer is not set up/); assert.deepEqual(t.state.jobs, {}); await r.tick(); assert.deepEqual(r.kinds(), ['print']);
});
test('the board gets status words its printing card understands', async () => {
  const words = async (state) => { const r = rig({ status: { state, idle: false } }), p = r.make(); let view; p.ha = { takeCommands: async () => ({}), publish: async (v) => { view = v; } }; await p.tick(); return view.print_status; };
  for (const [state, word] of [['PREPARE', 'preparing'], ['PAUSE', 'paused'], ['RUNNING', 'running'], ['FINISH', 'finish'], ['IDLE', 'idle']]) assert.equal(await words(state), word);
});

// Watching for a failed print.
const printing = async (o) => { const r = rig(o); await r.tick(); assert.deepEqual(r.kinds(), ['print']); await r.tick(); await r.tick(); await r.tick(); return r; };
test('nothing prints or swaps live without a working spaghetti check', async () => {
  for (const verdicts of [['clear'], ['occupied']]) {
    const off = rig({ watched: false, verdicts }); await off.tick(); let t = await off.tick(); assert.deepEqual(off.starts, []); assert.match(t.state.alert, /nothing watches for a failed print/);
    const broken = rig({ verdicts }); broken.noDetector = true; await broken.tick(); t = await broken.tick(); assert.deepEqual(broken.starts, []); assert.match(t.state.alert, /detector is broken/);
  }
});
test('a good print is watched and left alone', async () => {
  const r = await printing(); assert.equal(r.looks, 30); assert.equal(r.pauses, 0); assert.equal(r.make().state.alert, '');
});
test('a mess is paused once, and nothing else is sent while it is paused', async () => {
  const r = await printing({ verdicts: ['clear', 'occupied'] }); r.send('ZZ-2'); r.loose = 3; let t = await r.tick();
  assert.equal(r.pauses, 1); assert.match(t.state.alert, /paused this print/);
  for (let i = 0; i < 4; i++) t = await r.tick(); assert.match(t.state.alert, /paused this print/); assert.deepEqual(r.kinds(), ['print']);
  r.now.state = 'RUNNING'; t = await r.tick(); t = await r.tick(); assert.equal(r.pauses, 1, 'someone looked and carried on'); assert.match(t.state.alert, /may be failing/);
  r.finish('FAILED'); for (let i = 0; i < 4; i++) t = await r.tick(); assert.match(t.state.alert, /did not finish/); assert.deepEqual(r.kinds(), ['print']);
});
test('a pause the printer did not take is tried again and said out loud', async () => {
  const r = await printing(); r.loose = 3; r.pauseFails = true; const t = await r.tick(); assert.match(t.state.alert, /may be failing/); r.pauseFails = false; await r.tick(); assert.equal(r.now.state, 'PAUSE');
});
test('a mess that ran to the end is a failed print: no swap and no next job on top of it', async () => {
  const r = await printing({ verdicts: ['clear', 'occupied'] }); r.send('ZZ-2'); r.loose = 3; r.pauseFails = true; await r.tick(); r.finish(); let t;
  for (let i = 0; i < 4; i++) t = await r.tick(); assert.match(t.state.alert, /failed, although the printer says it finished: loose strands are on the plate/); assert.deepEqual(r.kinds(), ['print']); assert.match(r.line(JOB.job_id), /FAILED/);
});
// The printer says "finished" in every one of these.
const ends = {
  'strands nobody saw while it printed': [(r) => { r.loose = 2; }, /loose strands are on the plate/],
  'the part is gone': [(r) => { r.end = 'clear'; }, /plate looks empty, so the part is not where it was printed/],
};
for (const [name, [make, why]] of Object.entries(ends)) test(`finished, but failed (${name}): never recorded as printed, nothing follows`, async () => {
  const r = await printing({ verdicts: ['clear', 'occupied'] }); r.send('ZZ-2'); await r.tick(); make(r); r.finish(); let t = await r.tick();
  assert.equal(t.state.jobs[JOB.job_id].phase, 'failed'); assert.match(t.state.alert, why); assert.match(r.line(JOB.job_id), /FAILED/); assert.equal(t.messages.some((m) => m.event === 'print_done'), false);
  for (let i = 0; i < 4; i++) t = await r.tick(); assert.deepEqual(r.kinds(), ['print']);
});
test('a print the watch wanted to pause has failed, also when the last picture looks fine', async () => {
  const r = await printing(); r.loose = 3; r.pauseFails = true; await r.tick(); r.loose = 0; r.finish(); assert.match((await r.tick()).state.alert, /saw loose strands while it printed/);
  const s = await printing(); s.loose = 3; await s.tick(); s.loose = 0; s.now.state = 'RUNNING'; s.finish(); assert.equal((await s.tick()).state.jobs[JOB.job_id].phase, 'done', 'someone looked at the pause and carried on');
});
for (const broken of ['noDetector', 'dark']) test(`a finished print waits for its last look (${broken}): not printed, not failed, nothing follows`, async () => {
  const r = await printing({ verdicts: ['clear', 'occupied'] }); r.send('ZZ-2'); await r.tick(); r[broken] = true; r.finish(); let t; for (let i = 0; i < 4; i++) t = await r.tick();
  assert.equal(t.state.jobs[JOB.job_id].phase, 'printing'); assert.match(t.state.alert, /has ended, but the camera cannot check how it came out/); assert.deepEqual(r.kinds(), ['print']);
  r[broken] = false; await r.tick(); assert.match(r.line(JOB.job_id), /printed, finished/); await r.tick(); assert.deepEqual(r.kinds(), ['print', 'swap']);
});
test('no swap on top of loose strands, and none when nobody can look for them', async () => {
  const r = rig({ verdicts: ['occupied'] }); r.loose = 2; await r.tick(); let t; for (let i = 0; i < 4; i++) t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /^Stopped: loose strands are on the plate, so a swap could pull them/); assert.equal(t.state.plates, 3);
  const s = rig({ verdicts: ['occupied'] }), { score } = s.detector; s.detector.score = async () => { throw new Error('no picture'); }; for (let i = 0; i < 4; i++) t = await s.tick(); assert.deepEqual(s.starts, []); assert.match(t.state.alert, /cannot check it for loose strands \(no picture\)/);
  s.detector.score = score; for (let i = 0; i < 3; i++) await s.tick(); assert.equal(s.kinds()[0], 'swap');
});
test('a failed print does not change what the watch calls usual', async () => {
  const r = await printing(); const { usual, seen } = r.make().state.watch.before; r.loose = 3; r.pauseFails = true; await r.tick(); r.finish(); const t = await r.tick(); assert.deepEqual([t.state.watch.usual, t.state.watch.seen], [usual, seen]);
});
test('a print that cannot be watched is said, not stopped', async () => {
  const r = await printing(); r.noDetector = true; const t = await r.tick(); assert.match(t.state.alert, /not being watched: the detector is broken/); assert.equal(r.pauses, 0);
});

// What the sender of a job gets to know.
test('the status page says what is loaded, and is written again only when something changed', async () => {
  const r = rig({ live: false, status: { trays: [{ slot: 1, type: 'PLA', color: '1A1A1AFF', brand: 'PLA Basic', left: 40 }, { slot: 2, type: 'PETG', color: 'F72323FF', left: -1 }, { slot: 3, type: 'PLA-CF', color: '888888FF' }, { slot: 4, type: '' }] } });
  await r.tick(); const page = r.page();
  for (const s of ['Mode: test mode', 'Spare plates: 3', 'Slot 1: PLA (PLA Basic), black (#1A1A1A), about 40% left', 'Slot 2: PETG, red (#F72323)\n', 'Slot 3: PLA-CF, gray (#888888), CANNOT BE USED', 'Slot 4: empty', `${JOB.job_id} (test): accepted and sliced, but not printed`]) assert.ok(page.includes(s), `${s}\n${page}`);
  assert.match(readFileSync(join(r.dir, 'AGENTS.md'), 'utf8'), /Choose the filament/);
  await r.tick(); assert.equal(r.page(), page); await r.tick(60); assert.notEqual(r.page(), page);
  r.now = null; await r.tick(); assert.match(r.page(), /as last seen/); assert.match(r.page(), /Slot 2: PETG/);
});
test('every job gets a plain answer', async () => {
  const r = rig(); await r.tick(); r.send('ZZ-2'); r.send('ZZ-3', { ams_lite: { target_slot: 4 } }); r.send('ZZ-4', { source_file: 'gone.stl' }); r.send('ZZ-5', {}, '{'); r.refuse = (j) => j.job_id === 'ZZ-6'; r.send('ZZ-6');
  await r.tick();
  assert.match(r.line(JOB.job_id), /printing since .*takes about 30 minutes/); assert.match(r.line('ZZ-2'), /waiting: next in line/);
  assert.match(r.line('ZZ-4'), /gone\.stl is not in Inbox/); assert.match(r.line('bad-'), /REFUSED: job file is not valid JSON/); assert.match(r.line('ZZ-6'), /REFUSED: mesh is not watertight/);
  r.finish(); await r.tick(); assert.match(r.line(JOB.job_id), /printed, finished/); assert.match(r.line('ZZ-2'), /printing/);
  r.finish('FAILED'); await r.tick(); assert.match(r.line('ZZ-2'), /FAILED/); assert.match(r.page(), /Ariadne is: stopped/);
});
test('no plates left is on the status page too', async () => {
  const r = rig({ verdicts: ['occupied'], plates: 0 }); await r.tick(); await r.tick(); await r.tick();
  assert.match(r.page(), /Needs a person: .*no spare plates left/); assert.match(r.page(), /Spare plates: 0\. A job waits/);
});
test('a job whose filament is not loaded lets the next one go, and the phone hears of it after 20 minutes', async () => {
  const r = rig({ job: { filament: { type: 'PETG' } } }); r.send('ZZ-2'); let t = await r.tick();
  assert.equal(r.starts[0].name, 'ZZ-2.gcode.3mf'); assert.match(r.line(JOB.job_id), /waiting: slot 1 holds PLA, job needs PETG/); assert.equal(t.state.alert, '');
  r.finish(); t = await r.tick(30); assert.match(t.state.alert, /slot 1 holds PLA, job needs PETG/);
});
test('a corrected job replaces the one before it and leaves a shared design in place', async () => {
  const r = rig({ job: { filament: { type: 'PETG' } } }); await r.tick(); r.send('ZZ-2', { replaces: JOB.job_id }); await r.tick();
  assert.equal(r.starts[0].name, 'ZZ-2.gcode.3mf'); assert.match(r.line(JOB.job_id), /replaced/); assert.deepEqual(readdirSync(join(r.dir, 'Inbox')).sort(), ['ZZ-2.json', 'part.stl']);
  r.finish(); r.now.trays = [{ slot: 1, type: 'PETG' }]; for (let i = 0; i < 3; i++) await r.tick(); assert.equal(r.starts.length, 1); assert.deepEqual(readdirSync(join(r.dir, 'Inbox')), []);
});
test('a replaced job that could not be moved away never comes back', async () => {
  const r = rig({ job: { filament: { type: 'PETG' } } }), move = r.store.archive.bind(r.store); await r.tick(); r.store.archive = async () => { throw new Error('Drive'); };
  r.send('ZZ-2', { replaces: JOB.job_id }); await r.tick(); r.finish(); r.now.trays = [{ slot: 1, type: 'PETG' }]; await r.tick(); await r.tick(); assert.equal(r.starts.length, 1);
  r.store.archive = move; await r.tick(); assert.ok(!readdirSync(join(r.dir, 'Inbox')).includes('job.json')); assert.equal(r.starts.length, 1);
});
test('a printing job cannot be replaced, and a job file taken out of Inbox takes the job back', async () => {
  const r = rig(); await r.tick(); r.send('ZZ-2', { replaces: JOB.job_id }); await r.tick(); assert.match(r.line(JOB.job_id), /printing/); assert.match(r.line('ZZ-2'), /next in line/);
  rmSync(join(r.dir, 'Inbox', 'ZZ-2.json')); r.finish(); await r.tick(); await r.tick(); assert.equal(r.starts.length, 1); assert.match(r.line('ZZ-2'), /withdrawn/);
});
test('a status page that cannot be written stops nothing', async () => {
  const r = rig(); r.store.page = async () => { throw new Error('Drive'); }; await r.tick(); assert.deepEqual(r.kinds(), ['print']);
});
