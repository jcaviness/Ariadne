import { usable } from './slicer.js';
import { colorName } from './filament.js';
import { setIds, setView, setText } from './sets.js';

export { colorName };

// STATUS.txt in the print folder: what whoever sends a job needs to know, in plain words and written without any AI.
const slotLine = (n, t, trouble) => {
  if (!t?.type) return `Slot ${n}: empty`;
  const kind = t.brand && t.brand.toUpperCase().startsWith(t.type.toUpperCase()) ? `${t.type} (${t.brand})` : t.type;
  return `Slot ${n}: ${kind}, ${colorName(t.color)}${t.left >= 0 ? `, about ${t.left}% left` : ''}${usable(t.type) ? '' : ', CANNOT BE USED: Ariadne has no print settings for it'}${trouble ? `, SKIPPED: it ${trouble}` : ''}`;
};

const from = (j) => (j.tray ? `, from slot ${j.tray.slot} (${j.tray.type}, ${colorName(j.tray.color)}): ${j.tray.why}` : '');
const WORDS = {
  rejected: (j) => `REFUSED: ${j.errors[0]}. Fix that and send it again.`,
  ready: (j) => (j.again ? `will be printed again, because ${j.again.why}${j.why ? `. Waiting: ${j.why}` : ''}` : `waiting: ${j.why || 'next in line'}`),
  dry_run_ok: () => 'accepted and sliced, but not printed, because it was sent as a test or while Ariadne is in test mode',
  printing: (j, at) => `printing${j.startedAt ? ` since ${at(j.startedAt)}` : ''}${j.minutes ? `, takes about ${j.minutes} minutes` : ''}${from(j)}`,
  done: (j, at) => `printed${j.finishedAt ? `, finished ${at(j.finishedAt)}` : ''}${from(j)}`,
  failed: (j) => `FAILED${j.why ? `: ${j.why}` : ' while printing'}. Change what caused it before you send it again under a new number.`,
  unseen: () => 'ended, but the camera could not look before the plate was dumped, so nobody knows how it came out. The owner finds it in the basket.',
  withdrawn: () => 'withdrawn, its file was taken out of Inbox',
  replaced: () => 'replaced by a later job',
};

// Everything but the time of writing, so an unchanged page is not written again.
export function statusText({ mode, state, trays, status, missing = {} }) {
  const at = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const a = state.active, h = state.hold;
  const doing = h ? 'stopped, waiting for the owner' : a ? (a.type === 'cycle' ? 'swapping the plate' : `printing ${a.jobId}`) : status ? (status.idle ? 'idle' : `busy with something else (${String(status.state).toLowerCase()})`) : 'printer cannot be reached';
  const jobs = Object.entries(state.jobs).sort((x, y) => (y[1].since || 0) - (x[1].since || 0)).slice(0, 20);
  const waiting = Object.values(state.jobs).filter((j) => j.phase === 'ready').length, sets = setIds(state.jobs);
  return [
    `Mode: ${mode === 'live' ? 'live, jobs print by themselves' : 'test mode, jobs are checked and sliced but not printed'}`,
    `Ariadne is: ${doing}`,
    `Needs a person: ${state.alert || 'nothing'}`,
    `Spare plates: ${state.plates}${state.plates ? '' : '. A job waits when the plate on the printer is not clear, until the owner loads more'}`,
    ...(waiting > state.plates + 1 ? [`Plates: ${waiting} prints are waiting, more than the loaded plates can take. The rest wait until the owner loads more`] : []),
    '', `LOADED FILAMENT${status || !trays ? '' : ' (as last seen, the printer cannot be reached now)'}`,
    ...(trays ? [1, 2, 3, 4].map((n) => slotLine(n, trays.find((t) => t.slot === n), state.bad?.[n]?.why)) : ['Not known yet, the printer has not answered']),
    ...(sets.length ? ['', 'SETS OF PLATES', ...sets.slice(-10).reverse().map((id) => setText(setView(state.jobs, id)))] : []),
    '', 'JOBS, newest first',
    ...Object.entries(missing).map(([id, f]) => `${id}: waiting: its design ${f} is not in Inbox`),
    ...jobs.map(([id, j]) => `${id}${j.name ? ` (${j.name})` : ''}: ${(WORDS[j.phase] || (() => j.phase))(j, at)}`),
    ...(jobs.length || Object.keys(missing).length ? [] : ['none yet']), '',
  ].join('\n');
}
