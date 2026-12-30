// Carries settings over from an older Ariadne on the same machine. It reads the old settings on stdin, fills only what is
// still empty here, and prints names, never values. Used by deploy/setup.sh adopt.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import tls from 'node:tls';

export function parseOld(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=(.*)$/.exec(raw);
    if (!m) continue;
    const q = /^(["'])(.*)\1\s*$/.exec(m[2].trim());
    const v = q ? q[2] : m[2].replace(/\s+#.*$/, '').trim();
    out[m[1]] = /\$\{?\w/.test(v) && q?.[1] !== "'" ? '' : v; // a value built from other values is not guessed at
  }
  return out;
}

const HOST = /^[A-Za-z0-9.-]+$/;

export function carryOver(old) {
  const e = encodeURIComponent, got = {};
  if (HOST.test(old.TAPO_CAMERA_IP || '') && old.TAPO_CAMERA_USER && old.TAPO_CAMERA_PASS) got.ARIADNE_CAMERA_URL = `rtsp://${e(old.TAPO_CAMERA_USER)}:${e(old.TAPO_CAMERA_PASS)}@${old.TAPO_CAMERA_IP}:554/stream1`;
  else if (/^rtsp:\/\/\S+$/.test(old.TAPO_CAMERA_RTSP_HD || '')) got.ARIADNE_CAMERA_URL = old.TAPO_CAMERA_RTSP_HD;
  if (HOST.test(old.BAMBU_HOST || '')) got.ARIADNE_PRINTER_HOST = old.BAMBU_HOST;
  if (old.BAMBU_PASS) got.ARIADNE_PRINTER_ACCESS_CODE = old.BAMBU_PASS;
  if (/^https?:\/\/[^\s@/]+/.test(old.HA_URL || '') && old.HA_TOKEN) { got.ARIADNE_HA_URL = old.HA_URL.replace(/\/+(api\/?)?$/, ''); got.ARIADNE_HA_TOKEN = old.HA_TOKEN; }
  return got;
}

// The printer shows its serial number as the name on its certificate. Nothing is sent to it.
export function serialFrom(host, port = 8883) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port, rejectUnauthorized: false, timeout: 8000 }, () => { const cn = s.getPeerCertificate()?.subject?.CN; s.destroy(); resolve(/^[0-9A-Z]{12,20}$/.test(cn || '') ? cn : ''); });
    s.on('error', () => resolve('')); s.on('timeout', () => { s.destroy(); resolve(''); });
  });
}

export function fill(text, got) {
  const report = [];
  for (const [k, v] of Object.entries(got)) {
    const re = new RegExp(`^${k}=(.*)$`, 'm'), now = re.exec(text)?.[1].trim();
    if (now) { report.push(`kept     ${k}, already set here`); continue; }
    if (/[\r\n]/.test(v)) continue;
    text = now === undefined ? `${text.replace(/\n?$/, '\n')}${k}=${v}\n` : text.replace(re, () => `${k}=${v}`);
    report.push(`carried  ${k}`);
  }
  return { text, report };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = process.argv[2], got = carryOver(parseOld(readFileSync(0, 'utf8')));
  let { text, report } = fill(readFileSync(file, 'utf8'), got);
  const host = /^ARIADNE_PRINTER_HOST=(.+)$/m.exec(text)?.[1].trim();
  if (host && !/^ARIADNE_PRINTER_SERIAL=\S/m.test(text)) {
    const serial = await serialFrom(host), r = fill(text, serial ? { ARIADNE_PRINTER_SERIAL: serial } : {});
    text = r.text; report.push(...(serial ? r.report : ['missing  ARIADNE_PRINTER_SERIAL, the printer did not answer']));
  }
  writeFileSync(`${file}.new`, text, { mode: 0o600 }); renameSync(`${file}.new`, file);
  for (const k of ['ARIADNE_CAMERA_URL', 'ARIADNE_PRINTER_HOST', 'ARIADNE_PRINTER_ACCESS_CODE', 'ARIADNE_HA_TOKEN']) if (!new RegExp(`^${k}=\\S`, 'm').test(text)) report.push(`missing  ${k}`);
  console.log([...new Set(report)].join('\n'));
}
