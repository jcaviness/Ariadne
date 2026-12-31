import { homedir } from 'node:os';
import { join } from 'node:path';
import { ALLOWED_RESOLUTIONS, DECISION_MODEL, DEFAULT_THRESHOLDS, validateThresholds } from './decision.js';

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const num = (v, d) => {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Not a number: ${v}`);
  return n;
};

// All site-specific values come from the environment (systemd EnvironmentFile). This repo is public:
// no address, serial, user name or code is ever a default here.
export function loadConfig(env = process.env) {
  const stateDir = env.ARIADNE_STATE_DIR || join(env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'ariadne');
  const mode = env.ARIADNE_MODE || 'dry_run';
  if (!['dry_run', 'live'].includes(mode)) throw new Error('ARIADNE_MODE must be dry_run or live');
  const decisionMode = env.ARIADNE_DECISION_MODE || 'shadow';
  if (decisionMode !== 'shadow') throw new Error('ARIADNE_DECISION_MODE must be shadow until calibrated and proven on saved frames');
  const decisionResolution = env.ARIADNE_DECISION_RESOLUTION || 'high';
  if (!ALLOWED_RESOLUTIONS.includes(decisionResolution)) {
    throw new Error(`ARIADNE_DECISION_RESOLUTION must be one of ${ALLOWED_RESOLUTIONS.join(', ')}`);
  }
  const decisionThresholds = validateThresholds({
    plateEmptyYes: num(env.ARIADNE_DECISION_PLATE_EMPTY_YES, DEFAULT_THRESHOLDS.plateEmptyYes),
    plateEmptyNo: num(env.ARIADNE_DECISION_PLATE_EMPTY_NO, DEFAULT_THRESHOLDS.plateEmptyNo),
    spaghettiYes: num(env.ARIADNE_DECISION_SPAGHETTI_YES, DEFAULT_THRESHOLDS.spaghettiYes),
    detachedYes: num(env.ARIADNE_DECISION_DETACHED_YES, DEFAULT_THRESHOLDS.detachedYes),
    minConfidence: num(env.ARIADNE_DECISION_MIN_CONFIDENCE, DEFAULT_THRESHOLDS.minConfidence),
  });
  const cfg = {
    mode, stateDir,
    storage: {
      kind: env.ARIADNE_STORAGE || 'rclone',
      remote: env.ARIADNE_RCLONE_REMOTE || '',
      rootFolderId: env.ARIADNE_DRIVE_ROOT_ID || '',
      dir: env.ARIADNE_LOCAL_DIR || '',
    },
    printer: {
      host: env.ARIADNE_PRINTER_HOST || '',
      serial: env.ARIADNE_PRINTER_SERIAL || '',
      accessCode: env.ARIADNE_PRINTER_ACCESS_CODE || '',
      mqttPort: num(env.ARIADNE_PRINTER_MQTT_PORT, 8883),
      ftpsPort: num(env.ARIADNE_PRINTER_FTPS_PORT, 990),
      certSha256: (env.ARIADNE_PRINTER_CERT_SHA256 || '').replace(/:/g, '').toLowerCase(),
      urlPrefix: env.ARIADNE_PRINTER_URL_PREFIX || 'file:///sdcard/',
    },
    camera: { url: env.ARIADNE_CAMERA_URL || '', samples: num(env.ARIADNE_CAMERA_SAMPLES, 3), gapMs: num(env.ARIADNE_CAMERA_GAP_MS, 1500), lightMs: num(env.ARIADNE_CAMERA_LIGHT_MS, 5000) },
    // Empty: prints are not watched. Set by deploy/setup.sh watch.
    watch: { dir: env.ARIADNE_WATCH_DIR || '', looks: num(env.ARIADNE_WATCH_LOOKS, 10), gapMs: num(env.ARIADNE_WATCH_GAP_MS, 8000) },
    // Optional Gemini Decision 2 shadow-mode evaluator. Off by default; free-tier key only (zero paid fallback).
    decision: {
      enabled: bool(env.ARIADNE_DECISION_ENABLED, false),
      mode: decisionMode,
      apiKey: env.ARIADNE_DECISION_API_KEY || '',
      model: env.ARIADNE_DECISION_MODEL || DECISION_MODEL,
      cameraId: env.ARIADNE_DECISION_CAMERA_ID || 'tapo_c210_bed',
      cameraHost: env.ARIADNE_DECISION_CAMERA_HOST || '',
      resolution: decisionResolution,
      timeoutMs: num(env.ARIADNE_DECISION_TIMEOUT_MS, 10000),
      cooldownMs: num(env.ARIADNE_DECISION_COOLDOWN_MS, 300000),
      minIntervalMs: num(env.ARIADNE_DECISION_MIN_INTERVAL_MS, 60000),
      thresholds: decisionThresholds,
    },
    cycler: {
      enabled: bool(env.ARIADNE_CYCLER_ENABLED, false),
      gcodeFile: env.ARIADNE_CYCLER_GCODE || '',
      gcodeSha256: (env.ARIADNE_CYCLER_GCODE_SHA256 || '').toLowerCase(),
    },
    slicer: {
      bin: env.ARIADNE_SLICER_BIN || 'orca-slicer',
      profilesDir: env.ARIADNE_SLICER_PROFILES || '',
      openscad: env.ARIADNE_OPENSCAD_BIN || 'openscad',
      timeoutMs: num(env.ARIADNE_SLICER_TIMEOUT_MS, 600000),
    },
    limits: { nozzle: num(env.ARIADNE_NOZZLE_MM, 0.4) },
    mqtt: {
      host: env.ARIADNE_HA_MQTT_HOST || '', port: num(env.ARIADNE_HA_MQTT_PORT, 1883),
      username: env.ARIADNE_HA_MQTT_USER || '', password: env.ARIADNE_HA_MQTT_PASSWORD || '',
    },
    ha: { url: (env.ARIADNE_HA_URL || '').replace(/\/+$/, ''), token: env.ARIADNE_HA_TOKEN || '' },
  };
  return cfg;
}

// What still blocks live printing, in plain words. Empty means nothing does.
export function liveProblems(cfg, { visionReady, watchReady }) {
  const p = [];
  if (!cfg.printer.host || !cfg.printer.serial || !cfg.printer.accessCode) p.push('printer address, serial or access code is missing');
  if (!cfg.camera.url) p.push('plate camera address is missing');
  if (!cfg.watch.dir) p.push('nothing watches for a failed print yet; run deploy/setup.sh watch');
  else if (!watchReady) p.push('the check for failed prints has never been shown to see loose strands with this camera; run "ariadne watch prove"');
  if (!visionReady) p.push('plate check has not been proven on real pictures');
  return p;
}
