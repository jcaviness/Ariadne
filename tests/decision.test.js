import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig, liveProblems } from '../src/config.js';
import {
  DECISION_ENDPOINT,
  DECISION_MODEL,
  DEFAULT_THRESHOLDS,
  QUESTIONS,
  DecisionEvaluator,
  assertBedCameraSource,
  buildDecisionRequest,
  calibrateThresholds,
  classifyBed,
  isAllowedBedCamera,
  parseDecisionResponse,
} from '../src/decision.js';
import { Pipeline } from '../src/pipeline.js';
import { rig } from './rig.js';
import { config, tmp } from './helpers.js';

const FAKE_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

function noulResp({ empty, spaghetti, detached, conf }) {
  const mk = (v, c) => ({ type: 'noul', noul: v, confidence: c ?? Math.max(v, 1 - v) });
  return {
    answers: {
      plate_empty: mk(empty, conf?.empty),
      spaghetti_or_failure: mk(spaghetti, conf?.spaghetti),
      print_detached: mk(detached, conf?.detached),
    },
    usage: { total_input_tokens: 258, total_output_tokens: 0, total_tokens: 258 },
  };
}

function mockResponse(status, body, headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => map.get(String(k).toLowerCase()) ?? null },
    json: async () => body,
  };
}

test('config defaults keep Decision 2 off, shadow-only, and ignore paid keys', () => {
  const c = loadConfig({ GEMINI_PAID_API_KEY: 'paid-secret-should-never-be-read' });
  assert.equal(c.decision.enabled, false);
  assert.equal(c.decision.mode, 'shadow');
  assert.equal(c.decision.apiKey, '');
  assert.equal(c.decision.model, DECISION_MODEL);
  assert.equal(c.decision.cameraId, 'tapo_c210_bed');
  assert.equal(c.decision.resolution, 'high');
  assert.deepEqual(c.decision.thresholds, DEFAULT_THRESHOLDS);

  // Enabling shadow mode must never clear live printing blockers.
  const c2 = loadConfig({ ARIADNE_DECISION_ENABLED: 'true', ARIADNE_DECISION_API_KEY: 'free-key' });
  assert.equal(c2.decision.enabled, true);
  assert.equal(liveProblems(c2, { visionReady: false, watchReady: false }).length, 4);

  // Non-shadow mode is rejected until calibrated and proven on saved frames.
  assert.throws(() => loadConfig({ ARIADNE_DECISION_MODE: 'live' }), /must be shadow/);
  assert.throws(() => loadConfig({ ARIADNE_DECISION_MODE: 'active' }), /must be shadow/);
  assert.throws(() => loadConfig({ ARIADNE_DECISION_RESOLUTION: '8k' }), /ARIADNE_DECISION_RESOLUTION/);
  assert.throws(() => loadConfig({ ARIADNE_DECISION_PLATE_EMPTY_YES: '1.2' }), /must be in \[0, 1\]/);
  assert.throws(() => loadConfig({ ARIADNE_DECISION_PLATE_EMPTY_YES: '0.3', ARIADNE_DECISION_PLATE_EMPTY_NO: '0.5' }), /must be less than/);
});

test('bed camera privacy guard allows only Tapo C210 A102 bed snapshots and strips URL credentials', () => {
  for (const ok of ['tapo_c210_bed', 'tapo_c210', 'tapo-c210-a102', 'A102', 'a102_bed', 'bed', 'plate', 'bed_cam']) {
    assert.equal(isAllowedBedCamera(ok, 'rtsp://192.0.2.10:554/stream1'), true, ok);
    assert.doesNotThrow(() => assertBedCameraSource(ok));
  }
  // A101 (whole workshop) must be blocked.
  for (const ws of ['A101', 'a101_bed', 'tapo-c210-a101']) {
    assert.equal(isAllowedBedCamera(ws, 'rtsp://192.0.2.10:554/stream1'), false, ws);
    assert.throws(() => assertBedCameraSource(ws), /blocked_non_bed_camera_source/);
  }
  // Credentials in the camera URL must NOT trigger blocked-word matches.
  assert.equal(isAllowedBedCamera('a102', 'rtsp://kitchen_user:master_pass@192.0.2.10:554/stream1'), true);
  // Optional expectedHost ties the guard to the real camera address.
  assert.equal(isAllowedBedCamera('a102', 'rtsp://192.0.2.10:554/stream1', '192.0.2.10'), true);
  assert.equal(isAllowedBedCamera('a102', 'rtsp://192.0.2.99:554/stream1', '192.0.2.10'), false);
  for (const bad of [
    'living_room',
    'master_bedroom',
    'kids_room',
    'guest_bedroom',
    'entrance_cam',
    'patio_cam',
    'driveway_cam',
    'front_door',
    'den',
    'kitchen',
    'family_cam',
    'wyze_living',
    '',
  ]) {
    assert.equal(isAllowedBedCamera(bad), false, bad);
    assert.throws(() => assertBedCameraSource(bad), /blocked_non_bed_camera_source/);
  }
  // Even with an allowed camera ID, a family-room file path or source hint is blocked.
  assert.equal(isAllowedBedCamera('tapo_c210_bed', '/tmp/living_room_snap.jpg'), false);
  assert.equal(isAllowedBedCamera('tapo_c210_bed', '/tmp/master_bedroom.png'), false);
  assert.equal(isAllowedBedCamera('tapo_c210_bed', '/tmp/kids_room.jpg'), false);
  assert.equal(isAllowedBedCamera('tapo_c210_bed', '/tmp/a102_plate_clear_01.jpg'), true);
});

test('request builder produces v1beta Decisions API payload with 3 parallel noul questions', () => {
  const req = buildDecisionRequest({ imageBuffer: FAKE_JPG, mimeType: 'image/jpeg', resolution: 'ultra_high' });
  assert.equal(req.model, 'gemini-decision-2');
  assert.equal(req.input.length, 1);
  assert.equal(req.input[0].type, 'image');
  assert.equal(req.input[0].mime_type, 'image/jpeg');
  assert.equal(req.input[0].resolution, 'ultra_high');
  assert.equal(req.input[0].data, FAKE_JPG.toString('base64'));
  assert.deepEqual(Object.keys(req.questions), ['plate_empty', 'spaghetti_or_failure', 'print_detached']);
  for (const q of Object.values(req.questions)) {
    assert.equal(q.type, 'noul');
    assert.equal(typeof q.instructions, 'string');
  }
  assert.deepEqual(req.questions, QUESTIONS);
  assert.throws(() => buildDecisionRequest({ imageBuffer: Buffer.alloc(0) }), /non-empty Buffer/);
  assert.throws(() => buildDecisionRequest({ imageBuffer: FAKE_JPG, mimeType: 'application/pdf' }), /Unsupported image mimeType/);
  assert.throws(() => buildDecisionRequest({ imageBuffer: FAKE_JPG, model: 'gemini-helium' }), /Gemini Decision model/);
});

test('parser accepts full unclipped [0, 1] probabilities (including 0 and 1) and rejects invalid values', () => {
  const exact = parseDecisionResponse(noulResp({ empty: 1.0, spaghetti: 0.0, detached: 0.0 }));
  assert.equal(exact.answers.plate_empty.noul, 1.0);
  assert.equal(exact.answers.plate_empty.confidence, 1.0);
  assert.equal(exact.answers.spaghetti_or_failure.noul, 0.0);
  assert.equal(exact.answers.print_detached.noul, 0.0);
  assert.equal(exact.usage.total_output_tokens, 0);

  const edge = parseDecisionResponse(noulResp({ empty: 0.002, spaghetti: 0.998, detached: 0.001 }));
  assert.equal(edge.answers.plate_empty.noul, 0.002);
  assert.equal(edge.answers.spaghetti_or_failure.noul, 0.998);

  // Out-of-bounds or missing answers throw so the evaluator safely falls back to unknown.
  assert.throws(() => parseDecisionResponse(noulResp({ empty: 1.01, spaghetti: 0, detached: 0 })), /out of \[0, 1\]/);
  assert.throws(() => parseDecisionResponse(noulResp({ empty: -0.01, spaghetti: 0, detached: 0 })), /out of \[0, 1\]/);
  assert.throws(() => parseDecisionResponse({ answers: { plate_empty: { type: 'noul', noul: 0.9 } } }), /spaghetti_or_failure/);
});

test('classifyBed applies calibrated [0, 1] thresholds with safety-first precedence', () => {
  const parse = (o) => parseDecisionResponse(noulResp(o)).answers;

  assert.equal(classifyBed(parse({ empty: 1.0, spaghetti: 0.0, detached: 0.0 })).verdict, 'clear');
  assert.equal(classifyBed(parse({ empty: 0.0, spaghetti: 0.0, detached: 0.0 })).verdict, 'occupied');

  const spag = classifyBed(parse({ empty: 0.0, spaghetti: 0.95, detached: 0.1 }));
  assert.equal(spag.verdict, 'failed');
  assert.equal(spag.failure, 'spaghetti_or_failure');

  const det = classifyBed(parse({ empty: 0.1, spaghetti: 0.1, detached: 0.88 }));
  assert.equal(det.verdict, 'failed');
  assert.equal(det.failure, 'print_detached');

  // Failure takes precedence even if plate_empty is unexpectedly high.
  assert.equal(classifyBed(parse({ empty: 0.95, spaghetti: 0.85, detached: 0.0 })).verdict, 'failed');

  // Conflicting high empty + ambiguous failure stays unknown (never false clear).
  assert.equal(classifyBed(parse({ empty: 0.95, spaghetti: 0.55, detached: 0.0 })).verdict, 'unknown');

  // Middle uncertainty band or low confidence stays unknown.
  assert.equal(classifyBed(parse({ empty: 0.52, spaghetti: 0.1, detached: 0.1 })).verdict, 'unknown');
  assert.equal(classifyBed(parse({ empty: 0.92, spaghetti: 0.05, detached: 0.05, conf: { empty: 0.6 } })).verdict, 'unknown');
});

test('DecisionEvaluator sends x-goog-api-key header, handles HTTP 429 cooldown, errors, timeouts, and redacts keys', async () => {
  const secret = 'FREE-TIER-KEY-ZZ-9999';
  let clock = 1_700_000_000_000;
  const calls = [];
  let nextHandler;

  const cfg = config({
    ARIADNE_DECISION_ENABLED: 'true',
    ARIADNE_DECISION_API_KEY: secret,
    ARIADNE_DECISION_MIN_INTERVAL_MS: '0',
    ARIADNE_DECISION_COOLDOWN_MS: '60000',
    ARIADNE_DECISION_TIMEOUT_MS: '50',
  });
  const logFile = join(cfg.stateDir, 'decision-shadow.jsonl');
  const ev = new DecisionEvaluator(cfg, {
    now: () => clock,
    logFile,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return nextHandler(url, init);
    },
  });

  // 1. Successful Decisions API call using header auth (never ?key= in URL, never generateContent).
  nextHandler = async () => mockResponse(200, noulResp({ empty: 0.97, spaghetti: 0.0, detached: 0.0 }));
  const ok = await ev.evaluate(FAKE_JPG, { stage: 'plate_check', jobId: 'ZZ-1', deterministic: 'clear' });
  assert.equal(ok.verdict, 'clear');
  assert.equal(ok.fallback, false);
  assert.equal(ok.shadow, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, DECISION_ENDPOINT);
  assert.ok(!calls[0].url.includes('key='));
  assert.ok(!calls[0].url.includes('generateContent'));
  assert.equal(calls[0].init.headers['x-goog-api-key'], secret);

  // 2. Non-bed camera source is blocked locally with ZERO API calls.
  const blocked = await ev.evaluate(FAKE_JPG, { cameraId: 'living_room', stage: 'plate_check' });
  assert.equal(blocked.verdict, 'unknown');
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.fallback, true);
  assert.equal(calls.length, 1);

  // 3. HTTP 429 falls back safely to unknown and starts cooldown (zero paid fallback).
  nextHandler = async () => mockResponse(429, { error: { message: 'quota exhausted' } }, { 'retry-after': '120' });
  const r429 = await ev.evaluate(FAKE_JPG, { stage: 'watch' });
  assert.equal(r429.verdict, 'unknown');
  assert.equal(r429.fallback, true);
  assert.equal(r429.status, 429);
  assert.equal(r429.reason, 'http_429_rate_limited');
  assert.equal(calls.length, 2);

  // During cooldown, no request hits the network.
  clock += 30_000;
  const cooling = await ev.evaluate(FAKE_JPG, { stage: 'watch' });
  assert.equal(cooling.verdict, 'unknown');
  assert.equal(cooling.fallback, true);
  assert.equal(cooling.reason, 'http_429_cooldown');
  assert.equal(calls.length, 2);

  // After cooldown expires, requests resume.
  clock += 120_000;
  nextHandler = async () => mockResponse(503, { error: 'unavailable' });
  const r503 = await ev.evaluate(FAKE_JPG, { stage: 'end_check' });
  assert.equal(r503.verdict, 'unknown');
  assert.equal(r503.fallback, true);
  assert.equal(r503.reason, 'http_503');
  assert.equal(calls.length, 3);

  // Network error mentioning API key redacts the secret everywhere (response + JSONL log).
  nextHandler = async () => {
    throw new Error(`connect ECONNREFUSED using ${secret}`);
  };
  const netErr = await ev.evaluate(FAKE_JPG, { stage: 'end_check' });
  assert.equal(netErr.verdict, 'unknown');
  assert.equal(netErr.fallback, true);
  assert.ok(!netErr.reason.includes(secret));
  assert.ok(netErr.reason.includes('[REDACTED]'));

  // Timeout aborts cleanly and falls back to unknown.
  nextHandler = async (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  const timed = await ev.evaluate(FAKE_JPG, { stage: 'watch' });
  assert.equal(timed.verdict, 'unknown');
  assert.equal(timed.fallback, true);
  assert.equal(timed.reason, 'timeout');

  // Verify JSONL log was written and contains zero secrets.
  assert.ok(existsSync(logFile));
  const logText = readFileSync(logFile, 'utf8');
  assert.ok(!logText.includes(secret));
  assert.ok(logText.trim().split('\n').length >= 5);
});

test('missing free-tier API key falls back safely without calling fetch (even when GEMINI_PAID_API_KEY is set)', async () => {
  let called = false;
  const cfg = config({
    ARIADNE_DECISION_ENABLED: 'true',
    GEMINI_PAID_API_KEY: 'paid-key-must-be-ignored',
  });
  const ev = new DecisionEvaluator(cfg, {
    fetchImpl: async () => {
      called = true;
      return mockResponse(200, noulResp({ empty: 1, spaghetti: 0, detached: 0 }));
    },
  });
  const r = await ev.evaluate(FAKE_JPG, { stage: 'plate_check' });
  assert.equal(called, false);
  assert.equal(r.verdict, 'unknown');
  assert.equal(r.fallback, true);
  assert.equal(r.reason, 'missing_free_tier_api_key');
});

test('calibrateThresholds computes zero-false-clear [0, 1] thresholds and readiness checks', () => {
  const mk = (name, label, probs) => ({ name, label, answers: parseDecisionResponse(noulResp(probs)).answers });
  const goodSamples = [
    ...Array.from({ length: 5 }, (_, i) => mk(`c${i}.jpg`, 'clear', { empty: 0.94 + i * 0.01, spaghetti: 0.0, detached: 0.0 })),
    ...Array.from({ length: 5 }, (_, i) => mk(`o${i}.jpg`, 'occupied', { empty: 0.02 + i * 0.02, spaghetti: 0.05, detached: 0.02 })),
    ...Array.from({ length: 3 }, (_, i) => mk(`s${i}.jpg`, 'spaghetti', { empty: 0.05, spaghetti: 0.85 + i * 0.05, detached: 0.1 })),
    ...Array.from({ length: 2 }, (_, i) => mk(`d${i}.jpg`, 'detached', { empty: 0.1, spaghetti: 0.1, detached: 0.82 + i * 0.08 })),
  ];
  const pass = calibrateThresholds(goodSamples);
  assert.equal(pass.ok, true, JSON.stringify(pass.problems));
  assert.equal(pass.metrics.falseClears, 0);
  assert.equal(pass.metrics.falseFailures, 0);
  assert.equal(pass.metrics.trueFailures, 5);
  assert.ok(pass.recommendedThresholds.plateEmptyYes > 0.1 && pass.recommendedThresholds.plateEmptyYes < 0.94);

  // One occupied frame called clear must fail calibration.
  const badSamples = [...goodSamples, mk('bad.jpg', 'occupied', { empty: 0.95, spaghetti: 0.0, detached: 0.0 })];
  const fail = calibrateThresholds(badSamples);
  assert.equal(fail.ok, false);
  assert.equal(fail.metrics.falseClears, 1);
  assert.ok(fail.problems.some((p) => /called clear/.test(p)));
});

test('Pipeline default (flag off) makes zero Decision API calls; shadow mode logs without altering print decisions', async () => {
  // 1. Default flag off -> zero Decision calls.
  const rOff = rig({ verdicts: ['clear'], cycler: false });
  let offCalls = 0;
  const origMakeOff = rOff.make;
  rOff.make = () => {
    const p = origMakeOff();
    p.decision = { evaluate: async () => { offCalls++; return { verdict: 'failed', fallback: false }; } };
    return p;
  };
  await rOff.tick();
  assert.equal(rOff.starts.length, 1);
  assert.equal(offCalls, 0);

  // 2. Shadow mode enabled -> logs decision_shadow on plate_check, watch, end_check,
  //    but NEVER pauses, stops, holds, or overrides deterministic verdicts.
  const rOn = rig({ verdicts: ['clear'], cycler: false });
  rOn.cfg.decision.enabled = true;
  rOn.cfg.decision.apiKey = 'free-key-shadow-test';
  rOn.cfg.decision.minIntervalMs = 0;

  // Deliberately return worst-case failure (spaghetti = 1.0) in shadow mode while deterministic checks say clear/fine/occupied!
  const apiCalls = [];
  const shadowEv = new DecisionEvaluator(rOn.cfg, {
    now: () => rOn.clock,
    fetchImpl: async (url, init) => {
      apiCalls.push({ url, init });
      return mockResponse(200, noulResp({ empty: 0.0, spaghetti: 1.0, detached: 0.0 }));
    },
  });

  const makeWithShadow = () =>
    new Pipeline(rOn.cfg, {
      store: rOn.store,
      printer: rOn.printer,
      plate: rOn.plate,
      detector: rOn.detector,
      decision: shadowEv,
      shadowSnap: async () => FAKE_JPG,
      watchReady: () => true,
      frame: async () => Buffer.alloc(3),
      now: () => rOn.clock,
      prepareJob: async (j, _s, work) => {
        const { writeZip } = await import('../src/zip.js');
        const file = join(work, 'out.3mf');
        writeFileSync(file, writeZip([['Metadata/plate_1.gcode', 'G1 X1 E1\n; EXECUTABLE_BLOCK_END\n']]));
        return { ok: true, errors: [], file, sliced: { minutes: 30, grams: 20 } };
      },
    });
  rOn.make = makeWithShadow;

  // Tick 1: slices and starts print despite shadow saying failed.
  const t1 = await rOn.tick();
  assert.equal(rOn.starts.length, 1);
  assert.equal(rOn.pauses, 0);
  assert.equal(rOn.stops, 0);
  assert.ok(t1.messages.some((m) => m.event === 'decision_shadow' && m.stage === 'plate_check' && m.verdict === 'failed' && m.deterministic === 'clear'));

  // Tick 2: watches running print; shadow says failed, deterministic says fine -> zero pause!
  const t2 = await rOn.tick();
  assert.equal(rOn.pauses, 0);
  assert.equal(rOn.stops, 0);
  assert.ok(t2.messages.some((m) => m.event === 'decision_shadow' && m.stage === 'watch' && m.verdict === 'failed' && m.deterministic === 'fine'));

  // Tick 3: print finishes cleanly; deterministic end_check says occupied -> print marked done despite shadow failed!
  rOn.finish('FINISH');
  const t3 = await rOn.tick();
  await t3.flushShadow?.();
  assert.equal(t3.state.hold, null);
  assert.equal(t3.state.jobs['ZZ-test-001'].phase, 'done');
  assert.ok(t3.messages.some((m) => m.event === 'decision_shadow' && m.stage === 'end_check' && m.verdict === 'failed' && m.deterministic === 'occupied'));
  assert.equal(apiCalls.length, 3);

  // 3. Shadow saying 'clear' when deterministic says 'occupied' MUST NEVER cause a print to start,
  //    and tick() completes without blocking on shadow calls.
  const rOcc = rig({ verdicts: ['occupied'], cycler: false });
  rOcc.cfg.decision.enabled = true;
  rOcc.cfg.decision.apiKey = 'free-key-shadow-test';
  rOcc.cfg.decision.minIntervalMs = 0;
  let lastPipeOcc;
  const clearEv = new DecisionEvaluator(rOcc.cfg, {
    now: () => rOcc.clock,
    fetchImpl: async () => mockResponse(200, noulResp({ empty: 1.0, spaghetti: 0.0, detached: 0.0 })),
  });
  rOcc.make = () =>
    (lastPipeOcc = new Pipeline(rOcc.cfg, {
      store: rOcc.store,
      printer: rOcc.printer,
      plate: rOcc.plate,
      detector: rOcc.detector,
      decision: clearEv,
      shadowSnap: async () => FAKE_JPG,
      watchReady: () => true,
      frame: async () => Buffer.alloc(3),
      now: () => rOcc.clock,
      prepareJob: async (_j, _s, work) => {
        const { writeZip } = await import('../src/zip.js');
        const file = join(work, 'out.3mf');
        writeFileSync(file, writeZip([['Metadata/plate_1.gcode', 'G1 X1 E1\n; EXECUTABLE_BLOCK_END\n']]));
        return { ok: true, errors: [], file, sliced: { minutes: 30, grams: 20 } };
      },
    }));
  const tOcc = await rOcc.tick();
  await lastPipeOcc.flushShadow();
  assert.equal(rOcc.starts.length, 0);
  assert.ok(tOcc.messages.some((m) => m.event === 'decision_shadow' && m.verdict === 'clear' && m.deterministic === 'occupied'));
});

test('shadow() checks throttle before grabbing a frame and reuses passed imageBuffer', async () => {
  const cfg = loadConfig({
    ARIADNE_DECISION_ENABLED: 'true',
    ARIADNE_DECISION_API_KEY: 'free-key-throttle-test',
    ARIADNE_DECISION_MIN_INTERVAL_MS: '60000',
  });
  let snapCalls = 0;
  let clock = 100000;
  const ev = new DecisionEvaluator(cfg, {
    now: () => clock,
    logFile: null,
    fetchImpl: async () => mockResponse(200, noulResp({ empty: 1.0, spaghetti: 0.0, detached: 0.0 })),
  });
  const p = new Pipeline(cfg, {
    store: { list: async () => [] },
    printer: {},
    plate: { setup: { views: { plate: { box: [1, 2, 3, 4] } } } },
    decision: ev,
    shadowSnap: async () => { snapCalls++; return FAKE_JPG; },
    now: () => clock,
  });
  // Passing imageBuffer reuses frame without calling shadowSnap.
  await p.shadow('plate_check', { imageBuffer: FAKE_JPG });
  assert.equal(snapCalls, 0);
  // Immediately calling again is throttled BEFORE touching shadowSnap.
  clock += 1000;
  const res = await p.shadow('plate_check', {});
  assert.equal(res, null);
  assert.equal(snapCalls, 0);
});

test('CLI decision eval respects disabled switch by default and allows --allow-disabled with limits on', () => {
  const d = tmp();
  const bedPic = join(d, 'a102_bed_01.jpg');
  const roomPic = join(d, 'living_room_01.jpg');
  writeFileSync(bedPic, FAKE_JPG);
  writeFileSync(roomPic, FAKE_JPG);

  const env = { PATH: process.env.PATH, HOME: d, ARIADNE_STATE_DIR: join(d, 'state') };
  const outDisabled = JSON.parse(execFileSync(process.execPath, ['bin/ariadne.js', 'decision', 'eval', bedPic], { env, encoding: 'utf8' }).trim());
  assert.equal(outDisabled.verdict, 'unknown');
  assert.equal(outDisabled.skipped, true);
  assert.equal(outDisabled.reason, 'decision_shadow_disabled');

  const outBed = JSON.parse(execFileSync(process.execPath, ['bin/ariadne.js', 'decision', 'eval', '--allow-disabled', bedPic], { env, encoding: 'utf8' }).trim());
  assert.equal(outBed.verdict, 'unknown');
  assert.equal(outBed.fallback, true);
  assert.equal(outBed.reason, 'missing_free_tier_api_key');

  const outRoom = JSON.parse(execFileSync(process.execPath, ['bin/ariadne.js', 'decision', 'eval', '--allow-disabled', roomPic], { env, encoding: 'utf8' }).trim());
  assert.equal(outRoom.verdict, 'unknown');
  assert.equal(outRoom.fallback, true);
  assert.equal(outRoom.reason, 'blocked_non_bed_camera_source');
});
