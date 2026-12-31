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
      return await fn({ report, waitFor, send, alive: () => !client.closed });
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

  // Only our own print, and only while it is printing, so not in the rest before its plate is swapped. True once the printer itself says it is paused.
  pause(title) {
    return this.withMqtt(async ({ report, waitFor, send }) => {
      if (!(await waitFor((r) => r.gcode_state && r.subtask_name !== undefined, 10000))) throw new Error('The printer sent no status');
      if (report.subtask_name !== title || report.gcode_state !== 'RUNNING' || Number(report.mc_percent) >= 100) return false;
      await send('print', { command: 'pause', param: '' });
      return waitFor((r) => r.gcode_state === 'PAUSE', 20000);
    });
  }

  // Ends our own print for good, running or paused. True once the printer itself says it is no longer at it.
  stop(title) {
    return this.withMqtt(async ({ report, waitFor, send }) => {
      if (!(await waitFor((r) => r.gcode_state && r.subtask_name !== undefined, 10000))) throw new Error('The printer sent no status');
      if (report.subtask_name !== title || !['RUNNING', 'PAUSE'].includes(report.gcode_state)) return false;
      await send('print', { command: 'stop', param: '' });
      return waitFor((r) => isIdle(r.gcode_state), 30000);
    });
  }

  // Sends moves to an idle printer, step by step (src/moves.js). guard(status, step) is asked before each one and names a reason to go no
  // further, or nothing. Nothing is sent twice.
  async moves(steps, { guard = () => null, onSent = () => {} } = {}) {
    return this.withMqtt(async ({ report, waitFor, send, alive }) => {
      if (!(await waitFor((r) => r.gcode_state && r.bed_temper !== undefined, 10000))) throw new Error('The printer sent no status, so nothing was moved');
      const fault = () => { const n = normalize(report); return !n.idle || n.error || n.seriousHms; };
      for (const step of steps) {
        if (step.needs) await waitFor((r) => fault() || (Number(r.home_flag ?? 0) & step.needs) === step.needs, 10000);
        if (!alive()) throw new Error('The connection to the printer was lost');
        const why = await guard(normalize(report), step);
        if (why) return { refused: why };
        onSent(step);
        await send('print', { command: 'gcode_line', param: step.gcode });
        await waitFor(fault, step.ms);
      }
      if (!alive()) throw new Error('The connection to the printer was lost');
      return fault() ? { refused: await guard(normalize(report), {}) || 'the printer became busy' } : {};
    });
  }

  // Upload, look at the printer once more, start, then wait until the printer itself reports this job. Never retried: a lost reply must
  // not start a second print. guard(status) names a reason not to start after all, or nothing.
  async startJob({ name, data, title, slot, guard = () => null, onSent = () => {} }) {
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
        bed_type: 'auto', timelapse: false, bed_leveling: true, flow_cali: false, vibration_cali: false, layer_inspect: false,
        use_ams: true, ams_mapping: [slot - 1],
      });
      return { confirmed: await waitFor((r) => r.subtask_name === title && ['PREPARE', 'SLICING', 'RUNNING'].includes(r.gcode_state), 45000) };
    });
  }
}

const isIdle = (s) => s === 'IDLE' || s === 'FINISH' || s === 'FAILED';

// What the printer says about its filament, by the wiki of its maker. These concern the slot, so another slot may do. Everything else about
// filament (cut, stuck or broken in the print head) needs a person.
const FEED = { 0x8005: 'did not feed', 0x8006: 'did not feed', 0x8010: 'is stuck', 0x8011: 'ran out' };
const feeder = (code) => [0x07, 0x12].includes(code >>> 24);
// What to tell a person when the printer paused by itself: the fault it names, never only "paused".
const HEAD = { 0x8015: 'its filament is stuck or broken in the print head, and another slot cannot help. Someone has to clear it by hand' };
export function pauseText(error) {
  if (!error) return 'The printer is paused.';
  const hex = (error >>> 0).toString(16).toUpperCase().padStart(8, '0'), head = feeder(error) && HEAD[error & 0xffff];
  return `The printer paused itself: ${head || 'it reports a fault'} (code ${hex.slice(0, 4)}-${hex.slice(4)}).`;
}
// A warning about one slot of the first filament changer names it in the third byte: 0x20 is slot 1.
const slotOf = (h) => { const part = (h.attr >>> 8) & 0xff; return feeder(h.attr) && !((h.attr >>> 16) & 0xff) && part >= 0x20 && part <= 0x23 ? part - 0x1f : 0; };

// A print that was stopped on purpose leaves this behind until the next one starts. It is not a fault.
const STOPPED = 0x0300400c;

export function normalize(r) {
  const trays = (r.ams?.ams?.[0]?.tray || []).map((t) => ({ slot: Number(t.id) + 1, type: t.tray_type || '', color: t.tray_color || '', brand: t.tray_sub_brands || '', weight: Number(t.tray_weight) || 0,
    // Only a spool with the maker's own tag reports what is left on it.
    left: /[1-9a-f]/i.test(t.tray_uuid || '') && Number(t.remain) >= 0 ? Number(t.remain) : -1 }));
  const err = Number(r.print_error || 0), serious = (r.hms || []).filter((h) => [1, 2].includes(h.code >>> 16));
  return {
    state: r.gcode_state, idle: isIdle(r.gcode_state), job: r.subtask_name || '',
    progress: Number(r.mc_percent ?? 0), remainingMin: Number(r.mc_remaining_time ?? 0),
    bedC: Number(r.bed_temper ?? NaN), nozzleC: Number(r.nozzle_temper ?? NaN),
    nozzleMm: Number(r.nozzle_diameter ?? NaN), error: err === STOPPED ? 0 : err,
    layer: Number(r.layer_num ?? 0),
    // The print head feels filament, yet no slot is loaded (255): a broken piece was left behind, and the next load would jam on it.
    leftover: Number(r.hw_switch_state) === 1 && Number(r.ams?.tray_now) === 255,
    // Trouble with the slot in use, and the slots the printer warns about. Neither is a fault of the printer itself.
    feed: (feeder(err) && FEED[err & 0xffff]) || '', badSlots: [...new Set(serious.map(slotOf).filter(Boolean))],
    // Severity 1 and 2 (fatal, serious) sit in the top half of the code.
    seriousHms: serious.filter((h) => !slotOf(h)).length,
    // Bits 0-2: X, Y and Z positions are known. The printer forgets them when its motors go off, about 20 minutes after a print.
    known: Number(r.home_flag ?? 0) & 7, homed: (Number(r.home_flag ?? 0) & 7) === 7,
    sdcard: r.sdcard !== false && r.sdcard !== 'NO_SDCARD', trays,
  };
}
