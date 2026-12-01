// 邀请码：谁能使用创作功能。
// invites.json 由管理命令（invite-cli.ts）写，服务只读；access.json 由服务写。两边不会互相覆盖。
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';

export interface InviteCode {
  code: string;            // 你设置的原文，展示用
  note: string;
  maxUses: number | null;  // 最多可以给多少位访客使用；null 表示不限
  disabled: boolean;
  createdAt: number;
}
interface Access { key: string; at: number }

export type RedeemResult = 'ok' | 'invalid' | 'full';

/** 比较时忽略首尾空格、大小写和全半角差异 */
export const normalize = (code: string) => code.normalize('NFKC').trim().toLowerCase();

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}
function writeJson(file: string, value: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  renameSync(tmp, file);
}

export function createInviteStore(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const codesFile = join(dataDir, 'invites.json');
  const accessFile = join(dataDir, 'access.json');

  // 邀请码文件可能被管理命令随时修改：按修改时间判断是否需要重新读取
  let cache: { mtime: number; codes: Record<string, InviteCode> } = { mtime: -1, codes: {} };
  const codes = (): Record<string, InviteCode> => {
    let mtime = 0;
    try { mtime = statSync(codesFile).mtimeMs; } catch { /* 还没有创建过邀请码 */ }
    if (mtime !== cache.mtime) cache = { mtime, codes: readJson(codesFile, {}) };
    return cache.codes;
  };
  const saveCodes = (next: Record<string, InviteCode>) => { writeJson(codesFile, next); cache.mtime = -1; };

  let access: Record<string, Access> = readJson(accessFile, {});
  const usesOf = (key: string) => Object.values(access).filter((a) => a.key === key).length;

  return {
    /** 访客当前是否有权使用：兑换过，且那个邀请码还在、没被停用 */
    isAuthorized(visitorId: string): boolean {
      const a = access[visitorId];
      const c = a && codes()[a.key];
      return !!c && !c.disabled;
    },

    redeem(visitorId: string, input: string): RedeemResult {
      const key = normalize(input);
      // 逐个做等长比较，不因为命中位置不同而泄露时间差
      let found: string | null = null;
      for (const k of Object.keys(codes())) if (safeEqual(k, key)) found = k;
      const c = found === null ? undefined : codes()[found];
      if (!c || c.disabled) return 'invalid';
      const already = access[visitorId]?.key === found;
      if (!already && c.maxUses !== null && usesOf(found!) >= c.maxUses) return 'full';
      if (!already) { access[visitorId] = { key: found!, at: Date.now() }; writeJson(accessFile, access); }
      return 'ok';
    },

    // ---- 以下给管理命令用 ----
    list(): (InviteCode & { uses: number })[] {
      access = readJson(accessFile, {});
      return Object.entries(codes()).map(([key, c]) => ({ ...c, uses: usesOf(key) })).sort((a, b) => a.createdAt - b.createdAt);
    },
    add(code: string, opts: { note?: string; maxUses?: number | null } = {}): 'added' | 'exists' {
      const key = normalize(code);
      if (!key) throw new Error('邀请码不能为空');
      const all = { ...codes() };
      if (all[key]) return 'exists';
      all[key] = { code: code.trim(), note: opts.note ?? '', maxUses: opts.maxUses ?? null, disabled: false, createdAt: Date.now() };
      saveCodes(all);
      return 'added';
    },
    update(code: string, patch: Partial<Pick<InviteCode, 'disabled' | 'maxUses' | 'note'>>): boolean {
      const key = normalize(code);
      const all = { ...codes() };
      if (!all[key]) return false;
      all[key] = { ...all[key], ...patch };
      saveCodes(all);
      return true;
    },
    remove(code: string): boolean {
      const key = normalize(code);
      const all = { ...codes() };
      if (!all[key]) return false;
      delete all[key];
      saveCodes(all);
      return true;
    },
  };
}

/** 简单的失败次数限流：窗口内失败超过上限就拒绝，防止穷举邀请码。只存在内存里。 */
export function createAttemptLimiter(max: number, windowMs: number) {
  const fails = new Map<string, number[]>();
  const recent = (key: string, now: number) => (fails.get(key) ?? []).filter((t) => now - t < windowMs);
  return {
    blocked(keys: string[], now = Date.now()) { return keys.some((k) => recent(k, now).length >= max); },
    fail(keys: string[], now = Date.now()) {
      for (const k of keys) fails.set(k, [...recent(k, now), now]);
      if (fails.size > 10_000) for (const [k, v] of fails) if (v.every((t) => now - t >= windowMs)) fails.delete(k);
    },
  };
}
