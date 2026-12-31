#!/usr/bin/env node
import { readdirSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { acquireLock, run, log } from '../src/util.js';
import { loadConfig, liveProblems } from '../src/config.js';
import { loadEnv } from '../src/envfile.js';
import { Pipeline, keepUp } from '../src/pipeline.js';
import { PlateCheck, SPOTS, decode, snap } from '../src/vision.js';
import { Detector, VIEW, watchBox } from '../src/watch.js';
import { DecisionEvaluator, calibrateThresholds } from '../src/decision.js';
import { proveWatch, watchProven } from '../src/seen.js';
import { Printer } from '../src/printer.js';
import { openHa } from '../src/ha.js';
import { openStore } from '../src/storage.js';
import { buildSettings } from '../src/slicer.js';
import { checkSwapGcode, extractSwap, sha256 } from '../src/gcode3mf.js';

// deploy/setup.sh unpacks ffmpeg and OpenSCAD here when the machine has none; typed commands should find them too.
process.env.PATH += `:${join(homedir(), '.local/opt/ariadne-tools/bin')}`;

const HELP = `ariadne tick                       one pass, and more for as long as a print runs (the timer starts this)
ariadne doctor                     what works and what is still missing; sends nothing that moves or heats
ariadne plate snap <folder> [count] [seconds]  save pictures from the plate camera in a folder on this machine, that far apart
ariadne plate reference <view> <picture...> [--corners x,y x,y x,y x,y]
                                   view: plate, printer, corner (the empty spot where a lost position is found again),
                                   or front (the front of the printer, empty, with the bed where a swap leaves it)
ariadne plate prove <folder>       folder has clear/, occupied/ and missing/ (no plate on the bed), file names start with the view name;
                                   front pictures: clear/ is an empty front, occupied/ has an old plate stuck on it
ariadne plate check [corner|front] look at the plate now, or at one of the other spots
ariadne watch <picture...>         how much loose plastic the spaghetti check sees in saved pictures; 0 is none
ariadne watch prove <folder>       folder has strands/ (pictures of loose strands on this printer) and good/ (everything else it may see)
ariadne decision eval <picture...> [--allow-disabled]  shadow-evaluate saved Tapo C210 A102 bed snapshots with free-tier Gemini Decision 2 (log-only; keeps limits on)
ariadne decision calibrate <folder> [--allow-disabled] evaluate clear/, occupied/, spaghetti/, detached/ bed snapshots and report [0, 1] thresholds
ariadne plates <0-10>              spare plates in the changer
ariadne swapfile <file>            check a plate changer file and print its fingerprint
ariadne swapfrom <file>            print the swap moves found in the maker's self-test G-code
ariadne resume                     carry on after a stop
ariadne status`;

let cfg = loadConfig(loadEnv());
const [cmd, sub, ...rest] = process.argv.slice(2);
let plate; // read after the lock is held, so it is never out of date
const pipeline = (more) => new Pipeline(cfg, { store: openStore(cfg), printer: new Printer(cfg.printer), plate, ha: (memory) => openHa(cfg, memory), ...more });
const PIC = /\.(jpe?g|png|bmp)$/i;
const mimeFor = (f) => (/\.png$/i.test(f) ? 'image/png' : /\.webp$/i.test(f) ? 'image/webp' : /\.bmp$/i.test(f) ? 'image/bmp' : 'image/jpeg');

const plateBox = () => plate.setup.views.plate?.box;
const lightOn = async () => { if (await new Printer(cfg.printer).light()) await new Promise((r) => setTimeout(r, cfg.camera.lightMs)); };
const loose = async (detector, from) => detector.score(await decode(from, { box: watchBox(plateBox()), size: [VIEW, VIEW] }));

async function doctor() {
  let bad = 0;
  const step = async (name, fn) => {
    try { const r = await fn(); console.log(`ok    ${name}${r ? `: ${r}` : ''}`); } catch (e) { bad++; console.log(`needs ${name}: ${e.message}`); }
  };
  const must = (v, m) => { if (!v) throw new Error(m); };
  await step('print folder', async () => `${(await openStore(cfg).list('Inbox')).length} files in Inbox`);
  await step('model converter', async () => { await run(cfg.slicer.openscad, ['--version'], { timeoutMs: 20000 }); });
  await step('slicer', async () => { await run(cfg.slicer.bin, ['--help'], { timeoutMs: 60000 }); });
  await step('slicer profiles', async () => { for (const type of ['PLA', 'PETG']) buildSettings(cfg.slicer.profilesDir, { filament: { type } }); });
  await step('printer', async () => { must(cfg.printer.host && cfg.printer.serial && cfg.printer.accessCode, 'address, serial or access code not set'); const s = await new Printer(cfg.printer).status(); return `${s.state}, nozzle ${s.nozzleMm}, slots ${s.trays.map((t) => t.type || 'empty').join('/')}, position ${s.homed ? 'known' : `not known${plate.corner ? '' : ', and no empty corner taught to find it in'}`}`; });
  await step('plate camera', async () => { must(cfg.camera.url, 'address not set'); await decode(cfg.camera.url); });
  await step('plate check', async () => { must(plate.ready, 'not proven on real pictures yet'); await lightOn(); const r = await plate.check(); return `${r.verdict} (${r.why})`; });
  await step('spaghetti check', async () => { must(cfg.watch.dir, 'switched off'); must(cfg.camera.url, 'no camera'); const now = (await loose(new Detector(cfg.watch.dir), cfg.camera.url)).toFixed(2); must(watchProven(cfg, plateBox()), `it runs, but was never shown to see loose strands with this camera, so it may miss a failed print (sees ${now} right now)`); return `proven on real strands, sees ${now} right now, 0 is nothing loose`; });
  await step('plate changer', async () => {
    must(cfg.cycler.enabled, 'switched off'); must(existsSync(cfg.cycler.gcodeFile), 'swap file missing');
    const t = readFileSync(cfg.cycler.gcodeFile, 'utf8'), c = checkSwapGcode(t);
    must(sha256(t) === cfg.cycler.gcodeSha256, 'swap file is not the approved one'); must(c.ok, c.errors[0]);
    must(plate.front, 'the camera was not shown and proven on the front of the printer yet, so it could not tell whether an old plate is gone');
  });
  await step('Home Assistant', async () => { const ha = openHa(cfg, {}); must(ha, 'address not set'); await ha.test(); });
  if (cfg.decision?.enabled) {
    console.log(`shadow decision-2: enabled (mode=${cfg.decision.mode}, camera=${cfg.decision.cameraId}, key=${cfg.decision.apiKey ? 'set' : 'missing'})`);
  }
  console.log(`mode  ${cfg.mode}`);
  for (const p of liveProblems(cfg, { visionReady: plate.ready, watchReady: watchProven(cfg, plateBox()) })) console.log(`blocks live printing: ${p}`);
  return bad ? 1 : 0;
}

async function plateCommand() {
  if (sub === 'reference') {
    const cut = rest.indexOf('--corners'), files = rest.slice(1, cut < 0 ? undefined : cut);
    const corners = cut < 0 ? undefined : rest.slice(cut + 1).map((c) => c.split(',').map(Number));
    if (corners && (corners.length !== 4 || corners.flat().some((v) => !(v >= 0 && v <= 1)))) throw new Error('give four corners as x,y between 0 and 1');
    if (!files.length || !['plate', 'printer', ...SPOTS].includes(rest[0])) throw new Error('usage: plate reference <plate|printer|corner|front> <picture...>');
    const at = plate.placeFor(rest[0], corners);
    for (const f of files) plate.addReference(at.view, await decode(f, { box: at.box }), at.plate, at.box);
    console.log(`${files.length} reference pictures added.${rest[0] === 'corner' ? '' : ' Run "plate prove" next.'}`);
  } else if (sub === 'prove') {
    const samples = [];
    for (const label of ['clear', 'occupied', 'missing']) for (const f of existsSync(join(rest[0], label)) ? readdirSync(join(rest[0], label)).filter((x) => PIC.test(x)) : []) {
      const view = ['printer', 'front'].find((v) => f.startsWith(v)) || 'plate', places = view === 'front' ? ['front'].filter((v) => plate.setup.views[v]) : plate.places(view);
      const imgs = {};
      for (const v of places) imgs[v] = await decode(join(rest[0], label, f), { box: plate.setup.views[v].box });
      if (!places.length) throw new Error(`no empty pictures for the ${view} view yet; run "plate reference" first`);
      samples.push({ name: f, label, view, imgs });
    }
    const r = plate.prove(samples);
    for (const x of r.report) console.log(`${x.label.padEnd(9)} read as ${x.verdict.padEnd(9)} ${x.name}  ${x.why}`);
    console.log(r.ok ? 'Proven.' : `Not proven: ${r.problems.join('; ')}`);
    return r.ok ? 0 : 1;
  } else if (sub === 'snap') {
    if (!cfg.camera.url || !rest[0]) throw new Error(rest[0] ? 'the plate camera is not set up' : 'usage: plate snap <folder> [count] [seconds]');
    mkdirSync(rest[0], { recursive: true, mode: 0o700 });
    const n = Math.min(60, Math.max(1, Number(rest[1]) || 1)), gap = Math.min(600, Math.max(0, Number(rest[2]) || 0)), at = Date.now().toString(36);
    for (let i = 1; i <= n; i++) {
      if (i > 1 && gap) await new Promise((r) => setTimeout(r, gap * 1000));
      await snap(cfg.camera.url, join(rest[0], `plate-${at}-${String(i).padStart(2, '0')}.jpg`));
    }
    console.log(`${n} pictures saved in ${rest[0]}`);
  } else if (sub === 'check') { await lightOn(); console.log(JSON.stringify(SPOTS.includes(rest[0]) ? await plate.lookAt(rest[0]) : await plate.check())); }
  else throw new Error('usage: plate snap|reference|prove|check');
  return 0;
}

// Everything but the detector is read again for each pass, so a changed setting or a typed command counts from the next one.
function ticker(lock) {
  let detector, decision, first = true;
  return async () => {
    const release = await lock(!first);
    if (!release) return { more: false };
    // A pass that hangs is ended here, and the timer starts over. What it knew is on disk.
    const stuck = setTimeout(() => { log('failed', { error: 'a pass took more than 20 minutes' }); process.exit(1); }, 20 * 60000);
    try {
      if (!first) cfg = loadConfig(loadEnv());
      first = false; plate = new PlateCheck(cfg);
      if (detector?.dir !== cfg.watch.dir) detector = cfg.watch.dir ? new Detector(cfg.watch.dir) : null;
      if (!cfg.decision?.enabled) decision = null;
      else if (!decision) decision = new DecisionEvaluator(cfg);
      else decision.cfg = cfg.decision;
      const p = pipeline({ detector, decision }), { status } = await p.tick();
      return { more: p.more(status), leftMin: status?.remainingMin };
    } finally { clearTimeout(stuck); release(); }
  };
}

async function decisionCommand() {
  const allowDisabled = rest.includes('--allow-disabled');
  const args = rest.filter((x) => x !== '--allow-disabled');
  if (!['eval', 'calibrate'].includes(sub) || !args.length) {
    throw new Error('usage: decision eval <picture...> [--allow-disabled] or decision calibrate <folder> [--allow-disabled]');
  }
  const ev = new DecisionEvaluator(cfg);
  if (sub === 'eval') {
    for (const f of args) {
      const r = await ev.evaluate(readFileSync(f), { mimeType: mimeFor(f), sourceHint: f, stage: 'cli_eval', allowDisabled });
      console.log(JSON.stringify({ file: f, verdict: r.verdict, failure: r.failure, scores: r.scores, fallback: r.fallback, skipped: r.skipped, reason: r.reason }));
    }
    return 0;
  }
  const samples = [];
  for (const label of ['clear', 'occupied', 'spaghetti', 'detached']) {
    const dir = join(args[0], label);
    for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => PIC.test(x)) : []) {
      const full = join(dir, f);
      const r = await ev.evaluate(readFileSync(full), { mimeType: mimeFor(f), sourceHint: full, stage: 'cli_calibrate', allowDisabled });
      samples.push({ name: f, label, answers: r.answers, reason: r.reason });
    }
  }
  const cal = calibrateThresholds(samples, cfg.decision.thresholds);
  console.log(JSON.stringify(cal, null, 2));
  return cal.ok ? 0 : 1;
}

async function main() {
  if (cmd === 'swapfrom') { try { process.stdout.write(extractSwap(readFileSync(sub, 'utf8'))); return 0; } catch (e) { console.log(e.message); return 1; } }
  if (cmd === 'swapfile') { const t = readFileSync(sub, 'utf8'), c = checkSwapGcode(t); console.log(c.ok ? `ok ${sha256(t)}` : c.errors.join('\n')); return c.ok ? 0 : 1; }
  if (!['tick', 'doctor', 'plate', 'plates', 'watch', 'decision', 'resume', 'status'].includes(cmd)) { console.log(HELP); return cmd ? 2 : 0; }
  if (cmd === 'decision') return await decisionCommand();
  if (cmd === 'plate' && sub === 'snap') return await plateCommand(); // only reads the camera, so it never holds up a print
  if (cmd === 'watch') {
    if (!cfg.watch.dir || !sub) throw new Error(sub ? 'the spaghetti check is switched off; run deploy/setup.sh watch' : 'usage: watch <picture...> or watch prove <folder>');
    plate = new PlateCheck(cfg);
    const d = new Detector(cfg.watch.dir);
    if (sub === 'prove') {
      if (!rest[0]) throw new Error('usage: watch prove <folder>');
      const samples = [];
      for (const label of ['strands', 'good']) for (const f of existsSync(join(rest[0], label)) ? readdirSync(join(rest[0], label)).filter((x) => PIC.test(x)) : []) {
        const score = await loose(d, join(rest[0], label, f)); samples.push({ label, score }); console.log(`${label.padEnd(8)} ${score.toFixed(2)}  ${f}`);
      }
      const r = proveWatch(cfg, plateBox(), samples);
      console.log(r.ok ? `The check for failed prints is proven: it saw the strands in ${r.seen} of ${r.of} pictures, and none where there are none.` : `Not proven: ${r.problems.join('; ')}`);
      return r.ok ? 0 : 1;
    }
    for (const f of [sub, ...rest]) console.log(`${(await loose(d, f)).toFixed(2)}  ${f}`);
    return 0;
  }
  // The timer leaves when another command holds the lock. A command typed by hand waits its turn, and so does the next pass over a running
  // print. Between two passes the lock is free, so a typed command gets in while something prints.
  const lock = async (wait) => {
    let release = acquireLock(join(cfg.stateDir, 'lock'));
    for (let i = 0; !release && wait && i < 1200; i++) { await new Promise((ok) => setTimeout(ok, 250)); release = acquireLock(join(cfg.stateDir, 'lock')); }
    if (!release) log('already_running');
    return release;
  };
  if (cmd === 'tick') { await keepUp(ticker(lock)); return 0; }
  const release = await lock(true);
  if (!release) return 1;
  plate = new PlateCheck(cfg);
  try {
    if (cmd === 'doctor') return await doctor();
    if (cmd === 'plate') return await plateCommand();
    const p = pipeline();
    if (cmd === 'plates') p.setPlates(Number(sub));
    if (cmd === 'resume') p.resume();
    const { jobs, ...s } = p.state;
    console.log(JSON.stringify({ mode: cfg.mode, ...s, jobs: Object.fromEntries(Object.entries(jobs).map(([k, j]) => [k, j.phase])) }, null, 2));
    return 0;
  } finally { release(); }
}

main().then((c) => process.exit(c), (e) => { log('failed', { error: e.message }); process.exit(1); });
