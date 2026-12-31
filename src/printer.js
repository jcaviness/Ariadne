import { Mqtt } from './mqtt.js';
import { ftpsUpload } from './ftps.js';

// Checked before the access code is sent: the certificate must be the pinned one, or carry this printer's serial.
export function certCheck({ certSha256, serial }) {
  return (socket) => {
    const c = socket.getPeerCertificate();
    const fp = (c?.fingerprint256 || '').replace(/:/g, '').toLowerCase();
    if (certSha256 ? fp === certSha256 : !!serial && c?.subject?.CN === serial) return;
    throw new Error('The printer certificate does not match, so nothing was sent');
  };
}

export class Printer {
  constructor(cfg) { this.cfg = cfg; this.seq = 0; }

  async withMqtt(fn) {
    const { host, mqttPort, accessCode, serial } = this.cfg;
    const client = await Mqtt.connect({ host, port: mqttPort, username: 'bblp', password: accessCode, tlsCheck: certCheck(this.cfg) });
    const report = {}, waiters = new Set();
    client.on('message', (_t, payload) => {
      let m;
      try { m = JSON.parse(payload); } catch { return; }
      if (m.print) Object.assign(report, m.print);
      for (const w of [...waiters]) w();
    });
    client.on('close', () => { for (const w of [...waiters]) w(); });
    const waitFor = (test, ms) => new Promise((resolve) => {
      const done = (v) => { clearTimeout(t); waiters.delete(check); resolve(v); };
      const check = () => { if (test(report)) done(true); else if (client.closed) done(false); };
      const t = setTimeout(() => done(false), ms);
      waiters.add(check); check();
    });
    const send = (group, body) => client.publish(`device/${serial}/request`, { [group]: { sequence_id: String(++this.seq), ...body } });
    try {
      await client.subscribe(`device/${serial}/report`);
      await send('pushing', { command: 'pushall', version: 1, push_target: 1 });
      return await fn({ report, waitFor, send });
    } finally { client.end(); }
  }

  status() {
    return this.withMqtt(async ({ report, waitFor }) => {
      if (!(await waitFor((r) => r.gcode_state && r.bed_temper !== undefined, 10000))) throw new Error('The printer sent no full status');
      return normalize(report);
    });
  }

  // Turns the printer's own light on and waits until the printer says it is. True when it was off before, so the camera needs a moment.
  light() {
    const on = (r) => (r.lights_report || []).some((l) => l.node === 'chamber_light' && l.mode === 'on');
    return this.withMqtt(async ({ report, waitFor, send }) => {
      if (!(await waitFor((r) => r.gcode_state && r.bed_temper !== undefined, 10000))) throw new Error('The printer sent no full status');
      if (on(report)) return false;
      await send('system', { command: 'ledctrl', led_node: 'chamber_light', led_mode: 'on', led_on_time: 500, led_off_time: 500, loop_times: 1, interval_time: 1000 });
      if (!(await waitFor(on, 10000))) throw new Error('The printer did not confirm that its light is on');
      return true;
    });
  }

  // Only our own print, and only while it is printing. True once the printer itself says it is paused.
  pause(title) {
    return this.withMqtt(async ({ report, waitFor, send }) => {
      if (!(await waitFor((r) => r.gcode_state && r.subtask_name !== undefined, 10000))) throw new Error('The printer sent no status');
      if (report.subtask_name !== title || report.gcode_state !== 'RUNNING') return false;
      await send('print', { command: 'pause', param: '' });
      return waitFor((r) => r.gcode_state === 'PAUSE', 20000);
    });
  }

  // Upload, look at the printer once more, start, then wait until the printer itself reports this job. Never retried: a lost reply must
  // not start a second print. guard(status) names a reason not to start after all, or nothing.
  async startJob({ name, data, title, slot, tray = true, guard = () => null, onSent = () => {} }) {
    await ftpsUpload({ host: this.cfg.host, port: this.cfg.ftpsPort, username: 'bblp', password: this.cfg.accessCode, tlsCheck: certCheck(this.cfg) }, name, data);
    return this.withMqtt(async ({ report, waitFor, send }) => {
      if (!(await waitFor((r) => r.gcode_state && r.bed_temper !== undefined, 10000))) throw new Error('The printer sent no status, so the job was not started');
      if (!isIdle(report.gcode_state)) throw new Error('The printer became busy, so the job was not started');
      const why = guard(normalize(report));
      if (why) return { refused: why };
      onSent();
      await send('print', {
        command: 'project_file', param: 'Metadata/plate_1.gcode', url: `${this.cfg.urlPrefix}${name}`, file: name,
        subtask_name: title, project_id: '0', profile_id: '0', task_id: '0', subtask_id: '0', md5: '',
        bed_type: 'auto', timelapse: false, bed_leveling: tray, flow_cali: false, vibration_cali: false, layer_inspect: false,
        use_ams: tray, ams_mapping: tray ? [slot - 1] : [],
      });
      return { confirmed: await waitFor((r) => r.subtask_name === title && ['PREPARE', 'SLICING', 'RUNNING'].includes(r.gcode_state), 45000) };
    });
  }
}

const isIdle = (s) => s === 'IDLE' || s === 'FINISH' || s === 'FAILED';

export function normalize(r) {
  const trays = (r.ams?.ams?.[0]?.tray || []).map((t) => ({ slot: Number(t.id) + 1, type: t.tray_type || '', color: t.tray_color || '', brand: t.tray_sub_brands || '',
    // Only a spool with the maker's own tag reports what is left on it.
    left: /[1-9a-f]/i.test(t.tray_uuid || '') && Number(t.remain) >= 0 ? Number(t.remain) : -1 }));
  return {
    state: r.gcode_state, idle: isIdle(r.gcode_state), job: r.subtask_name || '',
    progress: Number(r.mc_percent ?? 0), remainingMin: Number(r.mc_remaining_time ?? 0),
    bedC: Number(r.bed_temper ?? NaN), nozzleC: Number(r.nozzle_temper ?? NaN),
    nozzleMm: Number(r.nozzle_diameter ?? NaN), error: Number(r.print_error || 0),
    // Severity 1 and 2 (fatal, serious) sit in the top half of the code.
    seriousHms: (r.hms || []).filter((h) => [1, 2].includes(h.code >>> 16)).length,
    // Bits 0-2: X, Y and Z positions are known. Without them a plate swap would have to home onto whatever is on the plate.
    homed: (Number(r.home_flag ?? 0) & 7) === 7,
    sdcard: r.sdcard !== false && r.sdcard !== 'NO_SDCARD', trays,
  };
}
