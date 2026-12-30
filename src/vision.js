import tls from 'node:tls';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { run, readJson, writeJsonAtomic } from './util.js';
import { certCheck } from './printer.js';

// Plate check without any outside service. Each frame is compared with pictures of this same plate when it was empty.
// "clear" needs a close match. Anything the check cannot place is "unknown", and unknown never prints and never swaps.
export const W = 320, H = 180, PX = W * H * 3;
export const LIMITS = { pose: 0.8, diff: 22, clear: 0.0015, occupied: 0.006, minMean: 25, maxMean: 235, minSpread: 8 };

export async function decode(input, { timeoutMs = 20000 } = {}) {
  const isUrl = typeof input === 'string' && /^rtsps?:/.test(input);
  const args = ['-nostdin', '-v', 'error', ...(isUrl ? ['-rtsp_transport', 'tcp'] : []), '-i', typeof input === 'string' ? input : 'pipe:0',
    '-frames:v', '1', '-vf', `scale=${W}:${H}:flags=area`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'];
  const r = await run('ffmpeg', typeof input === 'string' ? args : args.filter((a) => a !== '-nostdin'), { timeoutMs, input: typeof input === 'string' ? undefined : input });
  // ffmpeg's own message can repeat the camera address with its password, so it is never passed on.
  if (r.code !== 0 || r.stdout.length !== PX) throw new Error('no picture from the camera');
  return r.stdout;
}

// One full-size picture saved on this machine, for setting the check up. Same rule on ffmpeg's own message.
export async function snap(url, file, { timeoutMs = 20000 } = {}) {
  const r = await run('ffmpeg', ['-nostdin', '-v', 'error', ...(/^rtsps?:/.test(url) ? ['-rtsp_transport', 'tcp'] : []), '-i', url, '-frames:v', '1', '-q:v', '2', '-y', file], { timeoutMs });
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
function regions(view) {
  if (cache.has(view)) return cache.get(view);
  const poly = view.plate.map(([x, y]) => [x * W, y * H]);
  const inside = (x, y) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const plate = [], around = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    if (inside(x + 0.5, y + 0.5)) plate.push(y * W + x);
    else if (!inside(x + 4.5, y + 0.5) && !inside(x - 3.5, y + 0.5) && !inside(x + 0.5, y + 4.5) && !inside(x + 0.5, y - 3.5)) around.push(y * W + x);
  }
  if (plate.length < 600) throw new Error('the plate area is too small in this camera view');
  const r = { plate, around };
  cache.set(view, r);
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

// Share of the plate covered by the largest single patch that differs, after evening out overall brightness.
function largestPatch(a, b, px) {
  const gain = [0, 1, 2].map((c) => {
    const r = [];
    for (let i = 0; i < px.length; i += 3) r.push((a[px[i] * 3 + c] + 4) / (b[px[i] * 3 + c] + 4));
    return Math.min(2.5, Math.max(0.4, median(r)));
  });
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
export function judge(frame, view, refs, lastPrint = null) {
  const { plate, around } = regions(view), f = blur(frame);
  const light = stats(f, plate);
  if (light.mean < LIMITS.minMean || light.mean > LIMITS.maxMean) return { verdict: 'unknown', why: 'picture is too dark or too bright' };
  if (stats(f, around).sd < LIMITS.minSpread) return { verdict: 'unknown', why: 'picture has no detail' };
  const posed = refs.map((r) => ({ r, pose: correlation(f, blur(r), around) })).filter((x) => x.pose >= LIMITS.pose);
  if (!posed.length) return { verdict: 'unknown', why: 'camera or bed is not where it was when the check was set up' };
  const patch = Math.min(...posed.map((x) => largestPatch(f, blur(x.r), plate)));
  const pose = Math.max(...posed.map((x) => x.pose));
  const out = { patch: +patch.toFixed(4), pose: +pose.toFixed(3) };
  if (patch >= LIMITS.occupied) return { verdict: 'occupied', why: 'something is on the plate', ...out };
  if (patch > LIMITS.clear) return { verdict: 'unknown', why: 'there may be something small on the plate', ...out };
  if (lastPrint && correlation(f, blur(lastPrint), around) >= LIMITS.pose && largestPatch(f, blur(lastPrint), plate) <= LIMITS.clear) {
    return { verdict: 'unknown', why: 'plate looks the same as when the last print finished', ...out };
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

export class PlateCheck {
  constructor(cfg, { grab } = {}) {
    this.cfg = cfg;
    this.dir = join(cfg.stateDir, 'vision');
    this.grab = grab || ((name) => (name === 'printer' ? printerFrame(cfg.printer).then(decode) : decode(cfg.camera.url)));
    this.setup = readJson(join(this.dir, 'setup.json'), { views: {}, proven: false });
  }

  save() { writeJsonAtomic(join(this.dir, 'setup.json'), this.setup); }
  image(name) { return readFileSync(join(this.dir, name)); }
  store(name, img) { mkdirSync(this.dir, { recursive: true }); writeFileSync(join(this.dir, name), img, { mode: 0o600 }); }
  // The plate camera must be set up and proven. The printer's own camera joins only once it is set up too.
  get ready() { return !!this.setup.proven && !!this.setup.views.plate?.refs.length; }

  addReference(viewName, img, plate) {
    const v = (this.setup.views[viewName] ||= { plate, refs: [] });
    if (plate) v.plate = plate;
    if (!v.plate) throw new Error('mark the four plate corners first');
    regions(v);
    const file = `${viewName}-clear-${v.refs.length + 1}.rgb`;
    this.store(file, img); v.refs.push(file);
    this.setup.proven = false; this.save();
  }

  judge(viewName, img, lastPrint) {
    const v = this.setup.views[viewName];
    return judge(img, v, v.refs.map((r) => this.image(r)), lastPrint);
  }

  // Proof on labelled pictures that were not used as references. One wrong "clear" fails it.
  prove(samples) {
    const report = samples.map((s) => ({ name: s.name, view: s.view, label: s.label, ...this.judge(s.view, s.img) }));
    const problems = [];
    for (const view of Object.keys(this.setup.views)) {
      const mine = report.filter((r) => r.view === view), clear = mine.filter((r) => r.label === 'clear'), full = mine.filter((r) => r.label === 'occupied');
      if (clear.length < 5 || full.length < 10) problems.push(`${view}: needs at least 5 clear and 10 not-clear pictures`);
      if (full.some((r) => r.verdict === 'clear')) problems.push(`${view}: called a plate with a part on it clear`);
      if (clear.some((r) => r.verdict === 'occupied')) problems.push(`${view}: called an empty plate not clear`);
      if (clear.filter((r) => r.verdict === 'clear').length < clear.length * 0.8) problems.push(`${view}: too often unsure about an empty plate`);
    }
    if (!this.setup.views.plate) problems.push('plate camera is not set up');
    this.setup.proven = !problems.length; this.setup.provenAt = problems.length ? null : new Date().toISOString(); this.save();
    return { ok: !problems.length, problems, report };
  }

  async check({ useLastPrint = true } = {}) {
    if (!this.setup.views.plate) return { verdict: 'unknown', why: 'plate check is not set up' };
    const verdicts = [];
    let offline = null;
    for (const view of Object.keys(this.setup.views)) {
      const lp = `${view}-last-print.rgb`, last = useLastPrint && existsSync(join(this.dir, lp)) ? this.image(lp) : null, seen = [];
      try {
        for (let i = 0; i < this.cfg.camera.samples; i++) {
          if (i) await new Promise((r) => setTimeout(r, this.cfg.camera.gapMs));
          seen.push({ view, ...this.judge(view, await this.grab(view), last) });
        }
      } catch (e) { offline = { view, verdict: 'unknown', why: e.message }; continue; }
      verdicts.push(combine(seen));
    }
    // Each view is proven on its own, so one may stand in while the other is offline. When both answer they must agree.
    return verdicts.length ? combine(verdicts) : offline;
  }

  forgetLastPrint() { for (const view of Object.keys(this.setup.views)) rmSync(join(this.dir, `${view}-last-print.rgb`), { force: true }); }

  // A picture for the dashboard. Never fails a run.
  async jpeg() {
    if (!this.cfg.camera.url) return null;
    try {
      const r = await run('ffmpeg', ['-nostdin', '-v', 'error', '-rtsp_transport', 'tcp', '-i', this.cfg.camera.url, '-frames:v', '1', '-vf', 'scale=960:-2', '-q:v', '5', '-f', 'mjpeg', 'pipe:1'], { timeoutMs: 15000 });
      return r.code === 0 && r.stdout.length ? r.stdout : null;
    } catch { return null; }
  }

  async rememberFinishedPrint() {
    for (const view of Object.keys(this.setup.views)) {
      try { this.store(`${view}-last-print.rgb`, await this.grab(view)); } catch { /* the plain check still applies */ }
    }
  }
}
