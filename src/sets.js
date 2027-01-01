// Prints that belong together: one job per plate, each with set: { id, plate, of }.
const GONE = ['withdrawn', 'replaced'], OVER = ['done', 'failed', 'unseen'];

// The jobs of one set by plate number. The newest counts when a failed plate was sent again under another number.
export function plates(jobs, id) {
  const by = {};
  for (const [k, j] of Object.entries(jobs).sort((a, b) => (a[1].since || 0) - (b[1].since || 0))) if (j.set?.id === id && !GONE.includes(j.phase) && !(j.phase === 'rejected' && by[j.set.plate])) by[j.set.plate] = [k, j];
  return by;
}

export function setView(jobs, id) {
  const by = plates(jobs, id), of = Math.max(...Object.values(by).map(([, j]) => j.set.of)), all = Array.from({ length: of }, (_, i) => i + 1);
  const missing = all.filter((n) => !by[n] || by[n][1].phase === 'rejected');
  return { id, of, by, missing, begun: Object.values(by).some(([, j]) => j.runs?.length), over: all.every((n) => by[n] && OVER.includes(by[n][1].phase)), bad: all.filter((n) => by[n] && ['failed', 'unseen'].includes(by[n][1].phase)), printed: all.filter((n) => by[n]?.[1].phase === 'done').length };
}
export const setIds = (jobs) => [...new Set(Object.values(jobs).filter((j) => j.set && !GONE.includes(j.phase)).map((j) => j.set.id))];

// Why this plate cannot join its set, or nothing.
export function clash(jobs, id, job) {
  if (!job.set) return null;
  for (const [k, j] of Object.values(plates(jobs, job.set.id))) {
    if (k === id || k === job.replaces) continue;
    if (j.set.of !== job.set.of) return `set ${job.set.id} was sent as ${j.set.of} plates, this job says ${job.set.of}`;
    if (j.set.plate === job.set.plate && !['failed', 'rejected'].includes(j.phase)) return `plate ${job.set.plate} of set ${job.set.id} was already sent as ${k}`;
  }
  return null;
}

// Highest priority first, then oldest first, a set as one block in plate order, and a plate that failed again after the others of its set.
export function queue(jobs, phases) {
  const since = {};
  for (const j of Object.values(jobs)) if (j.set) since[j.set.id] = Math.min(since[j.set.id] ?? Infinity, j.since);
  const prio = (j) => j.priority ?? j.job?.priority ?? 0;
  const key = ([, j]) => [-prio(j), j.set ? since[j.set.id] : j.since, j.set ? 1 : 0, j.set && j.again?.last ? 1 : 0, j.set?.plate || 0];
  return Object.entries(jobs).filter(([, j]) => phases.includes(j.phase)).sort((a, b) => { const x = key(a), y = key(b), i = x.findIndex((v, n) => v !== y[n]); return i < 0 ? 0 : x[i] - y[i]; });
}

const WORDS = { done: 'printed', printing: 'printing', failed: 'FAILED', unseen: 'not seen by the camera, look in the basket', pending: "waiting for Jon's OK", ready: 'waiting', dry_run_ok: 'accepted as a test', rejected: 'REFUSED' };
export function setText(v) {
  const each = Array.from({ length: v.of }, (_, i) => { const e = v.by[i + 1]; return `plate ${i + 1} ${!e ? 'NOT SENT YET' : e[1].phase === 'ready' && e[1].again ? 'waiting to be printed again' : WORDS[e[1].phase] || e[1].phase}`; });
  return `${v.id}: ${v.printed} of ${v.of} printed. ${each.join(', ')}${v.missing.length && !v.begun ? '. Nothing prints until every plate of the set is accepted' : ''}`;
}
