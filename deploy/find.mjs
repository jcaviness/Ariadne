// Finds the A1 Mini on the local network and fills in its serial number and current address. It listens for the notices the
// printer broadcasts every few seconds. When none arrive, as with a firewall in between, it looks through this machine's own
// home network for the printer's status connection and reads the name on its certificate. No command is sent to the printer,
// and only names are printed, never values.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';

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

// The printer's certificate carries its serial number and is issued by Bambu Lab. A1 Mini serial numbers start with 030.
export const nameAt = (host, port = 8883) => new Promise((resolve) => {
  const s = tls.connect({ host, port, rejectUnauthorized: false, timeout: 5000 }, () => {
    const c = s.getPeerCertificate(); s.destroy();
    resolve(/^030[0-9A-Z]{9,17}$/.test(c?.subject?.CN || '') && /BBL/.test(`${c.issuer?.CN} ${c.issuer?.O}`) ? c.subject.CN : '');
  });
  s.on('error', () => resolve('')); s.on('timeout', () => { s.destroy(); resolve(''); });
});

// The other addresses in this machine's own home network: the interface that holds the default route, 254 at most.
export function neighbours(routes = readFileSync('/proc/net/route', 'utf8'), nets = os.networkInterfaces()) {
  const name = routes.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).find((c) => c[1] === '00000000')?.[0];
  const me = (nets[name] || []).find((a) => a.family === 'IPv4')?.address || '';
  if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(me)) return [];
  const base = me.replace(/\.\d+$/, '');
  return Array.from({ length: 254 }, (_, i) => `${base}.${i + 1}`).filter((a) => a !== me);
}

export async function look(hosts, port = 8883) {
  const found = [], left = [...hosts];
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let h; (h = left.shift());) if (await answers(h, port, 1200) === 'open') { const serial = await nameAt(h, port); if (serial) found.push({ host: h, serial }); }
  }));
  return found;
}

// Fills the settings from what was heard. A serial number that is already set is never replaced: another serial is another printer.
export function apply(text, heard) {
  const get = (k) => new RegExp(`^${k}=(.*)$`, 'm').exec(text)?.[1].trim() || '';
  const put = (k, v) => { const re = new RegExp(`^${k}=.*$`, 'm'); text = re.test(text) ? text.replace(re, () => `${k}=${v}`) : `${text.replace(/\n?$/, '\n')}${k}=${v}\n`; };
  const serial = get('ARIADNE_PRINTER_SERIAL'), host = get('ARIADNE_PRINTER_HOST');
  const p = serial ? heard.find((x) => x.serial === serial) : heard.length === 1 ? heard[0] : null;
  if (!p) return { text, report: [heard.length ? (serial ? 'STOP  found a printer with another serial number' : 'STOP  found more than one A1 Mini') : 'missing  no A1 Mini was found on this network'] };
  const report = ['found    one A1 Mini'];
  if (!serial) { put('ARIADNE_PRINTER_SERIAL', p.serial); report.push('filled   ARIADNE_PRINTER_SERIAL'); }
  if (host !== p.host) { put('ARIADNE_PRINTER_HOST', p.host); report.push('updated  ARIADNE_PRINTER_HOST, it had changed'); } else report.push('kept     ARIADNE_PRINTER_HOST, it is right');
  return { text, report };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = process.argv[2], seconds = Number(process.argv[3]) || 40;
  let heard = await listen(seconds * 1000), how = 'by its own notice';
  if (!heard.length) { heard = await look(neighbours()); how = 'by its certificate'; }
  const { text, report } = apply(readFileSync(file, 'utf8'), heard);
  if (report[0].startsWith('found')) report[0] += `, ${how}`;
  writeFileSync(`${file}.new`, text, { mode: 0o600 }); renameSync(`${file}.new`, file);
  const host = /^ARIADNE_PRINTER_HOST=(.+)$/m.exec(text)?.[1].trim();
  if (host) for (const [port, what] of [[8883, 'status'], [990, 'file upload']]) report.push(`printer  ${what} connection: ${await answers(host, port)}`);
  console.log(report.join('\n'));
  if (report[0].startsWith('STOP')) process.exitCode = 1;
}
