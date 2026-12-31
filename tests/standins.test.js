// Real broker, real FTPS server and real tools on this machine. Off by default: ARIADNE_STANDINS=1 npm test
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, cpSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { Mqtt } from '../src/mqtt.js';
import { Printer } from '../src/printer.js';
import { HomeAssistant, HomeAssistantWeb, discovery } from '../src/ha.js';
import { decode, snap } from '../src/vision.js';
import { createServer as tcpServer } from 'node:net';
import { createSocket } from 'node:dgram';
import { createHash } from 'node:crypto';
import { parseStl, checkMesh, footing } from '../src/mesh.js';
import { toStl } from '../src/slicer.js';
import { config, tmp, packed } from './helpers.js';

const on = process.env.ARIADNE_STANDINS === '1', opt = { skip: !on, timeout: 60000 };
const dir = tmp(), SERIAL = 'ZZTESTSERIAL', CODE = 'zz-test-code', kids = [];
const [MQTTS, PLAIN, FTPS, PASV] = [28883, 21883, 20990, 21100];
const wait = (p) => new Promise((r) => setTimeout(r, p));

before(async () => {
  if (!on) return;
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${SERIAL}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  execFileSync('mosquitto_passwd', ['-b', '-c', join(dir, 'pw'), 'bblp', CODE]);
  writeFileSync(join(dir, 'm.conf'), `per_listener_settings true\nuser ${userInfo().username}\nlistener ${MQTTS} 127.0.0.1\ncertfile ${dir}/cert.pem\nkeyfile ${dir}/key.pem\npassword_file ${dir}/pw\nallow_anonymous false\nlistener ${PLAIN} 127.0.0.1\nallow_anonymous true\n`);
  const broker = spawn('mosquitto', ['-c', join(dir, 'm.conf')], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = ''; broker.stdout.on('data', (d) => { said += d; }); broker.stderr.on('data', (d) => { said += d; });
  kids.push(broker);
  await wait(1500);
  if (broker.exitCode !== null) throw new Error(`mosquitto did not start: ${said}`);
});
after(() => kids.forEach((k) => k.kill()));

const cfg = () => ({ host: '127.0.0.1', serial: SERIAL, accessCode: CODE, mqttPort: MQTTS, ftpsPort: FTPS, certSha256: '', urlPrefix: 'file:///sdcard/' });
const report = { print: { gcode_state: 'IDLE', bed_temper: 23.5, nozzle_temper: 25, nozzle_diameter: '0.4', home_flag: 7, hms: [], print_error: 0, sdcard: true, ams: { ams: [{ tray: [{ id: '0', tray_type: 'PLA', tray_color: '333333FF' }, { id: '1' }] }] } } };

async function fakePrinter() {
  const c = await Mqtt.connect({ host: '127.0.0.1', port: MQTTS, username: 'bblp', password: CODE, clientId: 'fake-printer', tlsCheck: () => {} });
  c.got = [];
  c.on('message', (_t, p) => {
    const m = JSON.parse(p); c.got.push(m);
    if (m.pushing) c.publish(`device/${SERIAL}/report`, report);
    if (m.print?.command === 'project_file') c.publish(`device/${SERIAL}/report`, { print: { subtask_name: m.print.subtask_name, gcode_state: 'RUNNING' } });
  });
  await c.subscribe(`device/${SERIAL}/request`);
  return c;
}

test('printer status over the real protocol', opt, async () => {
  const p = await fakePrinter();
  const s = await new Printer(cfg()).status(); p.end();
  assert.deepEqual([s.state, s.idle, s.nozzleMm, s.homed, s.trays[0]], ['IDLE', true, 0.4, true, { slot: 1, type: 'PLA', color: '333333FF', brand: '', left: -1, weight: s.trays[0].weight }]);
  assert.ok(p.got.every((m) => !m.print));
});
test('another certificate is refused before the code is sent; a wrong code is refused', opt, async () => {
  await assert.rejects(new Printer({ ...cfg(), serial: 'OTHER' }).status(), /certificate does not match/);
  await assert.rejects(new Printer({ ...cfg(), accessCode: 'nope' }).status(), /refused|closed/);
});
test('pause: only our own print, only while it prints', opt, async () => {
  const c = await Mqtt.connect({ host: '127.0.0.1', port: MQTTS, username: 'bblp', password: CODE, clientId: 'pausing-printer', tlsCheck: () => {} }), got = [];
  let state = 'RUNNING';
  c.on('message', (_t, p) => { const m = JSON.parse(p); if (m.print) { got.push(m.print.command); state = 'PAUSE'; } c.publish(`device/${SERIAL}/report`, { print: { gcode_state: state, subtask_name: 'ours' } }); });
  await c.subscribe(`device/${SERIAL}/request`);
  assert.equal(await new Printer(cfg()).pause('other'), false); assert.deepEqual(got, []);
  assert.equal(!!(await new Printer(cfg()).pause('ours')), true); assert.deepEqual(got, ['pause']);
  assert.equal(await new Printer(cfg()).pause('ours'), false); assert.deepEqual(got, ['pause']); c.end();
});
test('light: sent only when it is off, and believed only when the printer says so', opt, async () => {
  const c = await Mqtt.connect({ host: '127.0.0.1', port: MQTTS, username: 'bblp', password: CODE, clientId: 'lit-printer', tlsCheck: () => {} }), got = [];
  let mode = 'off', deaf = true;
  c.on('message', (_t, p) => { const m = JSON.parse(p); if (m.system) { got.push(m.system); if (!deaf) mode = 'on'; } c.publish(`device/${SERIAL}/report`, { print: { ...report.print, lights_report: [{ node: 'chamber_light', mode }] } }); });
  await c.subscribe(`device/${SERIAL}/request`);
  await assert.rejects(new Printer(cfg()).light(), /did not confirm/); deaf = false;
  assert.equal(await new Printer(cfg()).light(), true); assert.deepEqual([got[1].command, got[1].led_node, got[1].led_mode], ['ledctrl', 'chamber_light', 'on']);
  assert.equal(await new Printer(cfg()).light(), false); assert.equal(got.length, 2); c.end();
});
test('stop: only our own print, running or paused, believed when the printer says so', opt, async () => {
  const c = await Mqtt.connect({ host: '127.0.0.1', port: MQTTS, username: 'bblp', password: CODE, clientId: 'stopping-printer', tlsCheck: () => {} }), got = [];
  let state = 'PAUSE';
  c.on('message', (_t, p) => { const m = JSON.parse(p); if (m.print) { got.push(m.print.command); state = 'FAILED'; } c.publish(`device/${SERIAL}/report`, { print: { gcode_state: state, subtask_name: 'ours' } }); });
  await c.subscribe(`device/${SERIAL}/request`);
  assert.equal(await new Printer(cfg()).stop('other'), false); assert.deepEqual(got, []);
  assert.equal(!!(await new Printer(cfg()).stop('ours')), true); assert.equal(await new Printer(cfg()).stop('ours'), false); assert.deepEqual(got, ['stop']); c.end();
});
test('moves: sent once to an idle printer, and not at all when the last check says no', opt, async () => {
  const p = await fakePrinter(), one = new Printer(cfg()); let sent = 0;
  const steps = [{ gcode: 'G28 X\n', ms: 100 }, { gcode: 'G1 X1\n', ms: 100, needs: 7 }], said = (print) => p.publish(`device/${SERIAL}/report`, { print });
  assert.deepEqual(await one.moves(steps, { guard: () => 'no' }), { refused: 'no' }); assert.equal(p.got.filter((m) => m.print).length, 0);
  assert.deepEqual(await one.moves(steps, { onSent: () => { sent++; } }), {}); await wait(200);
  const cmds = () => p.got.filter((m) => m.print).map((m) => m.print); assert.equal(sent, 2); assert.deepEqual(cmds().map((c) => [c.command, c.param]), [['gcode_line', 'G28 X\n'], ['gcode_line', 'G1 X1\n']]);
  // An error while a step runs: the next one never goes out.
  const r = await one.moves([{ gcode: 'A\n', ms: 5000 }, { gcode: 'B\n', ms: 100 }], { onSent: () => said({ print_error: 5 }), guard: (s) => (s.error ? 'error' : null) });
  assert.deepEqual(r, { refused: 'error' }); await wait(200); assert.equal(cmds().at(-1).param, 'A\n'); p.end();
});
test('upload and start: one file, one start command, right slot', opt, async () => {
  const files = {}, p = await fakePrinter(), srv = await ftpsServer(files);
  try {
    const data = packed('G90\nG1 X1\n');
    const r = await new Printer(cfg()).startJob({ name: 'zz.gcode.3mf', data, title: 'ariadne-zz', slot: 2 });
    const starts = p.got.filter((m) => m.print);
    assert.equal(r.confirmed, true); assert.equal(starts.length, 1);
    assert.deepEqual([starts[0].print.url, starts[0].print.ams_mapping, starts[0].print.param], ['file:///sdcard/zz.gcode.3mf', [1], 'Metadata/plate_1.gcode']);
    assert.ok(files['zz.gcode.3mf'].equals(data));
    await assert.rejects(new Printer({ ...cfg(), accessCode: 'nope' }).startJob({ name: 'zz2.gcode.3mf', data, title: 'zz2', slot: 1 }));
    assert.equal(p.got.filter((m) => m.print).length, 1);
  } finally { srv.forEach((s) => s.close()); p.end(); }
});

test('upload: a second connection that shows another certificate gets nothing', opt, async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=SOMEONE-ELSE', '-keyout', join(dir, 'k2.pem'), '-out', join(dir, 'c2.pem')], { stdio: 'ignore' });
  const files = {}, p = await fakePrinter(), srv = await ftpsServer(files, { key: readFileSync(join(dir, 'k2.pem')), cert: readFileSync(join(dir, 'c2.pem')) });
  try {
    await assert.rejects(new Printer(cfg()).startJob({ name: 'zz.gcode.3mf', data: packed('G90\n'), title: 'zz', slot: 1 }), /certificate does not match/);
    await wait(200); assert.equal(srv.bytes, 0); assert.deepEqual(files, {}); assert.equal(p.got.filter((m) => m.print).length, 0);
  } finally { srv.forEach((s) => s.close()); p.end(); }
});

// A camera like the plate camera: RTSP with a login, video over the same connection. ffmpeg makes the moving picture.
async function camera(user, pass) {
  const udp = createSocket('udp4'), seen = { denied: 0, args: '' }, clients = new Set();
  await new Promise((r) => udp.bind(0, '127.0.0.1', r));
  const sdp = join(dir, 'cam.sdp');
  const cam = spawn('ffmpeg', ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=10', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '5', '-pix_fmt', 'yuv420p', '-bsf:v', 'dump_extra', '-f', 'rtp', '-sdp_file', sdp, `rtp://127.0.0.1:${udp.address().port}?pkt_size=1200`], { stdio: 'ignore' });
  kids.push(cam);
  udp.on('message', (m) => { const h = Buffer.from([0x24, 0, 0, 0]); h.writeUInt16BE(m.length, 2); for (const s of clients) s.write(Buffer.concat([h, m])); });
  for (let i = 0; i < 50; i++) { await wait(100); try { if (/m=video/.test(readFileSync(sdp, 'utf8'))) break; } catch { /* not yet */ } }
  const text = readFileSync(sdp, 'utf8').replace(/^SDP:\r?\n/, '').replace(/m=video \d+/, 'm=video 0').trimEnd() + '\r\na=control:t1\r\n', md5 = (s) => createHash('md5').update(s).digest('hex');
  const srv = tcpServer((s) => {
    let buf = ''; s.on('error', () => {}); s.on('close', () => clients.delete(s));
    s.on('data', (d) => { buf += d.toString('latin1'); for (let e; (e = buf.indexOf('\r\n\r\n')) >= 0;) {
      const msg = buf.slice(0, e); buf = buf.slice(e + 4); const [verb, uri] = msg.split(' '), seq = /CSeq: *(\d+)/i.exec(msg)?.[1]; if (!seq) continue;
      const say = (code, more = '', body = '') => s.write(`RTSP/1.0 ${code}\r\nCSeq: ${seq}\r\n${more}${body ? `Content-Length: ${body.length}\r\n` : ''}\r\n${body}`);
      const a = (k) => new RegExp(`${k}="([^"]*)"`).exec(msg)?.[1];
      if (verb === 'OPTIONS') say('200 OK', 'Public: DESCRIBE, SETUP, PLAY, TEARDOWN\r\n');
      else if (a('response') !== md5(`${md5(`${user}:cam:${pass}`)}:n1:${md5(`${verb}:${a('uri')}`)}`)) { seen.denied++; say('401 Unauthorized', 'WWW-Authenticate: Digest realm="cam", nonce="n1"\r\n'); }
      else if (verb === 'DESCRIBE') { seen.args = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('ffmpeg')).join('\n'); say('200 OK', `Content-Base: ${uri}/\r\nContent-Type: application/sdp\r\n`, text); }
      else if (verb === 'SETUP') { seen.tcp = /interleaved/.test(msg); say('200 OK', 'Session: 1\r\nTransport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n'); }
      else { say('200 OK', 'Session: 1\r\n'); if (verb === 'PLAY') clients.add(s); }
    } });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { seen, url: (p) => `rtsp://${user}:${p}@127.0.0.1:${srv.address().port}/stream1`, close: () => { cam.kill(); srv.close(); udp.close(); clients.forEach((s) => s.destroy()); } };
}
test('the plate camera: a picture comes back, and its login is in no program\'s arguments', opt, async () => {
  const cam = await camera('zz-user', 'zz-cam-pass');
  try {
    const px = await decode(cam.url('zz-cam-pass'), { size: [32, 18] }); assert.ok(px[0] > 200 && px[1] < 60 && px[2] < 60, 'the red picture');
    assert.equal(cam.seen.tcp, true); assert.match(cam.seen.args, /ffmpeg .*concat/); assert.ok(!cam.seen.args.includes('zz-cam-pass'));
    const file = join(dir, 'snap.jpg'); await snap(cam.url('zz-cam-pass'), file); assert.ok(readFileSync(file).length > 200);
    await assert.rejects(decode(cam.url('zz-wrong'), { timeoutMs: 8000 }), (e) => e.message === 'no picture from the camera');
  } finally { cam.close(); }
});

// Implicit FTPS in the printer's style: encrypted data channel that must reuse the control session.
async function ftpsServer(files, other) {
  const opts = { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')), maxVersion: 'TLSv1.2' };
  let name, ctl;
  const data = tls.createServer({ ...opts, ...other }, (s) => { const b = []; s.on('error', () => {}); s.on('data', (d) => { b.push(d); srv.bytes += d.length; }); s.on('end', () => { if (!s.isSessionReused()) return ctl.write('522 session reuse required\r\n'); files[name] = Buffer.concat(b); s.end(); ctl.write('226 done\r\n'); }); });
  const srv = []; srv.bytes = 0;
  const main = tls.createServer(opts, (s) => {
    ctl = s; s.write('220 ready\r\n'); s.on('error', () => {});
    s.on('data', (d) => { for (const l of d.toString().split('\r\n').filter(Boolean)) {
      const [c, a] = l.split(' ');
      if (c === 'STOR') { name = a; s.write('150 go\r\n'); } else if (c === 'SIZE') s.write(`213 ${files[a].length}\r\n`);
      else s.write({ USER: '331 pw\r\n', PASS: a === CODE ? '230 in\r\n' : '530 no\r\n', PASV: `227 ok (127,0,0,1,${PASV >> 8},${PASV & 255})\r\n` }[c] || '200 ok\r\n');
    } });
  });
  if (!other) data.setTicketKeys(main.getTicketKeys());
  await Promise.all([new Promise((r) => main.listen(FTPS, r)), new Promise((r) => data.listen(PASV, r))]); srv.push(main, data);
  return srv;
}
test('Home Assistant: entities, state, picture, and buttons read once', opt, async () => {
  const ha = new HomeAssistant({ host: '127.0.0.1', port: PLAIN }), seen = {};
  await ha.publish({ print_status: 'idle' }, Buffer.from([0xff, 0xd8, 1]));
  const c = await Mqtt.connect({ host: '127.0.0.1', port: PLAIN, clientId: 'hass' });
  c.on('message', (t, p) => { seen[t] = p; });
  await c.subscribe('#'); await wait(300);
  assert.equal(Object.keys(seen).filter((t) => t.startsWith('homeassistant/')).length, Object.keys(discovery()).length);
  assert.equal(JSON.parse(seen['ariadne/state']).print_status, 'idle'); assert.equal(seen['ariadne/plate.jpg'].length, 3);
  await c.publish('ariadne/cmd/resume', 'PRESS', { retain: true }); await wait(100);
  assert.deepEqual(await ha.takeCommands(), { resume: 'PRESS' });
  assert.deepEqual(await ha.takeCommands(), {});
  c.end();
});

test('Home Assistant through its web address: same entities, a button press is taken once, the token stays out of errors', async () => {
  const sent = {}, states = {}, TOKEN = 'zz-not-a-token';
  const srv = createServer((q, r) => {
    if (q.headers.authorization !== `Bearer ${TOKEN}`) { r.writeHead(401).end(); return; }
    let b = ''; q.on('data', (d) => { b += d; }).on('end', () => {
      if (q.method === 'POST') { const m = JSON.parse(b); assert.equal(q.url, '/api/services/mqtt/publish'); assert.equal(m.retain, true); sent[m.topic] = m.payload; r.end('[]'); return; }
      if (q.url === '/api/config') { r.end('{}'); return; }
      const s = states[q.url.split('/').pop()]; if (s) r.end(JSON.stringify({ state: s })); else r.writeHead(404).end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`, memory = {}, ha = new HomeAssistantWeb({ url, token: TOKEN }, memory);
  await ha.test();
  assert.deepEqual(await ha.takeCommands(), {});
  await ha.publish({ print_status: 'idle' }, Buffer.from([0xff, 0xd8, 1]));
  assert.equal(JSON.parse(sent['ariadne/state']).print_status, 'idle');
  assert.deepEqual(Buffer.from(sent['ariadne/plate.jpg'], 'base64'), Buffer.from([0xff, 0xd8, 1]));
  assert.equal(JSON.parse(sent['homeassistant/image/a1_mini_camera/config']).image_encoding, 'b64');
  assert.ok(!Object.keys(sent).some((t) => t.includes('/number/')));
  states['button.ariadne_resume'] = 'unknown'; assert.deepEqual(await ha.takeCommands(), {});
  states['button.ariadne_resume'] = '2026-01-01T00:00:00+00:00';
  assert.deepEqual(await ha.takeCommands(), { resume: 'PRESS' }); assert.deepEqual(await ha.takeCommands(), {});
  states['button.ariadne_resume'] = '2026-01-01T00:01:00+00:00';
  assert.deepEqual(await new HomeAssistantWeb({ url, token: TOKEN }, { ...memory }).takeCommands(), { resume: 'PRESS' });
  await assert.rejects(new HomeAssistantWeb({ url, token: 'zz-wrong' }).test(), (e) => /401/.test(e.message) && !e.message.includes('zz-wrong'));
  srv.close();
  await assert.rejects(ha.test(), (e) => /cannot be reached/.test(e.message) && !e.message.includes(TOKEN));
});

test('picture decoding, and no camera address in the error', opt, async () => {
  const f = join(dir, 'p.jpg'); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360', '-frames:v', '1', f]);
  assert.equal((await decode(f)).length, 320 * 180 * 3);
  assert.equal((await decode(readFileSync(f))).length, 320 * 180 * 3);
  const zoom = await decode(f, { box: [0.5, 0.5, 0.25] }); assert.equal(zoom.length, 320 * 180 * 3); assert.notDeepEqual(zoom, await decode(f));
  await assert.rejects(decode('rtsp://user:hunter2@127.0.0.1:9/x', { timeoutMs: 8000 }), (e) => !/hunter2/.test(e.message));
});

test('the spinning top becomes a sound mesh', opt, async () => {
  const c = config(), work = tmp(); cpSync(new URL('./fixtures/spinning_top.scad', import.meta.url), join(work, 't.scad'));
  const m = checkMesh(parseStl(readFileSync(await toStl(join(work, 't.scad'), work, c))));
  assert.equal(m.ok, true, JSON.stringify(m)); assert.equal(footing(parseStl(readFileSync(join(work, 'model.stl')))).hold, 'good', 'both of its pieces lie flat');
});
