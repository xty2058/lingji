import { PublicMedia, mediaConfigured, mediaReason } from './public-media.ts';
import { ModelHttpError } from '../detail/errors.ts';
import { registry, identify, type VersionRegistry } from '../metrics/registry.ts';
import { bitmapPng } from './bitmap.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { classify, ModelFormatError, ModelRefusalError } from '../detail/errors.ts';
import { checkDraft } from './draft-check.ts';
import { copyFirst } from './draft-copy.ts';
import { canQuery, LostResultError, PollTimeoutError, configured, processJob, queryable, suggest } from './providers.ts';
import { browser, edits, names, problem, type FileInfo, type Run, type Tool } from './types.ts';
import { decode, validate } from './validation.ts';

function suggestions(tool: Tool, note: string): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (tool === 'change-background') params.prompt = note.replace(/^.*?换成/, '').slice(0, 200);
  if (tool === 'image-to-video') {
    params.prompt = note.slice(0, 500);
    if (/10\s*秒/.test(note)) params.duration = 10;
  }
  if (tool === 'expand') {
    for (const m of note.matchAll(/([上下左右]+)[方各向扩展\s]*(\d+(?:\.\d+)?)\s*倍/g)) {
      for (const [key, side] of Object.entries({top:'上', bottom:'下', left:'左', right:'右'}))
        if (m[1].includes(side) && +m[2] >= 1 && +m[2] <= 2) params[key] = +m[2];
    }
  }
  if (tool === 'pose-variation' || tool === 'garment-detail') {
    const poses = tool === 'pose-variation';
    params[poses ? 'poses' : 'details'] = (poses ? ['正面站立','侧身回望','叉腰','行走'] : ['领口','袖口','拉链','面料纹理','下摆']).filter(s => note.includes(s)).slice(0, 3);
  }
  return params;
}

function interruptedBilling(run:Run) {
  for (const job of run.jobs) if (!job.done && !job.started) job.billed = 'no';
  return run.jobs.some(job=>job.done ? job.billed === 'unknown' : job.started) ? 'unknown' : 'no';
}

export class ToolService {
  private metrics: VersionRegistry;
  private register(run: Run, at: string) {
    if (!run.outputs.length && !run.result) return;
    let group = this.metrics.lookup({visitorId:run.visitorId,kind:'tool',taskId:run.id})?.group;
    if (!group && !browser.has(run.tool) && run.inputs?.length) {
      const file = join(this.root,run.id,run.inputs[0].file);
      if (existsSync(file)) group = JSON.stringify([run.tool,createHash('sha256').update(readFileSync(file)).digest('hex')]);
    }
    identify(this.metrics,run,'tool',run.createdAt || at,0,undefined,run.tool,group);
  }

  media: PublicMedia;
  root: string;
  mock: boolean;
  deletedSlots: {id:string; chatId:string; visitorId:string; createdAt:string}[] = [];
  records = new Map<string, Run>();
  worker: typeof processJob;
  constructor(dataDir: string, mock = process.env.TOOLS_MOCK === '1', worker = processJob) {
    this.media = new PublicMedia(dataDir);
    this.metrics = registry(dataDir);
    this.root = join(dataDir, 'tool-runs');
    this.mock = mock;
    this.worker = worker;
    mkdirSync(this.root, { recursive: true });
    for (const id of readdirSync(this.root)) {
      const file = join(this.root, id, 'run.json');
      const slot = join(this.root,id,'deleted.json');
      if (existsSync(slot)) {
        try { this.deletedSlots.push(JSON.parse(readFileSync(slot,'utf8'))); } catch { console.warn('[bff] 损坏的任务占位',id); }
        continue;
      }
      if (!existsSync(file)) continue;
      let run: Run;
      try {
        run = JSON.parse(readFileSync(file, 'utf8'));
        if (!run || run.id !== id || typeof run.createdAt !== 'string' || typeof run.visitorId !== 'string' ||
            !Array.isArray(run.outputs) || !run.outputs.every(f => f && typeof f === 'object')) throw new Error();
        run.jobs ??= [];
        run.inputs ??= [];
        if (!Array.isArray(run.jobs) || !run.jobs.every(j => j && typeof j.label === 'string') ||
            !Array.isArray(run.inputs) || !run.inputs.every(f => f && typeof f.file === 'string')) throw new Error();
      } catch { console.warn('[bff] 跳过损坏的素材记录', id); continue; }
      if (run.status === 'succeeded' && !browser.has(run.tool) && run.jobs?.some(j => !j.done || j.failure)) {
        run.status = queryable(run) ? 'interrupted' : run.jobs.some(j => !j.done) ? 'uncertain' : 'failed';
        if (run.status !== 'failed') run.error = {message:run.error?.message ?? '部分结果待取回',billed:interruptedBilling(run)};
      }
      this.records.set(id, run);
      this.register(run, run.createdAt);
      if (run.status === 'running') {
        run.status = queryable(run) ? 'interrupted' : 'uncertain';
        run.error = { message: '服务重启，处理已中断。', billed: interruptedBilling(run) };
        this.save(run);
      }
    }
  }
  catalog() {
    return Object.keys(names).map((id) => ({ id, ...(id === 'detail-draft' ? {copyFirst:copyFirst()} : {}), configured: configured(id as Tool), reason: id === 'try-on' && !configured('try-on') ? '需要可灵 Kling Image 4.0（IMAGE_MODEL=kling-4.0），或配置阿里云 OSS（OSS_*）/ 公网地址（PUBLIC_BASE_URL）' : undefined, mock: this.mock }));
  }
  list(visitor: string, tool?: string | null) {
    return [...this.records.values()]
      .filter((r) => r.status !== 'draft' && r.visitorId === visitor && (!tool || r.tool === tool))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  get(visitor: string, id: string) {
    const run = this.records.get(id);
    if (!run || run.visitorId !== visitor) return problem(404, '记录不存在');
    return run;
  }
  private save(run: Run) {
    const file = join(this.root, run.id, 'run.json');
    run.updatedAt = new Date().toISOString();
    writeFileSync(file + '.tmp', JSON.stringify(run));
    renameSync(file + '.tmp', file);
    this.register(run, run.updatedAt);
  }
  private store(run: Run, name: string, data: Buffer, mime: string, label?: string): FileInfo {
    const file = name + '.' + mime.split('/')[1];
    writeFileSync(join(this.root, run.id, file), data);
    return { file, mime, label };
  }
  sourceImages(run: Run, preferOutputs = false) {
    const results = preferOutputs ? run.outputs.filter(f => f.mime.startsWith("image/")) : [];
    return (results.length ? results : run.inputs).map(i => readFileSync(join(this.root, run.id, i.file)));
  }
  async draft(chat: {chatId: string; visitorId: string}, args: Record<string, unknown>, load: () => Promise<Buffer[]>) {
    const { toolCallId, imageSource } = args;
    if (typeof toolCallId !== 'string' || !toolCallId || typeof imageSource !== 'string' || !imageSource.trim())
      return problem(400, '请说明图片来源');
    const tool = args.tool as Tool;
    if (!Object.hasOwn(names, tool)) return problem(400, '未知素材工具');
    const existing = () => [...this.records.values()].find(r => r.chatId === chat.chatId && r.visitorId === chat.visitorId && r.toolCallId === toolCallId);
    const found = existing();
    if (found) return found;
    const buffers = await load();
    if (!buffers.length) return problem(400, '没有找到输入图片，请上传图片或指定有商品图的任务编号');
    const images = await Promise.all(buffers.map(async data => {
      const { format } = await sharp(data).metadata();
      return decode('data:image/' + format + ';base64,' + data.toString('base64'), tool === 'detail-draft' || tool === 'upscale' ? tool : undefined);
    }));
    const duplicate = existing();
    if (duplicate) return duplicate;
    const now = new Date().toISOString();
    const note = typeof args.note === 'string' ? args.note.trim() : '';
    const run: Run = { id: randomUUID(), visitorId: chat.visitorId, chatId: chat.chatId, toolCallId, imageSource, tool, note, params: suggestions(tool, note),
      mock: this.mock, status: 'draft', createdAt: now, updatedAt: now, inputs: [], outputs: [], jobs: [] };
    mkdirSync(join(this.root, run.id));
    try {
      run.inputs = images.map((img,i) => this.store(run, 'source-' + i, img.data, img.mime));
      this.save(run);
    } catch (err) {
      rmSync(join(this.root, run.id), { recursive: true, force: true });
      throw err;
    }
    this.records.set(run.id, run);
    return run;
  }
  async confirm(visitor: string, id: string, body: any) {
    const draft = this.get(visitor, id);
    if (!draft.toolCallId) return problem(409, '该记录没有待确认卡片');
    if (draft.status !== 'draft') return draft;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(400, '请提供最终参数');
    const images = body.images ?? this.sourceImages(draft).map((data,i) => 'data:' + draft.inputs[i].mime + ';base64,' + data.toString('base64'));
    return this.submit(visitor, { ...body, images, tool: draft.tool }, draft, body.images === undefined);
  }
  create(visitorId: string, body: unknown) {
    return this.submit(visitorId, body);
  }
  private async submit(visitorId: string, body: unknown, draft?: Run, reuseInputs = false) {
    const { tool, params, labels, inputs, outputs } = await validate(body);
    if (!this.mock && !configured(tool)) problem(409, '该工具尚未配置');
    if (draft && this.get(visitorId, draft.id).status !== 'draft') return this.get(visitorId, draft.id);
    const now = new Date().toISOString();
    const run: Run = {
      ...draft,
      id: draft?.id ?? randomUUID(),
      visitorId,
      tool,
      params,
      mock: this.mock,
      status: browser.has(tool) ? 'succeeded' : 'running',
      createdAt: draft?.createdAt ?? now,
      updatedAt: now,
      inputs: [],
      outputs: [],
      jobs: labels.map((label) => ({ label, requestId: randomUUID() })),
    };
    if (!draft) mkdirSync(join(this.root, run.id));
    try {
      if (draft && reuseInputs && !['try-on','upscale','detail-draft'].includes(tool)) run.inputs = draft.inputs;
      else for (const img of inputs)
        run.inputs.push(this.store(run, 'in-' + run.inputs.length, img.data, img.mime));
      for (const img of outputs)
        run.outputs.push(this.store(run, 'out-' + run.outputs.length, img.data, img.mime));
      this.save(run);
    } catch (err) {
      if (!draft) rmSync(join(this.root, run.id), { recursive: true, force: true });
      throw err;
    }
    this.records.set(run.id, run);
    if (!browser.has(tool)) this.launch(run, false);
    return run;
  }
  action(visitor: string, id: string, action: 'resume' | 'retry') {
    const run = this.get(visitor, id);
    if (this.mock && !run.mock) problem(409, '演示模式下不能操作真实任务');
    const wasInterrupted = run.status === 'interrupted';
    if (action === 'retry') {
      if (!['failed', 'uncertain', 'interrupted'].includes(run.status)) problem(409, '当前状态不能重试');
      if (!run.mock && !configured(run.tool)) problem(409, '该工具尚未配置');
      if (run.tool === 'upscale') run.params.resolution ??= '2k';
      run.jobs = run.jobs.map(job => {
        if (job.done && !job.failure) return job;
        return {label: job.label, requestId: randomUUID()};
      });
    } else {
      if (!['interrupted', 'uncertain'].includes(run.status)) problem(409, '当前状态不能继续查询');
      if (!queryable(run)) {
        if (run.status === 'interrupted') {
          run.status = 'uncertain';
          run.error = { message: '没有可查询的上游任务号，请确认是否重试。', billed: interruptedBilling(run) };
          this.save(run);
          return run;
        }
        problem(409, '没有可查询的上游任务号，请核对计费后决定是否重试');
      }
    }
    run.status = 'running';
    if (wasInterrupted && action === 'retry') run.error = { message: '重新提交可能重复计费', billed: 'unknown' };
    else delete run.error;
    this.save(run);
    this.launch(run, action === 'resume');
    return run;
  }
  private launch(run: Run, resume: boolean) {
    void this.execute(run, resume).catch(() => {
      run.status = 'interrupted';
      run.error = { message: '本地处理或保存中断，请检查存储空间。', billed: 'unknown' };
      try {
        this.save(run);
      } catch {
        console.error('[bff] 素材工具记录写入失败', run.id);
      }
    });
  }
  private async execute(run: Run, resume: boolean) {
    const images = await Promise.all(
      run.inputs.map(async (i) => {
        const data = readFileSync(join(this.root, run.id, i.file));
        return i.mime === 'image/bmp' && (run.mock || !edits.has(run.tool)) ? bitmapPng(data) : data;
      }),
    );
    const errors: string[] = [];
    let unknown = false;
    for (const job of run.jobs) {
      if (job.done) {
        if (job.failure) { errors.push(job.failure); if (job.billed === "unknown") unknown = true; }
        continue;
      }
      if (resume && !canQuery(run, job)) {
        job.billed = job.started ? "unknown" : "no";
        if (job.started) unknown = true;
        errors.push(job.message || job.label + (job.started ? '：没有可查询的编号' : '：中断前尚未提交'));
        continue;
      }
      job.started = true;
      this.save(run);
      try {
        const product = await this.worker({ run, job, images, resume, media: this.media, save: () => this.save(run) });
        if ('result' in product) run.result = product.result;
        else {
          const data = product.video ? product.data : await sharp(product.data).png().toBuffer();
          if (run.tool === 'detail-draft' && !run.result) {
            run.result = {check:{error:'核对没有完成'}};
            if (!run.mock) {
              run.checkBillingNote = '自动核对使用文本模型，按文本服务用量单独计费';
              this.save(run); // 中断恢复时避免再次提交核对
              run.result = {check:await checkDraft(data, run.params, images)};
            }
          }
          run.outputs.push(
            this.store(
              run,
              'out-' + run.outputs.length,
              data,
              product.video ? 'video/mp4' : 'image/png',
              job.label,
            ),
          );
        }
        job.done = true;
        delete job.message;
      } catch (err) {
        const info = classify(err);
        const querying = !!job.taskId || resume;
        const definite =
          err instanceof ModelRefusalError ||
          (run.tool === 'image-test' && err instanceof ModelFormatError) ||
          (!querying && info.definite && info.code !== 'PROVIDER_UNREACHABLE');
        if (definite || err instanceof LostResultError) job.done = true;
        const unusable = run.tool === 'image-test' && err instanceof ModelFormatError;
        const message = unusable ?
          '测图结果格式无效。模型已调用，可能产生少量费用' : job.label + '：' + (err instanceof LostResultError || err instanceof PollTimeoutError ? err.message : info.message);
        job.message = message;
        job.billed = definite && !unusable ? 'no' : 'unknown';
        if (job.billed === 'unknown') unknown = true;
        if (job.done) job.failure = message;
        errors.push(message);
      }
      this.save(run);
    }
    const awaitingQuery = run.jobs.some(job => canQuery(run,job) && (job.taskId || resume || run.outputs.length));
    run.status = run.jobs.some(j => !j.done)
      ? (awaitingQuery ? 'interrupted' : 'uncertain')
      : run.jobs.some(j => j.failure) ? 'failed' : 'succeeded';
    if (errors.length) run.error = { message: errors.join('；'), billed: unknown ? 'unknown' : 'no' };
    if (!errors.length) delete run.error;
    this.save(run);
  }
  delete(visitor: string, id: string) {
    const run = this.get(visitor, id);
    if (run.status === 'running') problem(409, '进行中的记录不能删除');
    const dir = join(this.root,id);
    if (run.chatId) {
      const slot = {id, chatId:run.chatId, visitorId:visitor, createdAt:run.createdAt};
      writeFileSync(join(dir,'deleted.tmp'), JSON.stringify(slot));
      renameSync(join(dir,'deleted.tmp'),join(dir,'deleted.json'));
      this.deletedSlots.push(slot);
      for (const file of readdirSync(dir)) if (file !== 'deleted.json') rmSync(join(dir,file));
    } else rmSync(dir, { recursive: true });
    this.records.delete(id);
  }
  async file(visitor: string, id: string, group: 'inputs' | 'outputs', index: number, thumb: boolean) {
    const run = this.get(visitor, id),
      item = run[group][index];
    if (!item || (thumb && item.mime.startsWith('video/'))) return problem(404, '文件不存在');
    const path = join(this.root, id, item.file);
    if (!thumb) return { data: readFileSync(path), mime: item.mime, name: item.file };
    const cache = path + '.thumb.webp';
    if (!existsSync(cache)) {
      const source = item.mime === 'image/bmp' ? await bitmapPng(readFileSync(path)) : path;
      const bytes = await sharp(source)
        .resize(run.tool === 'detail-draft' && group === 'outputs' ? {width:480,height:640,fit:'cover',position:'north'} : { width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
        .webp()
        .toBuffer();
      this.get(visitor, id);
      writeFileSync(cache, bytes);
    }
    return { data: readFileSync(cache), mime: 'image/webp', name: item.file + '.webp' };
  }
  private pointRequests = new Map<string, number[]>();
  async points(body: any, visitor = '') {
    const now = Date.now();
    for (const [id, times] of this.pointRequests) if (times[times.length-1] <= now - 60_000) this.pointRequests.delete(id);
    const times = (this.pointRequests.get(visitor) ?? []).filter(t => t > now - 60_000);
    if (times.length >= 10) problem(429, '卖点建议请求过于频繁，请稍后再试');
    this.pointRequests.set(visitor, [...times, now]);
    if ([...String(body?.product ?? '')].length > 100 || [...String(body?.hints ?? '')].length > 300)
      problem(400, '商品名称最多 100 字，提示最多 300 字');
    if (!this.mock && !configured('image-test')) problem(409, '文本模型尚未配置');
    const image = await decode(body?.image);
    if ([body.product, body.hints].some((v) => v !== undefined && typeof v !== 'string'))
      problem(400, '商品名称和提示应为文本');
    try {
      return {
        points: await suggest(
          image.mime === 'image/bmp' ? await bitmapPng(image.data) : image.data,
          body.product ?? '',
          body.hints ?? '',
          this.mock,
        ),
        mock: this.mock,
      };
    } catch (err) {
      if (err instanceof ModelFormatError) throw Object.assign(new Error('卖点建议格式无效。模型已调用，可能产生少量费用'), {status:502,billed:'unknown'});
      return problem(502, classify(err).message);
    }
  }
}
