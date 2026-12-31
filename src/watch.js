import { createRequire } from 'node:module';
import { join } from 'node:path';

// Watches a running print for loose strands of plastic ("spaghetti"). It runs on this machine and asks no outside service.
// The detector is the trained model the Obico project gives away: https://github.com/TheSpaghettiDetective/obico-server
// deploy/setup.sh watch fetches it. Nothing of it is in this repo.
export const SIZE = 416;
const BOX_MIN = 0.08, OVERLAP = 0.45;
// How sure the detector has to be, and for how long. The levels are the ones Obico settled on for this model.
export const RULE = { smooth: 12, short: 310, long: 7200, low: 0.38, high: 0.78, rise: 3.8, pause: 1.75, settle: 20, drift: 0.1 };

export class Detector {
  constructor(dir) { this.dir = dir; }
  async open() {
    if (this.session) return;
    try {
      this.ort = createRequire(join(this.dir, 'package.json'))('onnxruntime-node');
      this.session = await this.ort.InferenceSession.create(join(this.dir, 'model.onnx'), { intraOpNumThreads: 2 });
    } catch { throw new Error('the spaghetti detector is not installed properly; run deploy/setup.sh watch'); }
  }
  // rgb: SIZE x SIZE, 3 bytes a pixel. Returns how sure it is in total: 0 is nothing loose, a real mess is well over 1.
  async score(rgb) {
    await this.open();
    const n = SIZE * SIZE, x = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = rgb[i * 3 + c] / 255;
    const out = await this.session.run({ [this.session.inputNames[0]]: new this.ort.Tensor('float32', x, [1, 3, SIZE, SIZE]) });
    return total(out.boxes.data, out.confs.data);
  }
}

// Boxes that lie on top of each other are one find, counted at its surest.
export function total(boxes, confs) {
  const found = [...confs].map((p, i) => ({ p, b: boxes.slice(i * 4, i * 4 + 4) })).filter((f) => f.p > BOX_MIN).sort((a, b) => b.p - a.p), kept = [];
  const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  for (const f of found) {
    const same = kept.some(({ b }) => {
      const both = area([Math.max(b[0], f.b[0]), Math.max(b[1], f.b[1]), Math.min(b[2], f.b[2]), Math.min(b[3], f.b[3])]);
      return both / (area(b) + area(f.b) - both || 1) > OVERLAP;
    });
    if (!same) kept.push(f);
  }
  return kept.reduce((s, f) => s + f.p, 0);
}

// The plate check's part of the picture, moved up: strands hang above the plate as often as they lie on it.
export const watchBox = (box) => box && [box[0], +Math.max(0, box[1] - 0.15 * box[2]).toFixed(4), box[2]];

// Adds one look to what is known. m.usual and m.seen outlive a print: whatever this camera always sees never counts as a failure.
// m.before keeps what was usual before this print, so a mess is never compared with itself. Returns 'fine', 'warn' or 'pause'.
export function look(m, title, p) {
  if (m.title !== title) Object.assign(m, { title, looks: 0, level: 0, recent: 0, paused: false, last: undefined, before: { usual: m.usual || 0, seen: m.seen || 0 } });
  const mean = (old, count, span) => old + (p - old) / Math.min(span, count);
  m.looks++; m.seen = (m.seen || 0) + 1;
  m.level += (p - m.level) * (2 / (RULE.smooth + 1));
  m.recent = mean(m.recent, m.looks, RULE.short);
  m.usual = mean(m.usual || 0, m.seen, RULE.long);
  if (m.looks < RULE.settle) return 'fine';
  // This print may shift what is usual a little, never enough to hide a mess that was there from its first layer.
  const usual = Math.min(m.usual, (m.before?.usual || 0) + RULE.drift), over = m.level - usual, bad = (v) => v >= RULE.low && (v > RULE.high || v > (m.recent - usual) * RULE.rise);
  return bad(over / RULE.pause) ? 'pause' : bad(over) ? 'warn' : 'fine';
}

// Pictures of a plate at rest, scored: loose strands or not. Nothing moves in front of the camera then, so the middle one of a few is enough.
export const strands = (m, scores) => [...scores].sort((a, b) => a - b)[scores.length >> 1] - (m.before?.usual || 0) >= RULE.low;
// What was seen of a failed print teaches nothing about what this camera usually sees.
export const forget = (m) => { if (m.before) Object.assign(m, m.before); };
