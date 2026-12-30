import { Mqtt } from './mqtt.js';

const BASE = 'ariadne';
const DEVICE = { identifiers: ['ariadne_a1_mini'], name: 'A1 mini', manufacturer: 'Bambu Lab', model: 'A1 mini' };
const SENSORS = {
  a1_mini_print_status: ['Print status', 'print_status'], a1_mini_print_progress: ['Print progress', 'progress', '%'],
  a1_mini_subtask_name: ['Job', 'job'], a1_mini_remaining_time: ['Remaining time', 'remaining', 'min'],
  a1_mini_bed_temperature: ['Bed temperature', 'bed', '°C'], a1_mini_nozzle_temperature: ['Nozzle temperature', 'nozzle', '°C'],
  a1_mini_nozzle_diameter: ['Nozzle diameter', 'nozzle_mm', 'mm'],
  a1_mini_ams_lite_slot_1: ['AMS slot 1', 'slot_1'], a1_mini_ams_lite_slot_2: ['AMS slot 2', 'slot_2'],
  a1_mini_ams_lite_slot_3: ['AMS slot 3', 'slot_3'], a1_mini_ams_lite_slot_4: ['AMS slot 4', 'slot_4'],
  ariadne_status: ['Ariadne status', 'ariadne'], ariadne_alert: ['Ariadne alert', 'alert'], ariadne_plate: ['Plate check', 'plate'],
};

export function discovery() {
  const common = (id, name) => ({ name, unique_id: id, device: DEVICE });
  const out = {};
  // Shown as unavailable when no pass has reported for half an hour, instead of an old state that looks fine.
  for (const [id, [name, key, unit]] of Object.entries(SENSORS)) {
    out[`homeassistant/sensor/${id}/config`] = { ...common(id, name), default_entity_id: `sensor.${id}`, state_topic: `${BASE}/state`,
      value_template: `{{ value_json.${key} }}`, expire_after: 1800, ...(unit ? { unit_of_measurement: unit } : {}) };
  }
  // Commands are retained because the watcher is only connected for a moment each run. It clears each one after reading it.
  out['homeassistant/number/a1_mini_plates_remaining/config'] = { ...common('a1_mini_plates_remaining', 'Plates remaining'), default_entity_id: 'number.a1_mini_plate_cycler_plates_remaining',
    state_topic: `${BASE}/state`, value_template: '{{ value_json.plates }}', command_topic: `${BASE}/cmd/plates`, retain: true, min: 0, max: 10, step: 1, mode: 'box' };
  for (const [id, name, cmd] of [['a1_mini_clear_plate', 'Plate cleared', 'plate_cleared'], ['ariadne_resume', 'Resume Ariadne', 'resume']]) {
    out[`homeassistant/button/${id}/config`] = { ...common(id, name), default_entity_id: `button.${id}`, command_topic: `${BASE}/cmd/${cmd}`, payload_press: 'PRESS', retain: true };
  }
  out['homeassistant/image/a1_mini_camera/config'] = { ...common('a1_mini_camera', 'Plate camera'), default_entity_id: 'image.a1_mini_camera', image_topic: `${BASE}/plate.jpg`, content_type: 'image/jpeg' };
  return out;
}

// The broker when one is set, else Home Assistant's web address, else nothing.
export const openHa = (cfg, memory) => (cfg.mqtt.host ? new HomeAssistant(cfg.mqtt) : cfg.ha.url && cfg.ha.token ? new HomeAssistantWeb(cfg.ha, memory) : null);

export class HomeAssistant {
  constructor(cfg) { this.cfg = cfg; }
  connect() { return Mqtt.connect({ ...this.cfg, clientId: `ariadne-${process.pid}` }); }

  async test() { (await this.connect()).end(); }

  async takeCommands() {
    const c = await this.connect(), got = {};
    try {
      c.on('message', (topic, payload) => { if (payload.length) got[topic.split('/').pop()] = payload.toString(); });
      await c.subscribe(`${BASE}/cmd/+`);
      await new Promise((r) => setTimeout(r, 400));
      for (const k of Object.keys(got)) await c.publish(`${BASE}/cmd/${k}`, '', { retain: true });
    } finally { c.end(); }
    return got;
  }

  async publish(state, jpeg) {
    const c = await this.connect();
    try {
      for (const [t, v] of Object.entries(discovery())) await c.publish(t, v, { retain: true });
      await c.publish(`${BASE}/state`, state, { retain: true });
      if (jpeg) await c.publish(`${BASE}/plate.jpg`, jpeg, { retain: true });
    } finally { c.end(); }
  }
}

// The same entities through Home Assistant's own web address and an access token, for a home where Ariadne has no broker login.
// Home Assistant passes each message to its broker. Pressed buttons are read back as the time of their last press.
export class HomeAssistantWeb {
  constructor(cfg, memory = {}) { this.cfg = cfg; this.memory = memory; }

  async call(path, body) {
    let r;
    try {
      r = await fetch(`${this.cfg.url}/api/${path}`, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${this.cfg.token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch { throw new Error('Home Assistant cannot be reached'); }
    if (r.status === 404 && !body) return null;
    if (!r.ok) throw new Error(`Home Assistant answered ${r.status}`);
    return r.json();
  }

  async test() { await this.call('config'); }

  async takeCommands() {
    const got = {};
    for (const [id, cmd] of [['button.a1_mini_clear_plate', 'plate_cleared'], ['button.ariadne_resume', 'resume']]) {
      const s = await this.call(`states/${id}`);
      if (!s || s.state === 'unavailable') continue;
      const at = Date.parse(s.state) || 0; // 0 while it has never been pressed
      if (this.memory[cmd] !== undefined && at > this.memory[cmd]) got[cmd] = 'PRESS';
      this.memory[cmd] = at;
    }
    return got;
  }

  async publish(state, jpeg) {
    const send = (topic, v) => this.call('services/mqtt/publish', { topic, payload: typeof v === 'string' ? v : JSON.stringify(v), retain: true });
    for (const [t, v] of Object.entries(discovery())) {
      if (t.includes('/number/')) continue; // a typed number cannot be read back this way; "ariadne plates" sets it
      await send(t, t.includes('/image/') ? { ...v, image_encoding: 'b64' } : v);
    }
    await send(`${BASE}/state`, state);
    if (jpeg) await send(`${BASE}/plate.jpg`, jpeg.toString('base64'));
  }
}
