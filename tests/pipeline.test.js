import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Pipeline } from '../src/pipeline.js';
import { LocalStore } from '../src/storage.js';
import { sha256 } from '../src/gcode3mf.js';
import { config, tmp, JOB, IDLE } from './helpers.js';

const SWAP = 'G90\nG1 Z180 F600\nG1 X-10 F3000\nG1 Y180 F3000\nG1 Y0 F3000\n';

// A pretend printer that records every start command.
function rig({ verdicts = ['clear'], status = {}, live = true, cycler = true, proven = true, job = {}, plates = 3 } = {}) {
  const dir = tmp(), swap = join(dir, 'swap.gcode');
  writeFileSync(swap, SWAP);
  const cfg = config({ ARIADNE_MODE: live ? 'live' : 'dry_run', ARIADNE_PRINTER_HOST: 'p', ARIADNE_PRINTER_SERIAL: 's', ARIADNE_PRINTER_ACCESS_CODE: 'x', ARIADNE_CAMERA_URL: 'rtsp://c', ARIADNE_CYCLER_ENABLED: String(cycler), ARIADNE_CYCLER_GCODE: swap, ARIADNE_CYCLER_GCODE_SHA256: sha256(SWAP) });
  const r = { cfg, dir, clock: 1e12, now: { ...IDLE, ...status }, starts: [], checks: 0, verdicts, startError: null, swap };
  r.store = new LocalStore(dir);
  writeFileSync(join(dir, 'Inbox', 'job.json'), JSON.stringify({ ...JOB, ...job })); writeFileSync(join(dir, 'Inbox', 'part.stl'), 'x');
  r.printer = {
    status: async () => { if (!r.now) throw new Error('offline'); return r.now; },
    startJob: async (o) => { if (r.startError === 'before') throw new Error('no'); const why = o.guard(r.later || r.now); if (why) return { refused: why }; o.onSent(); if (r.startError === 'after') throw new Error('lost'); r.starts.push(o); r.now = { ...r.now, state: 'RUNNING', idle: false, job: o.title }; return { confirmed: true }; },
  };
  r.plate = { ready: proven, forgets: 0, remembered: 0, forgetLastPrint() { this.forgets++; }, rememberLastPrint: async () => { if (r.noPicture) return false; r.plate.remembered++; return true; }, check: async () => ({ verdict: r.verdicts[Math.min(r.checks++, r.verdicts.length - 1)], why: 'test' }) };
  r.make = () => new Pipeline(cfg, { store: r.store, printer: r.printer, plate: r.plate, now: () => r.clock, prepareJob: async (j, _s, work) => { const file = join(work, 'out.3mf'); writeFileSync(file, 'sliced'); return { ok: true, errors: [], file, sliced: { minutes: 30 } }; } });
  r.make().setPlates(plates);
  r.tick = async (min = 2) => { r.clock += min * 60000; return r.make().tick(); };
  r.finish = (state = 'FINISH') => { r.now = { ...r.now, state, idle: true }; };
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
  for (const job of [{ source_file: '../../etc/passwd' }, { job_id: '../x' }, { ams_lite: { target_slot: 9 } }, { mode: 'cloud' }]) { const r = rig({ job }); const t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /rejected/); }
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
  const r = rig({ job: { mode: 'cloud' } }); await r.tick(); assert.match((await r.tick()).state.alert, /rejected/);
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
