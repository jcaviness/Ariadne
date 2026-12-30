// Finds the A1 Mini on the local network by listening to the notices it broadcasts every few seconds, and fills in its
// serial number and current address. Nothing is sent to the printer, and only names are printed, never values.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import dgram from 'node:dgram';
import net from 'node:net';

// DevModel N1 is the A1 Mini.
export function parseNotice(text) {
  const h = {};
  for (const l of text.split(/\r?\n/)) { const m = /^([A-Za-z.-]+):\s*(\S.*?)\s*$/.exec(l); if (m) h[m[1].toLowerCase()] = m[2]; }
  if (!/bambulab/i.test(h.nt || '') || h['devmodel.bambu.com'] !== 'N1') return null;
  const host = (h.location || '').replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
  return net.isIPv4(host) && /^[0-9A-Z]{12,20}$/.test(h.usn || '') ? { host, serial: h.usn } : null;
}

export function listen(ms, ports = [2021, 1990]) {
  return new Promise((resolve) => {
    const found = new Map(), socks = ports.map((port) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('error', () => {});
      s.on('message', (b, from) => { const p = parseNotice(b.toString('latin1')); if (p && p.host === from.address) found.set(p.serial, p); });
      s.bind(port, () => { try { s.addMembership('239.255.255.250'); } catch { /* broadcasts still arrive */ } });
      return s;
    });
    setTimeout(() => { for (const s of socks) try { s.close(); } catch { /* never opened */ } resolve([...found.values()]); }, ms);
  });
}

export const answers = (host, port, ms = 4000) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: ms }, () => { s.destroy(); resolve('open'); });
  s.on('timeout', () => { s.destroy(); resolve('no answer'); });
  s.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? 'refused' : 'no answer'));
});

// Fills the settings from what was heard. A serial number that is already set is never replaced: another serial is another printer.
export function apply(text, heard) {
  const get = (k) => new RegExp(`^${k}=(.*)$`, 'm').exec(text)?.[1].trim() || '';
  const put = (k, v) => { const re = new RegExp(`^${k}=.*$`, 'm'); text = re.test(text) ? text.replace(re, () => `${k}=${v}`) : `${text.replace(/\n?$/, '\n')}${k}=${v}\n`; };
  const serial = get('ARIADNE_PRINTER_SERIAL'), host = get('ARIADNE_PRINTER_HOST');
  const p = serial ? heard.find((x) => x.serial === serial) : heard.length === 1 ? heard[0] : null;
  if (!p) return { text, report: [heard.length ? (serial ? 'STOP  heard a printer with another serial number' : 'STOP  heard more than one A1 Mini') : 'missing  no A1 Mini was heard on this network'] };
  const report = ['found    one A1 Mini'];
  if (!serial) { put('ARIADNE_PRINTER_SERIAL', p.serial); report.push('filled   ARIADNE_PRINTER_SERIAL'); }
  if (host !== p.host) { put('ARIADNE_PRINTER_HOST', p.host); report.push('updated  ARIADNE_PRINTER_HOST, it had changed'); } else report.push('kept     ARIADNE_PRINTER_HOST, it is right');
  return { text, report };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = process.argv[2], seconds = Number(process.argv[3]) || 40;
  const { text, report } = apply(readFileSync(file, 'utf8'), await listen(seconds * 1000));
  writeFileSync(`${file}.new`, text, { mode: 0o600 }); renameSync(`${file}.new`, file);
  const host = /^ARIADNE_PRINTER_HOST=(.+)$/m.exec(text)?.[1].trim();
  if (host) for (const [port, what] of [[8883, 'status'], [990, 'file upload']]) report.push(`printer  ${what} connection: ${await answers(host, port)}`);
  console.log(report.join('\n'));
  if (report[0].startsWith('STOP')) process.exitCode = 1;
}
