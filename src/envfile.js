import { readFileSync, statSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const envFile = (env = process.env) => env.ARIADNE_ENV_FILE || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'ariadne/ariadne.env');

// KEY=value, one per line, everything after the first "=" taken as it stands: no quotes, no escapes, nothing expanded.
export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

// The timer and a person at the keyboard read the same file the same way. Real environment values win.
export function loadEnv(env = process.env) {
  const file = envFile(env);
  if (!existsSync(file)) return { ...env };
  if (statSync(file).mode & 0o077) throw new Error(`other users can read ${file}; run: chmod 600 ${file}`);
  return { ...parseEnv(readFileSync(file, 'utf8')), ...env };
}
