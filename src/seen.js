import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readJson, writeJsonAtomic } from './util.js';
import { RULE } from './watch.js';

// Has the watch ever seen loose strands through this camera? It works on other people's pictures, which says nothing about the distance,
// light and angle here. So live printing waits until it told real strands from everything else in pictures of this printer.
const file = (cfg) => join(cfg.stateDir, 'vision', 'watch.json');
// A change to how the watch looks, or to where the plate is in the picture, makes an older proof worthless.
const way = (box) => createHash('sha256').update(readFileSync(new URL('./watch.js', import.meta.url))).update(JSON.stringify(box || null)).digest('hex');

export const watchProven = (cfg, box) => readJson(file(cfg), {}, () => {}).way === way(box);

// samples: [{ label: 'strands' | 'good', score }]. good is anything that is no failure: the empty plate, and prints that go well.
export function proveWatch(cfg, box, samples) {
  const of = (l) => samples.filter((s) => s.label === l).map((s) => s.score).sort((a, b) => a - b), bad = of('strands'), good = of('good'), problems = [];
  const usual = good[good.length >> 1] || 0, seen = bad.filter((s) => s - usual >= RULE.low).length, wrong = good.filter((s) => s - usual >= RULE.low).length;
  if (bad.length < 5) problems.push(`needs 5 or more pictures of loose strands, has ${bad.length}`);
  if (good.length < 10) problems.push(`needs 10 or more pictures with no loose strands, has ${good.length}`);
  if (bad.length && seen < bad.length * 0.75) problems.push(`it sees the strands in only ${seen} of ${bad.length} pictures`);
  if (wrong) problems.push(`it sees strands in ${wrong} of ${good.length} pictures that have none`);
  writeJsonAtomic(file(cfg), problems.length ? {} : { way: way(box), seen, of: bad.length, good: good.length });
  return { ok: !problems.length, problems, seen, of: bad.length };
}
