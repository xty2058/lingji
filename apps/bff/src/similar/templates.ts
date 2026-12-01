import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMedia } from '../clip/media.ts';
import type { TextModel } from '../detail/models.ts';
import { NotConfiguredError } from '../detail/errors.ts';

interface Item { id: string; title: string; tag: string; duration: string; video: string }
interface Shot { index: number; role: string; description: string }
export interface Template extends Omit<Item, 'video'> { ratio: string; shots: Shot[]; style: string; mock: boolean }
export interface Reference { inspirationId: string; title: string; template: Template | null }
const web = new URL('../../../web/', import.meta.url);
const items: Item[] = JSON.parse(readFileSync(new URL('src/mock/inspirations.json', web), 'utf8'));
export function problem(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }
export function lookup(id: string) { return items.find(item => item.id === id) ?? problem(404, '灵感不存在'); }

async function frames(item: Item) {
  const dir = process.env.INSPIRATION_VIDEO_DIR || fileURLToPath(new URL('public/brand/inspiration-video/', web));
  const file = join(dir, basename(item.video));
  await access(file).catch(() => problem(404, '灵感视频文件不存在'));
  const bin = process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    const { durationSec, width, height } = await createMedia(bin, false).probe(file);
    const images: Buffer[] = [];
    for (let i = 0; i < 6; i++) {
      const { stdout } = await promisify(execFile)(bin, ['-v','error','-ss', String(durationSec * (i + 0.5) / 6), '-i', file, '-frames:v','1','-vf','scale=480:-2','-f','image2pipe','-c:v','png','-'], { encoding: 'buffer', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
      if (!stdout.length) throw new Error();
      images.push(stdout);
    }
    const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
    const d = gcd(width, height);
    return { images, ratio: `${width/d}:${height/d}` };
  } catch (e) { return problem(503, (e as Error).message.includes('没有安装') ? '服务器没有安装 ffmpeg' : '无法从灵感视频抽取镜头'); }
}

function structure(value: unknown) {
  const v = value as { style?: string; shots?: Shot[] } | null;
  if (typeof v?.style !== 'string' || !v.style.trim() || !Array.isArray(v.shots) || v.shots.length < 3) problem(502, '无法解析模型返回的镜头结构');
  const shots = v.shots.slice(0,6).map((s, i) => {
    if (typeof s?.role !== 'string' || !s.role.trim() || typeof s.description !== 'string' || !s.description.trim()) problem(502, '镜头内容不完整');
    return { index: i+1, role: s.role.trim().slice(0,12), description: Array.from(s.description.trim()).slice(0,30).join('') };
  });
  return { shots, style: v.style.trim().slice(0,160) };
}
const openings: Record<string,string> = { 商品展示:'展示商品全貌', 剧情演绎:'用人物对话引出需求', 氛围剧情:'用环境空镜铺陈情绪', 爆款讲品:'提问引出商品卖点', 试用测评:'展示试用前的状态', 质感种草:'用光影表现产品质感' };

export const TEMPLATE_VERSION = 2;
/** 拆的是「怎么拍、怎么讲」，不是「拍了什么」：参考视频里的具体商品、品牌、型号一律写成「商品」，否则成片会照着画参考视频的商品（2026-11-26 实测出现过）。 */
export const TEMPLATE_PROMPT = '按六张顺序视频帧总结镜头结构与讲法，只描述镜头类型、景别、动作、节奏和讲解方式。视频里出现的具体商品、品牌、型号、包装和道具一律只称为「商品」，不要写出名称和外观。返回 JSON：shots 数组含3至6项，每项含 role 和不超过30字的 description；style 为一句整体风格，同样不提具体商品和品牌。';

export class Templates {
  private failures = new Map<string, { until: number; error: unknown }>();
  private pending = new Map<string, Promise<Template>>();
  private dir: string;
  private text: TextModel;
  private mock: boolean;
  private sample: typeof frames;
  constructor(dataDir: string, text: TextModel, mock: boolean, sample = frames) {
    this.dir = join(dataDir,'inspiration-templates'); this.text = text; this.mock = mock; this.sample = sample;
  }
  get(id: string) {
    const item = lookup(id);
    const existing = this.pending.get(id);
    if (existing) return existing;
    const failure = this.failures.get(id);
    if (failure && failure.until > Date.now()) return Promise.reject<Template>(failure.error);
    this.failures.delete(id);
    const result = this.loadWithCooldown(item).catch(error => {
      if (!this.failures.has(id)) this.failures.set(id, {until: Date.now() + 600_000, error});
      throw error;
    }).finally(() => this.pending.delete(id));
    this.pending.set(id,result);
    return result;
  }
  private async loadWithCooldown(item: Item) {
    if (this.mock) return this.load(item);
    const path = join(this.dir, item.id + '.failure.json');
    const previous = await readFile(path, 'utf8').then(raw => JSON.parse(raw)).catch(() => null);
    if (previous?.until > Date.now() && typeof previous.message === 'string' && Number.isInteger(previous.status)) {
      this.failures.set(item.id, {until:previous.until, error:Object.assign(new Error(previous.message), {status:previous.status})});
      return problem(previous.status, previous.message);
    }
    try { return await this.load(item); }
    catch (error) {
      const status = (error as {status?:number}).status;
      if (status && error instanceof Error) {
        const failure = {status, message:error.message, until:Date.now()+600_000};
        try {
          await mkdir(this.dir,{recursive:true});
          await writeFile(path+'.tmp',JSON.stringify(failure));
          await rename(path+'.tmp',path);
        } catch { console.warn('[bff] 无法保存灵感拆解冷却时间',item.id); }
      }
      throw error;
    }
  }
  async cached(id: string): Promise<Template | null> {
    lookup(id);
    try {
      const t = JSON.parse(await readFile(join(this.dir,id+'.json'),'utf8'));
      // version 2 起拆解不再写参考视频里的商品和品牌；旧缓存会让成片照着画参考视频的商品，作废重拆
      if (t.id === id && t.mock === this.mock && t.version === TEMPLATE_VERSION) return { ...t, ...structure(t) };
    } catch { /* 缓存未命中 */ }
    return null;
  }
  private async load({ id,title,tag,duration,video }: Item): Promise<Template> {
    const base = { id,title,tag,duration };
    if (this.mock) return { ...base, ratio:'9:16', mock:true, ...structure({ style:tag, shots:[['开场',openings[tag] || '商品亮相'],['细节','特写呈现核心卖点'],['场景','展示实际使用过程'],['结尾','总结使用体验']].map(([role,description]) => ({role,description})) }) };
    const cached = await this.cached(id);
    if (cached) return cached;
    const { images, ratio } = await this.sample({ ...base,video });
    let raw;
    try { raw = await this.text.structured({ task:'inspiration', images, timeoutMs:90000, input:{title,tag}, system:TEMPLATE_PROMPT }); }
    catch (e) { return problem(e instanceof NotConfiguredError ? 503 : 502, e instanceof NotConfiguredError ? '看图模型尚未配置' : '看图模型请求失败或返回格式无法解析'); }
    const template = { ...base, ratio, mock:false, version:TEMPLATE_VERSION, ...structure(raw) };
    await mkdir(this.dir,{recursive:true});
    const path = join(this.dir,id+'.json');
    await writeFile(path+'.tmp',JSON.stringify(template)); await rename(path+'.tmp',path);
    return template;
  }
}
