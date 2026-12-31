import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { writeZip } from '../src/zip.js';
import { W, H, PX } from '../src/vision.js';

export const tmp = () => mkdtempSync(join(tmpdir(), 'ariadne-'));
export const config = (env = {}) => loadConfig({ ARIADNE_STATE_DIR: tmp(), ARIADNE_CAMERA_GAP_MS: '0', ARIADNE_CAMERA_LIGHT_MS: '0', HOME: tmp(), ...env });
export const JOB = { job_id: 'ZZ-test-001', part_name: 'test', source_file: 'part.stl', mode: 'lan_dev_direct', filament: { type: 'PLA' }, ams_lite: { target_slot: 1 } };
export const IDLE = { state: 'IDLE', idle: true, job: '', progress: 0, remainingMin: 0, bedC: 24, nozzleC: 25, nozzleMm: 0.4, error: 0, seriousHms: 0, homed: true, sdcard: true, trays: [{ slot: 1, type: 'PLA' }] };
export const packed = (gcode) => writeZip([['Metadata/plate_1.gcode', gcode]]);
export const PLATE = [[0.3, 0.35], [0.7, 0.35], [0.75, 0.85], [0.25, 0.85]];

// A drawn camera picture: a textured room, a dark plate with grain, and an optional part on it.
// plate: another color for the plate's place, as when there is no plate on the bed.
export function scene({ part = null, plate = null, light = 1, seed = 1, shift = 0, noise = 3 } = {}) {
  let s = seed * 7919;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const b = Buffer.alloc(PX);
  for (let y = 0; y < H; y++) for (let x0 = 0; x0 < W; x0++) {
    const x = x0 + shift, u = x / W, v = y / H, half = 0.2 + (v - 0.35) * 0.1;
    const onPlate = v > 0.35 && v < 0.85 && Math.abs(u - 0.5) < half;
    let c = onPlate ? [70 + 6 * Math.sin(x * 2.1) * Math.sin(y * 1.7), 66, 58] : [110 + 50 * Math.sin(x / 9) + 30 * Math.cos(y / 7), 105 + 45 * Math.sin((x + y) / 11), 95 + 40 * Math.cos(x / 13)];
    if (onPlate && plate) c = plate;
    if (part && Math.hypot(x - part.x, y - part.y) < part.r) c = part.rgb;
    for (let k = 0; k < 3; k++) b[(y * W + x0) * 3 + k] = Math.max(0, Math.min(255, c[k] * light + rnd() * noise));
  }
  return b;
}
