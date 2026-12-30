import test from 'node:test';
import assert from 'node:assert/strict';
import { PlateCheck, judge, combine, frameFor } from '../src/vision.js';
import { config, scene, PLATE } from './helpers.js';

const view = { plate: PLATE }, refs = [scene({ seed: 2 }), scene({ seed: 3, light: 0.75 })];
const part = (o = {}) => ({ x: 160, y: 110, r: 12, rgb: [200, 60, 50], ...o });

test('empty plate is clear, in normal and dimmer light', () => {
  for (const light of [1, 0.9, 0.75, 1.15]) assert.equal(judge(scene({ seed: 9, light }), view, refs).verdict, 'clear', `light ${light}`);
});
test('parts are seen: bright, dark on dark, small, at the edge', () => {
  for (const p of [part(), part({ rgb: [22, 22, 24] }), part({ r: 6 }), part({ x: 105, y: 140 }), part({ rgb: [110, 104, 92] })]) assert.equal(judge(scene({ seed: 5, part: p }), view, refs).verdict, 'occupied', JSON.stringify(p));
});
test('a tiny scrap is never called clear', () => assert.notEqual(judge(scene({ part: part({ r: 3 }) }), view, refs).verdict, 'clear'));
test('dark, blank, moved and foreign pictures are unknown', () => {
  assert.equal(judge(scene({ light: 0.1 }), view, refs).verdict, 'unknown');
  assert.equal(judge(Buffer.alloc(refs[0].length, 120), view, refs).verdict, 'unknown');
  assert.equal(judge(scene({ shift: 14 }), view, refs).verdict, 'unknown');
});
test('a bed with no plate on it is never clear, whatever its color and light', () => {
  // Corners marked a little inside the plate, so its edges give nothing away.
  const inside = { plate: PLATE.map(([x, y]) => [0.5 + (x - 0.5) * 0.9, 0.6 + (y - 0.6) * 0.9]) };
  for (const light of [0.7, 1, 1.2]) {
    assert.equal(judge(scene({ seed: 9, light }), inside, refs).verdict, 'clear', `the plate ${light}`);
    for (const plate of [[30, 30, 32], [45, 42, 38], [90, 85, 74], [140, 140, 140], [60, 80, 120], [150, 120, 60]]) assert.notEqual(judge(scene({ seed: 9, light, plate }), inside, refs).verdict, 'clear', `${plate} ${light}`);
  }
});
test('a plate that still looks like the finished print is not clear', () => {
  assert.equal(judge(scene({ seed: 8 }), view, refs, scene({ seed: 12 })).verdict, 'unknown');
  assert.equal(judge(scene({ seed: 8 }), view, refs, scene({ seed: 12, part: part() })).verdict, 'clear');
});
test('pictures must agree', () => {
  assert.equal(combine([]).verdict, 'unknown');
  assert.equal(combine([{ verdict: 'clear' }, { verdict: 'occupied' }]).verdict, 'unknown');
  assert.equal(combine([{ verdict: 'clear' }, { verdict: 'unknown' }]).verdict, 'unknown');
});

const samples = (view = 'plate') => [
  ...Array.from({ length: 6 }, (_, i) => ({ name: `c${i}`, view, label: 'clear', img: scene({ seed: 20 + i }) })),
  ...Array.from({ length: 10 }, (_, i) => ({ name: `o${i}`, view, label: 'occupied', img: scene({ seed: 40 + i, part: part({ x: 120 + i * 8, rgb: i % 2 ? [22, 22, 24] : [220, 220, 215] }) }) })),
  ...Array.from({ length: 3 }, (_, i) => ({ name: `m${i}`, view, label: 'missing', img: scene({ seed: 60 + i, plate: [150, 150, 155] }) })),
];
function setUp(grab) {
  const p = new PlateCheck(config(), { grab });
  refs.forEach((r) => p.addReference('plate', r, PLATE));
  return p;
}
test('not usable until proven, and new reference pictures undo the proof', () => {
  const p = setUp();
  assert.equal(p.ready, false);
  assert.equal(p.prove(samples().slice(0, 8)).ok, false);
  assert.equal(p.prove(samples()).ok, true);
  assert.equal(p.ready, true);
  p.addReference('plate', scene({ seed: 4 }));
  assert.equal(p.ready, false);
});
test('one part mistaken for a clear plate fails the proof', () => {
  const s = samples(); s.push({ name: 'missed', view: 'plate', label: 'occupied', img: scene({ seed: 77 }) });
  const r = setUp().prove(s);
  assert.equal(r.ok, false); assert.match(r.problems.join(), /called a plate with a part on it clear/);
});
test('the proof needs pictures with no plate, and fails when one is called clear', () => {
  const s = samples(), p = setUp();
  assert.match(p.prove(s.filter((x) => x.label !== 'missing')).problems.join(), /no plate on the bed/); assert.equal(p.ready, false);
  s.push({ name: 'bare', view: 'plate', label: 'missing', img: scene({ seed: 78 }) });
  assert.match(p.prove(s).problems.join(), /called a bed with no plate clear/); assert.equal(p.ready, false);
  p.setup.proven = true; assert.equal(p.ready, false, 'a proof from before this was asked for');
});
test('camera offline is unknown', async () => assert.equal((await setUp(async () => { throw new Error('off'); }).check()).verdict, 'unknown'));
test('second view covers an offline first view, but a disagreement is unknown', async () => {
  let tapo = () => scene({ seed: 6 }), own = () => scene({ seed: 7 });
  const p = setUp(async (v) => (v === 'plate' ? tapo() : own()));
  refs.forEach((r) => p.addReference('printer', r, PLATE));
  assert.equal((await p.check()).verdict, 'clear');
  own = () => scene({ part: part() });
  assert.equal((await p.check()).verdict, 'unknown');
  tapo = () => { throw new Error('off'); };
  assert.equal((await p.check()).verdict, 'occupied');
});

test('the check zooms in on a plate that is small in the picture', () => {
  const corners = [[0.39, 0.63], [0.49, 0.59], [0.55, 0.69], [0.44, 0.73]], { box, plate } = frameFor(corners);
  assert.ok(box[2] < 0.35, `box ${box}`);
  plate.forEach(([x, y], i) => { assert.ok(Math.abs(box[0] + x * box[2] - corners[i][0]) < 1e-9); assert.ok(Math.abs(box[1] + y * box[2] - corners[i][1]) < 1e-9); });
  const edge = frameFor([[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]]).box; assert.deepEqual(edge.slice(0, 2), [0, 0]);
  assert.deepEqual(frameFor(corners, box).box, box);
  assert.throws(() => frameFor([[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]], box), /outside/);
});
test('each empty picture can carry its own corners, for a bed that slides', () => {
  const lower = PLATE.map(([x, y]) => [x, y + 0.02]), seen = [], c = new PlateCheck(config(), { grab: async (n, box) => (seen.push(box), scene({ seed: 9 })) });
  c.addReference('plate', scene({ seed: 2 }), lower, [0.1, 0.1, 0.5]); c.addReference('plate', scene({ seed: 3 }), PLATE);
  assert.deepEqual(c.setup.views.plate.plates, [lower, PLATE]); assert.deepEqual(c.setup.views.plate.box, [0.1, 0.1, 0.5]);
  assert.throws(() => new PlateCheck(config(), { grab: async () => scene() }).addReference('plate', scene()), /corners/);
});
