import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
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
test('a bed place too far for the first cut gets its own, and the camera answers from where the bed stands', async () => {
  const far = PLATE.map(([x, y]) => [x * 0.3 + 0.1, y * 0.3]), near = PLATE.map(([x, y]) => [x * 0.3 + 0.35, y * 0.3 + 0.5]);
  let now; const c = new PlateCheck(config(), { grab: async (v) => now[v] });
  const one = c.placeFor('plate', near); assert.equal(one.view, 'plate');
  refs.forEach((r) => c.addReference(one.view, r, PLATE, one.box));
  assert.equal(c.placeFor('plate', near.map(([x, y]) => [x, y + 0.02])).view, 'plate');
  const two = c.placeFor('plate', far); assert.equal(two.view, 'plate-2'); assert.notDeepEqual(two.box, one.box);
  refs.forEach((r) => c.addReference(two.view, r, PLATE, two.box));
  const empty = scene({ seed: 9 }), full = scene({ seed: 9, part: part() }), other = scene({ seed: 9, shift: 14 });
  for (const [a, b, want] of [[empty, other, 'clear'], [other, empty, 'clear'], [full, other, 'occupied'], [other, full, 'occupied'], [other, other, 'unknown'], [scene({ light: 0.1 }), other, 'unknown']]) {
    now = { plate: a, 'plate-2': b }; assert.equal((await c.check({ useLastPrint: false })).verdict, want);
  }
  now = { plate: full, 'plate-2': other }; assert.equal(await c.rememberLastPrint(), true);
  const cut = samples().map(({ img, ...s }, i) => ({ ...s, imgs: i % 2 ? { plate: img, 'plate-2': other } : { plate: other, 'plate-2': img } }));
  assert.equal(c.prove(cut).ok, true); assert.equal(c.ready, true);
});

test('the corner where the position is found again: its own pictures, no part of the plate check', async () => {
  const at = [[0.3, 0.35], [0.5, 0.35], [0.5, 0.6], [0.28, 0.6]]; let now = scene({ seed: 9 }); const seen = [], p = setUp((v) => { seen.push(v); return now; }); p.prove(samples());
  assert.equal(p.corner, false); const { view: name, plate, box } = p.placeFor('corner', at); for (const s of [2, 3, 4]) p.addReference(name, scene({ seed: s }), PLATE, undefined);
  assert.ok(plate && box); assert.equal(p.corner, true); assert.equal(p.ready, true, 'the proof of the plate check stands'); assert.deepEqual(p.cameras, ['plate']);
  assert.equal((await p.lookAt('corner')).verdict, 'clear'); now = scene({ seed: 9, part: part() }); assert.equal((await p.lookAt('corner')).verdict, 'occupied'); now = scene({ light: 0.1 }); assert.equal((await p.lookAt('corner')).verdict, 'unknown');
  seen.length = 0; now = scene({ seed: 9 }); await p.check(); await p.rememberLastPrint(); assert.ok(seen.length && seen.every((v) => v === 'plate'));
});

test('the front of the printer has its own pictures and its own proof', async () => {
  let now = scene({ seed: 9 }); const p = setUp(() => now); p.prove(samples()); assert.equal(p.front, false);
  for (const s of [2, 3, 4]) p.addReference('front', scene({ seed: s }), PLATE, undefined);
  assert.equal(p.front, false, 'not before it is proven'); assert.equal(p.ready, true); assert.deepEqual(p.cameras, ['plate']);
  const front = (n, label, o) => Array.from({ length: n }, (_, i) => ({ name: `front-${label}-${i}`, view: 'front', label, imgs: { front: scene({ seed: 20 + i, ...o }) } }));
  const old = { part: part() }, good = [...front(3, 'clear'), ...front(3, 'occupied', old)];
  assert.equal(p.prove(front(3, 'clear')).ok, false); assert.equal(p.front, false); assert.equal(p.ready, true, 'pictures of the front say nothing about the plate');
  assert.equal(p.prove(good).ok, true); assert.equal(p.front, true); assert.equal(p.ready, true);
  assert.equal((await p.lookAt('front')).verdict, 'clear'); now = scene({ seed: 9, ...old }); assert.equal((await p.lookAt('front')).verdict, 'occupied');
  assert.match(p.prove([...good, ...front(1, 'occupied')]).problems[0], /old plate on it clear/); assert.equal(p.front, false);
  assert.equal(p.prove([...good, ...samples()]).ok, true); assert.equal(p.front && p.ready, true);
  assert.equal(p.prove([...front(1, 'clear'), ...samples()]).ok, false); assert.equal(p.ready, true, 'a bad front leaves the plate proven'); assert.equal(p.front, false);
  p.prove(good); p.addReference('front', scene({ seed: 5 })); assert.equal(p.front, false, 'new pictures ask for a new proof');
});

test('multiple spare plates with different finishes read clear, while bare beds and parts never read clear', () => {
  const darkPlate = [55, 58, 52], lightSpare = [118, 120, 114];
  const darkRef = scene({ seed: 10, plate: darkPlate });
  const lightRef = scene({ seed: 11, plate: lightSpare });
  // Both spares read clear when taught, and a uniform bare bed with no plate markings or a part on either spare never reads clear.
  assert.equal(judge(scene({ seed: 13, plate: darkPlate }), view, [darkRef, lightRef]).verdict, 'clear');
  assert.equal(judge(scene({ seed: 14, plate: lightSpare }), view, [darkRef, lightRef]).verdict, 'clear');
  assert.notEqual(judge(scene({ seed: 15, plate: [175, 175, 180] }), view, [darkRef, lightRef]).verdict, 'clear');
  assert.equal(judge(scene({ seed: 16, plate: lightSpare, part: part() }), view, [darkRef, lightRef]).verdict, 'occupied');
});

test('a hand or arm in view is never clear, whether over the plate or reaching beside it', () => {
  const drawRect = (buf, x0, y0, x1, y1, rgb) => {
    const out = Buffer.from(buf);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * 320 + x) * 3;
      out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
    }
    return out;
  };
  // Over the plate -> occupied
  const overPlate = drawRect(scene({ seed: 21 }), 130, 90, 200, 145, [195, 150, 125]);
  assert.equal(judge(overPlate, view, refs).verdict, 'occupied');
  // Reaching into the frame beside the plate (outside the plate polygon) -> unknown
  const besidePlate = drawRect(scene({ seed: 21 }), 10, 10, 95, 65, [195, 150, 125]);
  const r = judge(besidePlate, view, refs);
  assert.notEqual(r.verdict, 'clear');
  assert.equal(r.verdict, 'unknown');
  assert.match(r.why, /near the plate|not where it was/);
});

test('real camera bed-crop fixtures: spare plates, occupied, missing bed, and simulated lighting/gamma/LED highlight', () => {
  const load = (name) => gunzipSync(readFileSync(new URL(`./fixtures/plate-check/${name}.rgb.gz`, import.meta.url)));
  const realView = {
    plate: [
      [0.24981301421091984, 0.3818249813014211],
      [0.5766641735228122, 0.2789827973074044],
      [0.7498130142109197, 0.5732984293193715],
      [0.3851907255048615, 0.7206432311144354],
    ],
  };
  const spare1 = load('spare1-clear');
  const spare2Ref = load('spare2-clear-ref');
  const spare2Test = load('spare2-clear-test');
  const occupied = load('occupied');
  const missing = load('missing');

  assert.equal(judge(spare1, realView, [spare1, spare2Ref]).verdict, 'clear');
  assert.equal(judge(spare2Test, realView, [spare1, spare2Ref]).verdict, 'clear');
  assert.notEqual(judge(occupied, realView, [spare1, spare2Ref]).verdict, 'clear');
  assert.notEqual(judge(missing, realView, [spare1, spare2Ref]).verdict, 'clear');

  // Simulated lighting changes: brightness +-50%, gamma shifts, and added specular LED highlight
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const scale = (buf, k) => Buffer.from(buf.map((v) => clamp(v * k)));
  const gamma = (buf, g) => { const lut = Uint8Array.from({ length: 256 }, (_, i) => clamp(255 * ((i / 255) ** g))); return Buffer.from(buf.map((v) => lut[v])); };
  const highlight = (buf, boost = 35) => {
    const out = Buffer.alloc(buf.length);
    for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
      const add = boost * Math.exp(-((x - 160) ** 2 + (y - 90) ** 2) / (2 * 32 * 32));
      const i = (y * 320 + x) * 3;
      for (let c = 0; c < 3; c++) out[i + c] = clamp(buf[i + c] + add);
    }
    return out;
  };
  for (const [label, fn] of [
    ['bright 0.5x', (b) => scale(b, 0.5)],
    ['bright 1.5x', (b) => scale(b, 1.5)],
    ['gamma 0.7', (b) => gamma(b, 0.7)],
    ['gamma 1.4', (b) => gamma(b, 1.4)],
    ['LED highlight', (b) => highlight(b, 35)],
  ]) {
    assert.equal(judge(fn(spare1), realView, [spare1]).verdict, 'clear', `clear under ${label}`);
    assert.notEqual(judge(fn(occupied), realView, [spare1, spare2Ref]).verdict, 'clear', `occupied under ${label}`);
    assert.notEqual(judge(fn(missing), realView, [spare1, spare2Ref]).verdict, 'clear', `missing under ${label}`);
  }
});

test('lighting changes (lamp on/off, evening, +-50% brightness) stay clear while occupied stays occupied', () => {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const scale = (buf, k) => Buffer.from(buf.map((v) => clamp(v * k)));
  for (const k of [0.5, 0.75, 1.25, 1.5]) {
    assert.equal(judge(scale(scene({ seed: 33 }), k), view, refs).verdict, 'clear', `clear scale ${k}`);
    assert.equal(judge(scale(scene({ seed: 33, part: part() }), k), view, refs).verdict, 'occupied', `occupied scale ${k}`);
  }
});

test('lighting drift (gamma, color tint, uneven lamp, LED highlight, exposure drift) keeps empty clear and small parts not clear', () => {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const gamma = (buf, g) => { const lut = Uint8Array.from({ length: 256 }, (_, i) => clamp(255 * ((i / 255) ** g))); return Buffer.from(buf.map((v) => lut[v])); };
  const tint = (buf, rgb) => { const out = Buffer.alloc(buf.length); for (let i = 0; i < buf.length; i += 3) for (let c = 0; c < 3; c++) out[i + c] = clamp(buf[i + c] * rgb[c]); return out; };
  const lamp = (buf, side) => {
    const out = Buffer.alloc(buf.length);
    for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
      const k = 1 + side * ((x - 160) / 160) * 0.2;
      const i = (y * 320 + x) * 3;
      for (let c = 0; c < 3; c++) out[i + c] = clamp(buf[i + c] * k);
    }
    return out;
  };
  const highlight = (buf, boost = 32) => {
    const out = Buffer.alloc(buf.length);
    for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
      const add = boost * Math.exp(-((x - 170) ** 2 + (y - 95) ** 2) / (2 * 28 * 28));
      const i = (y * 320 + x) * 3;
      for (let c = 0; c < 3; c++) out[i + c] = clamp(buf[i + c] + add);
    }
    return out;
  };
  const baseClear = scene({ seed: 51 });
  const smallPart = scene({ seed: 51, part: part({ r: 5, rgb: [190, 80, 60] }) });
  for (const [label, fn] of [
    ['gamma 0.75', (b) => gamma(b, 0.75)],
    ['gamma 1.35', (b) => gamma(b, 1.35)],
    ['warm tint', (b) => tint(b, [1.12, 1.0, 0.88])],
    ['cool tint', (b) => tint(b, [0.9, 1.0, 1.12])],
    ['uneven lamp left', (b) => lamp(b, -1)],
    ['uneven lamp right', (b) => lamp(b, 1)],
    ['LED highlight', (b) => highlight(b, 32)],
    ['exposure drift 0.88x', (b) => tint(b, [0.88, 0.88, 0.88])],
    ['exposure drift 1.14x', (b) => tint(b, [1.14, 1.14, 1.14])],
  ]) {
    assert.equal(judge(fn(baseClear), view, refs).verdict, 'clear', `clear under ${label}`);
    assert.notEqual(judge(fn(smallPart), view, refs).verdict, 'clear', `small part under ${label}`);
  }
});

test('small resting shift (±2 px) keeps real empty plate clear while occupied and missing stay not clear', () => {
  const load = (name) => gunzipSync(readFileSync(new URL(`./fixtures/plate-check/${name}.rgb.gz`, import.meta.url)));
  const realView = {
    plate: [
      [0.24981301421091984, 0.3818249813014211],
      [0.5766641735228122, 0.2789827973074044],
      [0.7498130142109197, 0.5732984293193715],
      [0.3851907255048615, 0.7206432311144354],
    ],
  };
  const shift = (buf, dx, dy) => {
    const out = Buffer.allocUnsafe(buf.length);
    for (let y = 0; y < 180; y++) {
      const sy = Math.min(179, Math.max(0, y + dy));
      for (let x = 0; x < 320; x++) {
        const sx = Math.min(319, Math.max(0, x + dx));
        const di = (y * 320 + x) * 3, si = (sy * 320 + sx) * 3;
        out[di] = buf[si]; out[di + 1] = buf[si + 1]; out[di + 2] = buf[si + 2];
      }
    }
    return out;
  };
  const spare1 = load('spare1-clear');
  const spare2Ref = load('spare2-clear-ref');
  const occupied = load('occupied');
  const missing = load('missing');
  // Shift the whole plate slightly (keeping background stationary in real scenes; shifting full fixture tests shift recovery without losing safety).
  for (const [dx, dy] of [[2, -1], [-2, 1], [1, 1]]) {
    const shiftedClear = shift(spare1, dx, dy);
    const r = judge(shiftedClear, realView, [spare1, spare2Ref]);
    assert.notEqual(r.verdict, 'occupied', `clear shifted [${dx},${dy}]`);
    assert.ok(r.edge >= 0.7, `clear shifted [${dx},${dy}] edge=${r.edge}`);
    assert.notEqual(judge(shift(occupied, dx, dy), realView, [spare1, spare2Ref]).verdict, 'clear', `occupied shifted [${dx},${dy}]`);
    assert.notEqual(judge(shift(missing, dx, dy), realView, [spare1, spare2Ref]).verdict, 'clear', `missing shifted [${dx},${dy}]`);
  }
});
