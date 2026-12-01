import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { deleteObject, objectKey, ossConfigured, presignGet, putObject } from '../media/oss.ts';
export const mediaConfigured = () => ossConfigured() || !!publicBase();
export const mediaReason = '需要配置阿里云 OSS（OSS_*）或公网地址（PUBLIC_BASE_URL）';

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export function publicBase() {
  try {
    const url = new URL(process.env.PUBLIC_BASE_URL ?? '');
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash)
      return url.href.replace(/\/+$/, '');
  } catch { /* 未配置有效的公网地址 */ }
}
export class PublicMedia {
  private entries: Record<string, { mime: string; expiresAt: number }> = Object.create(null);
  private dir: string;
  private index: string;
  private timer?: NodeJS.Timeout;
  constructor(dataDir: string) {
    this.dir = join(dataDir, 'public-media');
    this.index = join(this.dir, 'index.json');
    mkdirSync(this.dir, { recursive: true });
    if (existsSync(this.index)) this.entries = JSON.parse(readFileSync(this.index, 'utf8'));
    for (const name of readdirSync(this.dir))
      if (tokenPattern.test(name) && !this.entries[name]) rmSync(join(this.dir, name));
    this.sweep();
  }
  private save() {
    writeFileSync(this.index + '.tmp', JSON.stringify(this.entries));
    renameSync(this.index + '.tmp', this.index);
  }
  private sweep() {
    clearTimeout(this.timer);
    let next = Infinity, changed = false;
    for (const [token, entry] of Object.entries(this.entries)) {
      if (tokenPattern.test(token) && entry.expiresAt > Date.now()) next = Math.min(next, entry.expiresAt);
      else {
        if (tokenPattern.test(token)) rmSync(join(this.dir, token), { force: true });
        delete this.entries[token];
        changed = true;
      }
    }
    if (changed) this.save();
    if (Number.isFinite(next)) this.timer = setTimeout(() => this.sweep(), Math.max(1,next-Date.now())).unref();
  }
  async publishMedia(buffer: Buffer, mime: string) {
    if (ossConfigured()) {
      const key = objectKey(mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]);
      await putObject(key, buffer, mime);
      return {key, url: presignGet(key), expiresAt: Date.now() + 3600000, release: () => deleteObject(key)};
    }
    const base = publicBase();
    if (!base) throw new Error(mediaReason);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 3600000;
    writeFileSync(join(this.dir, token), buffer, {flag:'wx', mode:0o600});
    this.entries[token] = {mime, expiresAt};
    this.save();
    this.sweep();
    return {url: base + '/media/' + token, expiresAt};
  }
  get(token: string) {
    if (!tokenPattern.test(token)) return;
    const entry = this.entries[token];
    if (!entry) return;
    if (entry.expiresAt <= Date.now()) { this.sweep(); return; }
    return {mime:entry.mime, data:readFileSync(join(this.dir,token))};
  }
}
