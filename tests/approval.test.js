import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { rig } from './rig.js';
import { JOB } from './helpers.js';
import { approveJobs, rejectJobs, bumpJob, effectiveMaxMinutes } from '../src/approval.js';
import { parseJob } from '../src/job.js';

function putPending(r, job, stl = 'x') {
  mkdirSync(join(r.dir, 'Pending'), { recursive: true });
  writeFileSync(join(r.dir, 'Pending', `${job.job_id}.json`), JSON.stringify(job));
  writeFileSync(join(r.dir, 'Pending', job.source_file), stl);
}

test('approval gate: Pending job is sliced and held, never prints without approval', async () => {
  const r = rig();
  r.cfg.approval = { required: true };
  rmSync(join(r.dir, 'Inbox', 'job.json'));
  putPending(r, { ...JOB, job_id: 'PRT-001', source_file: 'part.stl' });
  await r.tick();
  const st = r.make().state;
  assert.equal(st.jobs['PRT-001'].phase, 'pending');
  assert.equal(r.starts.length, 0);
  const pendingFile = JSON.parse(readFileSync(join(r.cfg.stateDir, 'pending.json'), 'utf8'));
  assert.equal(pendingFile.count, 1);
  assert.equal(pendingFile.jobs[0].job_id, 'PRT-001');
  assert.equal(pendingFile.jobs[0].minutes, 30);
});

test('approval gate: direct-to-Inbox while required stays pending and never prints', async () => {
  const r = rig();
  r.cfg.approval = { required: true };
  await r.tick();
  const st = r.make().state;
  assert.equal(st.jobs[JOB.job_id].phase, 'pending');
  assert.equal(st.jobs[JOB.job_id].directInbox, true);
  assert.equal(r.starts.length, 0);
});

test('approval gate: approve moves to ready, logs append-only quote, and prints on next tick', async () => {
  const r = rig();
  r.cfg.approval = { required: true };
  rmSync(join(r.dir, 'Inbox', 'job.json'));
  putPending(r, { ...JOB, job_id: 'PRT-001', source_file: 'part.stl' });
  await r.tick();

  const p = r.make();
  assert.throws(() => approveJobs(p.state, r.dir, { jobIds: ['PRT-001'], by: 'Jon via Claude', quote: '   ' }), /non-empty --quote/);
  approveJobs(p.state, r.dir, { jobIds: ['PRT-001'], by: 'Jon via Claude', quote: 'yes print it', now: () => r.clock });
  p.save();
  assert.equal(r.make().state.jobs['PRT-001'].phase, 'ready');
  assert.ok(existsSync(join(r.dir, 'approvals.log')));
  const logLine = JSON.parse(readFileSync(join(r.dir, 'approvals.log'), 'utf8').trim());
  assert.equal(logLine.quote, 'yes print it');
  assert.equal(logLine.by, 'Jon via Claude');

  await r.tick();
  assert.equal(r.starts.length, 1);
});

test('approval gate: editing a job after approval returns it to pending', async () => {
  const r = rig();
  r.cfg.approval = { required: true };
  rmSync(join(r.dir, 'Inbox', 'job.json'));
  putPending(r, { ...JOB, job_id: 'PRT-001', source_file: 'part.stl' }, 'v1');
  await r.tick();
  const p = r.make();
  approveJobs(p.state, r.dir, { jobIds: ['PRT-001'], by: 'Jon via Gemini', quote: 'go ahead', now: () => r.clock });
  p.save();

  putPending(r, { ...JOB, job_id: 'PRT-001', source_file: 'part.stl' }, 'v2-changed');
  await r.tick();
  const st = r.make().state;
  assert.equal(st.jobs['PRT-001'].phase, 'pending');
  assert.match(st.jobs['PRT-001'].why, /changed after approval/);
  assert.equal(r.starts.length, 0);
});

test('approval gate: batch approve and reject work independently', async () => {
  const r = rig();
  r.cfg.approval = { required: true };
  rmSync(join(r.dir, 'Inbox', 'job.json'));
  putPending(r, { ...JOB, job_id: 'PRT-101', source_file: 'a.stl' }, 'a');
  putPending(r, { ...JOB, job_id: 'PRT-102', source_file: 'b.stl' }, 'b');
  putPending(r, { ...JOB, job_id: 'PRT-103', source_file: 'c.stl' }, 'c');
  await r.tick();

  const p = r.make();
  const res = approveJobs(p.state, r.dir, { jobIds: ['PRT-101', 'PRT-102'], by: 'Jon via Grok', quote: 'approve first two', now: () => r.clock });
  assert.equal(res.length, 2);
  assert.notEqual(res[0].hash, res[1].hash);
  rejectJobs(p.state, r.dir, { jobIds: ['PRT-103'], by: 'Jon', quote: 'skip it', now: () => r.clock });
  p.save();

  const st = r.make().state;
  assert.equal(st.jobs['PRT-101'].phase, 'ready');
  assert.equal(st.jobs['PRT-102'].phase, 'ready');
  assert.equal(st.jobs['PRT-103'].phase, 'withdrawn');
});

test('priority and bump reorder pending/ready jobs cleanly', async () => {
  const r = rig();
  r.cfg.approval = { required: true };
  rmSync(join(r.dir, 'Inbox', 'job.json'));
  putPending(r, { ...JOB, job_id: 'PRT-201', source_file: 'a.stl' }, 'a');
  putPending(r, { ...JOB, job_id: 'PRT-202', source_file: 'b.stl' }, 'b');
  await r.tick();

  const p = r.make();
  assert.equal(bumpJob(p.state, 'PRT-202'), 1);
  approveJobs(p.state, r.dir, { jobIds: ['PRT-201', 'PRT-202'], by: 'Jon via Claude', quote: 'print both', now: () => r.clock });
  p.save();
  await r.tick();
  assert.equal(r.starts.length, 1);
  assert.match(r.starts[0].title, /PRT-202/);
});

test('print-time limit (#44): refuses over limit, allows under, per-job max_minutes only lowers cap', async () => {
  assert.equal(effectiveMaxMinutes(0, 0), 0);
  assert.equal(effectiveMaxMinutes(120, 0), 120);
  assert.equal(effectiveMaxMinutes(120, 60), 60);
  assert.equal(effectiveMaxMinutes(120, 240), 120);
  assert.equal(parseJob(JSON.stringify({ ...JOB, max_minutes: 90, priority: 5 })).ok, true);
  assert.equal(parseJob(JSON.stringify({ ...JOB, priority: 999 })).ok, false);

  const r = rig();
  r.cfg.limits.maxJobMinutes = 20;
  await r.tick();
  assert.equal(r.make().state.jobs[JOB.job_id].phase, 'rejected');
  assert.match(r.make().state.jobs[JOB.job_id].errors[0], /30 min is over the 20 min limit/);
  assert.equal(r.starts.length, 0);

  const r2 = rig();
  r2.cfg.limits.maxJobMinutes = 60;
  await r2.tick();
  assert.equal(r2.starts.length, 1);
});
