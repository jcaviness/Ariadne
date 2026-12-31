import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { loadEnv } from '../src/envfile.js';
import { join } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { acquireLock } from '../src/util.js';
import { parseStl, checkMesh } from '../src/mesh.js';
import { parseJob } from '../src/job.js';
import { readZip, writeZip } from '../src/zip.js';
import { inspectSliced, checkSwapGcode, extractSwap } from '../src/gcode3mf.js';
import { parseOld, carryOver, fill } from '../deploy/adopt.mjs';
import { parseNotice, apply, listen, neighbours, look } from '../deploy/find.mjs';
import { buildSettings, flattenProfile, toStl, usable } from '../src/slicer.js';
import { LocalStore, RcloneStore } from '../src/storage.js';
import { loadConfig, liveProblems } from '../src/config.js';
import { discovery } from '../src/ha.js';
import { look as watchLook, total, watchBox, RULE } from '../src/watch.js';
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

const head = '; printer_model = Bambu Lab A1 mini\n; nozzle_diameter = 0.4\n; filament_type = PLA\n; model printing time: 9m; total estimated time: 1h 5m 0s\n; total layer number: 40\n;===== machine: A1 mini =====\nM104 S220\nM140 S60\nG1 X10 E1\n';
const sliced = (t) => inspectSliced(writeZip([['Metadata/plate_1.gcode', t]]), { filament: 'PLA', nozzle: 0.4 });
test('sliced files are checked', () => {
  const good = sliced(head); assert.deepEqual([good.ok, good.minutes, good.layers], [true, 65, 40]);
  for (const [a, b, re] of [['A1 mini', 'P1S', /not the A1 mini/], [';===== machine: A1 mini', ';', /own steps/], ['G1 X10 E1', 'G1 X10 E1\nG1 X65 Y245 F12000', /moves Y outside/], ['= 0.4', '= 0.6', /nozzle size/], ['= PLA', '= ABS', /job needs PLA/], ['S220', 'S350', /nozzle temp/], ['S60', 'S110', /bed temp/], ['G1 X10 E1', '', /prints nothing/]]) assert.match(sliced(head.replace(a, b)).errors.join(), re);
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
  assert.equal(watchBox(undefined), undefined); assert.deepEqual(watchBox([0.2, 0.05, 0.5]), [0.2, 0, 0.5]);
});
test('the watch waits for a steady sign, and what this camera always sees is no sign', () => {
  const run = (m, title, levels) => levels.map((p) => watchLook(m, title, p)), n = (k, p) => Array(k).fill(p);
  assert.ok(run({}, 'a', n(300, 0.1)).every((x) => x === 'fine'));
  assert.ok(run({}, 'a', [...n(100, 0), 3, ...n(20, 0)]).every((x) => x !== 'pause'), 'one odd picture');
  const some = {}; run(some, 'a', n(200, 0)); const few = run(some, 'a', n(30, 0.7)); assert.equal(few.at(-1), 'warn'); assert.ok(!few.includes('pause'), 'a few strands warn only');
  const m = {}; run(m, 'a', n(200, 0)); const mess = run(m, 'a', n(15, 2.5)); assert.equal(mess[0], 'fine'); assert.equal(mess.at(-1), 'pause');
  const lamp = {}; run(lamp, 'a', n(2000, 0.9)); assert.ok(run(lamp, 'b', n(300, 0.9)).every((x) => x === 'fine'), 'something in view that looks like strands');
  assert.ok(run({}, 'a', n(RULE.settle - 1, 5)).every((x) => x === 'fine'));
});
