import test from 'node:test';
import assert from 'node:assert/strict';
import { PlateCheck, judge, combine } from '../src/vision.js';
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
