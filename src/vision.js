import tls from 'node:tls';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { run, readJson, writeJsonAtomic } from './util.js';
import { certCheck } from './printer.js';

// Plate check without any outside service. Each frame is compared with pictures of this same plate when it was empty.
// "clear" needs a close match. Anything the check cannot place is "unknown", and unknown never prints and never swaps.
export const W = 320, H = 180, PX = W * H * 3;
export const LIMITS = { pose: 0.8, front: 0.6, light: 1.25, far: 3, edge: 0.7, marks: 0.6, whole: 0.7, diff: [7, 14], step: 0.72, sharpMin: 9.5, print: 7, faint: [4, 12], spread: 7, near: 1.2, tint: 1.6, clear: 0.0015, small: 0.003, occupied: 0.006, soft: 0.02, around: 0.025, aroundDiff: 0.25, minMean: 25, maxMean: 235, minSpread: 8 };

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
  const plate = [], around = [], front = [], edge = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    if (inside(x + 0.5, y - 8.5) && !inside(x + 0.5, y + 6.5)) edge.push(y * W + x);
    if (inside(x + 0.5, y + 0.5)) plate.push(y * W + x);
    else if (!inside(x + 4.5, y + 0.5) && !inside(x - 3.5, y + 0.5) && !inside(x + 0.5, y + 4.5) && !inside(x + 0.5, y - 3.5)) {
      around.push(y * W + x);
      // The strip just in front of the plate moves with the bed, and a tall part never hides it.
      if (inside(x + 0.5, y - 8.5) || inside(x + 0.5, y - 13.5)) front.push(y * W + x);
    }
  }
  if (plate.length < 600) throw new Error('the plate area is too small in this camera view');
  const r = { plate, around, front, edge };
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
const apart = (a, b, px, gain) => { let n = 0; for (const p of px) for (let c = 0; c < 3; c++) if (Math.abs((a[p * 3 + c] + 4) - (b[p * 3 + c] + 4) * gain[c]) > LIMITS.print) { n++; break; } return n / px.length; };

// How the light on the plate changed from picture b to picture a, as one smooth slope per color over the whole plate: a darker, lighter
// or tinted plate and light from one side all fit it. A part has edges, so it does not, and counts for less the further off it is.
const TERMS = 10;
function slope(a, b, px) {
  const xs = px.map((p) => p % W), ys = px.map((p) => (p / W) | 0), mid = (v) => { let lo = Infinity, hi = -Infinity; for (const x of v) { lo = Math.min(lo, x); hi = Math.max(hi, x); } return [(lo + hi) / 2, Math.max(1, (hi - lo) / 2)]; };
  const [mx, hx] = mid(xs), [my, hy] = mid(ys), terms = (i) => { const x = (xs[i] - mx) / hx, y = (ys[i] - my) / hy; return [1, x, y, x * x, x * y, y * y, x * x * x, x * x * y, x * y * y, y * y * y]; };
  const some = []; for (let i = 0; i < px.length; i += 5) some.push(i);
  const T = some.map(terms), out = new Float32Array(px.length * 3);
  for (let c = 0; c < 3; c++) {
    const want = some.map((i) => Math.log((a[px[i] * 3 + c] + 4) / (b[px[i] * 3 + c] + 4)));
    let k = [median(want), ...Array(TERMS - 1).fill(0)];
    for (let round = 0; round < 8; round++) {
      const off = want.map((w, i) => w - T[i].reduce((s, t, j) => s + t * k[j], 0)), reach = Math.max(0.05, 4 * 1.48 * median(off.map(Math.abs)));
      const m = Array.from({ length: TERMS }, () => new Float64Array(TERMS + 1));
      for (let i = 0; i < T.length; i++) {
        const r = off[i] / reach; if (Math.abs(r) >= 1) continue;
        const q = (1 - r * r) ** 2;
        for (let u = 0; u < TERMS; u++) { for (let v = 0; v < TERMS; v++) m[u][v] += q * T[i][u] * T[i][v]; m[u][TERMS] += q * T[i][u] * want[i]; }
      }
      const next = solve(m); if (!next) break;
      k = next;
    }
    for (let i = 0; i < px.length; i++) out[i * 3 + c] = Math.exp(terms(i).reduce((s, t, j) => s + t * k[j], 0));
  }
  return out;
}
function solve(m) {
  for (let i = 0; i < TERMS; i++) {
    let p = i; for (let j = i + 1; j < TERMS; j++) if (Math.abs(m[j][i]) > Math.abs(m[p][i])) p = j;
    if (Math.abs(m[p][i]) < 1e-9) return null;
    [m[i], m[p]] = [m[p], m[i]];
    for (let j = 0; j < TERMS; j++) if (j !== i) { const f = m[j][i] / m[i][i]; for (let k = i; k <= TERMS; k++) m[j][k] -= f * m[i][k]; }
  }
  return m.map((r, i) => r[TERMS] / r[i]);
}

// The shapes in a picture without its light: each spot against its own surroundings, counting only the given area. The plate's handle and
// print show in it, and a bare bed has neither, whatever its color.
function shapes(img, px) {
  const val = new Float32Array(W * H), on = new Uint8Array(W * H), out = new Float32Array(W * H);
  for (const p of px) { on[p] = 1; val[p] = grey(img, p); }
  const s = sums(val, on);
  for (const p of px) out[p] = (s.mean(p, 1) + 6) / (s.mean(p, 7) + 6);
  return out;
}
function aroundChange(frame, ref, px) {
  const sa = shapes(frame, px), sb = shapes(ref, px), hit = new Uint8Array(W * H);
  for (const p of px) if (Math.abs(sa[p] - sb[p]) > LIMITS.aroundDiff) hit[p] = 1;
  return largest(hit, px);
}
function alike(a, b, px) {
  let ma = 0, mb = 0, s = 0, u = 0, v = 0;
  for (const p of px) { ma += a[p]; mb += b[p]; } ma /= px.length; mb /= px.length;
  for (const p of px) { const x = a[p] - ma, y = b[p] - mb; s += x * y; u += x * x; v += y * y; }
  return s / Math.sqrt(u * v + 1e-9);
}

// Sums over a picture-sized map, so the average of any square is four lookups. Only the marked spots count.
function sums(val, on) {
  const s = new Float64Array((W + 1) * (H + 1)), n = new Float64Array((W + 1) * (H + 1)), w = W + 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = y * W + x, q = (y + 1) * w + x + 1; s[q] = s[q - 1] + s[q - w] - s[q - w - 1] + (on[p] ? val[p] : 0); n[q] = n[q - 1] + n[q - w] - n[q - w - 1] + (on[p] ? 1 : 0); }
  const at = (m, p, r) => { const x = p % W, y = (p / W) | 0, l = Math.max(0, x - r), u = Math.max(0, y - r) * w, e = Math.min(W, x + r + 1), d = Math.min(H, y + r + 1) * w; return m[d + e] - m[u + e] - m[d + l] + m[u + l]; };
  return { count: (p, r) => at(n, p, r), mean: (p, r) => at(s, p, r) / Math.max(1, at(n, p, r)) };
}

// Small bed/plate resting shift search (in pixels). Only the plate/edge comparison uses the shift;
// pose, bed and aroundChange stay unshifted so stationary background never drifts.
const MAX_SHIFT = 3, SHIFT_GAIN = 0.02, SHIFT_DIST = 0.005;
function shiftBuffer(img, dx, dy) {
  if (!dx && !dy) return img;
  const out = Buffer.allocUnsafe(img.length);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(H - 1, Math.max(0, y + dy));
    for (let x = 0; x < W; x++) {
      const sx = Math.min(W - 1, Math.max(0, x + dx));
      const di = (y * W + x) * 3, si = (sy * W + sx) * 3;
      out[di] = img[si]; out[di + 1] = img[si + 1]; out[di + 2] = img[si + 2];
    }
  }
  return out;
}
function shapeMap(img) {
  const val = new Float32Array(W * H), on = new Uint8Array(W * H), out = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) { on[p] = 1; val[p] = grey(img, p); }
  const s = sums(val, on);
  for (let p = 0; p < W * H; p++) out[p] = (s.mean(p, 1) + 6) / (s.mean(p, 7) + 6);
  return out;
}
function alikeShifted(a, b, px, dx, dy) {
  let ma = 0, mb = 0, s = 0, u = 0, v = 0;
  for (const p of px) {
    const x = Math.min(W - 1, Math.max(0, (p % W) + dx)), y = Math.min(H - 1, Math.max(0, ((p / W) | 0) + dy));
    ma += a[y * W + x]; mb += b[p];
  }
  ma /= px.length; mb /= px.length;
  for (const p of px) {
    const x = Math.min(W - 1, Math.max(0, (p % W) + dx)), y = Math.min(H - 1, Math.max(0, ((p / W) | 0) + dy));
    const ax = a[y * W + x] - ma, by = b[p] - mb;
    s += ax * by; u += ax * ax; v += by * by;
  }
  return s / Math.sqrt(u * v + 1e-9);
}
function bestEdgeShift(fShapes, rShapes, edge) {
  const base = alikeShifted(fShapes, rShapes, edge, 0, 0);
  if (base >= 0.96) return { dx: 0, dy: 0, corr: base };
  let best = { dx: 0, dy: 0, corr: base, score: base };
  for (let dy = -MAX_SHIFT; dy <= MAX_SHIFT; dy++) {
    for (let dx = -MAX_SHIFT; dx <= MAX_SHIFT; dx++) {
      if (!dx && !dy) continue;
      const c = alikeShifted(fShapes, rShapes, edge, dx, dy);
      const score = c - SHIFT_DIST * (Math.abs(dx) + Math.abs(dy));
      if (best.dx === 0 && best.dy === 0 ? c > base + SHIFT_GAIN && score > base : score > best.score + 1e-6) best = { dx, dy, corr: c, score };
    }
  }
  return best;
}

const PRINT = [0.4, 1.6], AROUND = [0, 1, -1, W, -W, W + 1, W - 1, -W + 1, -W - 1], STEPS = [2, 2 * W, 2 * W + 2, 2 * W - 2];

// Largest patch of the plate that the slope does not explain: strong ones at full detail, and faint ones by their edges, once the grain
// is averaged out. A shadow has no edge. The plate's own print shines more or less than the plate around it as the light moves, so there
// the picture may sit anywhere between a weaker and a stronger print, but not without one.
function oddPatch(a, b, px, room = [1, 1, 1]) {
  const gain = slope(a, b, px), on = new Uint8Array(W * H), strong = new Uint8Array(W * H), faint = new Uint8Array(W * H), off = [0, 1, 2].map(() => new Float32Array(W * H));
  for (const p of px) on[p] = 1;
  // At the plate's rim and on its print the smallest shift of the camera shows, so only strong patches count there.
  const rough = new Uint8Array(W * H); for (const p of px) if (STEPS.some((o) => !on[p + o] || !on[p - o])) rough[p] = 1;
  for (let c = 0; c < 3; c++) {
    // What the taught plate has printed on it here, as far as it stands out from the bare plate around it.
    const plain = new Float32Array(W * H), bare = new Uint8Array(W * H), print = new Float32Array(W * H); for (const p of px) plain[p] = b[p * 3 + c];
    const near = sums(plain, on); for (const p of px) bare[p] = plain[p] < near.mean(p, 9) + LIMITS.print ? 1 : 0;
    const own = sums(plain, bare); for (const p of px) print[p] = plain[p] - own.mean(p, 9);
    for (let i = 0; i < px.length; i++) {
      const p = px[i], g = Math.max(0.25, gain[i * 3 + c]), norm = Math.max(1, room[c]), seen = a[p * 3 + c] + 4, want = (plain[p] + 4) * g;
      let low = Infinity, high = -Infinity; // the plate may have come to rest a spot to the side
      for (const o of AROUND) if (on[p + o]) { low = Math.min(low, print[p + o]); high = Math.max(high, print[p + o]); }
      if (high > LIMITS.print) rough[p] = 1;
      if (high > LIMITS.print) { const base = want - print[p] * g, l = base + Math.min(low, low * PRINT[0]) * Math.min(1, g), h = base + high * PRINT[1] * Math.max(1, g); off[c][p] = (seen < l ? seen - l : seen > h ? seen - h : 0) / norm; } else off[c][p] = (seen - want) / norm;
    }
  }
  // How faint a patch may be follows from how well the rest of this plate fits: one like the taught one shows more than one never seen.
  const typical = (m) => 1.48 * median(px.map((p) => Math.abs(m[p]))), fit = (m, k, [low, high]) => Math.min(high, Math.max(low, k * typical(m)));
  // Refs with >50% printed/rough pixels clamp the median of off to 0, which collapses near=0 in judge() and locks out better refs.
  const unrough = px.filter((p) => !rough[p]), missPx = unrough.length >= 100 ? unrough : px;
  const miss = Math.max(...off.map((m) => 1.48 * median(missPx.map((p) => Math.abs(m[p])))));
  const most = Math.max(...off.map((m) => fit(m, LIMITS.spread, LIMITS.diff)));
  for (const p of px) if (off.some((m) => Math.abs(m[p]) > (rough[p] ? LIMITS.diff[1] : most))) strong[p] = 1;
  // The camera blurs color into blocks, so a change in color alone has to be larger than one in brightness.
  off.push(off[0].map((v, p) => (v + off[1][p] + off[2][p]) / 3));
  const wide = off.map((m, c) => {
    const s = sums(m, on), w = new Float32Array(W * H); for (const p of px) w[p] = s.count(p, 2) >= 15 ? s.mean(p, 2) : 0;
    const most = (c < 3 ? LIMITS.tint : 1) * fit(w, LIMITS.spread, LIMITS.faint);
    for (const p of px) if (Math.abs(w[p]) > most) faint[p] = 1;
    return { w, most };
  });
  // A part has a sharp border on the plate. A shadow or a specular highlight fades in smoothly, and is counted apart as soft.
  const sharpThr = Math.max(LIMITS.sharpMin, LIMITS.step * most);
  const peakOf = (spots, arr) => { let hi = 0; for (const p of spots) hi = Math.max(hi, Math.abs(arr[p])); return hi; };
  const sharp = (p, minStep) => STEPS.some((o) => on[p + o] && on[p - o] && off.some((m, c) => Math.abs(m[p + o] - m[p - o]) > minStep * (c < 3 ? LIMITS.tint : 1)));
  const edged = (p, minStep) => STEPS.some((o) => on[p + 2 * o] && on[p - 2 * o] && wide.some(({ w, most }) => Math.abs(w[p + 2 * o] - w[p - 2 * o]) > Math.max(minStep, most)));
  const fades = (map, hard, arr, base) => (spots) => {
    const minStep = Math.max(base, 0.28 * peakOf(spots, arr));
    let rim = 0, n = 0;
    for (const p of spots) if (!rough[p] && AROUND.some((o) => !map[p + o] && !rough[p + o])) { rim++; if (hard(p, minStep)) n++; }
    if (!rim) for (const p of spots) if (AROUND.some((o) => !map[p + o])) { rim++; if (hard(p, minStep)) n++; }
    return n < rim * 0.25;
  };
  const soft = fades(strong, sharp, off[3], sharpThr), dim = fades(faint, edged, wide[3].w, LIMITS.sharpMin);
  // A dark shadow can hide a dark part; a smooth bright specular reflection (e.g. from the chamber LED) does not unless it saturates the sensor.
  const darkOrClip = (spots) => { let dark = 0, clip = 0; for (const p of spots) { if (off[3][p] < 0) dark++; if (grey(a, p) > 245) clip++; } return dark > spots.length * 0.3 || clip > spots.length * 0.3; };
  return { miss, patch: largest(strong, px, (s) => !soft(s)), soft: largest(strong, px, (s) => soft(s) && darkOrClip(s)), faint: largest(faint, px, (s) => !dim(s)) };
}

// Share of the plate covered by the largest single patch that differs, after evening out overall brightness.
function largestPatch(a, b, px, gain = gains(a, b, px)) {
  const hit = new Uint8Array(W * H);
  for (const p of px) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs((a[p * 3 + c] + 4) - (b[p * 3 + c] + 4) * gain[c]));
    if (d > LIMITS.diff[1]) hit[p] = 1;
  }
  return largest(hit, px);
}
function largest(map, px, counts = () => true) {
  const hit = Uint8Array.from(map);
  let best = 0;
  for (const p of px) {
    if (hit[p] !== 1) continue;
    const spots = [p]; hit[p] = 2;
    for (let i = 0; i < spots.length; i++) for (const o of AROUND) if (hit[spots[i] + o] === 1) { hit[spots[i] + o] = 2; spots.push(spots[i] + o); }
    if (spots.length > best && counts(spots)) best = spots.length;
  }
  return best / px.length;
}

// One frame, one camera. lastPrint is the picture taken when the last print finished: if the plate still looks like that, it is not clear.
// The bed slides, so each reference picture may carry its own corners (view.plates); view.plate is the default.
// spot: no view of the plate, so there is no handle or print to go by and the light has to match.
export function judge(frame, view, refs, lastPrint = null, { spot = false } = {}) {
  const f = blur(frame), at = refs.map((r, i) => ({ raw: r, r: blur(r), ...regions(view.plates?.[i] || view.plate) }));
  // Asked at the place that fits best, or at the first one when none fits.
  const poor = (x) => {
    const seen = stats(f, x.plate);
    if (seen.mean < LIMITS.minMean || seen.mean > LIMITS.maxMean) return { verdict: 'unknown', why: 'picture is too dark or too bright' };
    return stats(f, x.around).sd < LIMITS.minSpread ? { verdict: 'unknown', why: 'picture has no detail' } : null;
  };
  const same = (img, x, px) => alike(shapes(img, px), shapes(x.raw, px), px);
  const fShapes = spot ? null : shapeMap(frame);
  const shiftCache = new Map();
  const shiftedOf = (dx, dy) => {
    const key = `${dx},${dy}`;
    if (!shiftCache.has(key)) { const raw = shiftBuffer(frame, dx, dy); shiftCache.set(key, { raw, blur: dx || dy ? blur(raw) : f }); }
    return shiftCache.get(key);
  };
  const posed = at.map((x) => ({ ...x, pose: correlation(f, x.r, x.around), bed: stats(x.r, x.front).sd < LIMITS.minSpread ? 1 : correlation(f, x.r, x.front) }))
    .filter((x) => x.pose >= LIMITS.pose && x.bed >= LIMITS.front).map((x) => {
      if (spot) return { ...x, dx: 0, dy: 0, sf: frame, sfb: f, rim: 1, patch: largestPatch(f, x.r, x.plate), faint: 0, soft: 0 };
      const { dx, dy } = bestEdgeShift(fShapes, shapes(x.raw, x.edge), x.edge);
      const { raw: sf, blur: sfb } = shiftedOf(dx, dy);
      return { ...x, dx, dy, sf, sfb, rim: same(sf, x, x.edge), ...oddPatch(sfb, x.r, x.plate, gains(f, x.r, x.around)) };
    });
  if (!posed.length) return { away: true, ...(poor(at[0]) || { verdict: 'unknown', why: 'camera or bed is not where it was when the check was set up' }) };
  // Only the empty pictures that fit the whole plate about as well as the best one count, never one that merely shows the least.
  const fit = posed.filter((x) => x.rim >= LIMITS.edge), all = fit.length ? fit : posed, near = Math.min(...all.map((x) => x.miss ?? 0)) * LIMITS.near;
  const worst = (x) => Math.max(x.patch, x.faint, x.soft), best = all.filter((x) => !(x.miss > near)).reduce((a, b) => (worst(b) < worst(a) ? b : a)), { patch, faint, soft, plate, around, rim } = best, bad = poor(best);
  if (bad) return bad;
  // The room tells how the light changed, and light how much more or less than that the plate did.
  const room = gains(f, best.r, around), own = gains(best.sfb || f, best.r, plate), light = Math.max(...own.map((g, c) => Math.max(g / room[c], room[c] / g)));
  const out = { patch: +patch.toFixed(4), pose: +best.pose.toFixed(3), light: +light.toFixed(3) };
  if (spot && light > LIMITS.light && apart(f, best.r, plate, room) >= LIMITS.whole) return { verdict: 'unknown', why: 'this does not look like the empty pictures', ...out };
  let marks = 1;
  if (!spot) {
    // A plate is known by its shapes: its front edge with the handle, and its print. Its brightness and color say little, as plates differ.
    marks = same(best.sf, best, plate);
    Object.assign(out, { faint: +faint.toFixed(4), soft: +soft.toFixed(4), edge: +rim.toFixed(3), marks: +marks.toFixed(3) });
    if (best.dx || best.dy) out.shift = [best.dx, best.dy];
    if (rim < LIMITS.edge) return { verdict: 'unknown', why: 'the front edge of the plate does not show, so the plate may be missing', ...out };
  }
  if (patch >= LIMITS.occupied) return { verdict: 'occupied', why: 'something is on the plate', ...out };
  if (patch > LIMITS.clear || faint > LIMITS.small) return { verdict: 'unknown', why: 'there may be something small on the plate', ...out };
  if (soft > LIMITS.soft) return { verdict: 'unknown', why: 'there is a shadow on the plate that could hide something', ...out };
  if (light > (marks >= LIMITS.marks ? LIMITS.far : LIMITS.light)) return { verdict: 'unknown', why: 'the light on the plate is not like the light around it', ...out };
  if (!spot) {
    const aroundChanged = aroundChange(frame, best.raw, around);
    out.around = +aroundChanged.toFixed(4);
    if (aroundChanged >= LIMITS.around) return { verdict: 'unknown', why: 'something is in view near the plate', ...out };
  }
  if (lastPrint && correlation(f, blur(lastPrint), around) >= LIMITS.pose) {
    const last = spot ? { patch: largestPatch(f, blur(lastPrint), plate), faint: 0 } : oddPatch(f, blur(lastPrint), plate, gains(f, blur(lastPrint), around));
    if (last.patch <= LIMITS.clear && last.faint <= LIMITS.small) return { verdict: 'unknown', why: 'the plate looks the same as when the last print ended; press Plate cleared if it is empty', ...out };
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
    return judge(img, v, v.refs.map((r) => this.image(r)), lastPrint, { spot: SPOTS.includes(viewName) });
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
    this._lastClear = null;
    if (!this.setup.views.plate) return { verdict: 'unknown', why: 'plate check is not set up' };
    const verdicts = [], frames = {};
    let offline = null;
    for (const view of this.cameras) {
      const seen = [], places = this.places(view).map((v) => { const lp = `${v}-last-print.rgb`; return [v, useLastPrint && existsSync(join(this.dir, lp)) ? this.image(lp) : null]; });
      let lastBest = null;
      try {
        for (let i = 0; i < this.cfg.camera.samples; i++) {
          if (i) await new Promise((r) => setTimeout(r, this.cfg.camera.gapMs));
          const at = [], grabbed = {};
          for (const [v, last] of places) {
            const img = await this.grab(v, this.setup.views[v].box);
            grabbed[v] = img;
            at.push({ place: v, ...this.judge(v, img, last) });
          }
          const best = atPlace(at);
          if (best.verdict === 'clear' && best.place) lastBest = { place: best.place, img: grabbed[best.place] };
          seen.push({ view, ...best });
        }
      } catch (e) { offline = { view, verdict: 'unknown', why: e.message }; continue; }
      const combined = combine(seen);
      if (combined.verdict === 'clear' && lastBest) frames[lastBest.place] = lastBest.img;
      verdicts.push(combined);
    }
    // Each view is proven on its own, so one may stand in while the other is offline. When both answer they must agree.
    const out = verdicts.length ? combine(verdicts) : offline;
    if (out?.verdict === 'clear' && Object.keys(frames).length) this._lastClear = frames;
    return out;
  }

  // Save the just-verified clear frame of a newly arrived spare plate as an empty reference without undoing proof.
  // Caller must gate strictly on a fault-free swap, confirmed-gone old plate, confirmed-clear arrival, and no printer error.
  teachClear(maxRefs = 60) {
    if (!this.ready || !this._lastClear) return null;
    const frames = this._lastClear;
    this._lastClear = null;
    const added = [];
    for (const [viewName, img] of Object.entries(frames)) {
      const v = this.setup.views[viewName];
      if (!v || !v.plate || v.refs.length >= maxRefs) continue;
      const file = `${viewName}-clear-${v.refs.length + 1}.rgb`;
      this.store(file, img);
      v.refs.push(file);
      v.plates.push(v.plate);
      added.push(viewName);
    }
    if (added.length) this.save();
    return added.length ? added : null;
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