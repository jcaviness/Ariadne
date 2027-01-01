import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './util.js';

// Chat-approved print queue helpers (#43 revised, D1/D3).
// Note: because AIs and the CLI share the same user account, this is a rule + append-only audit trail, not a cryptographic lock.

export function approvalValid(job) {
  return Boolean(
    job?.approval
    && job.approval.quote
    && job.approval.hash === job.hash
    && (!job.fileSha || job.approval.fileSha === job.fileSha),
  );
}

export function effectiveMaxMinutes(cfgLimit, jobLimit) {
  const c = cfgLimit > 0 ? cfgLimit : 0;
  const j = jobLimit > 0 ? jobLimit : 0;
  if (c && j) return Math.min(c, j);
  return c || j || 0;
}

export function pendingList(state) {
  return Object.entries(state.jobs || {})
    .filter(([, j]) => j.phase === 'pending')
    .sort((a, b) => ((b[1].priority ?? b[1].job?.priority ?? 0) - (a[1].priority ?? a[1].job?.priority ?? 0)) || ((a[1].since || 0) - (b[1].since || 0)))
    .map(([id, j]) => ({
      job_id: id,
      part_name: j.name || j.job?.part_name || undefined,
      source_file: j.job?.source_file,
      filament: j.job?.filament,
      target_slot: j.job?.ams_lite?.target_slot ?? null,
      minutes: j.minutes ?? null,
      grams: j.grams ?? null,
      priority: j.priority ?? j.job?.priority ?? 0,
      set: j.set || undefined,
      direct_inbox: !!j.directInbox,
      why: j.why || "waiting for Jon's OK in chat",
      hash: j.hash,
      file_sha256: j.fileSha || null,
      since: j.since ? new Date(j.since).toISOString() : undefined,
    }));
}

export function writePendingFile(stateDir, state) {
  mkdirSync(stateDir, { recursive: true });
  const list = pendingList(state);
  writeJsonAtomic(join(stateDir, 'pending.json'), { updated: new Date().toISOString(), count: list.length, jobs: list });
  return list;
}

export function appendApprovalLog(stateDir, entry) {
  mkdirSync(stateDir, { recursive: true });
  appendFileSync(join(stateDir, 'approvals.log'), `${JSON.stringify(entry)}\n`, 'utf8');
}

export function approveJobs(state, stateDir, { jobIds, by, quote, now = Date.now }) {
  const cleanBy = String(by || '').trim();
  const cleanQuote = String(quote || '').trim();
  if (!cleanQuote) throw new Error('approval requires a non-empty --quote with Jon\'s exact words');
  if (!cleanBy) throw new Error('approval requires --by (for example, "Jon via Claude")');
  if (!jobIds?.length) throw new Error('provide at least one job_id to approve');
  const approved = [];
  for (const id of jobIds) {
    const j = state.jobs?.[id];
    if (!j) throw new Error(`job ${id} not found`);
    if (j.phase !== 'pending') throw new Error(`job ${id} is not pending (status: ${j.phase})`);
    const at = new Date(now()).toISOString();
    const record = { job_id: id, by: cleanBy, quote: cleanQuote, hash: j.hash, fileSha: j.fileSha || null, at };
    j.approval = record;
    j.phase = j.live === false || j.job?.mode === 'dry_run_fallback' ? 'dry_run_ok' : 'ready';
    delete j.why;
    delete j.directInbox;
    appendApprovalLog(stateDir, { action: 'approve', ...record });
    approved.push(record);
  }
  writePendingFile(stateDir, state);
  return approved;
}

export function rejectJobs(state, stateDir, { jobIds, by = 'Jon', quote = '', now = Date.now }) {
  if (!jobIds?.length) throw new Error('provide at least one job_id to reject');
  const rejected = [];
  for (const id of jobIds) {
    const j = state.jobs?.[id];
    if (!j) throw new Error(`job ${id} not found`);
    if (!['pending', 'ready', 'dry_run_ok'].includes(j.phase)) throw new Error(`job ${id} cannot be rejected (status: ${j.phase})`);
    const at = new Date(now()).toISOString();
    j.phase = 'withdrawn';
    j.why = quote ? `rejected: ${quote}` : 'rejected in chat';
    appendApprovalLog(stateDir, { action: 'reject', job_id: id, by: String(by || 'Jon').trim(), quote: String(quote || '').trim(), hash: j.hash, at });
    rejected.push(id);
  }
  writePendingFile(stateDir, state);
  return rejected;
}

export function bumpJob(state, jobId, explicitPriority) {
  const j = state.jobs?.[jobId];
  if (!j) throw new Error(`job ${jobId} not found`);
  if (!['pending', 'ready', 'dry_run_ok'].includes(j.phase)) throw new Error(`job ${jobId} cannot be bumped (status: ${j.phase})`);
  let next;
  if (explicitPriority !== undefined) {
    next = Number(explicitPriority);
    if (!Number.isInteger(next) || next < -100 || next > 100) throw new Error('priority must be an integer from -100 to 100');
  } else {
    const max = Math.max(0, ...Object.values(state.jobs).filter((x) => ['pending', 'ready', 'dry_run_ok'].includes(x.phase)).map((x) => x.priority ?? x.job?.priority ?? 0));
    next = Math.min(100, max + 1);
  }
  j.priority = next;
  return next;
}
