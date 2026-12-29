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
