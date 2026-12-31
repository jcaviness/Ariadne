import tls from 'node:tls';

// One upload over implicit FTPS, as the printer expects (port 990, encrypted data channel, session reuse).
export async function ftpsUpload({ host, port = 990, username, password, tlsCheck, timeoutMs = 60000 }, name, data) {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error('Unsafe file name for the printer');
  const opts = { host, rejectUnauthorized: false, maxVersion: 'TLSv1.2' };
  const sockets = [];
  let timer;
  const work = async () => {
    const open = (port, extra = {}) => new Promise((resolve, reject) => {
      const s = tls.connect({ ...opts, port, ...extra }, () => resolve(s));
      sockets.push(s);
      s.on('error', (e) => reject(new Error(`FTPS: ${e.code || e.message}`)));
    });
    const ctl = await open(port);
    tlsCheck(ctl);
    let buf = '', waiters = [], replies = [];
    ctl.on('data', (d) => {
      buf += d;
      for (let m; (m = /^(?:\d{3}-[\s\S]*?\r?\n)?(\d{3}) ([^\r\n]*)\r?\n/.exec(buf));) {
        buf = buf.slice(m[0].length);
        const r = { code: +m[1], text: m[2] };
        waiters.length ? waiters.shift()(r) : replies.push(r);
      }
    });
    const next = () => (replies.length ? Promise.resolve(replies.shift()) : new Promise((r) => waiters.push(r)));
    const expect = async (what, ok) => {
      const r = await next();
      if (!ok.includes(r.code)) throw new Error(`FTPS ${what} failed (${r.code})`);
      return r;
    };
    const cmd = (line, ok) => { ctl.write(`${line}\r\n`); return expect(line.split(' ')[0], ok); };
    await expect('greeting', [220]);
    const u = await cmd(`USER ${username}`, [230, 331]);
    if (u.code === 331) await cmd(`PASS ${password}`, [230]);
    await cmd('PBSZ 0', [200]);
    await cmd('PROT P', [200]);
    await cmd('TYPE I', [200]);
    const pasv = await cmd('PASV', [227]);
    const m = /(\d+),(\d+)\)?[^\d]*$/.exec(pasv.text);
    if (!m) throw new Error('FTPS gave no data port');
    ctl.write(`STOR ${name}\r\n`);
    const sock = await open(+m[1] * 256 + +m[2], { session: ctl.getSession() });
    // The file itself goes over this second connection, so it has to be the same printer too. One that takes up the first connection's
    // session has proved that, and then shows no certificate again. Any other has to show the right one before a byte goes out.
    if (!sock.isSessionReused()) tlsCheck(sock);
    await expect('STOR', [125, 150]);
    await new Promise((resolve, reject) => { sock.on('error', reject); sock.end(data, resolve); });
    await expect('transfer', [226, 250]);
    const size = await cmd(`SIZE ${name}`, [213]);
    if (+size.text.trim() !== data.length) throw new Error('Uploaded file size does not match');
    ctl.write('QUIT\r\n');
  };
  try {
    await Promise.race([work(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('FTPS upload timed out')), timeoutMs); })]);
  } finally {
    clearTimeout(timer);
    sockets.forEach((s) => s.destroy());
  }
}
