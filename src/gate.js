import { family } from './filament.js';

// Is the printer itself ready for this job? wait = try again later; block = this job cannot print as things stand.
export function printerReady(status, job, limits) {
  const wait = [], block = [];
  let filament = null; // the one thing here that whoever sent the job can put right
  if (!status.idle) wait.push(`printer is ${String(status.state).toLowerCase()}`);
  if (status.error) block.push('printer shows an error');
  if (status.seriousHms) block.push('printer shows a serious warning');
  if (status.leftover) block.push('a piece of filament is left in the print head although no slot is loaded, and a new print would jam on it. Someone has to clear it by hand');
  if (!status.sdcard) block.push('printer has no memory card');
  if (!(Math.abs(status.nozzleMm - limits.nozzle) < 0.01)) block.push(`printer reports nozzle ${Number.isFinite(status.nozzleMm) ? status.nozzleMm : 'unknown'}, job needs ${limits.nozzle}`);
  if (job) {
    const want = family(job.filament.type), tray = status.trays.find((t) => t.slot === job.ams_lite.target_slot);
    if (!tray || !tray.type) filament = `filament slot ${job.ams_lite.target_slot} is empty`;
    else if (!(family(tray.type) === want)) filament = `slot ${job.ams_lite.target_slot} holds ${tray.type}, job needs ${job.filament.type}`;
    if (filament) block.push(filament);
  }
  return { ready: !wait.length && !block.length, wait, block, filament };
}
