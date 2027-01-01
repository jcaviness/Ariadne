import { readdirSync, readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './util.js';

const BOX = ['Pending', 'Inbox', 'Sliced', 'Done'];
// The two pages Ariadne itself keeps at the top of the print folder, for whoever sends jobs.
const PAGES = ['STATUS.txt', 'AGENTS.md'];
const page = (name) => { if (!PAGES.includes(name)) throw new Error('unknown page'); return name; };
const check = (box) => { if (!BOX.includes(box)) throw new Error('unknown folder'); };
const cleanText = (b) => Buffer.from(b.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/[\u201c\u201d]/g, '"'));

// A plain folder with Inbox, Sliced and Done inside. Used for tests and for a synced copy.
export class LocalStore {
  constructor(dir) { if (!dir) throw new Error('ARIADNE_LOCAL_DIR is not set'); this.dir = dir; BOX.forEach((b) => mkdirSync(join(dir, b), { recursive: true })); }
  async list(box) { check(box); return readdirSync(join(this.dir, box), { withFileTypes: true }).filter((f) => f.isFile()).map((f) => ({ name: f.name, path: f.name })); }
  async read(box, f) { check(box); return readFileSync(join(this.dir, box, f.path)); }
  async put(box, name, data) { check(box); writeFileSync(join(this.dir, box, name), data); }
  async page(name, data) { const to = join(this.dir, page(name)); writeFileSync(`${to}.new`, data); renameSync(`${to}.new`, to); }
  async archive(f, prefix) {
    const fromBox = existsSync(join(this.dir, 'Inbox', f.path)) ? 'Inbox' : existsSync(join(this.dir, 'Pending', f.path)) ? 'Pending' : 'Inbox';
    let to = join(this.dir, 'Done', `${prefix}_${f.path}`);
    if (existsSync(to)) to += `.${Date.now()}`;
    renameSync(join(this.dir, fromBox, f.path), to);
  }
}

// Google Drive through rclone, which keeps the sign-in in its own config on the server.
export class RcloneStore {
  constructor({ remote, rootFolderId }, bin = 'rclone') {
    if (!/^[A-Za-z0-9_-]+$/.test(remote)) throw new Error('ARIADNE_RCLONE_REMOTE is not set');
    this.remote = remote; this.bin = bin;
    this.flags = ['--drive-export-formats', 'txt', ...(rootFolderId ? ['--drive-root-folder-id', rootFolderId] : [])];
  }
  async rc(args, input) {
    const r = await run(this.bin, [...args, ...this.flags], { input, timeoutMs: 180000 });
    if (r.code !== 0) throw new Error(`Drive ${args[0]} failed (code ${r.code})`);
    return r.stdout;
  }
  async list(box) {
    check(box);
    const items = JSON.parse((await this.rc(['lsjson', '--files-only', `${this.remote}:${box}`])).toString() || '[]');
    // A .scad or .json pasted into Drive becomes a Google Doc, which rclone lists with ".txt" added.
    return items.map((f) => ({ path: f.Path, name: f.Path.replace(/\.(scad|json)\.txt$/i, '.$1'), doc: /\.(scad|json)\.txt$/i.test(f.Path) }));
  }
  async read(box, f) { check(box); const b = await this.rc(['cat', `${this.remote}:${box}/${f.path}`]); return f.doc ? cleanText(b) : b; }
  async put(box, name, data) { check(box); await this.rc(['rcat', `${this.remote}:${box}/${name}`], data); }
  async page(name, data) { await this.rc(['rcat', `${this.remote}:${page(name)}`], data); }
  async archive(f, prefix) { await this.rc(['moveto', `${this.remote}:Inbox/${f.path}`, `${this.remote}:Done/${prefix}_${f.path}`]); }
}

export const openStore = (cfg) => (cfg.storage.kind === 'local' ? new LocalStore(cfg.storage.dir) : new RcloneStore(cfg.storage));
