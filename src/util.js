import { spawn } from 'node:child_process';
import { mkdirSync, openSync, writeSync, fsyncSync, closeSync, linkSync, readFileSync, renameSync, unlinkSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

// One JSON object per line, for journald. Callers must never pass secrets.
export const log = (event, data = {}) =>
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));

// Run a program without a shell. Resolves with { code, stdout, stderr }; rejects if it cannot start or times out.
export function run(cmd, args, { timeoutMs = 120000, input, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.stdin.on('error', () => {});
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`${cmd} could not start: ${e.code || e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${cmd} timed out after ${timeoutMs} ms`));
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() });
    });
    child.stdin.end(input);
  });
}

export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try { writeSync(fd, JSON.stringify(value, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

// With onDamaged, a file that is not whole is set aside under another name and the fallback is used.
export function readJson(path, fallback, onDamaged) {
  if (!existsSync(path)) return fallback;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    if (v === null || typeof v !== 'object') throw new Error('not an object');
    return v;
  } catch (e) {
    if (!onDamaged || e.code) throw e;
    renameSync(path, `${path}.damaged`); onDamaged(); return fallback;
  }
}

// When a process started, so a number reused after a restart is not taken for the same process. Empty where /proc is missing.
function started(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
  } catch { return ''; }
}

// Exclusive lock so the timer and a person at the command line never act on the printer together.
export function acquireLock(path) {
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    const mine = `${path}.${process.pid}`;
    try {
      const fd = openSync(mine, 'w', 0o600);
      writeSync(fd, `${process.pid} ${started(process.pid)}`);
      closeSync(fd);
      try { linkSync(mine, path); } finally { unlinkSync(mine); }
      return () => { try { unlinkSync(path); } catch { /* already gone */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0, since = '';
      try { [pid, since = ''] = readFileSync(path, 'utf8').split(' '); pid = Number(pid); } catch { /* raced */ }
      let alive = false;
      if (pid) { try { process.kill(pid, 0); alive = true; } catch (x) { alive = x.code === 'EPERM'; } }
      if (alive && since && started(pid) !== since) alive = false;
      if (alive || attempt) return null;
      try { unlinkSync(path); } catch { /* raced */ }
    }
  }
  return null;
}
