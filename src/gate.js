const family = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Is the printer itself ready for this job? wait = try again later; block = this job cannot print as things stand.
export function printerReady(status, job, limits) {
  const wait = [], block = [];
  if (!status.idle) wait.push(`printer is ${String(status.state).toLowerCase()}`);
  if (status.error) block.push('printer shows an error');
  if (status.seriousHms) block.push('printer shows a serious warning');
  if (!status.sdcard) block.push('printer has no memory card');
  if (!(status.bedC <= limits.bedCoolC)) wait.push('bed is still warm');
  if (!(Math.abs(status.nozzleMm - limits.nozzle) < 0.01)) block.push(`printer reports nozzle ${Number.isFinite(status.nozzleMm) ? status.nozzleMm : 'unknown'}, job needs ${limits.nozzle}`);
  if (job) {
    const want = family(job.filament.type), tray = status.trays.find((t) => t.slot === job.ams_lite.target_slot);
    if (!tray || !tray.type) block.push(`filament slot ${job.ams_lite.target_slot} is empty`);
    else if (!(family(tray.type) === want)) block.push(`slot ${job.ams_lite.target_slot} holds ${tray.type}, job needs ${job.filament.type}`);
  }
  return { ready: !wait.length && !block.length, wait, block };
}
