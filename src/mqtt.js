import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';

// Small MQTT 3.1.1 client (QoS 0 only). It covers the printer and Home Assistant without outside packages.
const str = (s) => { const b = Buffer.from(s); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
function packet(type, body) {
  const len = [];
  let n = body.length;
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; len.push(d); } while (n);
  return Buffer.concat([Buffer.from([type, ...len]), body]);
}

export class Mqtt extends EventEmitter {
  static connect({ host, port, username, password, clientId, tlsCheck, timeoutMs = 10000 }) {
    return new Promise((resolve, reject) => {
      const self = new Mqtt();
      const fail = (e) => { clearTimeout(timer); self.socket.destroy(); reject(e); };
      const timer = setTimeout(() => fail(new Error('MQTT connect timed out')), timeoutMs);
      const hello = () => {
        if (tlsCheck) { try { tlsCheck(self.socket); } catch (e) { return fail(e); } }
        const flags = 2 | (username ? 0x80 : 0) | (password ? 0x40 : 0);
        const parts = [str('MQTT'), Buffer.from([4, flags, 0, 30]), str(clientId || `ariadne-${process.pid}-${Date.now() % 1e6}`)];
        if (username) parts.push(str(username));
        if (password) parts.push(str(password));
        self.socket.write(packet(0x10, Buffer.concat(parts)));
      };
      // The printer's certificate is self-signed, so tlsCheck compares it with the pinned one before the code is sent.
      self.socket = tlsCheck
        ? tls.connect({ host, port, rejectUnauthorized: false }, hello)
        : net.connect({ host, port }, hello);
      self.socket.on('error', (e) => { fail(new Error(`MQTT: ${e.code || e.message}`)); });
      self.socket.on('close', () => { clearInterval(self.ping); self.closed = true; fail(new Error('MQTT connection closed')); self.emit('close'); });
      self.once('connack', (code) => {
        if (code) return fail(new Error(`MQTT login refused (code ${code})`));
        clearTimeout(timer);
        self.ping = setInterval(() => self.socket.write(Buffer.from([0xc0, 0])), 15000);
        self.ping.unref();
        resolve(self);
      });
      let buf = Buffer.alloc(0);
      self.socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          let len = 0, mul = 1, i = 1, b;
          do { if (i >= buf.length) return; b = buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128 && i < 5);
          if (buf.length < i + len) return;
          self.onPacket(buf[0], buf.subarray(i, i + len));
          buf = buf.subarray(i + len);
        }
      });
    });
  }

  onPacket(head, body) {
    const type = head >> 4;
    if (type === 2) this.emit('connack', body[1]);
    else if (type === 9) this.emit('suback', body[2]);
    else if (type === 3) {
      const tl = body.readUInt16BE(0), qos = (head >> 1) & 3;
      this.emit('message', body.toString('utf8', 2, 2 + tl), Buffer.from(body.subarray(2 + tl + (qos ? 2 : 0))), !!(head & 1));
    }
  }

  subscribe(topic) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('MQTT subscribe timed out')), 8000);
      this.once('suback', (c) => { clearTimeout(t); c === 0x80 ? reject(new Error('MQTT subscribe refused')) : resolve(); });
      this.socket.write(packet(0x82, Buffer.concat([Buffer.from([0, 1]), str(topic), Buffer.from([0])])));
    });
  }

  publish(topic, payload, { retain = false } = {}) {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('MQTT connection closed'));
      this.socket.write(packet(0x30 | (retain ? 1 : 0), Buffer.concat([str(topic), body])), (e) => (e ? reject(e) : resolve()));
    });
  }

  end() { clearInterval(this.ping); this.socket.end(Buffer.from([0xe0, 0])); }
}
