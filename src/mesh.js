// STL reading and the checks that must pass before slicing.
export function parseStl(buf) {
  const n = buf.length >= 84 ? buf.readUInt32LE(80) : -1;
  if (n >= 0 && buf.length === 84 + n * 50) {
    const t = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) t[i * 9 + k] = buf.readFloatLE(84 + i * 50 + 12 + k * 4);
    return t;
  }
  const text = buf.toString('utf8');
  if (!/^\s*solid/.test(text)) throw new Error('Not a valid STL file');
  const v = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  for (let m; (m = re.exec(text));) v.push(+m[1], +m[2], +m[3]);
  if (!v.length || v.length % 9) throw new Error('Not a valid STL file');
  return Float32Array.from(v);
}

export function checkMesh(tris, { build = [180, 180, 180], zTol = 0.05 } = {}) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const ids = new Map(), edges = new Map();
  let volume = 0;
  const id = (i) => {
    const key = `${Math.round(tris[i] * 1e4)},${Math.round(tris[i + 1] * 1e4)},${Math.round(tris[i + 2] * 1e4)}`;
    let v = ids.get(key);
    if (v === undefined) ids.set(key, (v = ids.size));
    return v;
  };
  const errors = [];
  for (let i = 0; i < tris.length; i++) {
    if (!Number.isFinite(tris[i])) return { ok: false, errors: ['mesh has invalid numbers'] };
    const a = i % 3;
    if (tris[i] < min[a]) min[a] = tris[i];
    if (tris[i] > max[a]) max[a] = tris[i];
  }
  for (let f = 0; f < tris.length; f += 9) {
    const [a, b, c] = [id(f), id(f + 3), id(f + 6)];
    const [x1, y1, z1, x2, y2, z2, x3, y3, z3] = tris.subarray(f, f + 9);
    volume += (x1 * (y2 * z3 - z2 * y3) - y1 * (x2 * z3 - z2 * x3) + z1 * (x2 * y3 - y2 * x3)) / 6;
    if (a === b || b === c || a === c) continue; // zero-area sliver
    for (const [p, q] of [[a, b], [b, c], [c, a]]) edges.set(`${p}_${q}`, (edges.get(`${p}_${q}`) || 0) + 1);
  }
  let open = 0;
  for (const [k, count] of edges) {
    const [p, q] = k.split('_');
    if ((edges.get(`${q}_${p}`) || 0) !== count) open++;
  }
  const size = max.map((m, i) => +(m - min[i]).toFixed(3));
  if (!tris.length) errors.push('mesh is empty');
  if (open) errors.push(`mesh is not watertight (${open} open edges)`);
  if (!open && volume <= 0) errors.push('mesh is inside out or has no volume');
  if (Math.abs(min[2]) > zTol) errors.push(`lowest point is at ${min[2].toFixed(2)} mm, not on the plate`);
  size.forEach((s, i) => { if (s > build[i]) errors.push(`${'XYZ'[i]} is ${s} mm, over the ${build[i]} mm limit`); });
  return { ok: !errors.length, errors, size, watertight: !open, zMin: +min[2].toFixed(3), triangles: tris.length / 9 };
}

// What holds each separate piece to the plate. A printer says "finished" even when a part tips off a foot that is too small, so that is caught here.
// Millimetres. A low piece (LOW) holds on anything. Under NONE a foot gets refused, under BRIM it gets a flat rim that holds it down.
// span is how much of the part, seen from above, the foot reaches across: a thin ring as wide as the part stands well. fill is how much it covers.
const LOW = 5, NONE = { area: 5, span: 0.03, fill: 0, slender: 15 }, BRIM = { area: 25, span: 0.08, fill: 0.08, slender: 4 };
export function footing(tris, { zTol = 0.05 } = {}) {
  const up = [], ids = new Map(), root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  const id = (i) => { const k = `${Math.round(tris[i] * 1e4)},${Math.round(tris[i + 1] * 1e4)},${Math.round(tris[i + 2] * 1e4)}`; let v = ids.get(k); if (v === undefined) { ids.set(k, (v = ids.size)); up.push(v); } return v; };
  const at = [];
  for (let f = 0; f < tris.length; f += 9) { const a = id(f); up[root(id(f + 3))] = root(a); up[root(id(f + 6))] = root(a); at.push(a); }
  const pieces = new Map(), dirs = Array.from({ length: 36 }, (_, i) => [Math.cos((i * Math.PI) / 36), Math.sin((i * Math.PI) / 36)]);
  let floor = Infinity;
  for (let i = 2; i < tris.length; i += 3) floor = Math.min(floor, tris[i]);
  at.forEach((a, n) => {
    const r = root(a), f = n * 9, t = tris.subarray(f, f + 9);
    let p = pieces.get(r);
    if (!p) pieces.set(r, (p = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], area: 0, near: dirs.map(() => Infinity), far: dirs.map(() => -Infinity) }));
    for (let i = 0; i < 9; i++) { p.lo[i % 3] = Math.min(p.lo[i % 3], t[i]); p.hi[i % 3] = Math.max(p.hi[i % 3], t[i]); }
    if (Math.max(t[2], t[5], t[8]) > floor + zTol) return;
    p.area += Math.abs((t[3] - t[0]) * (t[7] - t[1]) - (t[6] - t[0]) * (t[4] - t[1])) / 2;
    dirs.forEach(([x, y], d) => { for (let v = 0; v < 9; v += 3) { const s = t[v] * x + t[v + 1] * y; p.near[d] = Math.min(p.near[d], s); p.far[d] = Math.max(p.far[d], s); } });
  });
  let worst = { hold: 'good' };
  for (const p of pieces.values()) {
    const tall = p.hi[2] - p.lo[2];
    if (p.lo[2] > floor + zTol || tall <= LOW) continue; // the slicer joins a piece that starts higher up to what is under it
    const across = p.far.map((v, d) => (p.area ? v - p.near[d] : 0)), width = Math.min(...across), plan = (p.hi[0] - p.lo[0]) * (p.hi[1] - p.lo[1]) || 1;
    const under = (r) => p.area < r.area || (across[0] * across[18]) / plan < r.span || p.area / plan < r.fill || tall > width * r.slender, hold = under(NONE) ? 'none' : under(BRIM) ? 'brim' : 'good';
    const is = { hold, area_mm2: +p.area.toFixed(1), width_mm: +width.toFixed(1), height_mm: +tall.toFixed(1), part_mm: +Math.max(p.hi[0] - p.lo[0], p.hi[1] - p.lo[1]).toFixed(1) }, rank = ['good', 'brim', 'none'];
    if (rank.indexOf(hold) > rank.indexOf(worst.hold) || (hold === worst.hold && !(worst.area_mm2 <= is.area_mm2))) worst = is;
  }
  return worst;
}
