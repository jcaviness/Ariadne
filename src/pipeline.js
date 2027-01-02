import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { log, readJson, writeJsonAtomic } from './util.js';
import { parseJob } from './job.js';
import { prepare } from './slicer.js';
import { printerReady } from './gate.js';
import { addSwap, checkSwapGcode, sha256, boundsFrom3mf } from './gcode3mf.js';
import { liveProblems } from './config.js';
import { decode } from './vision.js';
import { watchProven } from './seen.js';
import { Detector, VIEW, look, strands, forget, watchBox } from './watch.js';
import { statusText } from './status.js';
import { approvalValid, effectiveMaxMinutes, writePendingFile } from './approval.js';
import { pickSlot, spool, colorName } from './filament.js';
import { plates, setIds, setView, clash, queue } from './sets.js';
import { FIND, FIND_POINT, FIND_MARGIN, cornerClear, swapSteps, pushSteps } from './moves.js';
import { pauseText } from './printer.js';

const GUIDE = new URL('../PRINTING.md', import.meta.url);
// A job that is refused, or asks for filament that is not there, is for its sender to put right. The phone hears of it only after this long.
const SENDER = 20 * 60000;

const EMPTY = { jobs: {}, active: null, hold: null, plates: 0, fresh: false, failures: 0, occupiedAt: null, alert: '', tries: 0, needPicture: false, pressed: {}, watch: {}, trays: null, page: {}, bad: {}, used: {}, sets: {}, plateBounds: null };
const LOOK_TRIES = 3;
// Two looks at a plate that is not clear only count together when they are this close.
const LOOKS = [60000, 10 * 60000];
// Long enough for the moves of a swap that was sent by itself. The printer says nothing about them.
const SWAP_MS = 4 * 60000;
// What a print is taken to use when its file does not say, so that its slot still counts as used.
const SOME_G = 10;
// This many failed prints in a row point at the printer or the filament, not at the part.
const FAILS = 2;
// The printer waits this long for someone to put its filament right before the print moves to another slot.
const FEED_MS = 5 * 60000;
// The words the Family Board card already understands.
const BOARD_STATUS = { PREPARE: 'preparing', SLICING: 'preparing', PAUSE: 'paused' };
const PAUSED = 'Ariadne paused this print because the camera sees what looks like loose strands. Look at it, then resume or stop it on the printer.';
// The printer has taken a file and then never run it, and it stayed deaf to new ones until it was switched off and on.
const NEVER = 'the printer took the print but was never seen running it. Switching the printer off and on has cleared this before';
// A print's own plate swap takes about two minutes.
const SWAP_LATE = 10 * 60000;
// Wait up to this long (rechecking every watcher pass) when a post-swap check is occluded by a person, hand, or motion.
const SWAP_WAIT_MS = 30 * 60000;
const OCCLUDED_RE = /camera or bed is not where it was|something is in view near the plate|pictures did not agree|too dark or too bright|light changed too much|no picture from the camera/i;
const isOccluded = (r) => r?.verdict === 'unknown' && (!!r.away || OCCLUDED_RE.test(r.why || ''));
const unseen = (a) => `the plate of ${a.jobId} was dumped before the camera could look at it. See in the basket how it came out`;
const RUNNING = ['PREPARE', 'SLICING', 'RUNNING', 'PAUSE'];

export class Pipeline {
  constructor(cfg, { store, printer, plate, ha = null, prepareJob = prepare, now = Date.now, detector = cfg.watch.dir ? new Detector(cfg.watch.dir) : null, frame = decode, watchReady = () => watchProven(cfg, plate.setup?.views.plate?.box) }) {
    Object.assign(this, { cfg, store, printer, plate, ha, prepareJob, now, detector, frame, watchReady });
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
  // Ends a stop, and lets slots that were in trouble be used again. It never drops a print that is running.
  resume() {
    if (!this.state.hold) {
      this.say(Object.keys(this.state.bad).length ? 'slots_cleared' : 'nothing_to_resume', {});
      this.state.bad = {}; this.save(); return;
    }
    // A print we lost track of is never started again by itself.
    for (const j of Object.values(this.state.jobs)) if (j.phase === 'printing') Object.assign(j, { phase: 'failed', tell: true });
    Object.assign(this.state, { hold: null, active: null, fresh: false, failures: 0, occupiedAt: null, alert: '', tries: 0, bad: {} });
    this.save(); this.say('resumed', {});
  }
  setPlates(n) { if (!Number.isInteger(n) || n < 0 || n > 10) throw new Error('plates must be 0 to 10'); this.state.plates = n; this.save(); }

  // While a print runs, passes follow each other closely, so the watch has no gap and the last look comes before the plate is swapped.
  // Not while it is paused: then someone gets a moment to look.
  more(status) {
    const a = this.state.active;
    if (a?.type !== 'print' || this.state.hold || !status || status.state === 'PAUSE') return false;
    return !!a.stopping || this.now() - a.at < 3 * 60000 || (status.job === a.title && RUNNING.includes(status.state));
  }

  // A slot in trouble counts again once its spool was taken out or changed, and so does what was printed from it.
  spools(trays) {
    const s = this.state; s.trays = trays;
    for (const t of trays) for (const kept of [s.bad, s.used]) if (kept[t.slot] && kept[t.slot].spool !== spool(t)) delete kept[t.slot];
  }

  // The slot this job prints from: { slot, why }, or { none: why it has to wait }.
  pick(j, trays, skip = {}) {
    const s = this.state, of = (kept, key) => Object.fromEntries(Object.entries(kept).map(([n, v]) => [n, v[key]]));
    const mates = j.set ? Object.values(plates(s.jobs, j.set.id)).map(([, m]) => m).filter((m) => m !== j) : [];
    const want = j.job.filament, same = (m) => m.job?.filament.type === want.type && (!want.color || m.job.filament.color === want.color);
    const begun = mates.filter((m) => m.tray && same(m)).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    const rest = [j, ...mates.filter((m) => m.phase === 'ready' && same(m))].reduce((g, m) => g + (m.grams || 0), 0);
    return pickSlot(j.job, trays, { grams: j.grams, rest, skip: { ...of(s.bad, 'why'), ...skip }, used: of(s.used, 'g'), lock: begun[0]?.tray.color, prefer: begun.at(-1)?.tray.slot });
  }

  // Says once how a set came out, and reminds of missing plates for a while.
  sets() {
    const s = this.state;
    for (const id of setIds(s.jobs)) {
      const v = setView(s.jobs, id);
      if (!v.over) { delete s.sets[id]; continue; }
      if (!s.sets[id]) { s.sets[id] = this.now(); this.say('set_done', { set: id, printed: v.printed, of: v.of, missing: v.bad }); }
      if (v.bad.length && this.now() - s.sets[id] < SENDER) this.alert(`Set ${id} is finished, but ${v.printed} of ${v.of} plates came out. Look at plate ${v.bad.join(' and ')}.`);
    }
  }

  // What happened to a job, next to its files in Done, for whoever sent it.
  async report() {
    for (const [id, j] of Object.entries(this.state.jobs).filter(([, x]) => x.tell)) {
      const r = { job_id: id, part_name: j.name || undefined, set: j.set, result: j.phase === 'ready' ? 'will be printed again' : { done: 'printed', failed: 'failed', unseen: 'not seen by the camera' }[j.phase] || j.phase, why: j.phase === 'ready' ? j.again?.why : j.why, minutes: j.minutes, grams: j.grams, prints: j.runs };
      try { await this.store.put('Done', `${id}.result.json`, Buffer.from(JSON.stringify(r, null, 2))); delete j.tell; } catch (e) { this.say('report_failed', { job: id, error: e.message }); }
    }
  }

  // One pass. The timer starts one every two minutes; everything it needs to remember is on disk.
  async tick() {
    this.raised = []; this.lit = undefined;
    if (this.ha) await this.commands();
    let status = null;
    if (this.cfg.printer.host) {
      try { status = await this.printer.status(); this.spools(status.trays); } catch (e) { this.say('printer_unreachable', { error: e.message }); }
    }
    let plate = null;
    try {
      if (this.state.active) await this.follow(status);
      // Slicing can take minutes, and the last look at a print has to happen before its plate is swapped.
      if (!(this.state.active?.swap && !(status?.remainingMin >= 12))) await this.intake();
      if (!this.state.active) plate = await this.next(status);
    } catch (e) {
      this.alert('Ariadne ran into a fault and could not finish its last pass.'); throw e;
    } finally {
      this.sets(); this.settle(); await this.report(); await this.tell(status); this.save();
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
      const text = statusText({ mode: this.cfg.mode, state: s, trays: s.trays, status, missing: this.missing, maxJobMinutes: this.cfg.limits?.maxJobMinutes || 0, requireApproval: !!this.cfg.approval?.required });
      if (p.status === sha256(text) && this.now() - p.at < 3600000) return;
      const at = new Date(this.now()).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
      await this.store.page('STATUS.txt', Buffer.from(`Ariadne status, written ${at}. More than two hours old means Ariadne is not running.\n\n${text}`));
      Object.assign(p, { status: sha256(text), at: this.now() });
      writePendingFile(this.cfg.stateDir, s);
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
    this.plate.forgetLastPrint(); this.state.needPicture = false; this.state.plateBounds = null;
  }
  async pause(ms) { if (ms > 0) await new Promise((r) => setTimeout(r, ms)); }
  retryMs() { return Math.min(this.cfg.watch?.gapMs ?? 0, 2000); }
  lastBounds(id = null) {
    if (this.state.plateBounds) return this.state.plateBounds;
    const job = id ? this.state.jobs[id] : Object.values(this.state.jobs).filter((j) => j.startedAt).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0];
    if (!job) return null;
    if (job.bounds) return job.bounds;
    if (job.file && existsSync(job.file)) {
      const b = boundsFrom3mf(readFileSync(job.file));
      if (b) { job.bounds = b; return b; }
    }
    return null;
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
    if (a.type === 'cycle') {
      if (this.state.hold) return;
      if (!status.idle) this.alert('The printer is busy, although only a plate swap was sent to it.');
      else if (a.ran || this.now() - a.at >= SWAP_MS) await this.arrived(a, status);
      return;
    }
    if (status.job !== a.title) {
      if (this.now() - a.at > 3 * 60000) this.hold(a.seen ? 'the printer is not running the print it was sent' : NEVER);
      return;
    }
    if (RUNNING.includes(status.state)) {
      a.seen = true; a.layer = Math.max(a.layer || 0, status.layer || 0);
      if (status.state !== 'PAUSE') delete a.feed;
      if (status.progress >= 100) { a.over ||= this.now(); if (a.swap && this.now() - a.over > SWAP_LATE) this.alert(`Print ${a.jobId} has ended, but its plate swap has not. Nothing else starts until the printer says it is done.`); }
      const seen = this.state.watch.title === a.title && this.state.watch.paused;
      if (status.state === 'PAUSE') { if (!(seen ? await this.giveUp(a) : await this.refeed(a, status))) this.alert(seen ? PAUSED : a.feed?.text || pauseText(status.error)); }
      else if (status.state === 'RUNNING' && a.swap && status.progress >= 100) await this.rest(a, status);
      else if (status.state === 'RUNNING') { if (seen) { a.kept = true; delete a.stopping; } await this.watch(a, status); }
      return;
    }
    if (!a.seen && status.state !== 'FAILED') {
      if (this.now() - a.at > 3 * 60000) this.hold(NEVER);
      return;
    }
    if (status.state !== 'FINISH') {
      // IDLE can appear for a moment before a new job starts.
      if (status.state === 'IDLE' && this.now() - a.at < 3 * 60000) return;
      const why = a.stopping || 'print did not finish';
      if (this.state.jobs[a.jobId].phase === 'printing') this.close(a, { bad: why });
      if (a.moved && !a.layer && await this.untouched()) return;
      if (!a.end?.empty && (a.stopping || (this.cfg.cycler.enabled && this.state.plates > 0))) {
        await this.dump(a.jobId, status, why);
        return;
      }
      // Spare count says 0 while the cycler is on: alert and keep checking instead of stranding the failed plate behind a hold (#45).
      if (!a.end?.empty && this.cfg.cycler.enabled && this.state.plates === 0) {
        this.say('auto_recovery_waiting', { job: a.jobId, why: 'spare count says 0' });
        this.alert(`Print ${a.jobId} failed (${why}), and the spare plate count says 0. Load spare plates or update the count so Ariadne can swap it out.`);
        return;
      }
      await this.picture();
      this.hold(a.stopping ? `print ${a.jobId} failed: ${a.stopping}` : `print ${a.jobId} did not finish`);
      return;
    }
    if (a.swap) {
      this.close(a, a.end || (a.stopping && { bad: a.stopping }));
      // The file ran to its last line, so a plate was used, whatever the camera says about the new one.
      this.state.plates = Math.max(0, this.state.plates - 1);
      const swap = this.state.active = { type: 'cycle', jobId: a.jobId, at: this.now(), ran: true, unseen: this.state.jobs[a.jobId].phase === 'unseen' }; this.cleared(); this.save();
      await this.archive(a.jobId);
      await this.arrived(swap, status);
      return;
    }
    const end = await this.ended(a);
    // Neither printed nor failed until the camera has looked. Meanwhile no swap and no other job.
    if (end.wait) { this.alert(`Print ${a.jobId} has ended, but the camera cannot check how it came out: ${end.wait}. Nothing else starts until it can.`); return; }
    // Transient/occluded unknown on the end check: wait and recheck for up to 30 min before holding (#45).
    if (end.unsure && OCCLUDED_RE.test(end.unsure)) {
      a.endWaitAt ||= this.now();
      const elapsed = this.now() - a.endWaitAt;
      if (elapsed < SWAP_WAIT_MS) {
        this.say('end_check_waiting', { job: a.jobId, why: end.unsure, waited_s: Math.round(elapsed / 1000) });
        this.alert(`Print ${a.jobId} has ended; waiting for a clear camera view (${end.unsure}). Rechecking automatically.`);
        return;
      }
    }
    delete a.endWaitAt;
    this.close(a, end.unsure ? null : end);
    Object.assign(this.state, { active: null, occupiedAt: null });
    this.save();
    await this.picture();
    await this.archive(a.jobId);
    if (end.unsure) this.hold(`print ${a.jobId} has ended, but the camera cannot tell how it came out: ${end.unsure}`);
    if (end.bad) this.hold(`print ${a.jobId} failed, although the printer says it finished: ${end.bad}`);
  }

  // How a print came out: { bad: why } failed, {} printed, nothing at all when the camera did not get to see it or could not tell.
  close(a, end) {
    const s = this.state, job = s.jobs[a.jobId], phase = !end ? 'unseen' : 'bad' in end ? 'failed' : 'done';
    Object.assign(job, { phase, why: end?.bad, finishedAt: new Date(this.now()).toISOString() }); s.needPicture = true;
    if (phase !== 'done' && s.watch.title === a.title) forget(s.watch);
    const run = job.runs?.at(-1);
    if (run) Object.assign(run, { ended: job.finishedAt, result: { done: 'printed', failed: 'failed', unseen: 'not seen by the camera' }[phase], why: end?.bad });
    job.tell = true; this.again(a, job, phase, end?.bad);
    s.failures = phase === 'done' ? 0 : phase === 'failed' ? (s.failures || 0) + 1 : s.failures;
    this.say({ done: 'print_done', failed: 'print_failed', unseen: 'print_not_seen' }[phase], { job: a.jobId, why: end?.bad });
  }

  // Does this print get another try? From another slot when only the filament was in the way. A plate of a set gets one more after the
  // others, with a brim to hold it. A single print that failed is for its sender to change.
  again(a, job, phase, why) {
    if (phase !== 'failed' || !why) return;
    if (a.moved && (job.again?.moves || 0) < 3) job.again = { ...job.again, why, moves: (job.again?.moves || 0) + 1 };
    else if (!a.moved && job.set && !job.again?.last) job.again = { ...job.again, why, last: true, slice: job.job.brim !== 'none' && job.job.brim !== 'outer' };
    else return;
    Object.assign(job, { phase: 'ready', why: undefined });
  }

  // The printer paused by itself because a slot ran out or does not feed. With another slot that will do, the print starts over from there
  // on a new plate. Until then someone can still put it right at the printer.
  async refeed(a, status) {
    const job = this.state.jobs[a.jobId], trouble = status.badSlots?.includes(a.slot) ? status.feed || 'has a filament problem' : status.feed;
    if (!trouble || !a.slot) return false;
    a.feed ||= { at: this.now() };
    const other = a.swap && !job.job.ams_lite?.target_slot ? this.pick(job, status.trays, { [a.slot]: trouble }) : { none: 'nothing else to print from' };
    a.feed.text = `Print ${a.jobId} is paused: slot ${a.slot} ${trouble}.${other.slot ? ` It starts over from slot ${other.slot} in a few minutes.` : ' Put its filament right, then resume on the printer.'}`;
    if (!other.slot || this.now() - a.feed.at < FEED_MS) return false;
    this.state.bad[a.slot] = { why: trouble, spool: spool(status.trays.find((t) => t.slot === a.slot)) };
    a.moved = true;
    return this.stop(a, `slot ${a.slot} ${trouble}`);
  }

  // A print that never laid down a layer leaves the plate as it was. Then no plate has to go.
  async untouched() {
    if (this.state.failures >= FAILS || !(await this.light()) || (await this.plate.check({ useLastPrint: false })).verdict !== 'clear') return false;
    Object.assign(this.state, { active: null, fresh: true, occupiedAt: null }); this.cleared();
    return true;
  }

  // A plate that failed in the middle of a set is sliced again with a brim before its second try. The old file stays when that fails.
  async redo() {
    for (const [id, j] of Object.entries(this.state.jobs).filter(([, x]) => x.phase === 'ready' && x.again?.slice)) {
      const work = join(this.cfg.stateDir, 'jobs', id), local = join(work, `source${/\.scad$/i.test(j.job.source_file) ? '.scad' : '.stl'}`), to = join(work, 'again');
      delete j.again.slice;
      try {
        mkdirSync(to, { recursive: true });
        const r = await this.prepareJob({ ...j.job, brim: 'outer' }, local, to, this.cfg);
        if (r.ok) Object.assign(j, { file: r.file, fileSha: sha256(readFileSync(r.file)), minutes: r.sliced?.minutes, grams: r.sliced?.grams });
        this.say('sliced_again', { job: id, ok: r.ok, errors: r.errors });
      } catch (e) { this.say('sliced_again', { job: id, ok: false, errors: [e.message] }); }
      this.save();
    }
  }

  // The print is over and stands still for a moment before its own file swaps the plate. This is the last look at it.
  async rest(a, status) {
    if (a.end?.empty) { await this.stop(a, a.end.bad); return; } // the first stop did not take
    // "Minutes left" is 2 and then 1 during the rest. It is 0 before it, while the head still moves away, and 0 again during the swap.
    if (a.end || !(status.remainingMin >= 1)) return;
    const end = await this.ended(a);
    // A look that ran into the swap shows moving plates, so it counts only when the printer still rests afterwards.
    if (!(await this.resting(a))) { this.say('look_too_late', { job: a.jobId }); return; }
    // The next pass, seconds from now, looks again for as long as the rest lasts.
    if (end.wait || end.unsure) { this.alert(`Print ${a.jobId} has ended, but the camera cannot check how it came out: ${end.wait || end.unsure}. Its plate is swapped in a moment either way.`); return; }
    a.end = end;
    if (!end.empty) { this.save(); return; }
    // The part may hang on the print head, so nothing may move. Stopping the file stops the swap in it.
    await this.stop(a, end.bad);
  }

  async resting(a) {
    try { const now = await this.printer.status(); return now.job === a.title && now.state === 'RUNNING' && now.remainingMin >= 1; } catch { return false; }
  }

  async stop(a, why) {
    a.stopping = why; this.save();
    let ok = false;
    try { ok = await this.printer.stop(a.title); } catch (e) { this.say('stop_failed', { error: e.message }); }
    this.say('stopped', { job: a.jobId, why, ok });
    if (!ok) this.alert(`Print ${a.jobId} should have been stopped (${why}), but the printer did not confirm it.`);
    return ok;
  }

  // The watch paused this print. Still loose strands with the head out of the way: end it, so that its plate can be dumped. Not when
  // someone looked and carried on before, and not without a plate to go on with.
  async giveUp(a) {
    if (!a.swap || a.kept) return false;
    try { if (!(await this.light()) || !(await this.messy())) return false; } catch { return false; }
    return this.stop(a, 'loose strands instead of a part');
  }

  // Straight after a print was stopped, while the printer still knows its position.
  async dump(id, status, why) {
    this.state.active = null;
    const not = await this.cycle(id, status);
    if (not) this.hold(`print ${id} failed (${why}) and its plate is still on the printer: ${not}`);
  }

  // A swap should have put a new plate on the bed. Only the camera can tell.
  async arrived(a, status = null) {
    const s = this.state;
    if (status && (status.error || status.seriousHms)) {
      this.hold(`the printer reported an error after the plate swap (${status.error ? `code ${status.error}` : 'warning'})`);
      return;
    }
    if (!(await this.light())) { this.alert('The plate was swapped, but the printer light could not be confirmed on, so the camera cannot check the new one.'); if (a.unseen) this.alert(unseen(a)); return; }
    const waitOrHold = (msg, occluded) => {
      if (occluded) {
        a.waitSince ||= this.now();
        if (this.now() - a.waitSince < SWAP_WAIT_MS) {
          this.save();
          this.alert(`Waiting to verify the plate swap (view may be blocked): ${msg}. Will recheck automatically.`);
          return;
        }
      }
      this.hold(msg);
    };
    const front = await this.gone(a);
    if (front) { waitOrHold(`${front.why}. Nothing else starts until it is gone`, front.occluded); return; }
    let plate;
    for (let i = 0; i < LOOK_TRIES; i++) {
      if (i) await this.pause(this.retryMs());
      plate = await this.plate.check({ useLastPrint: false });
      this.say('swap_check', { attempt: i + 1, verdict: plate.verdict, why: plate.why });
      if (plate.verdict === 'clear') break;
    }
    if (plate.verdict !== 'clear') {
      waitOrHold(`${a.ran ? 'the new plate did not pass the check' : 'the plate swap did not run, or the new plate did not pass the check'} (${plate.why}).${plate.verdict === 'occupied' ? ' The old plate may still be on the bed.' : ''} Check the number of spare plates too`, isOccluded(plate));
      return;
    }
    delete a.waitSince;
    // Strictly gated auto-teach: swap completed with no fault, printer reports no error, old plate is gone, new plate arrived clear.
    if (!s.hold && (!status || (status.idle && !status.error && !status.seriousHms)) && this.plate.teachClear) {
      const taught = await this.plate.teachClear();
      if (taught) this.say('plate_taught', { views: taught });
    }
    this.moved(a);
    Object.assign(s, { active: null, fresh: true, occupiedAt: null }); this.cleared();
    this.say('plate_swapped', { plates: s.plates });
    // Nobody saw how the last print came out: keep it marked unseen and alert once, but let the next job run after normal plate checks (#45).
    if (a.unseen) {
      this.say('auto_recovered_unseen', { job: a.jobId });
      this.alert(unseen(a));
    }
    if (s.failures >= FAILS) this.hold(`${s.failures} prints in a row failed, so it is probably the printer or the filament`);
  }

  // A swap sent by itself says nothing back. Its spare plate counts as used once the camera shows that plates have moved.
  moved(a) { if (!a.ran) { a.ran = true; this.state.plates = Math.max(0, this.state.plates - 1); this.save(); } }

  // The old plate has to be off the printer, not left on its front. If it is there, the bed pushes it off, once. Says what is wrong, or nothing.
  async gone(a) {
    const look = async () => { const r = await this.plate.lookAt('front'); this.say('front_check', { verdict: r.verdict, why: r.why }); return r; };
    let seen = await look();
    if (seen.verdict === 'occupied' && !a.pushed && this.cfg.mode === 'live') {
      this.moved(a); a.pushed = true; this.save();
      const swap = this.swapFile();
      let why = swap.why;
      try { if (!why) why = (await this.printer.moves(pushSteps(swap.home), { guard: (now, step) => this.mayMove(now, step) })).refused; } catch (e) { why = e.message; }
      this.say('pushed', { why });
      // Some of the moves may have run, so look again either way.
      seen = await look();
      if (why) return { why: `the old plate was stuck on the front of the printer, and it could not be pushed off: ${why}. ${{ clear: 'The camera now sees the front empty', occupied: 'The plate is still there' }[seen.verdict] || 'The camera cannot tell whether it is still there'}`, occluded: false };
    }
    if (seen.verdict === 'clear') return null;
    return seen.verdict === 'occupied'
      ? { why: `the old plate is stuck on the front of the printer${a.pushed ? ', also after the bed pushed it' : ''}`, occluded: false }
      : { why: `the camera cannot tell whether the old plate is off the printer (${seen.why})`, occluded: isOccluded(seen) };
  }

  // Asked right before every step that moves the printer by itself: why not, or nothing.
  async mayMove(now, step) {
    const ready = this.notReady(now, null);
    if (ready || !step.gcode) return ready;
    if (((now.homed ? 7 : now.known || 0) & (step.needs || 0)) !== (step.needs || 0)) return 'the printer did not find its position';
    if (!step.look) return null;
    let seen = { verdict: 'unknown', why: 'the camera was never shown the empty corner' };
    if (this.plate.corner) {
      for (let i = 0; i < LOOK_TRIES; i++) {
        if (i) await this.pause(this.retryMs());
        seen = await this.light() ? await this.plate.lookAt('corner') : { verdict: 'unknown', why: 'the printer light could not be confirmed on' };
        this.say('corner_check', { attempt: i + 1, verdict: seen.verdict, why: seen.why });
        if (seen.verdict === 'clear') return null;
      }
    }
    if (seen.verdict === 'occupied') return `the camera does not show the corner empty where the nozzle would touch down (${seen.why})`;
    const bounds = this.lastBounds();
    if (cornerClear(bounds)) {
      this.say('corner_clear_by_footprint', { bounds, point: FIND_POINT, margin: FIND_MARGIN, camera: seen.why });
      return null;
    }
    return `the camera does not show the corner empty where the nozzle would touch down (${seen.why}${bounds ? '; print footprint overlaps the corner' : ''})`;
  }

  async see() { return this.detector.score(await this.frame(this.cfg.camera.url, { box: watchBox(this.plate.setup?.views.plate?.box), size: [VIEW, VIEW] })); }
  // Loose strands on the plate while nothing moves. Throws when it cannot look.
  async messy() {
    if (!this.detector) throw new Error('nothing watches for loose strands');
    const scores = [];
    for (let i = 0; i < 3; i++) { if (i) await new Promise((r) => setTimeout(r, Math.min(this.cfg.watch.gapMs, 2000))); scores.push(await this.see()); }
    this.say('strands', { scores: scores.map((v) => +v.toFixed(2)) });
    return strands(this.state.watch, scores);
  }
  // The printer says "finished" as well when the part came loose halfway and the rest was drawn in the air. So the camera has the last word.
  async ended(a) {
    const w = this.state.watch;
    if (!(await this.light())) return { wait: 'the printer light could not be confirmed on' };
    try { if (await this.messy()) return { bad: 'loose strands are on the plate' }; } catch (e) { return { wait: e.message }; }
    if (w.title === a.title && w.last === 'pause' && !w.paused) return { bad: 'the camera saw loose strands while it printed' };
    let plate;
    for (let i = 0; i < LOOK_TRIES; i++) {
      if (i) await this.pause(this.retryMs());
      plate = await this.plate.check({ useLastPrint: false });
      this.say('end_check', { job: a.jobId, attempt: i + 1, verdict: plate.verdict, why: plate.why });
      if (plate.verdict === 'clear' || plate.verdict === 'occupied') break;
    }
    // Not sure is not the same as printed.
    if (plate.verdict !== 'clear' && plate.verdict !== 'occupied') return { unsure: plate.why };
    return plate.verdict === 'clear' ? { bad: 'the plate looks empty, so the part is not where it was printed', empty: true } : {};
  }

  // Looks at a running print for about a minute and a half, once a pass. Only one look near the end, so that the end is not missed.
  // A fault here never stops a print; it is only said out loud.
  async watch(a, status) {
    const c = this.cfg.watch, m = this.state.watch, looks = a.swap && status.remainingMin <= 3 ? 1 : c.looks;
    if (!this.detector) return;
    let said = 'fine', got = 0, fault;
    for (let i = 0; i < looks; i++) {
      const next = Date.now() + c.gapMs;
      try {
        const p = await this.see();
        said = look(m, a.title, p); got++;
      } catch (e) { fault = e.message; if (!this.detector.session) break; }
      if (said === 'pause') break;
      if (i < looks - 1) await new Promise((r) => setTimeout(r, Math.max(0, next - Date.now())));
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
    await this.redo();
    let files;
    try { files = await this.store.list('Inbox'); } catch (e) { this.alert('The print inbox cannot be read.'); this.say('inbox_unreadable', { error: e.message }); return; }
    let pendingFiles = [];
    try { pendingFiles = await this.store.list('Pending'); } catch { pendingFiles = []; }
    const allPaths = new Set([...files.map((x) => x.path), ...pendingFiles.map((x) => x.path)]);
    // Taking a job's file out of Inbox/Pending before it prints takes the job back.
    for (const j of Object.values(this.state.jobs)) if (['pending', 'ready', 'dry_run_ok', 'rejected'].includes(j.phase) && j.files?.length && !allPaths.has(j.files[0].path)) j.phase = 'withdrawn';
    for (const f of pendingFiles.filter((x) => /\.json$/i.test(x.name))) {
      try { await this.take(f, pendingFiles, 'Pending'); } catch (e) { this.say('job_error', { file: f.name, error: e.message }); }
    }
    for (const f of files.filter((x) => /\.json$/i.test(x.name))) {
      try { await this.take(f, files, 'Inbox'); } catch (e) { this.say('job_error', { file: f.name, error: e.message }); }
    }
    writePendingFile(this.cfg.stateDir, this.state);
  }

  async take(f, files, folder = 'Inbox') {
    const raw = await this.store.read(folder, f), parsed = parseJob(raw.toString('utf8'));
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
    const source = await this.store.read(folder, src), hash = sha256(Buffer.concat([raw, source]));
    if (known?.phase === 'printing' || this.state.active?.jobId === id) return;
    if (known && known.hash === hash && known.phase !== 'withdrawn') {
      if (known.phase === 'rejected') this.late(known, `Job ${id} was rejected: ${known.errors[0]}.`);
      if (known.phase === 'replaced') await this.archive(id); // it could not be moved out of Inbox before
      if (known.phase === 'ready' && this.cfg.approval?.required && !approvalValid(known)) {
        known.phase = 'pending';
        known.why = 'approval missing or no longer matches content';
        this.save();
      }
      return;
    }
    if (known?.phase === 'done') { this.alert(`Job ${id} was already printed. Give a new job its own number.`); return; }
    const no = clash(this.state.jobs, id, job), work = join(this.cfg.stateDir, 'jobs', id);
    mkdirSync(work, { recursive: true });
    const local = join(work, `source${/\.scad$/i.test(job.source_file) ? '.scad' : '.stl'}`);
    writeFileSync(local, source);
    if (!no) this.say('slicing', { job: id });
    let r;
    try { r = no ? { ok: false, stage: 'set', errors: [no] } : await this.prepareJob(job, local, work, this.cfg); } catch (e) {
      // A missing slicer or profile is a setup fault, not the job's. Leave the job alone and try again next time.
      if (/could not start|ENOENT|profile not found/.test(e.message)) { this.alert('The slicer is not set up on this machine, so jobs cannot be prepared.'); this.say('setup_error', { error: e.message }); return; }
      r = { ok: false, stage: 'prepare', errors: [e.message] };
    }
    // Print-time limit (#44): ARIADNE_MAX_JOB_MINUTES and/or per-job max_minutes (can only lower the cap).
    const cap = effectiveMaxMinutes(this.cfg.limits?.maxJobMinutes || 0, job.max_minutes || 0);
    if (r.ok && cap > 0 && r.sliced?.minutes > cap) {
      r = { ...r, ok: false, stage: 'time_limit', errors: [`REFUSED: ${Math.round(r.sliced.minutes)} min is over the ${cap} min limit`] };
    }
    const report = { job_id: id, part_name: job.part_name, ok: r.ok, stage: r.stage, errors: r.errors, mesh: r.mesh, sliced: r.sliced && { minutes: r.sliced.minutes, layers: r.sliced.layers, grams: r.sliced.grams }, source_sha256: sha256(source), at: new Date(this.now()).toISOString() };
    if (r.file && r.ok) await this.store.put('Sliced', `${id}.gcode.3mf`, readFileSync(r.file));
    await this.store.put('Sliced', `${id}.slice_report.json`, Buffer.from(JSON.stringify(report, null, 2)));
    const files2 = [f, src], name = String(job.part_name || '').replace(/\s+/g, ' ').slice(0, 60), since = this.now(), old = job.replaces !== id && this.state.jobs[job.replaces];
    if (old && ['pending', 'ready', 'dry_run_ok', 'rejected'].includes(old.phase)) old.phase = 'replaced';
    const fileSha = r.ok && r.file ? sha256(readFileSync(r.file)) : undefined;
    const changedAfterApproval = Boolean(known?.approval && (known.hash !== hash || known.fileSha !== fileSha));
    const needsApproval = folder === 'Pending' || !!this.cfg.approval?.required;
    const isDry = job.mode === 'dry_run_fallback' || this.cfg.mode !== 'live';
    const nextPhase = !r.ok ? 'rejected' : needsApproval ? 'pending' : isDry ? 'dry_run_ok' : 'ready';
    const why = nextPhase === 'pending'
      ? (changedAfterApproval ? "changed after approval — needs Jon's OK again" : folder === 'Inbox' && this.cfg.approval?.required ? "placed directly in Inbox while approval is required — waiting for Jon's OK" : "waiting for Jon's OK in chat")
      : undefined;
    this.state.jobs[id] = !r.ok
      ? { hash, name, phase: 'rejected', errors: r.errors, files: files2, since, set: no ? undefined : job.set }
      : { hash, name, phase: nextPhase, live: this.cfg.mode === 'live', job, file: r.file, fileSha, files: files2, minutes: r.sliced?.minutes, grams: r.sliced?.grams, bounds: r.sliced?.bounds || null, set: job.set, priority: job.priority ?? 0, since, ...(why ? { why } : {}), ...(folder === 'Inbox' && this.cfg.approval?.required ? { directInbox: true } : {}) };
    this.save();
    if (old?.phase === 'replaced') await this.archive(job.replaces);
    if (r.ok) this.say(nextPhase === 'pending' ? 'pending_approval' : 'sliced', { job: id, minutes: r.sliced?.minutes, mode: job.mode, folder });
  }

  // Decide the next move for the oldest ready job: print, swap the plate, wait, or stop.
  async next(status) {
    const s = this.state;
    const line = queue(s.jobs, this.cfg.mode === 'live' ? ['ready'] : ['ready', 'dry_run_ok']);
    for (const [, j] of line) delete j.why;
    if (s.hold || !line.length) return null;
    if (this.cfg.approval?.required) {
      for (const [id, j] of line) {
        if (!approvalValid(j)) { j.phase = 'pending'; j.why = 'approval missing or no longer matches content'; this.say('approval_required', { job: id }); }
      }
      const gated = line.filter(([, j]) => j.phase !== 'pending');
      if (!gated.length) return null;
      line.splice(0, line.length, ...gated);
    }
    if (!status) { this.alert(`Job ${line[0][0]} is ready, but the printer cannot be reached.`); return null; }
    // A job whose filament is not loaded lets the others go first.
    // A set starts once all of its plates are accepted, so that a missing one is found before the first has printed.
    const fits = ([id, j]) => {
      const v = j.set && setView(s.jobs, j.set.id), short = v && !v.begun ? v.missing : [], pick = this.pick(j, status.trays);
      j.pick = pick.none ? undefined : pick;
      j.why = short.length ? `its set still needs plate ${short.join(' and ')}` : pick.none || printerReady(status, this.withSlot(j), this.cfg.limits).filament || undefined;
      if (j.why) this.late(j, `Job ${id} is waiting: ${j.why}.`);
      return !j.why;
    };
    const [id, j] = line.filter(fits)[0] || [];
    if (!id) return null;
    const ready = printerReady(status, this.withSlot(j), this.cfg.limits);
    j.why = ready.block[0] || ready.wait[0];
    if (ready.block.length) { this.alert(`Job ${id} is waiting: ${ready.block[0]}.`); return null; }
    if (ready.wait.length) { this.say('waiting', { job: id, why: ready.wait[0] }); return null; }
    if (!(await this.light())) { j.why = 'the printer light could not be confirmed on, so the camera cannot check the plate'; this.alert(`Job ${id} is waiting: ${j.why}.`); return { verdict: 'unknown', why: j.why }; }
    if (!(await this.picture())) { this.alert(`Job ${id} is waiting: the camera could not take its picture of the last print.`); return null; }

    const plate = await this.plate.check({ useLastPrint: !s.fresh });
    this.say('plate_check', { job: id, verdict: plate.verdict, why: plate.why });
    j.why = { clear: undefined, occupied: 'the plate is not clear, a swap comes first', unknown: 'the camera cannot tell whether the plate is clear' }[plate.verdict];
    if (this.cfg.mode !== 'live') {
      this.say('would', { job: id, action: { clear: 'print', occupied: 'swap the plate, then check again', unknown: 'wait and alert' }[plate.verdict], slot: j.pick.slot, slot_why: j.pick.why });
      return plate;
    }
    const problems = liveProblems(this.cfg, { visionReady: this.plate.ready, watchReady: this.watchReady() });
    if (problems.length) { this.alert(`Not printing yet: ${problems[0]}.`); return plate; }
    try { await this.detector.open(); } catch (e) { this.alert(`Not printing yet: ${e.message}.`); return plate; }
    if (plate.verdict === 'clear') { s.occupiedAt = null; delete s.freshWaitAt; await this.print(id, j); return plate; }
    if (s.fresh) {
      if (isOccluded(plate)) {
        s.freshWaitAt ||= this.now();
        const elapsed = this.now() - s.freshWaitAt;
        if (elapsed < SWAP_WAIT_MS) {
          this.say('fresh_check_waiting', { job: id, why: plate.why, waited_s: Math.round(elapsed / 1000) });
          this.alert(`Job ${id} is waiting: new plate check is temporarily unclear (${plate.why}). Rechecking automatically.`);
          return plate;
        }
      }
      delete s.freshWaitAt;
      this.hold(`the new plate did not pass the check (${plate.why})`);
      return plate;
    }
    if (plate.verdict !== 'occupied') { s.occupiedAt = null; this.alert(`Job ${id} is waiting: ${plate.why}.`); return plate; }
    // Seen twice, at least a minute apart and not long ago, so a hand or a shadow never dumps a plate.
    const ago = this.now() - s.occupiedAt;
    if (!s.occupiedAt || ago < 0 || ago > LOOKS[1]) { s.occupiedAt = this.now(); return plate; }
    if (ago >= LOOKS[0]) { const not = await this.cycle(id, status); if (not) this.alert(`Job ${id} is waiting: the plate is not clear and ${not}.`); }
    return plate;
  }

  withSlot(j) { return { ...j.job, ams_lite: { target_slot: j.pick.slot } }; }
  title(id) { return `ariadne-${id}-${this.now().toString(36)}`; }

  // Asked once more right before the start command: slicing and sending the file can take minutes.
  // chosen: the spool the slot was picked for. When it was changed meanwhile, the next pass picks again.
  notReady(status, job, chosen) {
    const r = printerReady(status, job, this.cfg.limits), slot = job?.ams_lite.target_slot;
    const other = slot && chosen !== undefined && spool(status.trays.find((t) => t.slot === slot)) !== chosen;
    return r.block[0] || r.wait[0] || (other ? `the filament in slot ${slot} was changed` : null);
  }

  async send(active, name, data, extra) {
    const s = this.state, job = s.jobs[active.jobId];
    const tray = s.trays?.find((t) => t.slot === active.slot) || {};
    let sent = false;
    try {
      const r = await this.printer.startJob({ name, data, title: active.title, ...extra, guard: (now) => this.notReady(now, this.withSlot(job), spool(tray)), onSent: () => {
        sent = true; Object.assign(s, { active, tries: 0, fresh: false, needPicture: true, plateBounds: job.bounds || null });
        const at = new Date(active.at).toISOString();
        Object.assign(job, { phase: 'printing', startedAt: active.at, why: undefined, tray: { slot: active.slot, type: tray.type, color: tray.color, why: job.pick.why } });
        (job.runs ||= []).push({ slot: active.slot, filament: tray.type, color: colorName(tray.color), slot_why: job.pick.why, started: at });
        s.used[active.slot] = { spool: spool(tray), g: (s.used[active.slot]?.g || 0) + (job.grams || SOME_G) };
        this.save();
      } });
      if (r.refused) { this.alert(`Job ${active.jobId} is waiting: ${r.refused}.`); return false; }
      if (r.confirmed) { active.seen = true; this.save(); } else this.say('not_confirmed_yet', { job: active.jobId });
      return true;
    } catch (e) {
      this.say('send_failed', { job: active.jobId, sent, error: e.message });
      // Once the start command is out, never send again: follow() finds out what the printer did.
      if (!sent && ++s.tries >= 3) this.hold('the printer would not take the job three times');
      return sent;
    }
  }

  async print(id, j) {
    const data = existsSync(j.file) ? readFileSync(j.file) : Buffer.alloc(0);
    if (sha256(data) !== j.fileSha) { this.hold(`the sliced file for ${id} changed`); return; }
    // With a spare plate loaded, the print takes its own plate away at the end.
    const swap = this.cfg.cycler.enabled && this.state.plates > 0 ? this.swapFile() : null;
    if (swap?.why) { this.alert(`Job ${id} is waiting: ${swap.why}.`); return; }
    let file = data;
    try { if (swap) file = addSwap(data, swap.text); } catch (e) { this.hold(`the plate swap could not be added to ${id}: ${e.message}`); return; }
    if (await this.send({ type: 'print', jobId: id, title: this.title(id), at: this.now(), swap: !!swap, slot: j.pick.slot }, `${id}.gcode.3mf`, file, { slot: j.pick.slot })) {
      this.say('print_started', { job: id, swap: !!swap, slot: j.pick.slot, slot_why: j.pick.why });
    }
  }

  swapFile() {
    const c = this.cfg.cycler;
    if (!c.enabled) return { why: 'the plate changer is not switched on' };
    if (!c.gcodeFile || !existsSync(c.gcodeFile)) return { why: 'the plate changer file is missing' };
    const text = readFileSync(c.gcodeFile, 'utf8');
    if (sha256(text) !== c.gcodeSha256) return { why: 'the plate changer file is not the approved one' };
    const v = checkSwapGcode(text);
    if (!v.ok) return { why: `the plate changer file is not safe: ${v.errors[0]}` };
    if (!(v.end.Y >= 0)) return { why: 'the plate changer file never says where it leaves the bed' };
    if (!this.plate.front) return { why: 'the camera was not yet shown the empty front of the printer, so it could not tell whether an old plate is gone' };
    return { text, home: v.end.Y };
  }

  // A swap by itself, for a plate that no print took away. A lost position is found again first, in the corner of the plate that the camera
  // has to show empty. Says why nothing moved, or nothing once something did: then it is either on its way or stopped for good.
  async cycle(id, status) {
    if (this.cfg.mode !== 'live') return 'Ariadne is in test mode';
    const swap = this.swapFile(), s = this.state;
    if (swap.why) return swap.why;
    if (s.plates < 1) return 'there are no spare plates left';
    const lost = !status.homed, no = this.notReady(status, null);
    if (no) return no;
    if (lost && !this.plate.corner && !cornerClear(this.lastBounds(id))) return 'the printer has lost its position, and the camera was never shown the empty corner where it could find it again';
    s.occupiedAt = null;
    let moved = false, sent = false, why;
    const guard = (now, step) => this.mayMove(now, step);
    const onSent = (step) => {
      moved = true;
      if (sent || !step.swap) return;
      sent = true; s.active = { type: 'cycle', jobId: id, at: this.now() }; this.save();
    };
    if (lost) this.say('finding_position', { job: id });
    try { why = (await this.printer.moves([...(lost ? FIND : []), ...swapSteps(swap.text)], { guard, onSent })).refused; } catch (e) { why = e.message; }
    if (why) this.say('swap_failed', { moved, sent, why });
    if (!moved) return why;
    // Once anything has moved, a fault is never tried again by itself.
    if (why) { this.hold(`${sent ? 'the plate swap stopped partway' : 'the printer lost its position, and it could not be found again with a part on the plate'}: ${why}`); return; }
    this.say('swap_sent', { plates: s.plates });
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

// Passes one after another for as long as a print needs them. pass() says { more, leftMin }. A new pass starts at most every 12 seconds.
// After six hours the timer starts a fresh process, but never close to the end of a print.
export async function keepUp(pass, { maxMs = 6 * 3600000, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (const start = now(); ;) {
    const at = now(), { more, leftMin = 0 } = await pass();
    if (!more || (now() - start > maxMs && leftMin > 15)) return;
    await sleep(Math.max(3000, 12000 - (now() - at)));
  }
}
