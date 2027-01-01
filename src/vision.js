import tls from 'node:tls';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { run, readJson, writeJsonAtomic } from './util.js';
import { certCheck } from './printer.js';

// Plate check without any outside service. Each frame is compared with pictures of this same plate when it was empty.
// "clear" needs a close match. Anything the check cannot place is "unknown", and unknown never prints and never swaps.
export const W = 320, H = 180, PX = W * H * 3;
export const LIMITS = { pose: 0.8, front: 0.6, light: 1.25, whole: 0.7, diff: 14, clear: 0.0015, occupied: 0.006, around: 0.03, minMean: 25, maxMean: 235, minSpread: 8 };

// The part of the picture the check looks at: the plate and a margin round it, in the picture's own shape. A plate that is small in the
// picture is then read at the camera's full detail. Takes corners as fractions of the whole picture; an existing box is kept.
export function frameFor(corners, box) {
  if (!box) {
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]), [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const size = Math.min(1, 2 * Math.max(x1 - x0, y1 - y0)), at = (mid) => +Math.min(1 - size, Math.max(0, mid - size / 2)).toFixed(4);
    box = [at((x0 + x1) / 2), at((y0 + y1) / 2), +size.toFixed(4)];
  }
  const plate = corners.map(([x, y]) => [(x - box[0]) / box[2], (y - box[1]) / box[2]]);
  if (plate.flat().some((v) => !(v >= 0 && v <= 1))) throw new Error('the plate is outside the part of the picture this check looks at');
  return { box, plate };
}
const cropFilter = (box) => (box && box[2] < 1 ? `crop=iw*${box[2]}:ih*${box[2]}:iw*${box[0]}:ih*${box[1]},` : '');

// ffmpeg's input arguments and what goes to it on stdin. A camera address holds a login and any program on the machine can read
// another one's arguments, so the address goes in on stdin, as a list of one input.
export function source(input) {
  if (typeof input !== 'string') return { args: ['-i', 'pipe:0'], input };
  if (!/^rtsps?:/.test(input)) return { args: ['-nostdin', '-i', input] };
  if (/[\r\n]/.test(input)) throw new Error('no picture from the camera');
  return { args: ['-f', 'concat', '-safe', '0', '-protocol_whitelist', 'pipe,fd,rtsp,rtsps,rtp,udp,tcp,tls,crypto', '-i', 'pipe:0'],
    input: Buffer.from(`ffconcat version 1.0\nfile '${input.replace(/'/g, "'\\''")}'\noption rtsp_transport tcp\n`) };
}

export async function decode(input, { timeoutMs = 20000, box, size: [w, h] = [W, H] } = {}) {
  const from = source(input);
  const args = ['-v', 'error', ...from.args, '-frames:v', '1', '-vf', `${cropFilter(box)}scale=${w}:${h}:flags=area`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'];
  const r = await run('ffmpeg', args, { timeoutMs, input: from.input });
  // ffmpeg's own message can repeat the camera address with its password, so it is never passed on.
  if (r.code !== 0 || r.stdout.length !== w * h * 3) throw new Error('no picture from the camera');
  return r.stdout;
}

// One full-size picture saved on this machine, for setting the check up. Same rule on ffmpeg's own message.
export async function snap(url, file, { timeoutMs = 20000 } = {}) {
  const from = source(url), r = await run('ffmpeg', ['-v', 'error', ...from.args, '-frames:v', '1', '-q:v', '2', '-y', file], { timeoutMs, input: from.input });
  if (r.code !== 0) throw new Error('no picture from the camera');
}

// The printer's built-in camera: JPEG frames over TLS on port 6000.
export function printerFrame(cfg, { port = 6000, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: cfg.host, port, rejectUnauthorized: false }, () => {
      try { certCheck(cfg)(sock); } catch (e) { return fail(e); }
      const auth = Buffer.alloc(80);
      auth.writeUInt32LE(0x40, 0); auth.writeUInt32LE(0x3000, 4);
      auth.write('bblp', 16, 32, 'ascii'); auth.write(cfg.accessCode, 48, 32, 'ascii');
      sock.write(auth);
    });
    const timer = setTimeout(() => fail(new Error('no picture from the printer camera')), timeoutMs);
    const fail = (e) => { clearTimeout(timer); sock.destroy(); reject(e); };
    let buf = Buffer.alloc(0);
    sock.on('error', () => fail(new Error('no picture from the printer camera')));
    sock.on('close', () => fail(new Error('no picture from the printer camera')));
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 16) return;
      const size = buf.readUInt32LE(0);
      if (size > 8e6) return fail(new Error('printer camera sent something odd'));
      if (buf.length < 16 + size) return;
      const jpg = Buffer.from(buf.subarray(16, 16 + size));
      clearTimeout(timer); sock.destroy(); resolve(jpg);
    });
  });
}

const cache = new WeakMap();
function regions(corners) {
  if (cache.has(corners)) return cache.get(corners);
  const poly = corners.map(([x, y]) => [x * W, y * H]);
  const inside = (x, y) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const plate = [], around = [], front = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    if (inside(x + 0.5, y + 0.5)) plate.push(y * W + x);
    else if (!inside(x + 4.5, y + 0.5) && !inside(x - 3.5, y + 0.5) && !inside(x + 0.5, y + 4.5) && !inside(x + 0.5, y - 3.5)) {
      around.push(y * W + x);
      // The strip just in front of the plate moves with the bed, and a tall part never hides it.
      if (inside(x + 0.5, y - 8.5) || inside(x + 0.5, y - 13.5)) front.push(y * W + x);
    }
  }
  if (plate.length < 600) throw new Error('the plate area is too small in this camera view');
  const r = { plate, around, front };
  cache.set(corners, r);
  return r;
}

const blurCache = new WeakMap();
function blur(img) {
  if (blurCache.has(img)) return blurCache.get(img);
  const out = new Float32Array(PX);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += img[((y + dy) * W + x + dx) * 3 + c];
    out[(y * W + x) * 3 + c] = s / 9;
  }
  blurCache.set(img, out);
  return out;
}

const grey = (b, p) => (b[p * 3] + b[p * 3 + 1] + b[p * 3 + 2]) / 3;
function stats(b, px) {
  let s = 0, q = 0;
  for (const p of px) { const v = grey(b, p); s += v; q += v * v; }
  const mean = s / px.length;
  return { mean, sd: Math.sqrt(Math.max(0, q / px.length - mean * mean)) };
}
function correlation(a, b, px) {
  const sa = stats(a, px), sb = stats(b, px);
  if (sa.sd < 1 || sb.sd < 1) return 0;
  let s = 0;
  for (const p of px) s += (grey(a, p) - sa.mean) * (grey(b, p) - sb.mean);
  return s / px.length / (sa.sd * sb.sd);
}
const median = (v) => { const s = Float32Array.from(v).sort(); return s[s.length >> 1]; };

// How much brighter or darker each color of one picture is than in another, over the given area.
const gains = (a, b, px) => [0, 1, 2].map((c) => {
  const r = [];
  for (let i = 0; i < px.length; i += 3) r.push((a[px[i] * 3 + c] + 4) / (b[px[i] * 3 + c] + 4));
  return Math.min(2.5, Math.max(0.4, median(r)));
});
const apart = (a, b, px, gain) => { let n = 0; for (const p of px) for (let c = 0; c < 3; c++) if (Math.abs((a[p * 3 + c] + 4) - (b[p * 3 + c] + 4) * gain[c]) > LIMITS.diff / 2) { n++; break; } return n / px.length; };

// Share of the plate covered by the largest single patch that differs, after evening out overall brightness.
function largestPatch(a, b, px, gain = gains(a, b, px)) {
  const hit = new Uint8Array(W * H);
  for (const p of px) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs((a[p * 3 + c] + 4) - (b[p * 3 + c] + 4) * gain[c]));
    if (d > LIMITS.diff) hit[p] = 1;
  }
  let best = 0;
  for (const p of px) {
    if (hit[p] !== 1) continue;
    const stack = [p]; hit[p] = 2;
    let n = 0;
    while (stack.length) {
      const q = stack.pop(); n++;
      for (const o of [1, -1, W, -W, W + 1, W - 1, -W + 1, -W - 1]) if (hit[q + o] === 1) { hit[q + o] = 2; stack.push(q + o); }
    }
    best = Math.max(best, n);
  }
  return best / px.length;
}

// One frame, one camera. lastPrint is the picture taken when the last print finished: if the plate still looks like that, it is not clear.
// The bed slides, so each reference picture may carry its own corners (view.plates); view.plate is the default.
export function judge(frame, view, refs, lastPrint = null) {
  const f = blur(frame), at = refs.map((r, i) => ({ r: blur(r), ...regions(view.plates?.[i] || view.plate) }));
  // Asked at the place that fits best, or at the first one when none fits.
  const poor = (x) => {
    const seen = stats(f, x.plate);
    if (seen.mean < LIMITS.minMean || seen.mean > LIMITS.maxMean) return { verdict: 'unknown', why: 'picture is too dark or too bright' };
    return stats(f, x.around).sd < LIMITS.minSpread ? { verdict: 'unknown', why: 'picture has no detail' } : null;
  };
  const posed = at.map((x) => ({ ...x, pose: correlation(f, x.r, x.around), bed: stats(x.r, x.front).sd < LIMITS.minSpread ? 1 : correlation(f, x.r, x.front) }))
    .filter((x) => x.pose >= LIMITS.pose && x.bed >= LIMITS.front)
    .map((x) => {
      const patch = largestPatch(f, x.r, x.plate);
      const room = gains(f, x.r, x.around), own = gains(f, x.r, x.plate);
      const light = Math.max(...own.map((g, c) => Math.max(g / room[c], room[c] / g)));
      const aroundPatch = largestPatch(f, x.r, x.around, room);
      return { ...x, patch, room, light, aroundPatch };
    });
  if (!posed.length) return { away: true, ...(poor(at[0]) || { verdict: 'unknown', why: 'camera or bed is not where it was when the check was set up' }) };
  // Prefer a reference that matches both this plate's surface and its light/surroundings (e.g. multiple spare plates or lighting conditions).
  const clearish = posed.filter((x) => x.light <= LIMITS.light && x.aroundPatch < LIMITS.around && x.patch <= LIMITS.clear);
  const best = (clearish.length ? clearish : posed).reduce((a, b) => (b.patch < a.patch ? b : a));
  const { patch, plate, around, room, light, aroundPatch } = best, bad = poor(best);
  if (bad) return bad;
  // The room tells how the light changed. The plate has to have changed with it, or this is not the plate in the empty pictures.
  const out = { patch: +patch.toFixed(4), pose: +best.pose.toFixed(3), light: +light.toFixed(3), around: +aroundPatch.toFixed(4) };
  if (light > LIMITS.light && apart(f, best.r, plate, room) >= LIMITS.whole) return { verdict: 'unknown', why: 'this does not look like the plate in the empty pictures, so the plate may be missing', ...out };
  if (patch >= LIMITS.occupied) return { verdict: 'occupied', why: 'something is on the plate', ...out };
  if (patch > LIMITS.clear) return { verdict: 'unknown', why: 'there may be something small on the plate', ...out };
  if (light > LIMITS.light) return { verdict: 'unknown', why: 'the light on the plate is not like the light around it', ...out };
  if (aroundPatch >= LIMITS.around) return { verdict: 'unknown', why: 'something is in view near the plate', ...out };
  if (lastPrint && correlation(f, blur(lastPrint), around) >= LIMITS.pose && largestPatch(f, blur(lastPrint), plate) <= LIMITS.clear) {
    return { verdict: 'unknown', why: 'the plate looks the same as when the last print ended; press Plate cleared if it is empty', ...out };
  }
  return { verdict: 'clear', why: 'plate matches its empty pictures', ...out };
}

export function combine(results) {
  if (!results.length) return { verdict: 'unknown', why: 'no camera picture' };
  const odd = results.find((r) => r.verdict === 'unknown');
  if (odd) return odd;
  const first = results[0].verdict;
  return results.every((r) => r.verdict === first) ? results[0] : { verdict: 'unknown', why: 'pictures disagree with each other' };
}

// The bed can come to rest further away than one cut of the picture covers. Each such place has its own cut and its own empty pictures:
// "plate" is the first, then "plate-2" and so on. The bed stands at the one that fits best.
export const cameraOf = (view) => view.split('-')[0];
const atPlace = (results) => { const near = results.filter((r) => !r.away); if (!near.length) return results[0]; const clear = near.filter((r) => r.verdict === 'clear'); return (clear.length ? clear : near).reduce((a, b) => ((b.patch ?? 1) < (a.patch ?? 1) ? b : a)); };

// Raised when the proof asks for more than it did, so an older proof no longer counts.
const PROOF = 2;
// Two spots that are no view of the plate. "corner": where the nozzle may touch down to find a lost position, with the head above it.
// "front": the front of the printer, where an old plate has to be gone after a swap.
const CORNER = 'corner', FRONT = 'front';
export const SPOTS = [CORNER, FRONT];

export class PlateCheck {
  constructor(cfg, { grab } = {}) {
    this.cfg = cfg;
    this.dir = join(cfg.stateDir, 'vision');
    this.grab = grab || ((name, box) => (cameraOf(name) === 'printer' ? printerFrame(cfg.printer).then((jpg) => decode(jpg, { box })) : decode(cfg.camera.url, { box })));
    // A damaged file counts as not set up, which keeps live printing off.
    this.setup = readJson(join(this.dir, 'setup.json'), { views: {}, proven: false }, () => {});
  }

  save() { writeJsonAtomic(join(this.dir, 'setup.json'), this.setup); }
  image(name) { return readFileSync(join(this.dir, name)); }
  store(name, img) { mkdirSync(this.dir, { recursive: true }); writeFileSync(join(this.dir, name), img, { mode: 0o600 }); }
  // The plate camera must be set up and proven. The printer's own camera joins only once it is set up too.
  get ready() { return this.setup.proven === PROOF && !!this.setup.views.plate?.refs.length; }

  // img is already cut to the view's box. plate: the corners inside that box, given again when the bed stands somewhere else.
  addReference(viewName, img, plate, box) {
    const v = this.setup.views[viewName] || { box, plate, plates: [], refs: [] };
    plate ||= v.plate;
    if (!plate) throw new Error('mark the four plate corners first');
    regions(plate);
    this.setup.views[viewName] = v;
    const file = `${viewName}-clear-${v.refs.length + 1}.rgb`;
    this.store(file, img); v.refs.push(file); v.plates.push(plate);
    if (viewName === FRONT) this.setup.frontProven = false; else if (viewName !== CORNER) this.setup.proven = false;
    this.save();
  }

  get plates() { return Object.keys(this.setup.views).filter((v) => !SPOTS.includes(v)); }
  get corner() { return (this.setup.views[CORNER]?.refs.length || 0) >= 3; }
  get front() { return (this.setup.views[FRONT]?.refs.length || 0) >= 3 && this.setup.frontProven === true; }
  places(camera) { return this.plates.filter((v) => cameraOf(v) === camera); }
  get cameras() { return [...new Set(this.plates.map(cameraOf))]; }

  // Where new empty pictures belong, from the plate's corners in the whole picture: a known place with room around them, or a new one.
  placeFor(camera, corners) {
    if (SPOTS.includes(camera)) { const box = this.setup.views[camera]?.box; return { view: camera, box, ...(corners && frameFor(corners, box)) }; }
    const places = this.places(camera);
    if (!corners) return { view: camera, box: this.setup.views[camera]?.box };
    for (const view of places) {
      try { const at = frameFor(corners, this.setup.views[view].box); if (at.plate.flat().every((v) => v >= 0.1 && v <= 0.9)) return { view, ...at }; } catch { /* outside this one */ }
    }
    return { view: places.length ? `${camera}-${places.length + 1}` : camera, ...frameFor(corners) };
  }

  judge(viewName, img, lastPrint) {
    const v = this.setup.views[viewName];
    if (!v?.refs.length) throw new Error(`no empty-plate pictures for the ${viewName} camera yet; run "plate reference" first`);
    return judge(img, v, v.refs.map((r) => this.image(r)), lastPrint);
  }

  // Proof on labelled pictures that were not used as references. One wrong "clear" fails it. A camera with several places needs its picture
  // cut for each of them (imgs); img alone means the first place.
  prove(samples) {
    const report = samples.map((s) => ({ name: s.name, view: s.view, label: s.label, ...atPlace(Object.entries(s.imgs || { [s.view]: s.img }).map(([v, img]) => this.judge(v, img))) }));
    const problems = [], front = report.filter((r) => r.view === FRONT);
    if (front.length) {
      const read = (label, as) => front.filter((r) => r.label === label && (!as || r.verdict === as)).length, wrong = [];
      if (read('clear') < 3 || read('occupied') < 3) wrong.push('front: needs at least 3 clear and 3 not-clear pictures');
      if (read('occupied', 'clear')) wrong.push('front: called a front with an old plate on it clear');
      if (read('clear', 'clear') < read('clear')) wrong.push('front: did not call an empty front clear every time');
      this.setup.frontProven = !wrong.length; this.save(); problems.push(...wrong);
      if (front.length === report.length) return { ok: !problems.length, problems, report }; // says nothing about the plate
    }
    const others = problems.length;
    for (const view of this.cameras) {
      const mine = report.filter((r) => r.view === view), clear = mine.filter((r) => r.label === 'clear'), full = mine.filter((r) => r.label === 'occupied'), missing = mine.filter((r) => r.label === 'missing');
      if (clear.length < 5 || full.length < 10) problems.push(`${view}: needs at least 5 clear and 10 not-clear pictures`);
      if (missing.length < 3) problems.push(`${view}: needs at least 3 pictures with no plate on the bed`);
      if (missing.some((r) => r.verdict === 'clear')) problems.push(`${view}: called a bed with no plate clear`);
      if (full.some((r) => r.verdict === 'clear')) problems.push(`${view}: called a plate with a part on it clear`);
      if (clear.some((r) => r.verdict === 'occupied')) problems.push(`${view}: called an empty plate not clear`);
      if (clear.filter((r) => r.verdict === 'clear').length < clear.length * 0.8) problems.push(`${view}: too often unsure about an empty plate`);
    }
    if (!this.setup.views.plate) problems.push('plate camera is not set up');
    const good = problems.length === others;
    this.setup.proven = good ? PROOF : false; this.setup.provenAt = good ? new Date().toISOString() : null; this.save();
    return { ok: !problems.length, problems, report };
  }

  async check({ useLastPrint = true } = {}) {
    if (!this.setup.views.plate) return { verdict: 'unknown', why: 'plate check is not set up' };
    const verdicts = [];
    let offline = null;
    for (const view of this.cameras) {
      const seen = [], places = this.places(view).map((v) => { const lp = `${v}-last-print.rgb`; return [v, useLastPrint && existsSync(join(this.dir, lp)) ? this.image(lp) : null]; });
      try {
        for (let i = 0; i < this.cfg.camera.samples; i++) {
          if (i) await new Promise((r) => setTimeout(r, this.cfg.camera.gapMs));
          const at = [];
          for (const [v, last] of places) at.push(this.judge(v, await this.grab(v, this.setup.views[v].box), last));
          seen.push({ view, ...atPlace(at) });
        }
      } catch (e) { offline = { view, verdict: 'unknown', why: e.message }; continue; }
      verdicts.push(combine(seen));
    }
    // Each view is proven on its own, so one may stand in while the other is offline. When both answer they must agree.
    return verdicts.length ? combine(verdicts) : offline;
  }

  // Every picture has to show the spot empty.
  async lookAt(spot) {
    const seen = [];
    try {
      for (let i = 0; i < this.cfg.camera.samples; i++) {
        if (i) await new Promise((r) => setTimeout(r, this.cfg.camera.gapMs));
        seen.push(this.judge(spot, await this.grab(spot, this.setup.views[spot].box)));
      }
    } catch (e) { return { verdict: 'unknown', why: e.message }; }
    return combine(seen);
  }

  forgetLastPrint() { for (const view of this.plates) rmSync(join(this.dir, `${view}-last-print.rgb`), { force: true }); }

  // A picture for the dashboard. Never fails a run.
  async jpeg() {
    if (!this.cfg.camera.url) return null;
    try {
      const from = source(this.cfg.camera.url), r = await run('ffmpeg', ['-v', 'error', ...from.args, '-frames:v', '1', '-vf', 'scale=960:-2', '-q:v', '5', '-f', 'mjpeg', 'pipe:1'], { timeoutMs: 15000, input: from.input });
      return r.code === 0 && r.stdout.length ? r.stdout : null;
    } catch { return null; }
  }

  // True once every view has its picture. The caller waits until then.
  async rememberLastPrint() {
    let all = true;
    for (const view of this.plates) {
      try { this.store(`${view}-last-print.rgb`, await this.grab(view, this.setup.views[view].box)); } catch { all = false; }
    }
    return all;
  }
}
