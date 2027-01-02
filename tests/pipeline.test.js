import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Pipeline, keepUp } from '../src/pipeline.js';
import { LocalStore } from '../src/storage.js';
import { sha256 } from '../src/gcode3mf.js';
import { readZip, writeZip } from '../src/zip.js';
import { config, tmp, JOB, IDLE } from './helpers.js';
import { rig, SWAP } from './rig.js';

const gcode = (r, i = -1) => readZip(r.starts.at(i).data).get('Metadata/plate_1.gcode')().toString();
const phase = (t, id = JOB.job_id) => t.state.jobs[id].phase;

test('clear plate prints with no tap, then files the job away', async () => {
  const r = rig({ plates: 0 }); await r.tick();
  assert.deepEqual(r.kinds(), ['print']); assert.equal(r.starts[0].slot, 1); assert.ok(!gcode(r).includes('G1 Y180'), 'no spare plate, so no swap at the end');
  await r.tick(); assert.equal(r.starts.length, 1);
  r.finish(); const t = await r.tick();
  assert.equal(phase(t), 'done'); assert.equal(r.plate.remembered, 1);
  assert.deepEqual(readdirSync(join(r.dir, 'Inbox')), []); assert.deepEqual(readdirSync(join(r.dir, 'Done')).sort(), [`${JOB.job_id}.result.json`, `${JOB.job_id}_job.json`, `${JOB.job_id}_part.stl`]);
  await r.tick(); assert.equal(r.starts.length, 1);
});

// The plate swap that rides at the end of a print's own file.
const underway = async (o) => { const r = rig(o); await r.tick(); r.send('ZZ-2'); for (let i = 0; i < 3; i++) await r.tick(); assert.deepEqual(r.kinds(), ['print']); return r; };
test('a print takes its own plate away, and the next job prints on the new one', async () => {
  const r = await underway(); assert.ok(gcode(r).includes(SWAP)); assert.equal(r.make().state.plates, 3, 'not counted before it is seen');
  await r.tick(); r.rest(); let t = await r.tick(); assert.equal(r.ends, 1); assert.equal(phase(t), 'printing'); assert.equal(t.state.plates, 3);
  r.rest(1); await r.tick(); assert.equal(r.ends, 1, 'looked once');
  r.finish(); t = await r.tick(); assert.equal(phase(t), 'done'); assert.equal(t.state.plates, 2); assert.deepEqual(r.kinds(), ['print', 'print']); assert.equal(t.state.alert, ''); assert.equal(r.plate.remembered, 0);
});
test('a failed print goes into the basket too, and the next job prints', async () => {
  const r = await underway(); r.rest(); r.loose = 3; await r.tick(); r.loose = 0; r.finish(); const t = await r.tick();
  assert.equal(phase(t), 'failed'); assert.match(r.line(JOB.job_id), /FAILED: loose strands/); assert.equal(t.state.hold, null); assert.equal(t.state.plates, 2); assert.deepEqual(r.kinds(), ['print', 'print']);
});
test('two failed prints in a row stop everything', async () => {
  const r = await underway(); r.send('ZZ-3'); let t;
  for (let i = 0; i < 2; i++) { t = await r.tick(); r.rest(); r.loose = 3; await r.tick(); r.loose = 0; r.finish(); t = await r.tick(); }
  assert.match(t.state.alert, /2 prints in a row failed/); await r.tick(); assert.equal(r.starts.length, 2);
  const g = await underway(); g.send('ZZ-3'); await g.tick(); g.rest(); g.loose = 3; await g.tick(); g.loose = 0; g.finish(); await g.tick(); g.rest(); await g.tick(); g.finish(); t = await g.tick(); assert.equal(t.state.failures, 0, 'a good one in between'); assert.equal(g.starts.length, 3);
});
for (const broken of ['noDetector', 'dark']) test(`the camera cannot take its last look (${broken}): the plate goes, nobody claims it printed, and the queue alerts instead of holding (#45)`, async () => {
  const r = await underway(); r.rest(); r[broken] = true; let t = await r.tick(); assert.match(t.state.alert, /cannot check how it came out/); r.finish(); t = await r.tick();
  assert.equal(phase(t), 'unseen'); assert.match(r.line(JOB.job_id), /nobody knows how it came out/); assert.match(t.state.alert, /before the camera could look/); assert.equal(t.state.plates, 2);
  if (broken === 'dark') { t = await r.tick(); assert.match(t.state.alert, /camera cannot check the new one/); assert.equal(r.starts.length, 1); }
  r[broken] = false; t = await r.tick(); assert.equal(t.state.hold, null); assert.equal(r.starts.length, 2); assert.equal(phase(t), 'unseen'); assert.equal(t.state.plates, 2, 'counted once');
});
test('the last look goes by the rest itself: also in its second half, never before or after it, and not when the swap began meanwhile', async () => {
  const late = await underway(); late.rest(1); await late.tick(); assert.equal(late.ends, 1); late.finish(); assert.equal(phase(await late.tick()), 'done');
  const gone = await underway(); gone.rest(1); gone.end = 'clear'; await gone.tick(); assert.equal(gone.stops, 1, 'an empty plate stops the file there as well');
  for (const [min, looks] of [[0, 0], [1, 1]]) {
    const r = await underway(); r.rest(min); r.end = 'clear'; r.onEnd = () => { r.now = { ...r.now, remainingMin: 0 }; };
    await r.tick(); assert.equal(r.ends, looks); assert.equal(r.stops, 0, 'never stopped in the middle of a swap');
    r.finish(); const t = await r.tick(); assert.equal(phase(t), 'unseen'); assert.equal(t.state.hold, null); assert.equal(t.state.active?.jobId, 'ZZ-2');
  }
});
test('a camera that cannot tell how a print came out looks again, and never calls it printed', async () => {
  const r = await underway(); r.rest(); r.end = 'unknown'; let t = await r.tick(); assert.match(t.state.alert, /cannot check how it came out/); r.end = 'occupied'; r.rest(1); await r.tick(); r.finish(); t = await r.tick();
  assert.equal(phase(t), 'done'); assert.equal(t.state.hold, null);
  const u = await underway(); u.end = 'unknown'; u.rest(); await u.tick(); u.finish(); t = await u.tick(); assert.equal(phase(t), 'unseen'); assert.equal(t.state.hold, null);
  const stay = rig({ plates: 0 }); await stay.tick(); stay.end = 'unknown'; stay.finish(); t = await stay.tick(); assert.equal(phase(t), 'unseen'); assert.match(t.state.hold.why, /cannot tell how it came out/);
});
test('a spool changed after the slot was picked: no start, and the next pass picks again', async () => {
  const r = rig({ job: { ams_lite: undefined, filament: { type: 'PLA', color: 'blue' } }, status: { trays: [{ slot: 1, type: 'PLA', color: '1448C8FF' }, { slot: 2, type: 'PLA', color: '1448C8FF' }] } });
  r.later = { ...r.now, trays: [{ slot: 1, type: 'PLA', color: 'D21E23FF' }, r.now.trays[1]] }; let t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /slot 1 was changed/);
  r.now = r.later; await r.tick(); assert.equal(r.starts[0].slot, 2);
});
test('the part is gone, so it may hang on the print head: the file is stopped before its swap', async () => {
  const r = await underway(); r.rest(); r.end = 'clear'; r.stopFails = true; let t = await r.tick(); assert.match(t.state.alert, /did not confirm it/);
  r.stopFails = false; r.rest(3); await r.tick(); assert.equal(r.stops, 2); assert.equal(r.now.state, 'FAILED'); for (let i = 0; i < 4; i++) t = await r.tick();
  assert.equal(phase(t), 'failed'); assert.match(t.state.alert, /plate looks empty/); assert.deepEqual(r.kinds(), ['print']); assert.equal(t.state.plates, 3);
});
for (const second of ['occupied', 'unknown']) test(`the plate after the swap in a print is ${second}: stop`, async () => {
  const r = await underway({ verdicts: ['clear', second] }); r.rest(); await r.tick(); r.finish(); let t = await r.tick();
  assert.match(t.state.alert, /new plate did not pass the check/); await r.tick(); t = await r.tick(); assert.deepEqual(r.kinds(), ['print']); assert.equal(t.state.plates, 2);
});
test('a paused mess is stopped and its plate dumped', async () => {
  const r = await underway(); r.loose = 3; await r.tick(); assert.equal(r.now.state, 'PAUSE');
  await r.tick(); assert.equal(r.stops, 1); r.loose = 0; await r.tick(); assert.deepEqual(r.kinds(), ['print', 'swap']); assert.ok(r.starts[1].gcode.includes(SWAP)); assert.equal(r.corners, 0, 'position known, nothing to find');
  let t = await r.tick(1); assert.equal(phase(t), 'failed'); assert.equal(t.state.plates, 3, 'the moves may still be going on');
  t = await r.tick(4); assert.equal(t.state.plates, 2); assert.deepEqual(r.kinds(), ['print', 'swap', 'print']);
});
test('a paused print is only stopped when the mess is still there, and never after someone carried on', async () => {
  const r = await underway(); r.loose = 3; await r.tick(); r.loose = 0; let t = await r.tick(); assert.equal(r.stops, 0); assert.match(t.state.alert, /paused this print/);
  r.now.state = 'RUNNING'; await r.tick(); r.now.state = 'PAUSE'; r.loose = 3; await r.tick(); assert.equal(r.stops, 0);
  const o = await underway({ plates: 0 }); o.loose = 3; await o.tick(); await o.tick(); assert.equal(o.stops, 0, 'no spare plate to go on with');
});
for (const [name, o, re] of [['the printer shows an error', { error: 5 }, /shows an error/]]) test(`no dump after a stop when ${name}`, async () => {
  const r = await underway(); r.loose = 3; await r.tick(); await r.tick(); Object.assign(r.now, o); let t; for (let i = 0; i < 3; i++) t = await r.tick();
  assert.deepEqual(r.kinds(), ['print']); assert.match(t.state.alert, /its plate is still on the printer/); assert.match(t.state.alert, re);
});
test('nothing moves after a stop once Ariadne is back in test mode', async () => {
  const r = await underway(); r.loose = 3; await r.tick(); await r.tick(); r.cfg.mode = 'dry_run'; const t = await r.tick(); assert.deepEqual(r.kinds(), ['print']); assert.match(t.state.alert, /test mode/);
});
test('a sliced file without the known end is not printed', async () => {
  const r = rig(), p = r.make(); p.prepareJob = async (_j, _s, work) => { const file = join(work, 'out.3mf'); writeFileSync(file, writeZip([['Metadata/plate_1.gcode', 'G1 X1 E1\n']])); return { ok: true, errors: [], file, sliced: { minutes: 30 } }; };
  const t = await p.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /end of the sliced file was not found/);
});

// A swap by itself, for something on the plate that no print took away.
test('plate not clear: swap once, look again, print on the new plate', async () => {
  const r = rig({ verdicts: ['occupied', 'occupied', 'clear'] });
  await r.tick(); assert.deepEqual(r.kinds(), []);
  await r.tick(); assert.deepEqual(r.kinds(), ['swap']);
  let t = await r.tick(); assert.equal(r.starts.length, 1); assert.equal(t.state.plates, 3);
  t = await r.tick(); assert.deepEqual(r.kinds(), ['swap', 'print']); assert.equal(t.state.plates, 2);
});
for (const second of ['occupied', 'unknown']) test(`new plate ${second}: stop, never swap again`, async () => {
  const r = rig({ verdicts: ['occupied', 'occupied', second] });
  await r.tick(); await r.tick(); const t = await r.tick(5);
  assert.match(t.state.alert, /new plate did not pass/); assert.equal(t.state.plates, 3); await r.tick(5); await r.tick(5);
  assert.deepEqual(r.kinds(), ['swap']);
});
test('camera unsure: no print, no swap, alert', async () => {
  const r = rig({ verdicts: ['unknown'] }); let t;
  for (let i = 0; i < 4; i++) t = await r.tick();
  assert.deepEqual(r.starts, []); assert.ok(t.state.alert);
});
test('the printer light comes on before the plate is looked at; without it nothing prints, swaps or is remembered', async () => {
  const r = rig({ verdicts: ['occupied'] }), order = [], { light } = r.printer, { check } = r.plate;
  r.printer.light = async () => { order.push('light'); return light(); }; r.plate.check = async (o) => { order.push('look'); return check(o); };
  await r.tick(); assert.deepEqual(order, ['light', 'look']);
  r.dark = true; let t; for (let i = 0; i < 4; i++) t = await r.tick();
  assert.deepEqual(r.starts, []); assert.equal(r.checks, 1); assert.match(t.state.alert, /light could not be confirmed on/); assert.match(r.line(JOB.job_id), /light could not be confirmed on/);
  const p = rig({ plates: 0 }); await p.tick(); p.send('ZZ-2'); await p.tick(); p.dark = true; p.finish(); await p.tick(); await p.tick(); assert.equal(p.plate.remembered, 0); assert.deepEqual(p.kinds(), ['print']);
  p.dark = false; await p.tick(); assert.equal(p.plate.remembered, 1); assert.deepEqual(p.kinds(), ['print', 'print']);
});
// Position lost, as about 20 minutes after a print, with something on the plate.
const lost = async (o = {}, tweak = {}) => { const r = rig({ verdicts: ['occupied', 'occupied', 'clear'], status: { homed: false }, ...o }); Object.assign(r, tweak); if (tweak.noCorner) r.plate.corner = false; let t; for (let i = 0; i < 3; i++) t = await r.tick(); return { r, t }; };
test('a lost position is found again in the empty corner, then the plate is swapped', async () => {
  const { r } = await lost(); assert.equal(r.corners, 1); assert.equal(r.steps.length, 5); assert.match(r.steps[2], /^G28 Z P0 T300/); assert.deepEqual(r.kinds(), ['swap']);
  r.now.homed = true; await r.tick(4); const t = await r.tick(); assert.deepEqual(r.kinds(), ['swap', 'print']); assert.equal(t.state.plates, 2);
  const d = await underway(); d.loose = 3; await d.tick(); await d.tick(); d.now.homed = false; d.loose = 0; await d.tick(); assert.deepEqual(d.kinds(), ['print', 'swap'], 'a failed print too');
});
test('the printer lost its position and no empty corner was ever shown: nothing moves', async () => {
  const { r, t } = await lost({ verdicts: ['occupied'] }, { noCorner: true }); assert.deepEqual(r.steps, []); assert.match(t.state.alert, /never shown the empty corner/); assert.equal(t.state.hold, null);
});
for (const [name, tweak, sent, re] of [['something is in the corner', { cornerSeen: 'occupied' }, 2, /does not show the corner empty/], ['the camera cannot tell about the corner', { cornerSeen: 'unknown' }, 2, /does not show the corner empty/],
  ['X and Y were not found', { at: { 1: { known: 0 } } }, 1, /did not find its position/], ['Z was not found', { at: { 3: { known: 3 } } }, 3, /did not find its position/], ['the printer shows an error on the way', { at: { 2: { error: 5 } } }, 2, /shows an error/]]) test(`finding the position stops for good when ${name}`, async () => {
  const { r } = await lost({}, tweak); let t; for (let i = 0; i < 4; i++) t = await r.tick();
  assert.equal(r.steps.length, sent); assert.deepEqual(r.starts, []); assert.match(t.state.alert, re); assert.ok(t.state.hold); assert.equal(t.state.plates, 3);
});
test('a line lost during the swap is a stop, and the swap is never sent again', async () => {
  const { r } = await lost({ status: {} }, { lostLine: true }); let t; for (let i = 0; i < 4; i++) t = await r.tick(5); assert.deepEqual(r.kinds(), ['swap']); assert.match(t.state.alert, /stopped partway/);
});
test('one glimpse of something is not enough to dump a plate', async () => {
  const r = rig({ verdicts: ['occupied', 'clear'] }); await r.tick(); await r.tick();
  assert.deepEqual(r.kinds(), ['print']);
});
const noSwap = { 'no plates left': [{ plates: 0 }, /no spare plates/], 'changer off': [{ cycler: false }, /not switched on/] };
for (const [name, [o, re]] of Object.entries(noSwap)) test(`no swap: ${name}`, async () => {
  const r = rig({ verdicts: ['occupied'], ...o }); await r.tick(); await r.tick(); const t = await r.tick();
  assert.deepEqual(r.starts, []); assert.match(t.state.alert, re);
});
test('no swap with a file that was changed', async () => {
  const r = rig({ verdicts: ['occupied'] }); writeFileSync(r.swap, SWAP + 'G28\n'); await r.tick(); await r.tick(); const t = await r.tick();
  assert.deepEqual(r.starts, []); assert.match(t.state.alert, /not the approved one/);
});
const notReady = { running: { state: 'RUNNING', idle: false }, paused: { state: 'PAUSE', idle: false }, 'wrong nozzle': { nozzleMm: 0.6 }, 'wrong filament': { trays: [{ slot: 1, type: 'PETG' }] }, 'empty slot': { trays: [] }, error: { error: 5 }, 'filament left in the head': { leftover: true }, warning: { seriousHms: 1 }, 'no card': { sdcard: false } };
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
test('a print that the printer itself ended stops until Resume when no spare plate can dump it', async () => {
  const a = rig({ plates: 0 }); await a.tick(); a.finish('FAILED'); let t = await a.tick(); assert.match(t.state.alert, /did not finish/);
  assert.equal(phase(t), 'failed'); await a.tick(); assert.deepEqual(a.kinds(), ['print']);
});
test('sliced file changed on disk is refused', async () => {
  const r = rig({ verdicts: ['unknown', 'clear'] }); await r.tick(); writeFileSync(join(r.cfg.stateDir, 'jobs', JOB.job_id, 'out.3mf'), 'other');
  const t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /changed/);
});
test('bad job files are refused', async () => {
  for (const job of [{ source_file: '../../etc/passwd' }, { job_id: '../x' }, { ams_lite: { target_slot: 9 } }, { mode: 'cloud' }]) { const r = rig({ job }); await r.tick(); const t = await r.tick(25); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /rejected/); }
});
test('Resume with nothing stopped leaves a running print alone', async () => {
  const r = rig({ plates: 0 }); await r.tick(); r.make().resume(); const t = await r.tick();
  assert.equal(t.state.jobs[JOB.job_id].phase, 'printing'); assert.ok(t.state.active);
  r.finish(); assert.equal((await r.tick()).state.jobs[JOB.job_id].phase, 'done');
});
test('the job is on record as printing before the start command goes out', async () => {
  const r = rig(), p = r.make(); let saved; r.printer.startJob = async (o) => { o.onSent(); saved = r.make().state; return { confirmed: true }; };
  await p.tick(); assert.equal(saved.jobs[JOB.job_id].phase, 'printing'); assert.ok(saved.active); assert.equal(saved.needPicture, true);
});
test('a printer that changed while the file was sent gets no start command', async () => {
  for (const [later, verdict, why] of [[{ trays: [] }, 'clear', /slot 1 is empty/]]) {
    const r = rig({ verdicts: [verdict] }); r.later = { ...r.now, ...later }; await r.tick(); const t = await r.tick();
    assert.deepEqual(r.starts, []); assert.match(t.state.alert, why); assert.equal(t.state.plates, 3); assert.equal(t.state.active, null);
  }
});
test('no print until the picture of the last print is taken, also after a failed one', async () => {
  const r = rig({ plates: 0, cycler: false }); r.noPicture = true; await r.tick(); r.finish('FAILED'); let t = await r.tick(); assert.equal(t.state.needPicture, true);
  writeFileSync(join(r.dir, 'Inbox', 'job.json'), JSON.stringify({ ...JOB, job_id: 'ZZ-2' })); r.make().resume();
  t = await r.tick(); assert.equal(r.starts.length, 1); assert.match(t.state.alert, /picture of the last print/);
  r.noPicture = false; t = await r.tick(); assert.equal(r.plate.remembered, 1); assert.equal(r.starts.length, 2); assert.equal(t.state.alert, '');
  const f = rig({ plates: 0, cycler: false }); await f.tick(); f.finish('FAILED'); await f.tick(); await f.tick(); assert.equal(f.plate.remembered, 1);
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
const printing = async (o) => { const r = rig({ plates: 0, ...o }); await r.tick(); assert.deepEqual(r.kinds(), ['print']); await r.tick(); await r.tick(); await r.tick(); return r; };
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
  r[broken] = false; await r.tick(); assert.match(r.line(JOB.job_id), /printed, finished/); r.make().setPlates(3); await r.tick(); assert.deepEqual(r.kinds(), ['print', 'swap'], 'plates were loaded');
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
  r.rest(); await r.tick(); r.finish(); await r.tick(); assert.match(r.line(JOB.job_id), /printed, finished/); assert.match(r.line('ZZ-2'), /printing/);
  r.make().setPlates(0); r.finish('FAILED'); await r.tick(); assert.match(r.line('ZZ-2'), /FAILED/); assert.match(r.page(), /spare plate count says 0/);
});
test('no plates left is on the status page too', async () => {
  const r = rig({ verdicts: ['occupied'], plates: 0 }); await r.tick(); await r.tick(); await r.tick();
  assert.match(r.page(), /Needs a person: .*no spare plates left/); assert.match(r.page(), /Spare plates: 0\. A job waits/);
});
test('a job whose filament is not loaded lets the next one go, and the phone hears of it after 20 minutes', async () => {
  const r = rig({ job: { filament: { type: 'PETG' } } }); r.send('ZZ-2'); let t = await r.tick();
  assert.equal(r.starts[0].name, 'ZZ-2.gcode.3mf'); assert.match(r.line(JOB.job_id), /waiting: slot 1 holds PLA, job needs PETG/); assert.equal(t.state.alert, '');
  r.rest(); await r.tick(); r.finish(); t = await r.tick(30); assert.match(t.state.alert, /slot 1 holds PLA, job needs PETG/);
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

test('no live print while the watch has never seen strands with this camera', async () => {
  const r = rig({ seen: false }); await r.tick(); const t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /never been shown to see loose strands/);
});

test('an old plate on the front of the printer is pushed off once, and only then does the next print start', async () => {
  const r = await underway(); r.fronts = ['occupied', 'clear']; r.rest(); await r.tick(); r.finish(); const t = await r.tick();
  assert.deepEqual(r.steps.map((s) => s.match(/Y[\d.]+/g).join()), ['Y180,Y186.5', 'Y171.5', 'Y0'], 'and the bed goes back to where the swap left it');
  assert.ok(r.steps.every((s) => !/[XZ]\d|G28|M1[049]/.test(s))); assert.equal(t.state.hold, null); assert.equal(t.state.plates, 2); assert.deepEqual(r.kinds(), ['print', 'print']);
});
test('an old plate that stays, or that the camera cannot judge, stops everything', async () => {
  for (const [fronts, steps, why] of [[['occupied', 'occupied'], 3, /stuck on the front of the printer, also after/], [['occupied', 'unknown'], 3, /cannot tell/], [['unknown'], 0, /cannot tell/]]) {
    const r = await underway(); r.fronts = [...fronts]; r.finish(); const t = await r.tick();
    assert.match(t.state.hold.why, why); assert.equal(r.steps.length, steps); assert.equal(t.state.plates, 2);
    await r.tick(); await r.tick(); assert.equal(r.steps.length, steps, 'never pushed twice'); assert.deepEqual(r.kinds(), ['print']);
  }
  const lost = await underway(); lost.fronts = ['occupied']; lost.finish(); lost.now.homed = false; lost.now.known = 0;
  assert.match((await lost.tick()).state.hold.why, /could not be pushed off: .*position.* sees the front empty/); assert.equal(lost.steps.length, 0);
  const cut = await underway(); cut.fronts = ['occupied', 'occupied']; cut.lostLine = true; cut.finish(); assert.match((await cut.tick()).state.hold.why, /connection to the printer was lost.* still there/);
});
test('without a look at the front there is no swap, and no print that ends in one', async () => {
  const r = rig(); r.plate.front = false; const t = await r.tick(); assert.deepEqual(r.starts, []); assert.match(t.state.alert, /empty front of the printer/);
  const none = rig({ plates: 0 }); none.plate.front = false; await none.tick(); assert.deepEqual(none.kinds(), ['print'], 'a print that keeps its plate needs none');
});
test('a file the printer took but never ran counts as nothing: no plate used, not printed, nothing after it', async () => {
  for (const state of ['IDLE', 'FINISH']) {
    const r = rig(), start = r.printer.startJob; r.printer.startJob = async (o) => { await start(o); r.now = { ...r.now, state, idle: true }; return { confirmed: false }; };
    await r.tick(); r.send('ZZ-2'); await r.tick(); const t = await r.tick();
    assert.match(t.state.hold.why, /never seen running it.*off and on/); assert.notEqual(phase(t), 'done'); assert.equal(t.state.plates, 3); assert.equal(r.ends, 0);
    await r.tick(); assert.deepEqual(r.kinds(), ['print']);
  }
});
test('a plate swap that never ends is said out loud', async () => {
  const r = await underway(); r.rest(0); await r.tick(); assert.equal((await r.tick(9)).state.alert, ''); const t = await r.tick();
  assert.match(t.state.alert, /its plate swap has not/); assert.deepEqual(r.kinds(), ['print']);
});
test('near its end a print gets one look at a time, so the end is not missed', async () => {
  const r = await underway(); r.looks = 0; await r.tick(); assert.equal(r.looks, r.cfg.watch.looks);
  r.looks = 0; r.now = { ...r.now, remainingMin: 3 }; await r.tick(); assert.equal(r.looks, 1);
});
test('passes follow each other while a print runs, not while it is paused, stopped or over', async () => {
  const r = rig(), more = (s = r.now) => r.make().more(s); assert.equal(more(), false);
  const { status } = await r.tick(); assert.equal(more(status), true, 'just sent, by the status from before'); await r.tick(); await r.tick();
  assert.equal(more(), true); assert.equal(more(null), false); assert.equal(more({ ...r.now, state: 'PAUSE' }), false); assert.equal(more({ ...r.now, state: 'FINISH' }), false);
  r.finish(); await r.tick(); assert.equal(more(), false);
});
test('the loop keeps a short gap, and ends itself only far from the end of a print', async () => {
  let t = 0, n = 0; const waits = [], run = (left, stop) => { t = n = 0; waits.length = 0; return keepUp(async () => { n++; t += n % 2 ? 90000 : 1000; return { more: n < stop, leftMin: left(t) }; }, { maxMs: 3600000, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } }); };
  await run(() => 60, 4); assert.deepEqual(waits, [3000, 11000, 3000]);
  await run(() => 60, 1e4); assert.ok(t > 3600000 && t < 3800000); await run((at) => (at < 7200000 ? 10 : 0), 200); assert.equal(n, 200);
});

test('a cancelled or failed print auto-ejects its plate when spare plates are loaded', async () => {
  const r = rig(); r.send('ZZ-2'); await r.tick();
  r.finish('FAILED'); let t = await r.tick();
  assert.equal(t.state.hold, null); assert.deepEqual(r.kinds(), ['print', 'swap']);
  await r.tick(4); t = await r.tick();
  assert.deepEqual(r.kinds(), ['print', 'swap', 'print']); assert.equal(t.state.plates, 2);
});

test('lost position with unsure camera auto-recovers via FIND when print footprint clearly misses the corner', async () => {
  const r = rig(); r.bounds = { minX: 40, maxX: 140, minY: 40, maxY: 130 };
  r.cornerSeen = 'unknown'; await r.tick();
  r.finish('FAILED'); r.now.homed = false; r.now.known = 0;
  const t = await r.tick();
  assert.equal(t.state.hold, null);
  assert.equal(r.corners, 3, 'retried corner look before using footprint');
  assert.equal(r.steps.length, 5); assert.match(r.steps[2], /^G28 Z P0 T300/);
  assert.deepEqual(r.kinds(), ['print', 'swap']);
});

test('lost position with unsure camera still holds when print footprint overlaps the FIND corner', async () => {
  const r = rig(); r.bounds = { minX: 10, maxX: 150, minY: 40, maxY: 165 };
  r.cornerSeen = 'unknown'; await r.tick();
  r.finish('FAILED'); r.now.homed = false; r.now.known = 0;
  const t = await r.tick();
  assert.ok(t.state.hold); assert.match(t.state.alert, /footprint overlaps the corner/);
  assert.deepEqual(r.kinds(), ['print']);
});

test('lost position still holds when camera confidently sees something in the corner, even if footprint misses it', async () => {
  const r = rig(); r.bounds = { minX: 40, maxX: 140, minY: 40, maxY: 130 };
  r.cornerSeen = 'occupied'; await r.tick();
  r.finish('FAILED'); r.now.homed = false; r.now.known = 0;
  const t = await r.tick();
  assert.ok(t.state.hold); assert.match(t.state.alert, /does not show the corner empty/);
  assert.deepEqual(r.kinds(), ['print']);
});

test('corner check retries when a hand passes across the corner', async () => {
  const { r, t } = await lost({}, { cornerSeen: ['occupied', 'clear'] });
  assert.equal(t.state.hold, null); assert.equal(r.corners, 2);
  assert.deepEqual(r.kinds(), ['swap']);
});

test('transient unknown plate check right after a swap retries and continues without holding', async () => {
  const r = rig({ verdicts: ['clear', 'unknown', 'clear'] });
  await r.tick(); r.rest(); await r.tick(); r.finish();
  const t = await r.tick();
  assert.equal(t.state.hold, null); assert.equal(t.state.plates, 2);
});

test('auto-teach adds a reference after a clean swap (gone + arrived clear + no error)', async () => {
  const r = rig({ verdicts: ['clear', 'clear'] });
  await r.tick(); r.rest(); await r.tick(); r.finish();
  const t = await r.tick();
  assert.equal(t.state.hold, null);
  assert.equal(r.plate.taught, 1);
});

test('auto-teach never adds a reference on a faulted swap', async () => {
  const { r } = await lost({ status: {} }, { lostLine: true });
  for (let i = 0; i < 3; i++) await r.tick(5);
  assert.equal(r.plate.taught, 0);
});

test('auto-teach never adds a reference when the old plate is not gone', async () => {
  for (const fronts of [['occupied', 'occupied'], ['unknown']]) {
    const r = await underway(); r.fronts = [...fronts]; r.finish();
    const t = await r.tick();
    assert.ok(t.state.hold);
    assert.equal(r.plate.taught, 0);
  }
});

test('auto-teach never adds a reference on a mis-seated or unsure arrival', async () => {
  for (const second of ['occupied', 'unknown']) {
    const r = rig({ verdicts: ['clear', second] });
    await r.tick(); r.rest(); await r.tick(); r.finish();
    const t = await r.tick();
    assert.ok(t.state.hold);
    assert.equal(r.plate.taught, 0);
  }
});

test('auto-teach never adds a reference when the printer reports an error after the swap', async () => {
  const r = rig({ verdicts: ['clear', 'clear'] });
  await r.tick(); r.rest(); await r.tick(); r.finish(); r.now.error = 5;
  const t = await r.tick();
  assert.ok(t.state.hold);
  assert.equal(r.plate.taught, 0);
});

test('post-swap front check waits up to 30 min when occluded by a person/motion, then proceeds and teaches once clear', async () => {
  const r = rig({ verdicts: ['clear', 'clear'] });
  writeFileSync(join(r.dir, 'Inbox', 'part.stl'), 'x');
  r.send('ZZ-2');
  r.fronts = [
    { verdict: 'unknown', away: true, why: 'camera or bed is not where it was when the check was set up' },
    { verdict: 'unknown', away: true, why: 'camera or bed is not where it was when the check was set up' },
    'clear',
  ];
  await r.tick(); r.rest(); await r.tick(); r.finish();
  let t = await r.tick();
  assert.equal(t.state.hold, null, 'does not hard-hold while occluded');
  assert.equal(r.plate.taught, 0, 'does not teach while occluded');
  assert.match(t.state.alert, /Waiting to verify the plate swap/);
  t = await r.tick(10);
  assert.equal(t.state.hold, null, 'still waiting within 30 min');
  assert.equal(r.plate.taught, 0);
  t = await r.tick(5);
  assert.equal(t.state.hold, null, 'recovers once clear');
  assert.equal(r.plate.taught, 1, 'auto-teaches once confirmed gone + arrived clear');
  assert.deepEqual(r.kinds(), ['print', 'print'], 'next job starts automatically');
});

test('post-swap occlusion hard-holds after 30 minutes and never teaches', async () => {
  const occ = { verdict: 'unknown', why: 'something is in view near the plate' };
  const r = rig({ verdicts: ['clear', occ] });
  await r.tick(); r.rest(); await r.tick(); r.finish();
  let t = await r.tick();
  assert.equal(t.state.hold, null); assert.equal(r.plate.taught, 0);
  t = await r.tick(20);
  assert.equal(t.state.hold, null); assert.equal(r.plate.taught, 0);
  t = await r.tick(15);
  assert.ok(t.state.hold, 'hard-holds after 30 min window');
  assert.equal(r.plate.taught, 0, 'never teaches when hard-held');
});

test('fresh plate occluded unknown waits up to 30 min then holds, while confident occupied holds immediately (#45)', async () => {
  const occ = { verdict: 'unknown', why: 'something is in view near the plate' };
  const r = rig({ verdicts: ['clear'] });
  await r.tick(); r.rest(); await r.tick(); r.finish(); await r.tick();
  r.verdicts.splice(0, r.verdicts.length, occ, occ, 'clear'); r.checks = 0;
  writeFileSync(join(r.dir, 'Inbox', 'part.stl'), 'x');
  r.send('ZZ-2');
  let t = await r.tick();
  assert.equal(t.state.hold, null);
  assert.match(t.state.alert, /temporarily unclear/);
  t = await r.tick(5);
  assert.equal(t.state.hold, null);
  // Clears before 30 min -> starts next print without manual resume
  t = await r.tick(2);
  assert.equal(t.state.hold, null);
  assert.equal(r.starts.length, 2);

  // Confident occupied on fresh plate still holds immediately
  const bad = rig({ verdicts: ['clear'] });
  await bad.tick(); bad.rest(); await bad.tick(); bad.finish(); await bad.tick();
  bad.verdicts.splice(0, bad.verdicts.length, 'occupied'); bad.checks = 0;
  writeFileSync(join(bad.dir, 'Inbox', 'part.stl'), 'x');
  bad.send('ZZ-2');
  t = await bad.tick();
  assert.ok(t.state.hold, 'confident occupied on fresh plate must hold');
  assert.match(t.state.hold.why, /new plate did not pass the check/);
});
