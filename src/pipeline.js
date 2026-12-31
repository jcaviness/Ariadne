import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { log, readJson, writeJsonAtomic } from './util.js';
import { parseJob } from './job.js';
import { prepare } from './slicer.js';
import { printerReady } from './gate.js';
import { checkSwapGcode, packGcode, sha256 } from './gcode3mf.js';
import { liveProblems } from './config.js';
import { decode } from './vision.js';
import { Detector, SIZE, look, strands, forget, watchBox } from './watch.js';
import { statusText } from './status.js';

const GUIDE = new URL('../PRINTING.md', import.meta.url);
// A job that is refused, or asks for filament that is not there, is for its sender to put right. The phone hears of it only after this long.
const SENDER = 20 * 60000;

const EMPTY = { jobs: {}, active: null, hold: null, plates: 0, cycledFor: null, occupiedAt: null, alert: '', tries: 0, needPicture: false, pressed: {}, watch: {}, trays: null, page: {} };
// Two looks at a plate that is not clear only count together when they are this close.
const LOOKS = [60000, 10 * 60000];
// The words the Family Board card already understands.
const BOARD_STATUS = { PREPARE: 'preparing', SLICING: 'preparing', PAUSE: 'paused' };
const PAUSED = 'Ariadne paused this print because the camera sees what looks like loose strands. Look at it, then resume or stop it on the printer.';
const RUNNING = ['PREPARE', 'SLICING', 'RUNNING', 'PAUSE'];

export class Pipeline {
  constructor(cfg, { store, printer, plate, ha = null, prepareJob = prepare, now = Date.now, detector = cfg.watch.dir ? new Detector(cfg.watch.dir) : null, frame = decode }) {
    Object.assign(this, { cfg, store, printer, plate, ha, prepareJob, now, detector, frame });
    this.path = join(cfg.stateDir, 'state.json');
    let damaged = false;
    this.state = { ...structuredClone(EMPTY), ...readJson(this.path, {}, () => { damaged = true; }) };
    // A job prepared in test mode stays a test, also after live printing is switched on.
    for (const j of Object.values(this.state.jobs)) if (j.phase === 'ready' && !j.live) j.phase = 'dry_run_ok';
    if (typeof ha === 'function') this.ha = ha(this.state.pressed);
    this.messages = []; this.raised = []; this.missing = {};
    if (damaged) { this.state.needPicture = true; this.hold('its saved notes were damaged, so it no longer knows what it printed. Take finished jobs out of the inbox and set the number of spare plates'); }
  }

  save() { writeJsonAtomic(this.path, this.state); }
  say(event, data) { this.messages.push({ event, ...data }); log(event, data); }
  // Alerts are raised again on every pass while their cause lasts, and go away with it. A stop comes first and stays until Resume.
  alert(text) { if (!this.raised.includes(text)) this.raised.unshift(text); }
  late(j, text) { if (this.now() - (j.since || 0) >= SENDER) this.alert(text); }
  settle() {
    const h = this.state.hold, text = [...(h ? [`Stopped: ${h.why}. Press Resume once it is sorted.`] : []), ...this.raised].join(' ');
    if (text !== this.state.alert) { this.state.alert = text; if (text) this.say('alert', { text }); }
  }
  hold(why) { this.state.hold = { why, at: new Date(this.now()).toISOString() }; this.settle(); this.save(); }
  // Only ends a stop. Pressed at any other time it changes nothing, so it cannot drop a print that is running.
  resume() {
    if (!this.state.hold) { this.say('nothing_to_resume', {}); return; }
    // A print we lost track of is never started again by itself.
    for (const j of Object.values(this.state.jobs)) if (j.phase === 'printing') j.phase = 'failed';
    Object.assign(this.state, { hold: null, active: null, cycledFor: null, occupiedAt: null, alert: '', tries: 0 });
    this.save(); this.say('resumed', {});
  }
  setPlates(n) { if (!Number.isInteger(n) || n < 0 || n > 10) throw new Error('plates must be 0 to 10'); this.state.plates = n; this.save(); }

  // One pass. The timer calls this every two minutes; everything it needs to remember is on disk.
  async tick() {
    this.raised = []; this.lit = undefined;
    if (this.ha) await this.commands();
    let status = null;
    if (this.cfg.printer.host) {
      try { status = await this.printer.status(); this.state.trays = status.trays; } catch (e) { this.say('printer_unreachable', { error: e.message }); }
    }
    let plate = null;
    try {
      if (this.state.active) await this.follow(status);
      await this.intake();
      if (!this.state.active) plate = await this.next(status);
    } catch (e) {
      this.alert('Ariadne ran into a fault and could not finish its last pass.'); throw e;
    } finally {
      this.settle(); await this.tell(status); this.save();
      if (this.ha) await this.publish(status, plate);
    }
    return { status, plate, state: this.state, messages: this.messages };
  }

  // Keeps the two pages in the print folder up to date. The status is written when something changed, and once an hour to show it is alive.
  async tell(status) {
    const s = this.state, p = s.page;
    try {
      const guide = readFileSync(GUIDE);
      if (p.guide !== sha256(guide)) { await this.store.page('AGENTS.md', guide); p.guide = sha256(guide); }
      const text = statusText({ mode: this.cfg.mode, state: s, trays: s.trays, status, missing: this.missing });
      if (p.status === sha256(text) && this.now() - p.at < 3600000) return;
      const at = new Date(this.now()).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
      await this.store.page('STATUS.txt', Buffer.from(`Ariadne status, written ${at}. More than two hours old means Ariadne is not running.\n\n${text}`));
      Object.assign(p, { status: sha256(text), at: this.now() });
    } catch (e) { this.say('status_page_failed', { error: e.message }); }
  }

  async commands() {
    try {
      const c = await this.ha.takeCommands();
      if (c.plates !== undefined && /^\d+(\.0)?$/.test(c.plates)) this.setPlates(Math.min(10, Number(c.plates)));
      if (c.plate_cleared !== undefined) this.cleared();
      if (c.resume !== undefined) this.resume();
    } catch (e) { this.say('home_assistant_unreachable', { error: e.message }); }
  }

  cleared() {
    if (this.state.active?.type === 'print' && !this.state.hold) return; // pressed while a print runs, so it says nothing about the plate after it
    this.plate.forgetLastPrint(); this.state.needPicture = false;
  }
  // The empty-plate pictures were taken with the printer's light on, so a picture without it proves nothing. Asked once a pass.
  async light() {
    if (this.lit === undefined) {
      try { if (await this.printer.light()) await new Promise((r) => setTimeout(r, this.cfg.camera.lightMs)); this.lit = true; } catch (e) { this.lit = false; this.say('light_not_on', { error: e.message }); }
    }
    return this.lit;
  }
  // The plate as the last print left it, finished or not. Nothing prints until there is one, or someone says the plate is clear.
  async picture() { if (this.state.needPicture && await this.light() && await this.plate.rememberLastPrint()) this.state.needPicture = false; return !this.state.needPicture; }

  // Keep track of whatever we last sent to the printer.
  async follow(status) {
    const a = this.state.active;
    if (!status) { this.alert('The printer cannot be reached while a job should be running.'); return; }
    if (status.job !== a.title) {
      if (this.now() - a.at > 3 * 60000) this.hold(`the printer is not running the ${a.type === 'cycle' ? 'plate swap' : 'print'} it was sent`);
      return;
    }
    if (RUNNING.includes(status.state)) {
      const seen = a.type === 'print' && this.state.watch.title === a.title && this.state.watch.paused;
      if (status.state === 'PAUSE') this.alert(seen ? PAUSED : 'The printer is paused.');
      else if (a.type === 'print' && status.state === 'RUNNING') await this.watch(a);
      else if (a.type === 'cycle' && this.now() - a.at > this.cfg.cycler.timeoutMin * 60000) this.hold('the plate swap is taking too long');
      return;
    }
    if (status.state !== 'FINISH') {
      // IDLE can appear for a moment before a new job starts.
      if (status.state === 'IDLE' && this.now() - a.at < 3 * 60000) return;
      const j = a.type === 'print' && this.state.jobs[a.jobId];
      if (j && j.phase !== 'failed') { j.phase = 'failed'; this.state.needPicture = true; if (this.state.watch.title === a.title) forget(this.state.watch); }
      if (j) await this.picture();
      this.hold(a.type === 'cycle' ? 'the plate swap did not finish' : `print ${a.jobId} did not finish`);
      return;
    }
    if (a.type === 'cycle') { this.state.cycledFor = a.jobId; this.state.active = null; this.cleared(); this.say('plate_swapped', { plates: this.state.plates }); return; }
    const job = this.state.jobs[a.jobId], end = await this.ended(a);
    // Neither printed nor failed until the camera has looked. Meanwhile no swap and no other job.
    if (end.wait) { this.alert(`Print ${a.jobId} has ended, but the camera cannot check how it came out: ${end.wait}. Nothing else starts until it can.`); return; }
    job.phase = end.bad ? 'failed' : 'done'; job.finishedAt = new Date(this.now()).toISOString();
    if (end.bad && this.state.watch.title === a.title) forget(this.state.watch);
    Object.assign(this.state, { active: null, cycledFor: null, occupiedAt: null, needPicture: true });
    this.save();
    await this.picture();
    await this.archive(a.jobId);
    this.say(end.bad ? 'print_failed' : 'print_done', { job: a.jobId });
    if (end.bad) this.hold(`print ${a.jobId} failed, although the printer says it finished: ${end.bad}`);
  }

  async see() { return this.detector.score(await this.frame(this.cfg.camera.url, { box: watchBox(this.plate.setup?.views.plate?.box), size: [SIZE, SIZE] })); }
  // Loose strands on the plate while nothing moves. Throws when it cannot look.
  async messy() {
    if (!this.detector) throw new Error('nothing watches for loose strands');
    const scores = [];
    for (let i = 0; i < 3; i++) { if (i) await new Promise((r) => setTimeout(r, this.cfg.watch.gapMs)); scores.push(await this.see()); }
    this.say('strands', { scores: scores.map((v) => +v.toFixed(2)) });
    return strands(this.state.watch, scores);
  }
  // The printer says "finished" as well when the part came loose halfway and the rest was drawn in the air. So the camera has the last word.
  async ended(a) {
    const w = this.state.watch;
    if (!(await this.light())) return { wait: 'the printer light could not be confirmed on' };
    try { if (await this.messy()) return { bad: 'loose strands are on the plate' }; } catch (e) { return { wait: e.message }; }
    if (w.title === a.title && w.last === 'pause' && !w.paused) return { bad: 'the camera saw loose strands while it printed' };
    const plate = await this.plate.check({ useLastPrint: false });
    this.say('end_check', { job: a.jobId, verdict: plate.verdict, why: plate.why });
    return plate.verdict === 'clear' ? { bad: 'the plate looks empty, so the part is not where it was printed' } : {};
  }

  // Looks at a running print for about a minute and a half, once a pass. A fault here never stops a print; it is only said out loud.
  async watch(a) {
    const c = this.cfg.watch, m = this.state.watch;
    if (!this.detector) return;
    let said = 'fine', got = 0, fault;
    for (let i = 0; i < c.looks; i++) {
      const next = Date.now() + c.gapMs;
      try {
        const p = await this.see();
        said = look(m, a.title, p); got++;
      } catch (e) { fault = e.message; if (!this.detector.session) break; }
      if (said === 'pause') break;
      if (i < c.looks - 1) await new Promise((r) => setTimeout(r, Math.max(0, next - Date.now())));
    }
    if (!got) { this.alert(`This print is not being watched: ${fault}.`); return; }
    m.last = said;
    this.say('watched', { job: a.jobId, level: +m.level.toFixed(2), usual: +m.usual.toFixed(2), said });
    if (said === 'fine') return;
    // Paused once at most. When someone carries on with the print, they have looked at it.
    if (said === 'pause' && !m.paused) {
      try { m.paused = await this.printer.pause(a.title); } catch (e) { this.say('pause_failed', { error: e.message }); }
      if (m.paused) { this.alert(PAUSED); return; }
    }
    this.alert('This print may be failing: the camera sees what looks like loose strands. Please look at it.');
  }

  async archive(id) {
    const job = this.state.jobs[id];
    // A design that another job still needs stays where it is.
    const needed = new Set(Object.entries(this.state.jobs).filter(([k, j]) => k !== id && ['ready', 'dry_run_ok', 'rejected', 'printing'].includes(j.phase)).flatMap(([, j]) => (j.files || []).map((f) => f.path)));
    for (const f of (job.files || []).filter((x) => !needed.has(x.path))) {
      try { await this.store.archive(f, id); job.files = job.files.filter((x) => x !== f); this.save(); } catch (e) { this.say('archive_failed', { job: id, error: e.message }); }
    }
  }

  // Read new jobs, check them, slice them, and put the result in Sliced.
  async intake() {
    let files;
    try { files = await this.store.list('Inbox'); } catch (e) { this.alert('The print inbox cannot be read.'); this.say('inbox_unreadable', { error: e.message }); return; }
    // Taking a job's file out of Inbox before it prints takes the job back.
    for (const j of Object.values(this.state.jobs)) if (['ready', 'dry_run_ok', 'rejected'].includes(j.phase) && j.files?.length && !files.some((x) => x.path === j.files[0].path)) j.phase = 'withdrawn';
    for (const f of files.filter((x) => /\.json$/i.test(x.name))) {
      try { await this.take(f, files); } catch (e) { this.say('job_error', { file: f.name, error: e.message }); }
    }
  }

  async take(f, files) {
    const raw = await this.store.read('Inbox', f), parsed = parseJob(raw.toString('utf8'));
    if (!parsed.ok) {
      const key = parsed.id && /^[\w-]{1,64}$/.test(parsed.id) ? parsed.id : `bad-${sha256(raw).slice(0, 8)}`;
      // A bad file never replaces what is known about a good job of the same number.
      const old = this.state.jobs[key];
      if (old?.phase === 'replaced' && old.hash === sha256(raw)) { await this.archive(key); return; }
      if (old && !['rejected', 'withdrawn', 'replaced'].includes(old.phase)) { this.alert(`A job file for ${key} was rejected: ${parsed.errors[0]}.`); return; }
      const bad = this.state.jobs[key] = { hash: sha256(raw), phase: 'rejected', errors: parsed.errors, files: [f], since: old?.phase === 'rejected' && old.since || this.now() };
      this.late(bad, `Job ${key} was rejected: ${parsed.errors[0]}.`);
      return;
    }
    const job = parsed.job, src = files.find((x) => x.name === job.source_file), id = job.job_id, known = this.state.jobs[id];
    if (!src) { if (!known) { this.missing[id] = job.source_file; this.say('waiting_for_file', { job: id }); } return; }
    const source = await this.store.read('Inbox', src), hash = sha256(Buffer.concat([raw, source]));
    if (known?.phase === 'printing' || this.state.active?.jobId === id) return;
    if (known && known.hash === hash && known.phase !== 'withdrawn') {
      if (known.phase === 'rejected') this.late(known, `Job ${id} was rejected: ${known.errors[0]}.`);
      if (known.phase === 'replaced') await this.archive(id); // it could not be moved out of Inbox before
      return;
    }
    if (known?.phase === 'done') { this.alert(`Job ${id} was already printed. Give a new job its own number.`); return; }
    const work = join(this.cfg.stateDir, 'jobs', id);
    mkdirSync(work, { recursive: true });
    const local = join(work, `source${/\.scad$/i.test(job.source_file) ? '.scad' : '.stl'}`);
    writeFileSync(local, source);
    this.say('slicing', { job: id });
    let r;
    try { r = await this.prepareJob(job, local, work, this.cfg); } catch (e) {
      // A missing slicer or profile is a setup fault, not the job's. Leave the job alone and try again next time.
      if (/could not start|ENOENT|profile not found/.test(e.message)) { this.alert('The slicer is not set up on this machine, so jobs cannot be prepared.'); this.say('setup_error', { error: e.message }); return; }
      r = { ok: false, stage: 'prepare', errors: [e.message] };
    }
    const report = { job_id: id, part_name: job.part_name, ok: r.ok, stage: r.stage, errors: r.errors, mesh: r.mesh, sliced: r.sliced && { minutes: r.sliced.minutes, layers: r.sliced.layers, grams: r.sliced.grams }, source_sha256: sha256(source), at: new Date(this.now()).toISOString() };
    if (r.file && r.ok) await this.store.put('Sliced', `${id}.gcode.3mf`, readFileSync(r.file));
    await this.store.put('Sliced', `${id}.slice_report.json`, Buffer.from(JSON.stringify(report, null, 2)));
    const files2 = [f, src], name = String(job.part_name || '').replace(/\s+/g, ' ').slice(0, 60), since = this.now(), old = job.replaces !== id && this.state.jobs[job.replaces];
    if (old && ['ready', 'dry_run_ok', 'rejected'].includes(old.phase)) old.phase = 'replaced';
    this.state.jobs[id] = !r.ok ? { hash, name, phase: 'rejected', errors: r.errors, files: files2, since } : { hash, name, phase: job.mode === 'dry_run_fallback' || this.cfg.mode !== 'live' ? 'dry_run_ok' : 'ready', live: this.cfg.mode === 'live', job, file: r.file, fileSha: sha256(readFileSync(r.file)), files: files2, minutes: r.sliced?.minutes, since };
    this.save();
    if (old?.phase === 'replaced') await this.archive(job.replaces);
    if (r.ok) this.say('sliced', { job: id, minutes: r.sliced?.minutes, mode: job.mode });
  }

  // Decide the next move for the oldest ready job: print, swap the plate, wait, or stop.
  async next(status) {
    const s = this.state;
    const line = Object.entries(s.jobs).filter(([, j]) => j.phase === 'ready' || (this.cfg.mode !== 'live' && j.phase === 'dry_run_ok')).sort((a, b) => a[1].since - b[1].since);
    for (const [, j] of line) delete j.why;
    if (s.hold || !line.length) return null;
    if (!status) { this.alert(`Job ${line[0][0]} is ready, but the printer cannot be reached.`); return null; }
    // A job whose filament is not loaded lets the others go first.
    const fits = ([id, j]) => {
      j.why = printerReady(status, j.job, this.cfg.limits).filament || undefined;
      if (j.why) this.late(j, `Job ${id} is waiting: ${j.why}.`);
      return !j.why;
    };
    const [id, j] = line.filter(fits)[0] || [];
    if (!id) return null;
    const ready = printerReady(status, j.job, this.cfg.limits);
    j.why = ready.block[0] || ready.wait[0];
    if (ready.block.length) { this.alert(`Job ${id} is waiting: ${ready.block[0]}.`); return null; }
    if (ready.wait.length) { this.say('waiting', { job: id, why: ready.wait[0] }); return null; }
    if (!(await this.light())) { j.why = 'the printer light could not be confirmed on, so the camera cannot check the plate'; this.alert(`Job ${id} is waiting: ${j.why}.`); return { verdict: 'unknown', why: j.why }; }
    if (!(await this.picture())) { this.alert(`Job ${id} is waiting: the camera could not take its picture of the last print.`); return null; }

    const plate = await this.plate.check({ useLastPrint: s.cycledFor !== id });
    this.say('plate_check', { job: id, verdict: plate.verdict, why: plate.why });
    j.why = { clear: undefined, occupied: 'the plate is not clear, a swap comes first', unknown: 'the camera cannot tell whether the plate is clear' }[plate.verdict];
    if (this.cfg.mode !== 'live') {
      this.say('would', { job: id, action: { clear: 'print', occupied: 'swap the plate, then check again', unknown: 'wait and alert' }[plate.verdict] });
      return plate;
    }
    const problems = liveProblems(this.cfg, { visionReady: this.plate.ready });
    if (problems.length) { this.alert(`Not printing yet: ${problems[0]}.`); return plate; }
    try { await this.detector.open(); } catch (e) { this.alert(`Not printing yet: ${e.message}.`); return plate; }
    if (plate.verdict === 'clear') { s.occupiedAt = null; await this.print(id, j); return plate; }
    if (s.cycledFor === id) { this.hold(`the new plate did not pass the check (${plate.why})`); return plate; }
    if (plate.verdict !== 'occupied') { s.occupiedAt = null; this.alert(`Job ${id} is waiting: ${plate.why}.`); return plate; }
    // Seen twice, at least a minute apart and not long ago, so a hand or a shadow never dumps a plate.
    const ago = this.now() - s.occupiedAt;
    if (!s.occupiedAt || ago < 0 || ago > LOOKS[1]) { s.occupiedAt = this.now(); return plate; }
    if (ago >= LOOKS[0]) await this.cycle(id, status);
    return plate;
  }

  title(id) { return `ariadne-${id}-${this.now().toString(36)}`; }

  // Asked once more right before the start command: slicing and sending the file can take minutes.
  notReady(status, job, swap) {
    const r = printerReady(status, job, this.cfg.limits);
    return r.block[0] || r.wait[0] || (swap && !status.homed ? 'the printer has lost its position' : null);
  }

  async send(active, name, data, extra) {
    const s = this.state, job = s.jobs[active.jobId];
    let sent = false;
    try {
      const r = await this.printer.startJob({ name, data, title: active.title, ...extra, guard: (now) => this.notReady(now, job.job, active.type === 'cycle'), onSent: () => {
        sent = true; Object.assign(s, { active, tries: 0 });
        if (active.type === 'cycle') s.plates -= 1; else { job.phase = 'printing'; job.startedAt = active.at; delete job.why; s.needPicture = true; }
        this.save();
      } });
      if (r.refused) { this.alert(`Job ${active.jobId} is waiting: ${r.refused}.`); return false; }
      if (!r.confirmed) this.say('not_confirmed_yet', { job: active.jobId, type: active.type });
      return true;
    } catch (e) {
      this.say('send_failed', { job: active.jobId, type: active.type, sent, error: e.message });
      // Once the start command is out, never send again: follow() finds out what the printer did.
      if (!sent && ++s.tries >= 3) this.hold('the printer would not take the job three times');
      return sent;
    }
  }

  async print(id, j) {
    const data = existsSync(j.file) ? readFileSync(j.file) : Buffer.alloc(0);
    if (sha256(data) !== j.fileSha) { this.hold(`the sliced file for ${id} changed`); return; }
    if (await this.send({ type: 'print', jobId: id, title: this.title(id), at: this.now() }, `${id}.gcode.3mf`, data, { slot: j.job.ams_lite.target_slot })) {
      this.say('print_started', { job: id });
    }
  }

  swapFile() {
    const c = this.cfg.cycler;
    if (!c.enabled) return { why: 'the plate changer is not switched on' };
    if (!c.gcodeFile || !existsSync(c.gcodeFile)) return { why: 'the plate changer file is missing' };
    const text = readFileSync(c.gcodeFile, 'utf8');
    if (sha256(text) !== c.gcodeSha256) return { why: 'the plate changer file is not the approved one' };
    const v = checkSwapGcode(text);
    return v.ok ? { text } : { why: `the plate changer file is not safe: ${v.errors[0]}` };
  }

  async cycle(id, status) {
    const swap = this.swapFile();
    if (swap.why) return this.alert(`Job ${id} is waiting: the plate is not clear and ${swap.why}.`);
    if (this.state.plates < 1) return this.alert(`Job ${id} is waiting: the plate is not clear and there are no spare plates left.`);
    if (!status.homed) return this.alert(`Job ${id} is waiting: the plate is not clear and the printer has lost its position, so a swap is not safe.`);
    // A swap moves the bed fast. It would drag loose strands into the printer.
    try { if (await this.messy()) return this.hold('loose strands are on the plate, so a swap could pull them into the printer'); } catch (e) { return this.alert(`Job ${id} is waiting: the plate is not clear and the camera cannot check it for loose strands (${e.message}), so a swap is not safe.`); }
    this.state.occupiedAt = null;
    if (await this.send({ type: 'cycle', jobId: id, title: this.title('swap'), at: this.now() }, 'ariadne-swap.gcode.3mf', packGcode(swap.text), { tray: false })) this.say('swap_started', { plates: this.state.plates });
  }

  async publish(status, plate) {
    const s = this.state, slot = (n) => { const t = status?.trays.find((x) => x.slot === n); return t ? (t.type || 'Empty') : 'Unknown'; };
    const ready = Object.values(s.jobs).filter((j) => j.phase === 'ready' || (this.cfg.mode !== 'live' && j.phase === 'dry_run_ok')).length;
    const view = {
      print_status: status ? BOARD_STATUS[status.state] || status.state.toLowerCase() : 'offline', progress: status?.progress ?? 0, job: status?.job || 'None', remaining: status?.remainingMin ?? 0,
      bed: status?.bedC ?? null, nozzle: status?.nozzleC ?? null, nozzle_mm: status?.nozzleMm ?? null,
      slot_1: slot(1), slot_2: slot(2), slot_3: slot(3), slot_4: slot(4), plates: s.plates,
      ariadne: s.hold ? 'stopped' : s.active ? (s.active.type === 'cycle' ? 'swapping plate' : 'printing') : ready ? 'waiting' : 'idle',
      alert: (s.alert || 'None').slice(0, 250), plate: plate?.verdict || 'not checked',
    };
    try { await this.ha.publish(view, await this.plate.jpeg?.()); } catch (e) { this.say('home_assistant_unreachable', { error: e.message }); }
  }
}
