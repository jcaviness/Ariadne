import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Shadow-mode Gemini Decision 2 evaluator for Bambu Lab A1 mini printer-bed snapshots.
// Free-tier only (zero paid-key fallback), bed camera only (Tapo C210 A102 framing the bed),
// full unclipped [0, 1] probabilities, and safe unknown fallback on HTTP 429 / error / timeout.

export const DECISION_MODEL = 'gemini-decision-2';
export const DECISION_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/decisions';
export const ALLOWED_RESOLUTIONS = ['low', 'medium', 'high', 'ultra_high'];
export const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/bmp'];

export const QUESTION_IDS = ['plate_empty', 'spaghetti_or_failure', 'print_detached'];

export const QUESTIONS = {
  plate_empty: {
    type: 'noul',
    instructions:
      'Is the Bambu Lab A1 mini 3D printer build plate completely empty and clear of any printed parts, failed plastic, or debris?',
  },
  spaghetti_or_failure: {
    type: 'noul',
    instructions:
      'Does the Bambu Lab A1 mini 3D printer build plate or print area show loose filament strands (spaghetti), tangled filament, blobs, or an obvious print failure?',
  },
  print_detached: {
    type: 'noul',
    instructions:
      'Has the 3D printed object detached, lifted, shifted, or toppled off its intended position on the Bambu Lab A1 mini build plate?',
  },
};

// Conservative starting thresholds on [0, 1] for shadow logging only.
// Must be calibrated against saved labeled frames before enabling any live pause or alert.
export const DEFAULT_THRESHOLDS = {
  plateEmptyYes: 0.85,
  plateEmptyNo: 0.15,
  spaghettiYes: 0.70,
  detachedYes: 0.70,
  minConfidence: 0.75,
};

// Multimodal preview inputs are not zero-data-retention (cached up to 24h in memory; free tier may be used to improve Google products).
// Only Tapo C210 A102 printer-bed snapshots (framing the Bambu bed) may ever be sent.
// A101 (whole workshop) and all non-bed/home cameras are explicitly excluded.
const ALLOWED_CAMERA_RE =
  /^(tapo[-_]?c210([-_]?(bed|plate|a102))?|a102([-_]?(bed|plate))?|bed([-_]?cam(era)?)?|plate([-_]?cam(era)?)?)$/i;
const BLOCKED_CAMERA_RE =
  /(a101|workshop|living|bedroom|master|kids|child|guest|nursery|kitchen|family|den|patio|driveway|entrance|front[-_ ]?door|porch|yard|hallway|wyze|indoor[-_ ]?home)/i;

// Strip credentials (user:pass@) from camera URLs before inspecting host/path so logins are never matched or logged.
export function stripUrlCredentials(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.username = '';
    u.password = '';
    return `${u.hostname}${u.pathname}${u.search}`;
  } catch {
    return s.replace(/^[a-z][a-z0-9+.-]*:\/\/[^@/]*@/i, '').replace(/[?#].*$/, '');
  }
}

export function isAllowedBedCamera(cameraId, sourceHint = '', expectedHost = '') {
  const id = String(cameraId || '').trim();
  const sanitizedHint = stripUrlCredentials(sourceHint);
  if (!id || !ALLOWED_CAMERA_RE.test(id)) return false;
  if (BLOCKED_CAMERA_RE.test(id)) return false;
  if (sanitizedHint && BLOCKED_CAMERA_RE.test(sanitizedHint)) return false;
  if (expectedHost) {
    const want = String(expectedHost).trim().toLowerCase();
    if (!sanitizedHint || !sanitizedHint.toLowerCase().includes(want)) return false;
  }
  return true;
}

export function assertBedCameraSource(cameraId, sourceHint = '', expectedHost = '') {
  if (!isAllowedBedCamera(cameraId, sourceHint, expectedHost)) {
    throw new Error(
      'blocked_non_bed_camera_source: Decision 2 only accepts Tapo C210 A102 printer-bed snapshots (framing the Bambu bed)',
    );
  }
}

export function validateThresholds(t = DEFAULT_THRESHOLDS) {
  const keys = ['plateEmptyYes', 'plateEmptyNo', 'spaghettiYes', 'detachedYes', 'minConfidence'];
  for (const k of keys) {
    const v = t[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
      throw new Error(`Invalid decision threshold ${k}: must be in [0, 1]`);
    }
  }
  if (!(t.plateEmptyNo < t.plateEmptyYes)) {
    throw new Error('Invalid decision thresholds: plateEmptyNo must be less than plateEmptyYes');
  }
  return t;
}

export function buildDecisionRequest({
  imageBuffer,
  mimeType = 'image/jpeg',
  resolution = 'high',
  model = DECISION_MODEL,
}) {
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw new Error('imageBuffer must be a non-empty Buffer');
  }
  if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
    throw new Error(`Unsupported image mimeType: ${mimeType}`);
  }
  if (!ALLOWED_RESOLUTIONS.includes(resolution)) {
    throw new Error(`Unsupported image resolution: ${resolution}`);
  }
  if (!/^gemini-decision-/i.test(String(model || ''))) {
    throw new Error(`Model must be a Gemini Decision model, got: ${model}`);
  }
  return {
    model,
    input: [
      {
        type: 'image',
        mime_type: mimeType,
        data: imageBuffer.toString('base64'),
        resolution,
      },
    ],
    questions: QUESTIONS,
  };
}

// Gemini Decision 2 returns full unclipped [0, 1] probabilities (including exact 0 and 1).
// Never assert [0.01, 0.99] bounds from Decision 1.
function isUnitProb(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

export function parseDecisionResponse(body) {
  if (!body || typeof body !== 'object' || !body.answers || typeof body.answers !== 'object') {
    throw new Error('Decisions API response missing answers object');
  }
  const answers = {};
  for (const id of QUESTION_IDS) {
    const raw = body.answers[id];
    if (!raw || typeof raw !== 'object' || raw.type !== 'noul') {
      throw new Error(`Decisions API answer ${id} missing or not type=noul`);
    }
    if (!isUnitProb(raw.noul)) {
      throw new Error(`Decisions API answer ${id} noul probability out of [0, 1]: ${raw.noul}`);
    }
    const confidence = raw.confidence === undefined ? Math.max(raw.noul, 1 - raw.noul) : raw.confidence;
    if (!isUnitProb(confidence)) {
      throw new Error(`Decisions API answer ${id} confidence out of [0, 1]: ${raw.confidence}`);
    }
    answers[id] = { type: 'noul', noul: raw.noul, confidence };
  }
  return {
    answers,
    usage: body.usage || null,
    promptFeedback: body.prompt_feedback || null,
  };
}

export function classifyBed(answers, thresholds = DEFAULT_THRESHOLDS) {
  const t = validateThresholds({ ...DEFAULT_THRESHOLDS, ...thresholds });
  for (const id of QUESTION_IDS) {
    const a = answers?.[id];
    if (!a || !isUnitProb(a.noul) || !isUnitProb(a.confidence)) {
      return { verdict: 'unknown', why: 'missing or invalid decision answer', scores: null };
    }
  }
  const scores = {
    plate_empty: +answers.plate_empty.noul.toFixed(4),
    plate_empty_conf: +answers.plate_empty.confidence.toFixed(4),
    spaghetti_or_failure: +answers.spaghetti_or_failure.noul.toFixed(4),
    spaghetti_conf: +answers.spaghetti_or_failure.confidence.toFixed(4),
    print_detached: +answers.print_detached.noul.toFixed(4),
    detached_conf: +answers.print_detached.confidence.toFixed(4),
  };

  // Failure signals take safety precedence over empty/occupied classification.
  if (answers.spaghetti_or_failure.noul >= t.spaghettiYes && answers.spaghetti_or_failure.confidence >= t.minConfidence) {
    return {
      verdict: 'failed',
      failure: 'spaghetti_or_failure',
      why: 'decision-2 shadow detected spaghetti or print failure',
      scores,
    };
  }
  if (answers.print_detached.noul >= t.detachedYes && answers.print_detached.confidence >= t.minConfidence) {
    return {
      verdict: 'failed',
      failure: 'print_detached',
      why: 'decision-2 shadow detected detached print',
      scores,
    };
  }

  // Empty plate requires high plate_empty probability, high confidence, and no elevated failure signals.
  if (answers.plate_empty.noul >= t.plateEmptyYes && answers.plate_empty.confidence >= t.minConfidence) {
    if (answers.spaghetti_or_failure.noul >= 0.5 || answers.print_detached.noul >= 0.5) {
      return { verdict: 'unknown', why: 'conflicting empty plate and failure signals', scores };
    }
    return { verdict: 'clear', why: 'decision-2 shadow saw an empty plate', scores };
  }

  if (answers.plate_empty.noul <= t.plateEmptyNo && answers.plate_empty.confidence >= t.minConfidence) {
    return { verdict: 'occupied', why: 'decision-2 shadow saw an occupied plate', scores };
  }

  return { verdict: 'unknown', why: 'below calibrated confidence threshold', scores };
}

// Calibrate [0, 1] thresholds against saved labeled frames before enabling any live pauses or alerts.
// Expected labels: 'clear', 'occupied', 'spaghetti', 'detached'.
export function calibrateThresholds(samples, baseThresholds = DEFAULT_THRESHOLDS) {
  const t = validateThresholds({ ...DEFAULT_THRESHOLDS, ...baseThresholds });
  const counts = { clear: 0, occupied: 0, spaghetti: 0, detached: 0 };
  let falseClears = 0;
  let falseFailures = 0;
  let trueFailures = 0;
  let totalFailures = 0;
  let clearCorrect = 0;
  let unknownCount = 0;

  const nonClearEmptyProbs = [];
  const clearEmptyProbs = [];
  const goodSpaghettiProbs = [];
  const badSpaghettiProbs = [];
  const goodDetachedProbs = [];
  const badDetachedProbs = [];

  const report = samples.map((s) => {
    const label = s.label;
    if (label in counts) counts[label]++;
    const res = s.answers ? classifyBed(s.answers, t) : { verdict: 'unknown', why: s.reason || 'no answer', scores: null };
    if (res.verdict === 'unknown') unknownCount++;
    if (label === 'clear') {
      if (res.verdict === 'clear') clearCorrect++;
      if (res.verdict === 'failed') falseFailures++;
      if (s.answers?.plate_empty) clearEmptyProbs.push(s.answers.plate_empty.noul);
      if (s.answers?.spaghetti_or_failure) goodSpaghettiProbs.push(s.answers.spaghetti_or_failure.noul);
      if (s.answers?.print_detached) goodDetachedProbs.push(s.answers.print_detached.noul);
    } else if (label === 'occupied') {
      if (res.verdict === 'clear') falseClears++;
      if (res.verdict === 'failed') falseFailures++;
      if (s.answers?.plate_empty) nonClearEmptyProbs.push(s.answers.plate_empty.noul);
      if (s.answers?.spaghetti_or_failure) goodSpaghettiProbs.push(s.answers.spaghetti_or_failure.noul);
      if (s.answers?.print_detached) goodDetachedProbs.push(s.answers.print_detached.noul);
    } else if (label === 'spaghetti' || label === 'detached') {
      totalFailures++;
      if (res.verdict === 'clear') falseClears++;
      if (res.verdict === 'failed') trueFailures++;
      if (s.answers?.plate_empty) nonClearEmptyProbs.push(s.answers.plate_empty.noul);
      if (label === 'spaghetti' && s.answers?.spaghetti_or_failure) badSpaghettiProbs.push(s.answers.spaghetti_or_failure.noul);
      if (label === 'detached' && s.answers?.print_detached) badDetachedProbs.push(s.answers.print_detached.noul);
    }
    return { name: s.name, label, verdict: res.verdict, failure: res.failure, scores: res.scores, why: res.why };
  });

  const clamp01 = (v) => +Math.min(1, Math.max(0, v)).toFixed(4);
  const maxOf = (arr) => (arr.length ? Math.max(...arr) : null);
  const minOf = (arr) => (arr.length ? Math.min(...arr) : null);

  // Recommend zero-false-clear threshold above the highest plate_empty probability seen on non-clear frames.
  const maxNonClearEmpty = maxOf(nonClearEmptyProbs);
  const minClearEmpty = minOf(clearEmptyProbs);
  const recommended = { ...t };
  if (maxNonClearEmpty !== null && minClearEmpty !== null && maxNonClearEmpty < minClearEmpty) {
    recommended.plateEmptyYes = clamp01(Math.max(maxNonClearEmpty + 0.05, (maxNonClearEmpty + minClearEmpty) / 2));
  } else if (maxNonClearEmpty !== null) {
    recommended.plateEmptyYes = clamp01(Math.min(0.99, maxNonClearEmpty + 0.05));
  }

  const maxGoodSpag = maxOf(goodSpaghettiProbs), minBadSpag = minOf(badSpaghettiProbs);
  if (maxGoodSpag !== null && minBadSpag !== null && maxGoodSpag < minBadSpag) {
    recommended.spaghettiYes = clamp01((maxGoodSpag + minBadSpag) / 2);
  }
  const maxGoodDet = maxOf(goodDetachedProbs), minBadDet = minOf(badDetachedProbs);
  if (maxGoodDet !== null && minBadDet !== null && maxGoodDet < minBadDet) {
    recommended.detachedYes = clamp01((maxGoodDet + minBadDet) / 2);
  }

  const problems = [];
  if (counts.clear < 5) problems.push('needs at least 5 labeled clear frames');
  if (counts.occupied < 5) problems.push('needs at least 5 labeled occupied frames');
  if (counts.spaghetti + counts.detached < 5) problems.push('needs at least 5 labeled failure frames (spaghetti or detached)');
  if (falseClears > 0) problems.push(`${falseClears} non-clear frame(s) were called clear`);
  if (falseFailures > 0) problems.push(`${falseFailures} good/empty frame(s) were called failed`);
  if (totalFailures > 0 && trueFailures < totalFailures) {
    problems.push(`missed ${totalFailures - trueFailures} of ${totalFailures} failure frame(s)`);
  }

  return {
    ok: problems.length === 0,
    problems,
    counts,
    metrics: {
      falseClears,
      falseFailures,
      trueFailures,
      totalFailures,
      clearCorrect,
      unknownCount,
    },
    currentThresholds: t,
    recommendedThresholds: recommended,
    report,
  };
}

function sanitizeMessage(msg, secret) {
  const s = String(msg || 'unknown error');
  return secret ? s.split(secret).join('[REDACTED]') : s;
}

function parseRetryAfterMs(header, defaultMs) {
  if (!header) return defaultMs;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(3600000, Math.max(1000, Math.round(secs * 1000)));
  const at = Date.parse(header);
  if (Number.isFinite(at)) return Math.min(3600000, Math.max(1000, at - Date.now()));
  return defaultMs;
}

export class DecisionEvaluator {
  constructor(cfg, { fetchImpl = globalThis.fetch, now = Date.now, endpoint = DECISION_ENDPOINT, logFile } = {}) {
    this.cfg = cfg.decision || {};
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.endpoint = endpoint;
    this.logFile = logFile !== undefined ? logFile : (cfg.stateDir ? `${cfg.stateDir}/decision-shadow.jsonl` : null);
    this.cooldownUntil = 0;
    this.lastCallAt = 0;
  }

  record(entry) {
    if (!this.logFile) return;
    try {
      mkdirSync(dirname(this.logFile), { recursive: true });
      appendFileSync(this.logFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      // Shadow logging must never disrupt the deterministic pipeline.
    }
  }

  canCall({ force = false, allowDisabled = false } = {}) {
    const c = this.cfg;
    if (!c.enabled && !force && !allowDisabled) {
      return { ok: false, skipped: true, reason: 'decision_shadow_disabled' };
    }
    const tNow = this.now();
    if (!force && this.cooldownUntil > tNow) {
      return { ok: false, skipped: false, status: 429, reason: 'http_429_cooldown' };
    }
    if (!force && c.minIntervalMs > 0 && this.lastCallAt && tNow - this.lastCallAt < c.minIntervalMs) {
      return { ok: false, skipped: true, reason: 'throttled' };
    }
    return { ok: true, reason: null };
  }

  async evaluate(
    imageBuffer,
    { mimeType = 'image/jpeg', cameraId, sourceHint = '', expectedHost, stage = 'manual', jobId = null, deterministic = null, plateCrop = null, force = false, allowDisabled = false } = {},
  ) {
    const c = this.cfg;
    const finish = (out) => {
      this.record({
        ts: new Date(this.now()).toISOString(),
        mode: 'shadow',
        stage,
        job: jobId,
        deterministic,
        plate_crop: plateCrop || null,
        verdict: out.verdict,
        failure: out.failure || null,
        scores: out.scores || null,
        fallback: !!out.fallback,
        reason: out.reason || out.why || null,
        status: out.status || null,
        latency_ms: out.latencyMs ?? null,
      });
      return out;
    };

    const gate = this.canCall({ force, allowDisabled });
    if (!gate.ok) {
      if (gate.status === 429) {
        return finish({
          verdict: 'unknown',
          fallback: true,
          shadow: true,
          status: 429,
          reason: gate.reason,
        });
      }
      return { verdict: 'unknown', fallback: true, skipped: !!gate.skipped, shadow: true, reason: gate.reason };
    }

    const cam = cameraId !== undefined ? cameraId : c.cameraId;
    const host = expectedHost !== undefined ? expectedHost : (c.cameraHost || '');
    if (!isAllowedBedCamera(cam, sourceHint, host)) {
      return finish({
        verdict: 'unknown',
        fallback: true,
        blocked: true,
        shadow: true,
        reason: 'blocked_non_bed_camera_source',
      });
    }

    // Free-tier key ONLY. Zero paid-key fallback.
    const apiKey = String(c.apiKey || '').trim();
    if (!apiKey) {
      return finish({
        verdict: 'unknown',
        fallback: true,
        shadow: true,
        reason: 'missing_free_tier_api_key',
      });
    }

    const tNow = this.now();

    let payload;
    try {
      payload = buildDecisionRequest({
        imageBuffer,
        mimeType,
        resolution: c.resolution || 'high',
        model: c.model || DECISION_MODEL,
      });
    } catch (e) {
      return finish({
        verdict: 'unknown',
        fallback: true,
        shadow: true,
        reason: sanitizeMessage(e.message, apiKey),
      });
    }

    this.lastCallAt = tNow;
    const ctrl = new AbortController();
    const timeoutMs = c.timeoutMs || 10000;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const startMs = this.now();

    try {
      const res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      const latencyMs = Math.max(0, this.now() - startMs);

      if (res.status === 429) {
        const retryMs = parseRetryAfterMs(res.headers?.get?.('retry-after'), c.cooldownMs || 300000);
        this.cooldownUntil = this.now() + retryMs;
        return finish({
          verdict: 'unknown',
          fallback: true,
          shadow: true,
          status: 429,
          latencyMs,
          reason: 'http_429_rate_limited',
        });
      }

      if (!res.ok) {
        return finish({
          verdict: 'unknown',
          fallback: true,
          shadow: true,
          status: res.status,
          latencyMs,
          reason: `http_${res.status}`,
        });
      }

      const body = await res.json();
      const parsed = parseDecisionResponse(body);
      const classified = classifyBed(parsed.answers, c.thresholds);
      return finish({
        ...classified,
        answers: parsed.answers,
        usage: parsed.usage,
        fallback: false,
        shadow: true,
        status: res.status,
        latencyMs,
      });
    } catch (e) {
      const latencyMs = Math.max(0, this.now() - startMs);
      const isTimeout = e?.name === 'AbortError';
      return finish({
        verdict: 'unknown',
        fallback: true,
        shadow: true,
        latencyMs,
        reason: isTimeout ? 'timeout' : sanitizeMessage(e?.message || 'network_error', apiKey),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
