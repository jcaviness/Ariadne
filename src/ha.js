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
  for (const [id, [name, key, unit]] of Object.entries(SENSORS)) {
    out[`homeassistant/sensor/${id}/config`] = { ...common(id, name), default_entity_id: `sensor.${id}`, state_topic: `${BASE}/state`,
      value_template: `{{ value_json.${key} }}`, ...(unit ? { unit_of_measurement: unit } : {}) };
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

export class HomeAssistant {
  constructor(cfg) { this.cfg = cfg; }
  connect() { return Mqtt.connect({ ...this.cfg, clientId: `ariadne-${process.pid}` }); }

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
