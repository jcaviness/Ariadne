import { usable } from './slicer.js';

// STATUS.txt in the print folder: what whoever sends a job needs to know, in plain words and written without any AI.
const NAMES = { black: [15, 15, 15], white: [245, 245, 245], gray: [128, 128, 128], 'light gray': [200, 200, 200], 'dark gray': [70, 70, 70], red: [210, 30, 35], orange: [250, 120, 20], yellow: [250, 220, 40], green: [30, 150, 60], 'light green': [150, 215, 90], blue: [20, 75, 200], 'light blue': [110, 185, 235], purple: [120, 50, 160], pink: [240, 120, 175], brown: [115, 70, 40], beige: [225, 205, 165], teal: [0, 140, 140] };

// The printer gives a color as RRGGBBAA. The nearest everyday name goes with it.
export function colorName(hex) {
  const m = /^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(hex || '');
  if (!m) return 'color not known';
  if (m[4] && parseInt(m[4], 16) === 0) return 'clear';
  const c = m.slice(1, 4).map((v) => parseInt(v, 16)), far = (n) => NAMES[n].reduce((s, v, i) => s + (v - c[i]) ** 2, 0);
  return `${Object.keys(NAMES).sort((a, b) => far(a) - far(b))[0]} (#${m.slice(1, 4).join('').toUpperCase()})`;
}

const slotLine = (n, t) => {
  if (!t?.type) return `Slot ${n}: empty`;
  const kind = t.brand && t.brand.toUpperCase().startsWith(t.type.toUpperCase()) ? `${t.type} (${t.brand})` : t.type;
  return `Slot ${n}: ${kind}, ${colorName(t.color)}${t.left >= 0 ? `, about ${t.left}% left` : ''}${usable(t.type) ? '' : ', CANNOT BE USED: Ariadne has no print settings for it'}`;
};

const WORDS = {
  rejected: (j) => `REFUSED: ${j.errors[0]}. Fix that and send it again.`,
  ready: (j) => `waiting: ${j.why || 'next in line'}`,
  dry_run_ok: () => 'accepted and sliced, but not printed, because it was sent as a test or while Ariadne is in test mode',
  printing: (j, at) => `printing${j.startedAt ? ` since ${at(j.startedAt)}` : ''}${j.minutes ? `, takes about ${j.minutes} minutes` : ''}`,
  done: (j, at) => `printed${j.finishedAt ? `, finished ${at(j.finishedAt)}` : ''}`,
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
  return [
    `Mode: ${mode === 'live' ? 'live, jobs print by themselves' : 'test mode, jobs are checked and sliced but not printed'}`,
    `Ariadne is: ${doing}`,
    `Needs a person: ${state.alert || 'nothing'}`,
    `Spare plates: ${state.plates}${state.plates ? '' : '. A job waits when the plate on the printer is not clear, until the owner loads more'}`,
    '', `LOADED FILAMENT${status || !trays ? '' : ' (as last seen, the printer cannot be reached now)'}`,
    ...(trays ? [1, 2, 3, 4].map((n) => slotLine(n, trays.find((t) => t.slot === n))) : ['Not known yet, the printer has not answered']),
    '', 'JOBS, newest first',
    ...Object.entries(missing).map(([id, f]) => `${id}: waiting: its design ${f} is not in Inbox`),
    ...jobs.map(([id, j]) => `${id}${j.name ? ` (${j.name})` : ''}: ${(WORDS[j.phase] || (() => j.phase))(j, at)}`),
    ...(jobs.length || Object.keys(missing).length ? [] : ['none yet']), '',
  ].join('\n');
}
