import { closeSync, fstatSync, openSync, readSync, appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { adoptionWindow } from './weekly.ts';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const kinds = ['product-detail', 'product-video', 'live-clip', 'tool'] as const;
export type Kind = typeof kinds[number];
type Identity = { visitorId: string; kind: Kind; taskId: string; index?: number; toolId?: string; group?: string };
export type Version = Identity & { versionId: string; chainId: string; seq: number; revision: number; createdAt: string };
export type Event = { at: string; visitorId: string; versionId: string; event: 'export' | 'apply' | 'rollback'; detail: string };
function key(i: Identity) {
  return JSON.stringify([i.visitorId, i.kind, i.taskId, i.kind === 'live-clip' ? i.index : null]);
}
function rows<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const result: T[] = [];
  for (const [index,line] of readFileSync(path,'utf8').split('\n').entries()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (!row || typeof row.versionId !== 'string' || typeof row.visitorId !== 'string') throw new Error();
      if (path.endsWith('versions.jsonl')) {
        if (!kinds.includes(row.kind) || typeof row.taskId !== 'string' || typeof row.chainId !== 'string' ||
            !Number.isInteger(row.seq) || !Number.isFinite(Date.parse(row.createdAt))) throw new Error();
      } else if (!['apply','rollback','export'].includes(row.event) || !Number.isFinite(Date.parse(row.at))) throw new Error();
      result.push(row);
    } catch { console.warn('[metrics] 跳过损坏的日志行', path, index+1); }
  }
  return result;
}
function appendRow(path: string, row: Version | Event) {
  const fd = openSync(path,'a+');
  try {
    const size = fstatSync(fd).size;
    const last = Buffer.alloc(1);
    if (size) readSync(fd,last,0,1,size-1);
    appendFileSync(fd,(size && last[0] !== 10 ? '\n' : '') + JSON.stringify(row) + '\n');
  } finally { closeSync(fd); }
}
export class VersionRegistry {
  private dir: string;
  private current = new Map<string, Version>();
  private applied = new Set<string>();
  private ids = new Set<string>();
  constructor(dataDir: string) {
    this.dir = join(dataDir, 'metrics');
    mkdirSync(this.dir, { recursive: true });
    for (const v of this.versions()) {
      this.current.set(key(v), v);
      this.ids.add(v.versionId);
    }
    for (const e of this.events()) {
      if (e.event !== 'export') this.applied.add(JSON.stringify([e.event,e.visitorId, e.versionId, e.detail]));
    }
  }
  versions() { return rows<Version>(join(this.dir, 'versions.jsonl')); }
  events() { return rows<Event>(join(this.dir, 'events.jsonl')); }
  lookup(i: Identity) { return this.current.get(key(i)); }
  register(i: Identity, createdAt: string, revision = 0, seq = 1) {
    const old = this.lookup(i);
    if (i.group) {
      const changed = !old || old.group !== i.group || old.createdAt !== createdAt;
      if (changed) {
        const versionId = old?.versionId ?? this.newId();
        const entry = {...i, versionId, chainId:key(i), seq:1, revision, createdAt};
        const related = [...this.current.values()].filter(v => key(v) !== key(i) &&
          v.visitorId === i.visitorId && v.kind === i.kind && v.group === i.group);
        related.push(entry);
        related.sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.taskId.localeCompare(b.taskId));
        let previous: Version | undefined;
        for (const row of related) {
          const linked: boolean = !!previous && Date.parse(row.createdAt)-Date.parse(previous.createdAt) <= adoptionWindow()*3600000;
          const next: Version = {...row, chainId:linked ? previous!.chainId : key(row), seq:linked ? previous!.seq+1 : 1};
          if (row === entry || row.chainId !== next.chainId || row.seq !== next.seq) this.save(next);
          previous = next;
        }
        return this.lookup(i)!;
      }
      seq = old.seq;
    }
    const chainId = old?.chainId ?? key(i);
    if (old && (old.seq > seq || old.seq === seq && old.revision >= revision)) return old;
    let versionId = old?.versionId;
    if (!old || old.seq !== seq) {
      versionId = this.newId();
    }
    const v = { ...i, chainId, seq, revision, versionId: versionId!, createdAt: old?.seq === seq ? old.createdAt : createdAt };
    this.save(v);
    return v;
  }
  private newId() {
    let id: string;
    do { id = 'LJ-' + randomBytes(4).toString('hex').toUpperCase(); } while (this.ids.has(id));
    return id;
  }
  private save(v: Version) {
    appendRow(join(this.dir,'versions.jsonl'),v);
    this.current.set(key(v),v);
    this.ids.add(v.versionId);
  }
  record(e: Event) {
    // 应用记录有事务 ID，启动恢复和实时写入使用同一个键。每次下载独立记录。
    const key = JSON.stringify([e.event,e.visitorId, e.versionId, e.detail]);
    if (e.event !== 'export' && this.applied.has(key)) return;
    appendRow(join(this.dir,'events.jsonl'),e);
    if (e.event !== 'export') this.applied.add(key);
  }
}
const stores = new Map<string, VersionRegistry>();
export function registry(dir: string) {
  if (!stores.has(dir)) stores.set(dir, new VersionRegistry(dir));
  return stores.get(dir)!;
}
const labels = new WeakMap<object, Map<number, () => string>>();
export function label(run: object, index?: number) {
  const values = labels.get(run);
  return index === undefined ? [...values?.values() ?? []].map(get => get()).join('、') : values?.get(index)?.();
}
export function identify(store: VersionRegistry, run: { visitorId: string; id: string }, kind: Kind, at: string, revision = 0, index?: number, toolId?: string, group?: string) {
  const v = store.register({ visitorId: run.visitorId, taskId: run.id, kind, index, toolId, group }, at, revision);
  if (!labels.has(run)) labels.set(run, new Map());
  labels.get(run)!.set(index ?? 0, () => v.versionId + ' · v' + (store.lookup(v)?.seq ?? v.seq));
}
