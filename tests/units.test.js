import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { loadEnv } from '../src/envfile.js';
import { join } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { acquireLock } from '../src/util.js';
import { parseStl, checkMesh, footing } from '../src/mesh.js';
import { parseJob } from '../src/job.js';
import { readZip, writeZip } from '../src/zip.js';
import { inspectSliced, checkSwapGcode, extractSwap, addSwap, REST_S } from '../src/gcode3mf.js';
import { swapSteps } from '../src/moves.js';
import { parseOld, carryOver, fill } from '../deploy/adopt.mjs';
import { parseNotice, apply, listen, neighbours, look } from '../deploy/find.mjs';
import { buildSettings, flattenProfile, prepare, toStl, usable } from '../src/slicer.js';
import { LocalStore, RcloneStore } from '../src/storage.js';
import { loadConfig, liveProblems } from '../src/config.js';
import { discovery } from '../src/ha.js';
import { proveWatch, watchProven } from '../src/seen.js';
import { look as watchLook, strands, forget, total, watchBox, closeups, SIZE, VIEW, RULE } from '../src/watch.js';
import { colorName } from '../src/status.js';
import { normalize } from '../src/printer.js';
import { tmp, config, JOB } from './helpers.js';

// A cube as STL text. Options break it in one way each.
export function cube({ s = 10, z = 0, flip = false, drop = 0 } = {}) {
  const v = [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]].map(([a, b, c]) => [a, b, c + z]);
  let f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  if (flip) f = f.map(([a, b, c]) => [a, c, b]);
  return Buffer.from(`solid c\n${f.slice(drop).map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${v[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid c\n`);
}
const mesh = (o) => checkMesh(parseStl(cube(o)));

test('mesh checks', () => {
  assert.deepEqual([mesh().ok, mesh().size], [true, [10, 10, 10]]);
  assert.match(mesh({ drop: 1 }).errors[0], /watertight/);
  assert.match(mesh({ flip: true }).errors[0], /inside out/);
  assert.match(mesh({ z: 3 }).errors[0], /not on the plate/);
  assert.match(mesh({ s: 181 }).errors[0], /over the 180/);
  assert.throws(() => parseStl(Buffer.from('hello')), /valid STL/);
});

test('job files are checked', () => {
  assert.equal(parseJob(JSON.stringify(JOB)).ok, true);
  for (const bad of [{ job_id: '../x' }, { source_file: '../a.stl' }, { source_file: 'a.exe' }, { mode: 'now' }, { filament: {} }, { ams_lite: { target_slot: 9 } }, { layer_height_mm: 2 }, { infill_pct: 200 }, { replaces: '../x' }, { supports: 'yes' }, { brim: 5 }]) assert.equal(parseJob(JSON.stringify({ ...JOB, ...bad })).ok, false, JSON.stringify(bad));
  assert.equal(parseJob('{').ok, false); assert.equal(parseJob('null').ok, false);
  const guide = readFileSync(new URL('../PRINTING.md', import.meta.url), 'utf8').match(/```json\n([\s\S]*?)```/)[1];
  assert.deepEqual(parseJob(guide).errors, undefined, 'the job file shown in PRINTING.md must be one Ariadne accepts');
});

test('zip files round-trip and a cut file is refused', () => {
  const z = writeZip([['a.txt', 'one'], ['b/c.bin', Buffer.alloc(5000, 1)]]);
  assert.equal(readZip(z).get('a.txt')().toString(), 'one'); assert.equal(readZip(z).get('b/c.bin')().length, 5000);
  assert.throws(() => readZip(z.subarray(0, z.length - 30)));
});

const head = '; printer_model = Bambu Lab A1 mini\n; nozzle_diameter = 0.4\n; filament_type = PLA\n; model printing time: 9m; total estimated time: 1h 5m 0s\n; total layer number: 40\n;===== machine: A1 mini =====\nM104 S220\nM140 S60\nG1 X10 E1\n; EXECUTABLE_BLOCK_END\n';
const sliced = (t) => inspectSliced(writeZip([['Metadata/plate_1.gcode', t]]), { filament: 'PLA', nozzle: 0.4 });
test('sliced files are checked', () => {
  const good = sliced(head); assert.deepEqual([good.ok, good.minutes, good.layers], [true, 65, 40]);
  // How each slicer writes the weight. The first is what the slicer on the home server writes, after the settings.
  for (const line of ['; filament used [mm] = 4219.91\n; filament used [cm3] = 10.15\n; filament used [g] = 12.79', '; total filament used [g] = 12.79', '; total filament weight [g] : 12.79']) assert.equal(sliced(`; filament_density: 1.26\n${head}${line}\n`).grams, 12.79, line);
  assert.equal(good.grams, null);
  for (const [a, b, re] of [['A1 mini', 'P1S', /not the A1 mini/], ['; EXECUTABLE_BLOCK_END', ';', /no known end/], [';===== machine: A1 mini', ';', /own steps/], ['G1 X10 E1', 'G1 X10 E1\nG1 X65 Y245 F12000', /moves Y outside/], ['= 0.4', '= 0.6', /nozzle size/], ['= PLA', '= ABS', /job needs PLA/], ['S220', 'S350', /nozzle temp/], ['S60', 'S110', /bed temp/], ['G1 X10 E1', '', /prints nothing/]]) assert.match(sliced(head.replace(a, b)).errors.join(), re);
  assert.equal(sliced(head + 'G91\nG1 Y-20\nG90\nG1 Z-1.01\nG1 X-13.5 Y180 Z180 ; Y999\n').ok, true);
  assert.equal(inspectSliced(Buffer.from('G28\n'), { filament: 'PLA', nozzle: 0.4 }).ok, false);
});

test('swap files that heat, home, extrude or leave the printer are refused', () => {
  const ok = 'G90\nG1 Z180\nG1 X-10\nG1 Y180\nG1 Y0\n';
  assert.equal(checkSwapGcode(ok).ok, true);
  for (const bad of ['G28', 'M104 S200', 'M190 S60', 'G1 X5 E3', 'G1 Z250', 'M502']) assert.equal(checkSwapGcode(ok + bad).ok, false, bad);
  for (const bad of ['G1X500', 'M104S200', 'G28X', 'G92 Z0', 'G91\nG1 Z190', 'G1 X-10\nG91\nG1 X-10', 'N5 M104 S200', 'g1 x500', 'G01 X500', 'G1 X10 M104 S200', 'G1 X', 'hello', 'G1 X1 E+.5', 'M140 S60 ; ok', 'T1']) assert.equal(checkSwapGcode(ok + bad + '\n').ok, false, bad);
  assert.equal(checkSwapGcode('G91\nG1 Z10\nG1 Z10\nG1 Z10\nG1 Z10\n').ok, false, 'relative from an unknown place');
  for (const good of ['G91\nG1 Z-10 F300\nG90', 'G4P500', 'M400', '(note) G1X10Y5F3000', 'M104 S0']) assert.deepEqual(checkSwapGcode(ok + good + '\n').errors, [], good);
  assert.equal(checkSwapGcode('; nothing\n').ok, false);
});

const END = 'M140 S0\n{if (max_layer_z + 100.0) < 180}\n    G1 Z{max_layer_z + 100.0} F600\n    G1 Z{max_layer_z +98.0}\n{else}\n    G1 Z180 F600\n    G1 Z180\n{endif}\nM400 P100\nG1 X-13 Y180 F3600\nM400 S1\nM18 X Y Z\n';
export function fakeProfiles() {
  const d = tmp();
  for (const [k, n, x] of [['machine', 'Bambu Lab A1 mini 0.4 nozzle', { printer_model: 'Bambu Lab A1 mini', include: ['A1 mini end'] }], ['process', '0.20mm Standard @BBL A1M', {}], ['filament', 'Bambu PLA Basic @BBL A1M', { filament_type: ['PLA'] }], ['filament', 'Generic PETG @BBL A1M', { filament_type: ['PETG'] }]]) {
    mkdirSync(join(d, k), { recursive: true });
    writeFileSync(join(d, k, 'base.json'), JSON.stringify({ name: `${k}_base`, a: '1', b: '1' }));
    writeFileSync(join(d, k, `${n.replace(/\W/g, '_')}.json`), JSON.stringify({ name: n, inherits: `${k}_base`, b: '2', ...x }));
  }
  writeFileSync(join(d, 'machine', 'end.json'), JSON.stringify({ name: 'A1 mini end', instantiation: 'false', a: '3', b: '3', machine_end_gcode: END }));
  return d;
}
test('a print always ends in one place with the motors on', () => {
  const end = buildSettings(fakeProfiles(), JOB).machine.machine_end_gcode;
  assert.match(end, /G1 Z180 F600\n *G1 Z180\nM400 P100\nG1 X-13 Y180 F3600/);
  assert.doesNotMatch(end, /^\s*M(18|84)\b|max_layer_z \+ 100|\{if|\{endif/m);
  assert.match(end, /M140 S0/);
});
test('slicer settings are flattened and follow the job', () => {
  const d = fakeProfiles(), s = buildSettings(d, { ...JOB, infill_pct: 15, layer_height_mm: 0.16, supports: 'none' });
  assert.deepEqual([s.machine.a, s.machine.b, s.machine.inherits, s.machine.include, s.machine.name], ['3', '2', undefined, undefined, 'Bambu Lab A1 mini 0.4 nozzle']);
  assert.match(s.machine.before_layer_change_gcode, /G92 E0/);
  assert.deepEqual([s.process.sparse_infill_density, s.process.layer_height, s.process.enable_support], ['15%', '0.16', '0']);
  assert.throws(() => buildSettings(d, { ...JOB, filament: { type: 'ABS' } }), /no print settings/);
  assert.throws(() => flattenProfile(d, 'machine', 'nope'), /not found/);
});

test('a model that reads other files is refused', async () => {
  const f = join(tmp(), 'x.scad');
  for (const t of ['include </etc/passwd>', 'import("/etc/hosts");', 'surface("x.png");']) { writeFileSync(f, t); await assert.rejects(toStl(f, tmp(), config()), /not allowed/); }
});

test('folders: local, and Drive through a stand-in rclone with a real Google Doc name', async () => {
  const d = tmp(), l = new LocalStore(d);
  await l.put('Inbox', 'a.json', '{}'); const [f] = await l.list('Inbox'); await l.archive(f, 'ZZ');
  assert.equal((await l.list('Inbox')).length, 0); assert.equal((await l.list('Done'))[0].name, 'ZZ_a.json');
  const bin = join(d, 'rclone'), log = join(d, 'calls');
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> ${log}\ncase $1 in lsjson) echo '[{"Path":"top.scad.txt"},{"Path":"job.json"}]';; cat) printf '\\357\\273\\277cube(\\342\\200\\234x\\342\\200\\235);\\r\\n';; rcat) cat > ${d}/up;; esac\n`); chmodSync(bin, 0o755);
  const r = new RcloneStore({ remote: 'zz', rootFolderId: 'ROOT' }, bin), list = await r.list('Inbox');
  assert.deepEqual(list.map((x) => x.name), ['top.scad', 'job.json']);
  assert.equal((await r.read('Inbox', list[0])).toString(), 'cube("x");\n');
  await r.put('Sliced', 'x.3mf', Buffer.from('data')); assert.equal(readFileSync(join(d, 'up'), 'utf8'), 'data');
  await r.archive(list[0], 'ZZ'); assert.match(readFileSync(log, 'utf8'), /moveto zz:Inbox\/top\.scad\.txt zz:Done\/ZZ_top\.scad\.txt .*ROOT/);
});

test('nothing private is a default, and live needs everything', () => {
  const c = loadConfig({}); assert.equal(c.mode, 'dry_run'); assert.equal(c.cycler.enabled, false);
  assert.equal([c.printer.host, c.printer.serial, c.printer.accessCode, c.camera.url, c.mqtt.host].join(''), '');
  assert.deepEqual(liveProblems(c, { visionReady: false }).filter((x) => /failed print/.test(x)).length, 1); assert.equal(liveProblems(c, { visionReady: false }).length, 4);
  c.watch.dir = 'w'; assert.deepEqual([true, false].map((watchReady) => liveProblems(c, { visionReady: true, watchReady }).filter((x) => /never been shown/.test(x)).length), [0, 1]);
  assert.throws(() => loadConfig({ ARIADNE_MODE: 'yolo' }));
});

test('Home Assistant entities have the ids the board uses', () => {
  const ids = JSON.stringify(discovery());
  for (const id of ['a1_mini_plate_cycler_plates_remaining', 'a1_mini_clear_plate', 'ariadne_alert', 'ariadne_resume']) assert.ok(ids.includes(id), id);
});

test('the whole command in dry run: job in, sliced file out, nothing sent', async () => {
  const d = tmp(), box = join(d, 'box'), bin = join(d, 'orca');
  mkdirSync(join(box, 'Inbox'), { recursive: true });
  writeFileSync(join(box, 'Inbox', 'part.stl'), cube()); writeFileSync(join(box, 'Inbox', 'job.json'), JSON.stringify(JOB));
  writeFileSync(join(d, 'ok.3mf'), writeZip([['Metadata/plate_1.gcode', head]]));
  writeFileSync(bin, `#!/bin/sh\nwhile [ $# -gt 0 ]; do case $1 in --outputdir) o=$2;; --export-3mf) n=$2;; esac; shift; done\ncp ${d}/ok.3mf "$o/$n"\n`); chmodSync(bin, 0o755);
  const env = { PATH: process.env.PATH, HOME: d, ARIADNE_STATE_DIR: join(d, 'state'), ARIADNE_STORAGE: 'local', ARIADNE_LOCAL_DIR: box, ARIADNE_SLICER_BIN: bin, ARIADNE_SLICER_PROFILES: fakeProfiles() };
  const cli = (...a) => execFileSync(process.execPath, ['bin/ariadne.js', ...a], { env, encoding: 'utf8' });
  cli('tick'); assert.ok(existsSync(join(box, 'Sliced', `${JOB.job_id}.gcode.3mf`)));
  const s = JSON.parse(cli('status')); assert.equal(s.mode, 'dry_run'); assert.ok(!/print|sent/i.test(s.jobs[JOB.job_id]) || /would|dry/i.test(JSON.stringify(s)), JSON.stringify(s));
});
test('a command typed by hand waits for a pass in progress; a second pass leaves', async () => {
  const d = tmp(), env = { PATH: process.env.PATH, HOME: d, ARIADNE_STATE_DIR: join(d, 'state'), ARIADNE_STORAGE: 'local', ARIADNE_LOCAL_DIR: join(d, 'box') };
  const cli = (a) => new Promise((ok) => execFile(process.execPath, ['bin/ariadne.js', a], { env }, (e, out) => ok(out)));
  const release = acquireLock(join(d, 'state', 'lock'));
  assert.match(await cli('tick'), /already_running/);
  const waiting = cli('status'); setTimeout(release, 900);
  assert.equal(JSON.parse(await waiting).mode, 'dry_run');
});
test('a lock left by a process that is gone does not block, also when its number is in use again', () => {
  const f = join(tmp(), 'lock');
  for (const left of ['999999999', `${process.pid} other-boot:1`, '']) { writeFileSync(f, left); const free = acquireLock(f); assert.ok(free, left); assert.equal(acquireLock(f), null); free(); }
});
test('settings file: taken as written, refused when others can read it', () => {
  const d = tmp(), f = join(d, 'a.env');
  writeFileSync(f, '# note\nARIADNE_MODE=dry_run\nARIADNE_X=a b$HOME#"\\=c\n', { mode: 0o600 });
  const e = loadEnv({ ARIADNE_ENV_FILE: f, ARIADNE_MODE: 'live' });
  assert.equal(e.ARIADNE_X, 'a b$HOME#"\\=c'); assert.equal(e.ARIADNE_MODE, 'live');
  chmodSync(f, 0o644); assert.throws(() => loadEnv({ ARIADNE_ENV_FILE: f }), /chmod 600/);
  assert.deepEqual(loadEnv({ ARIADNE_ENV_FILE: join(d, 'none'), A: '1' }), { ARIADNE_ENV_FILE: join(d, 'none'), A: '1' });
});

test('the plate swap comes out of a repeated self-test, or not at all', () => {
  const block = (n, extra = '') => `;swap start ${n}\r\nG0 X-10 F5000;  park \\n\r\n\\n\r\nG0 Z186 ;\r\nG0 Y120 F500; lift \\\r\nG4 P500; wait\r\nG0 Y-5 F200\r\n${extra};swap end\r\nM73 P10\r\n`;
  const out = extractSwap(`G28\r\n${block(1, 'G28 Z P0 T300\r\n')}${block(2)}${block(3)}`);
  assert.equal(out, 'G90\nG0 X-10 F5000\nG0 Z186\nG0 Y120 F500\nG4 P500\nG0 Y-5 F200\nM400\n');
  assert.equal(checkSwapGcode(out).ok, true);
  assert.throws(() => extractSwap(block(1)), /no repeated/);
  assert.throws(() => extractSwap(block(2) + block(3).replace('Y120', 'Y121')), /differ/);
  assert.throws(() => extractSwap(block(2, 'M104 S200\r\n') + block(3, 'M104 S200\r\n')), /heats/);
});

test('older settings are carried over by name only, into empty places only', () => {
  const old = parseOld('# old\nTAPO_CAMERA_IP=zz.invalid\nTAPO_CAMERA_USER="zz user"\nTAPO_CAMERA_PASS=\'zz p@$s#\'\nTAPO_CAMERA_RTSP_HD=rtsp://${TAPO_CAMERA_IP}/x\nexport BAMBU_HOST=printer.invalid # note\nBAMBU_PASS=\nHA_URL=http://ha.invalid:8123/api/\nHA_TOKEN=zz-token\n');
  assert.equal(old.TAPO_CAMERA_RTSP_HD, '');
  const got = carryOver(old);
  assert.deepEqual(got, { ARIADNE_CAMERA_URL: 'rtsp://zz%20user:zz%20p%40%24s%23@zz.invalid:554/stream1', ARIADNE_PRINTER_HOST: 'printer.invalid', ARIADNE_HA_URL: 'http://ha.invalid:8123', ARIADNE_HA_TOKEN: 'zz-token' });
  const r = fill('ARIADNE_CAMERA_URL=\nARIADNE_PRINTER_HOST=mine.invalid\n', got);
  assert.match(r.text, /^ARIADNE_CAMERA_URL=rtsp:\/\/zz%20user/m); assert.match(r.text, /^ARIADNE_PRINTER_HOST=mine\.invalid$/m); assert.match(r.text, /^ARIADNE_HA_TOKEN=zz-token$/m);
  assert.deepEqual(r.report, ['carried  ARIADNE_CAMERA_URL', 'kept     ARIADNE_PRINTER_HOST, already set here', 'carried  ARIADNE_HA_URL', 'carried  ARIADNE_HA_TOKEN']);
  assert.ok(!r.report.join().includes('zz'));
});

test('find reads the printer\'s own notice, fills the serial number and follows a changed address', async () => {
  const notice = (host, usn, model = 'N1') => `NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nLocation: ${host}\r\nNT: urn:bambulab-com:device:3dprinter:1\r\nUSN: ${usn}\r\nDevModel.bambu.com: ${model}\r\n\r\n`;
  assert.deepEqual(parseNotice(notice('192.0.2.7', '0300TESTSERIAL1')), { host: '192.0.2.7', serial: '0300TESTSERIAL1' });
  assert.equal(parseNotice(notice('192.0.2.7', '0300TESTSERIAL1', 'C11')), null);
  assert.equal(parseNotice('hello'), null);
  const one = [{ host: '192.0.2.7', serial: '0300TESTSERIAL1' }], two = [...one, { host: '192.0.2.8', serial: '0300TESTSERIAL2' }];
  const env = 'ARIADNE_PRINTER_HOST=192.0.2.5\nARIADNE_PRINTER_SERIAL=\n', r = apply(env, one);
  assert.match(r.text, /HOST=192\.0\.2\.7\nARIADNE_PRINTER_SERIAL=0300TESTSERIAL1/);
  assert.doesNotMatch(r.report.join('\n'), /192|0300/);
  assert.match(apply(env, two).report[0], /^STOP/);
  assert.equal(apply(env, two).text, env);
  assert.match(apply(r.text, [two[1]]).report[0], /^STOP/);
  assert.match(apply(env, []).report[0], /^missing/);
  const heard = listen(700, [42021]), { createSocket } = await import('node:dgram'), s = createSocket('udp4');
  setTimeout(() => s.send(notice('127.0.0.1', '0300TESTSERIAL1'), 42021, '127.0.0.1', () => s.close()), 200);
  assert.deepEqual(await heard, [{ host: '127.0.0.1', serial: '0300TESTSERIAL1' }]);
  const routes = 'Iface Destination Gateway\neth9 00000000 0102A8C0\n', nets = (address) => ({ eth9: [{ family: 'IPv4', address }] });
  const near = neighbours(routes, nets('10.0.0.9'));
  assert.equal(near.length, 253); assert.ok(near.includes('10.0.0.254')); assert.ok(!near.includes('10.0.0.9'));
  assert.deepEqual(neighbours(routes, nets('198.51.100.4')), []); // never outside a home network
  assert.deepEqual(await look(['127.0.0.1'], 1), []);
});

test('only plain PLA and PETG can be used, and colors get everyday names', () => {
  for (const t of ['PLA', 'PETG', 'PLA Matte', 'pla']) assert.equal(usable(t), true, t);
  for (const t of ['PLA-CF', 'PLA-S', 'PETG-CF', 'PLAX', 'ABS', '', undefined]) assert.equal(usable(t), false, String(t));
  assert.equal(colorName('FFFFFFFF'), 'white (#FFFFFF)'); assert.equal(colorName('0A2CA5FF'), 'blue (#0A2CA5)'); assert.equal(colorName('00000000'), 'clear'); assert.equal(colorName(''), 'color not known');
});
test('what is left on a spool counts only when the spool says so itself', () => {
  const tray = (o) => normalize({ gcode_state: 'IDLE', ams: { ams: [{ tray: [{ id: '0', tray_type: 'PLA', ...o }] }] } }).trays[0].left;
  assert.equal(tray({ tray_uuid: '0'.repeat(32), remain: 0 }), -1); assert.equal(tray({ remain: 50 }), -1); assert.equal(tray({ tray_uuid: 'AB12', remain: 62 }), 62); assert.equal(tray({ tray_uuid: 'AB12', remain: -1 }), -1);
});
test('overlapping finds count once, faint ones not at all', () => {
  const a = [0.1, 0.1, 0.4, 0.4], b = [0.12, 0.1, 0.42, 0.4], c = [0.6, 0.6, 0.9, 0.9];
  assert.equal(+total([...a, ...b, ...c, ...c], [0.5, 0.6, 0.3, 0.05]).toFixed(2), 0.9); assert.equal(total([], []), 0);
  assert.equal(watchBox(undefined), undefined); assert.deepEqual(watchBox([0.2, 0.05, 0.5]), [0.2625, 0.0265, 0.44]);
});
test('the watch looks at close-ups that overlap, so a strand shows in several', () => {
  const big = Buffer.alloc(VIEW * VIEW * 3); big[(500 * VIEW + 400) * 3] = 9;
  const cut = closeups(big); assert.equal(cut.length, 12); assert.ok(cut.every((c) => c.length === SIZE * SIZE * 3)); assert.ok(cut.filter((c) => c.includes(9)).length >= 2);
});
test('the watch waits for a steady sign, and what this camera always sees is no sign', () => {
  const run = (m, title, levels) => levels.map((p) => watchLook(m, title, p)), n = (k, p) => Array(k).fill(p);
  assert.ok(run({}, 'a', n(300, 0.1)).every((x) => x === 'fine'));
  assert.ok(run({}, 'a', [...n(100, 0), 3, ...n(20, 0)]).every((x) => x !== 'pause'), 'one odd picture');
  const some = {}; run(some, 'a', n(200, 0)); const few = run(some, 'a', n(30, 0.5)); assert.equal(few.at(-1), 'warn'); assert.ok(!few.includes('pause'), 'a few strands warn only');
  const m = {}; run(m, 'a', n(200, 0)); const mess = run(m, 'a', n(15, 2.5)); assert.equal(mess[0], 'fine'); assert.equal(mess.at(-1), 'pause');
  const lamp = {}; run(lamp, 'a', n(2000, 0.9)); assert.ok(run(lamp, 'b', n(300, 0.9)).every((x) => x === 'fine'), 'something in view that looks like strands');
  assert.ok(run({}, 'a', n(RULE.settle - 1, 5)).every((x) => x === 'fine'));
});
test('a mess from the first layer on is seen, and never becomes what is usual', () => {
  const run = (m, title, levels) => levels.map((p) => watchLook(m, title, p)), n = (k, p) => Array(k).fill(p), m = {};
  run(m, 'a', n(60, 0.05)); assert.ok(run(m, 'b', n(130, 2)).includes('pause')); assert.ok(m.usual > 1); assert.equal(strands(m, [2, 2, 2]), true);
  forget(m); assert.deepEqual([+m.usual.toFixed(2), m.seen], [0.05, 60]); assert.ok(run(m, 'c', n(60, 2)).includes('pause'), 'the next print is watched as strictly');
  assert.ok(run({}, 'a', n(60, 2)).includes('pause'), 'also in the very first print');
});
test('strands on a plate at rest: the middle of a few pictures decides', () => {
  assert.equal(strands({}, [0.06, 3, 0.07]), false); assert.equal(strands({}, [0.5, 0, 0.6]), true); assert.equal(strands({ before: { usual: 0.9 } }, [1, 1, 1]), false);
});

// A solid turned around an upright axis: pairs of radius and height, from the bottom up.
const turned = (rings, x = 0, n = 48) => {
  const at = ([r, z], i) => [x + r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), z], t = [], lo = rings[0], hi = rings.at(-1);
  for (let i = 0; i < n; i++) {
    t.push([x, 0, lo[1]], at(lo, i + 1), at(lo, i), [x, 0, hi[1]], at(hi, i), at(hi, i + 1));
    for (let k = 1; k < rings.length; k++) { const [a, b] = [rings[k - 1], rings[k]]; t.push(at(a, i), at(a, i + 1), at(b, i + 1), at(a, i), at(b, i + 1), at(b, i)); }
  }
  return Float32Array.from(t.flat());
};
const TIPPY = [[2, 0], [6, 4], [20, 14], [7, 18], [4, 32], [3, 34]]; // the first top, which stood on its tip, came loose and ended as strands
test('a part that stands on too small a foot is found', () => {
  const on = (rings, x) => { const t = turned(rings, x); assert.equal(checkMesh(t).ok, true, JSON.stringify(checkMesh(t))); return footing(t); };
  assert.deepEqual([on(TIPPY).hold, on(TIPPY).part_mm, on(TIPPY).height_mm], ['none', 40, 34]);
  assert.equal(on([[0.8, 0], [10, 5], [15, 15], [10, 25], [0.8, 30]]).hold, 'none', 'a ball');
  assert.equal(on([[4, 0], [4, 150]]).hold, 'none', 'a pole'); assert.equal(on([[5, 0], [5, 100]]).hold, 'brim', 'a tall pin'); assert.equal(on([[6, 0], [20, 20]]).hold, 'brim', 'a cone on its small end');
  for (const good of [[[20, 0], [20, 30]], [[20, 0], [2, 34]], [[2, 0], [2, 4]]]) assert.equal(on(good).hold, 'good');
  assert.equal(footing(parseStl(cube())).hold, 'good');
  assert.equal(footing(Float32Array.from([...turned([[20, 0], [20, 30]]), ...turned(TIPPY, 50)])).hold, 'none', 'each piece stands by itself');
});
test('such a part is refused with the reason, or gets a brim, before the slicer runs', async () => {
  const d = fakeProfiles(), work = tmp(), c = config(); c.slicer.profilesDir = d; c.slicer.bin = '/nonexistent/slicer';
  const stl = (rings) => { const t = turned(rings), b = Buffer.alloc(84 + (t.length / 9) * 50); b.writeUInt32LE(t.length / 9, 80); t.forEach((v, i) => b.writeFloatLE(v, 84 + Math.floor(i / 9) * 50 + 12 + (i % 9) * 4)); const f = join(tmp(), 'p.stl'); writeFileSync(f, b); return f; };
  const r = await prepare(JOB, stl(TIPPY), work, c); assert.equal(r.ok, false); assert.match(r.errors[0], /would come loose: it stands on a foot of only 12\.5 mm2, 4 mm wide, and is 34 mm tall and 40 mm wide\. Give it a wide flat base/);
  const brim = async (rings, job) => { await assert.rejects(prepare({ ...JOB, ...job }, stl(rings), work, c), /could not start/); const p = JSON.parse(readFileSync(join(work, 'process.json'), 'utf8')); return [p.brim_type, p.brim_width]; };
  assert.deepEqual(await brim([[5, 0], [5, 100]], { brim: 'none' }), ['outer_only', '8']); assert.deepEqual(await brim(TIPPY, { supports: 'auto' }), ['outer_only', '8']);
  assert.notEqual((await brim([[20, 0], [20, 30]], {}))[0], 'outer_only');
});

test('a print gets a rest and then the approved swap, right before its own last line, and nothing else changes', () => {
  const swap = 'G90\nG1 Z180\n', body = `${head}; EXECUTABLE_BLOCK_END\n; CONFIG_BLOCK_START\n`, file = writeZip([['3D/x.model', 'm'], ['Metadata/plate_1.gcode', body], ['Metadata/plate_1.gcode.md5', 'OLD']]);
  const z = readZip(addSwap(file, swap)), text = z.get('Metadata/plate_1.gcode')().toString(), at = body.lastIndexOf('; EXECUTABLE_BLOCK_END');
  assert.ok(text.startsWith(body.slice(0, at)) && text.endsWith(`M73 P100 R0\n${swap}M400\n${body.slice(at)}`)); assert.equal(z.get('3D/x.model')().toString(), 'm');
  const mid = text.slice(at, text.lastIndexOf('M73 P100 R0')), left = [...mid.matchAll(/^M73 P100 R(\d)$/gm)].map((m) => +m[1]);
  assert.deepEqual(left, [2, 1], 'no wait for the plate to cool'); assert.equal([...mid.matchAll(/^M400 S10$/gm)].length, REST_S / 10); assert.ok(REST_S <= 90); assert.ok(!/^G[0-3]\b/m.test(mid));
  assert.equal(z.get('Metadata/plate_1.gcode.md5')().toString(), createHash('md5').update(text).digest('hex').toUpperCase());
  assert.throws(() => addSwap(writeZip([['Metadata/plate_1.gcode', 'G1 X1\n']]), swap), /end of the sliced file/);
});
test('a print stopped on purpose is not a fault', () => {
  assert.equal(normalize({ print_error: 0x0300400c }).error, 0); assert.notEqual(normalize({ print_error: 0x0300400d }).error, 0);
});

test('the swap goes out in short pieces that each say how to move, with time enough for the moves', () => {
  const text = `G90\n${Array.from({ length: 5 }, (_, i) => `G1 X${i % 2 ? 100 : 0} F6000 ; there and back\nG1 Z${10 + i} F600`).join('\n')}\nG91\nG1 Y-10\nG1 Y-20 F3000\nG4 P2000\n`, steps = swapSteps(text, 4);
  assert.ok(steps.every((s) => s.gcode.split('\n').filter(Boolean).length <= 7 && s.gcode.endsWith('M400\n') && s.needs === 7 && s.swap));
  assert.deepEqual(steps.map((s) => s.gcode.split('\n').slice(0, 2)), [['G90', 'G90'], ['G90', 'G1 F6000'], ['G90', 'G1 F6000'], ['G91', 'G1 F600']]);
  const all = steps.flatMap((s, i) => s.gcode.trim().split('\n').slice(i ? 2 : 1, -1)); assert.deepEqual(all, text.split('\n').map((l) => l.replace(/ *;.*/, '')).filter(Boolean));
  assert.ok(steps[0].ms > 4000 + 2000 && steps[3].ms > 4000 + 2400);
});

test('the watch counts only once it told real strands from everything else with this camera', () => {
  const cfg = config({}), box = [0.2, 0.1, 0.5], set = (s, g) => [...s.map((score) => ({ label: 'strands', score })), ...g.map((score) => ({ label: 'good', score }))], none = Array(10).fill(0);
  const p = (s, g) => proveWatch(cfg, box, set(s, g));
  assert.equal(watchProven(cfg, box), false);
  assert.match(p([0, 0, 0, 0, 0], none).problems[0], /only 0 of 5/, 'blind, as it was on the first real failure'); assert.equal(watchProven(cfg, box), false);
  assert.equal(p([1.3, 0.9, 0.5, 0.27, 1], none).ok, true); assert.equal(watchProven(cfg, box), true);
  assert.equal(watchProven(cfg, [0.3, 0.1, 0.5]), false, 'another part of the picture');
  assert.match(p([1, 1, 1, 1, 1], [...none, 0.5]).problems[0], /1 of 11 pictures that have none/); assert.equal(watchProven(cfg, box), false, 'a failed proof takes the old one away');
  assert.equal(p([1, 1, 1], none).ok, false); assert.equal(p([1, 1, 1, 1, 1], [0, 0]).ok, false);
});

test('printBounds extracts extruded XY footprint after layer change and cornerClear checks FIND margin', async () => {
  const { printBounds } = await import('../src/gcode3mf.js');
  const { cornerClear, FIND_POINT, FIND_MARGIN } = await import('../src/moves.js');
  const gcode = [
    '; prime line in the corner before layer change should be ignored',
    'G90', 'M83', 'G1 X10 Y175 E5',
    '; LAYER_CHANGE',
    'G0 X50 Y60', 'G1 X130 Y60 E2', 'G1 X130 Y120 E2', 'G1 X50 Y120 E2', 'G1 X50 Y60 E2',
    '; EXECUTABLE_BLOCK_END',
  ].join('\n');
  const b = printBounds(gcode);
  assert.deepEqual(b, { minX: 50, maxX: 130, minY: 60, maxY: 120 });
  assert.equal(cornerClear(b), true);
  assert.equal(cornerClear({ minX: 10, maxX: 100, minY: 100, maxY: FIND_POINT.y - FIND_MARGIN }), false, 'within margin is unsafe');
  assert.equal(cornerClear({ minX: 10, maxX: 100, minY: 100, maxY: FIND_POINT.y - FIND_MARGIN - 1 }), true, 'outside margin is clear');
  assert.equal(cornerClear(null), false, 'unknown bounds are never clear');

  // G2/G3 arcs expand bounds conservatively using I/J radius so bowed midpoints cannot escape detection.
  const arcGcode = [
    '; LAYER_CHANGE',
    'G90', 'M83', 'G0 X50 Y130',
    'G2 X90 Y130 I20 J0 E2',
    '; EXECUTABLE_BLOCK_END',
  ].join('\n');
  // CW semicircle over the top: exact swept bounds (never dips below Y=130).
  const ab = printBounds(arcGcode);
  assert.deepEqual(ab, { minX: 50, maxX: 90, minY: 130, maxY: 150 });
  assert.equal(cornerClear(ab), true);
  // Arc with missing I/J/R fails closed.
  assert.equal(printBounds('; LAYER_CHANGE\nG90\nM83\nG0 X50 Y130\nG2 X90 Y130 E2\n; EXECUTABLE_BLOCK_END\n'), null);
});
