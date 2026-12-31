import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickSlot, readColor, colorName } from '../src/filament.js';
import { parseJob } from '../src/job.js';
import { normalize } from '../src/printer.js';
import { rig } from './rig.js';
import { JOB } from './helpers.js';

const T = (slot, type, color = '', left = -1) => ({ slot, type, color, brand: '', left, weight: 1000 });
const want = (filament, slot) => ({ filament: { type: 'PLA', ...filament }, ams_lite: slot ? { target_slot: slot } : undefined });
const BLUE = '1448C8FF', RED = 'D21E23FF', BLACK = '000000FF';

test('colors: everyday names, hex codes and what the printer reports', () => {
  assert.equal(readColor('Grey').name, 'gray'); assert.equal(readColor('#1448c8').name, 'blue'); assert.equal(readColor('clear').name, 'clear');
  for (const bad of ['sparkly', '', undefined, '#12']) assert.equal(readColor(bad), null);
  assert.equal(colorName(BLUE), 'blue (#1448C8)'); assert.equal(colorName(''), 'color not known');
});
test('the slot follows the type, then the color, then what is left', () => {
  const trays = [T(1, 'PLA', BLACK), T(2, 'PETG', BLUE), T(3, 'PLA', BLUE), T(4, 'PLA', RED)];
  assert.equal(pickSlot(want({ color: 'blue' }), trays).slot, 3); assert.equal(pickSlot(want({ type: 'PETG' }), trays).slot, 2); assert.equal(pickSlot(want({ color: 'red' }), trays).slot, 4);
  const near = pickSlot(want({ color: 'white' }), trays); assert.ok(near.slot); assert.match(near.why, /nothing white is loaded/);
  assert.match(pickSlot(want({ color: 'white', color_only: true }), trays).none, /no slot holds white PLA/);
  assert.match(pickSlot(want({ type: 'ABS' }), trays).none, /no slot holds ABS/);
  assert.equal(pickSlot(want({}, 1), trays).slot, 1, 'a named slot is kept'); assert.match(pickSlot(want({}, 1), trays, { skip: { 1: 'ran out' } }).none, /slot 1 ran out/);
});
test('not always slot 1: the spool that gave least, or that surely has enough, goes first', () => {
  const trays = [T(1, 'PLA', BLUE), T(2, 'PLA', BLUE), T(3, 'PLA', BLUE)];
  assert.equal(pickSlot(want({}), trays, { used: { 1: 40, 2: 10 } }).slot, 3); assert.equal(pickSlot(want({}), trays, { used: { 1: 40, 2: 10, 3: 20 } }).slot, 2);
  const low = [T(1, 'PLA', BLUE, 2), T(2, 'PLA', BLUE, 60)];
  assert.equal(pickSlot(want({}), low, { grams: 30 }).slot, 2); assert.match(pickSlot(want({}), [low[0]], { grams: 30 }).none, /enough PLA left/);
  assert.equal(pickSlot(want({}), [T(1, 'PLA', BLUE, 5), T(2, 'PLA', BLUE)], { grams: 20, rest: 100, used: { 2: 300 } }).slot, 2, 'enough for the whole set');
  const p = pickSlot(want({}), trays, { skip: { 1: 'ran out', 3: 'is stuck' } }); assert.equal(p.slot, 2); assert.match(p.why, /slot 1 ran out; slot 3 is stuck/);
});
test('the job file: slot may be left out, wrong colors and sets are refused', () => {
  const p = (o) => parseJob(JSON.stringify({ ...JOB, ams_lite: undefined, ...o }));
  assert.ok(p({}).ok); assert.ok(p({ filament: { type: 'PLA', color: 'grey' }, set: { id: 'box-1', plate: 2, of: 2 } }).ok);
  for (const bad of [{ ams_lite: { target_slot: 5 } }, { filament: { type: 'PLA', color: 'sparkly' } }, { filament: { type: 'PLA', color_only: true } }, { set: {} }, { set: null }, { set: { id: 'box-1', plate: 3, of: 2 } }, { set: { id: '../x', plate: 1, of: 2 } }, { set: { id: 'box-1', plate: 1, of: 1 } }]) assert.equal(p(bad).ok, false, JSON.stringify(bad));
});
test('what the printer says about a slot is no fault of the printer itself', () => {
  const n = (o) => normalize({ gcode_state: 'PAUSE', ...o });
  let s = n({ hms: [{ attr: 0x12002200, code: 0x00020001 }] }); assert.deepEqual(s.badSlots, [3]); assert.equal(s.seriousHms, 0);
  s = n({ hms: [{ attr: 0x12002200, code: 0x00030001 }, { attr: 0x05000100, code: 0x00020001 }, { attr: 0x12008000, code: 0x00020001 }] }); assert.deepEqual(s.badSlots, []); assert.equal(s.seriousHms, 2);
  assert.equal(n({ print_error: 0x12008011 }).feed, 'ran out'); assert.equal(n({ print_error: 0x12008011 }).error, 0x12008011);
  assert.equal(n({ print_error: 0x12008015 }).feed, '', 'stuck in the print head: another slot cannot help'); assert.equal(n({ print_error: 0x03008011 }).feed, '');
  const head = (sensor, tray) => n({ hw_switch_state: sensor, ams: { tray_now: tray } }).leftover;
  assert.equal(head(1, '255'), true, 'filament in the head and no slot loaded: a broken piece'); assert.equal(head(1, '2'), false); assert.equal(head(0, '255'), false); assert.equal(n({}).leftover, false);
});

const phase = (t, id) => t.state.jobs[id].phase, SLOTS = [T(1, 'PLA', BLUE), T(2, 'PLA', RED), T(3, 'PLA', BLUE), T(4, 'PETG', BLACK)];
const open = { ams_lite: undefined };
const plate = (n, of = 3, o = {}) => ({ ...open, set: { id: 'box', plate: n, of }, ...o });
const result = (r, id) => JSON.parse(readFileSync(join(r.dir, 'Done', `${id}.result.json`), 'utf8'));
const set = (o = {}, of = 3) => { const r = rig({ status: { trays: SLOTS }, job: { job_id: 'P-1', ...plate(1, of) }, ...o }); for (let n = 2; n <= of; n++) r.send(`P-${n}`, plate(n, of)); return r; };
// The print now running ends. bad: with loose strands on the plate.
const end = async (r, bad) => { await r.tick(); r.rest(); r.loose = bad ? 3 : 0; await r.tick(); r.loose = 0; r.finish(); return r.tick(); };
const order = (r) => r.starts.map((s) => /ariadne-(P-\d|[A-Z]+-\d)/.exec(s.title)[1]);

test('an open slot: Ariadne picks it, sends it, and writes down why', async () => {
  const r = rig({ status: { trays: SLOTS }, job: { ...open, filament: { type: 'PLA', color: 'red' } } }); await r.tick();
  assert.equal(r.starts[0].slot, 2); assert.match(r.line(JOB.job_id), /from slot 2 \(PLA, red .*the job asks for red/);
  const t = await end(r); assert.equal(phase(t, JOB.job_id), 'done');
  const out = result(r, JOB.job_id); assert.equal(out.result, 'printed'); assert.equal(out.prints[0].slot, 2); assert.match(out.prints[0].slot_why, /red/);
});
test('two single jobs do not both take slot 1', async () => {
  const r = rig({ status: { trays: SLOTS }, job: { ...open, filament: { type: 'PLA', color: 'blue' } } }); await r.tick(); r.send('ZZ-2', { ...open, filament: { type: 'PLA', color: 'blue' } }); await end(r);
  assert.deepEqual(r.starts.map((s) => s.slot), [1, 3]);
});
test('jobs that name no color move from slot to slot, also when a file does not say how much it uses', async () => {
  for (const grams of [12.79, null]) {
    const r = rig({ status: { trays: SLOTS.map((t) => ({ ...t, type: 'PLA' })) }, job: { ...open, filament: { type: 'PLA' } }, plates: 5 }); r.grams = grams; await r.tick();
    r.send('ZZ-2', { ...open, filament: { type: 'PLA' } }); await end(r); r.send('ZZ-3', { ...open, filament: { type: 'PLA' } }); await end(r);
    assert.equal(new Set(r.starts.map((s) => s.slot)).size, 3, String(grams));
  }
});
test('a plate of a set that the camera missed stops the set until someone has looked', async () => {
  const r = set({ plates: 5 }); await r.tick(); r.rest(0); await r.tick(); r.finish(); let t = await r.tick();
  assert.equal(phase(t, 'P-1'), 'unseen'); assert.match(t.state.alert, /P-1 was dumped before/); await r.tick(); assert.deepEqual(order(r), ['P-1']);
  r.make().resume(); await r.tick(); await end(r); t = await end(r); assert.deepEqual(order(r), ['P-1', 'P-2', 'P-3']); assert.match(r.page(), /box: 2 of 3 printed/);
});
test('a set waits until every plate is there, then prints in order from one slot', async () => {
  const r = rig({ status: { trays: SLOTS }, job: { job_id: 'P-1', ...plate(1) } }); r.send('P-3', plate(3)); let t = await r.tick(); t = await r.tick(11);
  assert.deepEqual(r.starts, []); assert.match(r.line('P-1'), /still needs plate 2/); assert.match(r.page(), /box: 0 of 3 printed\..*plate 2 NOT SENT YET/); assert.equal(t.state.alert, '');
  t = await r.tick(10); assert.match(t.state.alert, /still needs plate 2/);
  r.send('P-2', plate(2)); await r.tick(); await end(r); await end(r); t = await end(r);
  assert.deepEqual(order(r), ['P-1', 'P-2', 'P-3']); assert.deepEqual(new Set(r.starts.map((s) => s.slot)).size, 1); assert.equal(t.state.alert, ''); assert.match(r.page(), /box: 3 of 3 printed/);
  assert.equal(t.messages.filter((m) => m.event === 'set_done').length, 1); assert.equal((await r.tick()).messages.filter((m) => m.event === 'set_done').length, 0);
});
test('a plate fails in the middle: it is dumped, the others go on, and it is printed once more at the end with a brim', async () => {
  const r = set({ plates: 5 }); await r.tick(); await end(r); let t = await end(r, true);
  assert.equal(phase(t, 'P-2'), 'ready'); assert.match(r.line('P-2'), /printed again, because loose strands/); assert.match(r.page(), /plate 2 waiting to be printed again/); assert.equal(result(r, 'P-2').result, 'will be printed again');
  await end(r); assert.deepEqual(order(r), ['P-1', 'P-2', 'P-3', 'P-2']); assert.equal(r.sliced.at(-1).brim, 'outer'); assert.equal(r.sliced.length, 4);
  t = await end(r); assert.equal(phase(t, 'P-2'), 'done'); assert.equal(result(r, 'P-2').prints.length, 2); assert.equal(t.state.hold, null); assert.match(r.page(), /box: 3 of 3 printed/); assert.equal(t.state.plates, 1);
});
test('a plate that fails twice is left, and its set says so', async () => {
  const r = set({ plates: 5 }); await r.tick(); await end(r); await end(r, true); await end(r); let t = await end(r, true);
  assert.equal(phase(t, 'P-2'), 'failed'); assert.match(t.state.alert, /box is finished, but 2 of 3 plates came out. Look at plate 2/); await r.tick(); assert.equal(r.starts.length, 4);
  t = await r.tick(25); assert.equal(t.state.alert, '');
});
test('two plates of a set in a row fail: it stops with a warning', async () => {
  const r = set({ plates: 5 }); await r.tick(); await end(r, true); const t = await end(r, true); assert.match(t.state.alert, /2 prints in a row failed/); await r.tick(); assert.equal(r.starts.length, 2);
});
test('a single print that failed is not tried again by itself', async () => { const r = rig(); await r.tick(); const t = await end(r, true); assert.equal(phase(t, JOB.job_id), 'failed'); await r.tick(); assert.equal(r.starts.length, 1); });
test('a set keeps its color, and waits rather than change it', async () => {
  const r = set({ status: { trays: [T(1, 'PLA', BLUE), T(2, 'PLA', RED)] } }); await r.tick(); assert.equal(r.starts[0].slot, 1);
  r.now.trays = [T(1, ''), T(2, 'PLA', RED)]; let t = await end(r); assert.equal(r.starts.length, 1); assert.match(r.line('P-2'), /started in blue/);
  r.now.trays = [T(1, ''), T(2, 'PLA', RED), T(3, 'PLA', BLUE)]; t = await r.tick(); assert.equal(r.starts[1].slot, 3); assert.equal(t.state.hold, null);
});
test('plates that name their own colors get them', async () => {
  const r = rig({ status: { trays: SLOTS }, job: { job_id: 'P-1', ...plate(1, 2, { filament: { type: 'PLA', color: 'blue' } }) } }); r.send('P-2', plate(2, 2, { filament: { type: 'PLA', color: 'red' } }));
  await r.tick(); await end(r); assert.deepEqual(r.starts.map((s) => s.slot), [1, 2]);
});
test('a plate number sent twice, or another count, is refused', async () => {
  const r = set({}, 2); r.send('X-9', plate(2, 2)); r.send('Y-9', plate(1, 4)); const t = await r.tick();
  assert.equal(phase(t, 'X-9'), 'rejected'); assert.match(r.line('X-9'), /already sent as P-2/); assert.match(r.line('Y-9'), /was sent as 2 plates/); assert.deepEqual(order(r), ['P-1']);
});
test('other jobs do not cut into a set', async () => {
  const r = set({ plates: 5 }); await r.tick(); r.send('AA-1', open); await end(r); await end(r); await end(r); assert.deepEqual(order(r), ['P-1', 'P-2', 'P-3', 'AA-1']);
});

const trouble = (r, o = {}) => { r.now = { ...r.now, state: 'PAUSE', layer: 12, badSlots: [r.starts.at(-1).slot], feed: '', ...o }; };
const calm = (r) => { r.now = { ...r.now, badSlots: [], feed: '', error: 0 }; };
test('a slot runs out halfway: after a few minutes the print starts over from another slot on a new plate', async () => {
  const r = rig({ status: { trays: SLOTS }, job: { ...open, filament: { type: 'PLA', color: 'blue' } } }); await r.tick(); await r.tick(); trouble(r, { feed: 'ran out' });
  let t = await r.tick(); assert.match(t.state.alert, /slot 1 ran out. It starts over from slot 3/); assert.equal(r.stops, 0);
  await r.tick(5); assert.equal(r.stops, 1); calm(r); t = await r.tick(); assert.deepEqual(r.kinds(), ['print', 'swap']); t = await r.tick(5); for (let i = 0; i < 3 && r.kinds().at(-1) !== 'print'; i++) t = await r.tick();
  assert.equal(r.starts.at(-1).slot, 3); assert.equal(t.state.plates, 2); assert.match(r.page(), /Slot 1: .*SKIPPED: it ran out/);
  t = await end(r); assert.equal(phase(t, JOB.job_id), 'done'); assert.equal(result(r, JOB.job_id).prints[0].why, 'slot 1 ran out');
});
test('a slot that never fed: the plate is still empty, so it stays', async () => {
  const r = rig({ status: { trays: SLOTS }, job: open }); await r.tick(); trouble(r, { feed: 'did not feed', layer: 0 }); await r.tick(); await r.tick(5); calm(r); r.end = 'clear'; await r.tick(); await r.tick();
  assert.deepEqual(r.kinds(), ['print', 'print']); assert.notEqual(r.starts[1].slot, r.starts[0].slot); assert.equal(r.make().state.plates, 3);
});
test('no other slot will do, or someone put it right: the print is left alone', async () => {
  const r = rig({ status: { trays: [T(1, 'PLA', BLUE), T(4, 'PETG', BLUE)] }, job: open }); await r.tick(); trouble(r, { feed: 'ran out' }); await r.tick(); let t = await r.tick(20); assert.equal(r.stops, 0); assert.match(t.state.alert, /Put its filament right/);
  const g = rig({ status: { trays: SLOTS }, job: open }); await g.tick(); trouble(g, { feed: 'ran out' }); await g.tick(4); calm(g); g.now.state = 'RUNNING'; await g.tick(); trouble(g, { feed: 'ran out' }); await g.tick(4); assert.equal(g.stops, 0);
  const n = rig({ status: { trays: SLOTS } }); await n.tick(); trouble(n, { feed: 'ran out' }); await n.tick(); await n.tick(20); assert.equal(n.stops, 0, 'the job named its slot');
  const h = rig({ status: { trays: SLOTS }, job: open }); await h.tick(); h.now.state = 'PAUSE'; await h.tick(); t = await h.tick(20); assert.equal(h.stops, 0); assert.match(t.state.alert, /The printer is paused/);
});
test('a pause says what the printer reports, and is left alone', async () => {
  for (const [error, text] of [[0x12008015, /stuck or broken in the print head.*by hand \(code 1200-8015\)/], [0x03008015, /reports a fault \(code 0300-8015\)/], [0, /^The printer is paused\.$/]]) {
    const r = rig({ status: { trays: SLOTS }, job: open }); await r.tick(); Object.assign(r.now, { state: 'PAUSE', error }); await r.tick(); const t = await r.tick(20);
    assert.match(t.state.alert, text); assert.equal(r.stops, 0); assert.equal(r.starts.length, 1);
  }
});
test('a slot in trouble counts again with another spool, or on Resume', async () => {
  const r = rig({ status: { trays: SLOTS } }); const p = r.make(); p.state.bad = { 1: { why: 'ran out', spool: `PLA|${BLUE}|` } }; p.save(); await r.tick(); assert.match(r.line(JOB.job_id), /slot 1 ran out/); assert.deepEqual(r.starts, []);
  r.make().resume(); await r.tick(); assert.equal(r.starts.length, 1);
  const q = rig({ status: { trays: SLOTS } }), k = q.make(); k.state.bad = { 1: { why: 'ran out', spool: 'PLA|OLD|' } }; k.save(); await q.tick(); assert.equal(q.starts.length, 1);
});
test('the page says when more prints wait than plates are loaded', async () => { const r = set({ plates: 1 }, 4); await r.tick(); assert.match(r.page(), /3 prints are waiting, more than the loaded plates/); });
