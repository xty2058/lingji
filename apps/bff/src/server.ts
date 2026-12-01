import { trackDownload } from './metrics/export.ts';
import { registry } from './metrics/registry.ts';
import { weeklyAdoption, adoptionWindow } from './metrics/weekly.ts';
import { FileShopStore, seedImages, type ShopStore } from './shop/store.ts';
import { shopAssets } from './shop/assets.ts';
// 灵机 BFF：浏览器只和这里通信，这里再去驱动 dsh。
// 对外只开放灵机需要的几个动作，不透传 dsh 的任意接口。
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { statSync, createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DeliveryService } from './delivery/service.ts';
import { MockDeliverySource } from './delivery/source.ts';
import { ownsCompletedContent } from './delivery/ownership.ts';
import { config } from './config.ts';
import { startDsh } from './dsh-process.ts';
import { DshClient } from './dsh-client.ts';
import { TurnTranslator, type UIPart } from './translate.ts';
import { store } from './store.ts';
import { viewChatList } from './chat-list.ts';
import { loadAttachment, loadHistory, loadRecentImages } from './history.ts';
import { createMockText, createModels } from './detail/models.ts';
import { DetailService } from './detail/service.ts';
import { viewAssets, viewRun } from './detail/view.ts';
import { createVideoModel } from './video/provider.ts';
import { Templates } from './similar/templates.ts';
import { createSimilar } from './similar/create.ts';
import { estimateUnits } from './video/types.ts';
import { validSettings, VideoService } from './video/service.ts';
import { viewVideoAssets, viewVideoRun } from './video/view.ts';
import { createAsr } from './clip/asr.ts';
import { createMedia } from './clip/media.ts';
import { parseKeywords } from './clip/logic.ts';
import { ClipService } from './clip/service.ts';
import { viewClipAssets, viewClipRun } from './clip/view.ts';
import { createAttemptLimiter, createInviteStore } from './invite.ts';
import { buildDigest, handleTool, listTasks, taskSources } from './tasks.ts';

const FEATURES: Record<string, string> = { 'product-video': '商品成片', 'product-detail': '智能商详', 'live-clip': '直播切片' };
import { copyFirst, draftFields, generateCopy, validateCopy, warnings } from './tools/draft-copy.ts';
import { decode } from './tools/validation.ts';
import { problem as toolProblem } from './tools/types.ts';
import { ToolService } from './tools/service.ts';
import { viewRun as viewToolRun, viewToolAssets } from './tools/view.ts';
const metrics = registry(config.dataDir);
const toolService = new ToolService(config.dataDir);
const MAX_BODY_BYTES = 30 * 1024 * 1024;
const IDLE_TIMEOUT_MS = 120_000;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const invites = createInviteStore(config.dataDir);
const detailModels = createModels();
const details = new DetailService(config.dataDir, detailModels, {
  sizes: { hero: process.env.IMAGE_SIZE_HERO ?? '1024x1024', detail: process.env.IMAGE_SIZE_DETAIL ?? '1024x1536' },
});
if (detailModels.mock) console.log('[bff] 智能商详处于演示模式（DETAIL_MOCK=1）：不调用真实模型，图片为占位图');
const videoModel = createVideoModel();
const templates = new Templates(config.dataDir, detailModels.text, process.env.VIDEO_MOCK === '1' || process.env.DETAIL_MOCK === '1');
const videos = new VideoService(config.dataDir, videoModel);
if (videoModel.mock) console.log('[bff] 商品成片处于演示模式：不调用真实模型，视频为本机占位视频');
const clipMock = process.env.CLIP_MOCK === '1' || process.env.DETAIL_MOCK === '1';
const clips = new ClipService(config.dataDir, { asr: createAsr(clipMock), text: clipMock ? createMockText() : detailModels.text, media: createMedia(), mock: clipMock });
const assetsForShop = shopAssets(details, toolService);
const shop: ShopStore = new FileShopStore(config.dataDir, seedImages(), assetsForShop.resolve, assetsForShop.full);
const delivery = new DeliveryService(config.dataDir, new MockDeliverySource(), (visitorId, content) => ownsCompletedContent(content, { details: details.listByVisitor(visitorId), videos: videos.listByVisitor(visitorId), clips: clips.listByVisitor(visitorId) }));
// 启动时清一次，之后每小时清一次过期的录像原文件和没传完的上传
const sweepClips = () => {
  try {
    const r = clips.sweep();
    if (r.sources + r.uploads > 0) console.log(`[bff] 清理了 ${r.sources} 个过期录像、${r.uploads} 个没传完的上传，腾出 ${(r.freedBytes / 1024 / 1024).toFixed(0)} MB`);
  } catch (err) { console.error('[bff] 清理录像失败：', (err as Error).name); }
};
sweepClips();
setInterval(sweepClips, 3_600_000).unref();
if (clipMock) console.log('[bff] 直播切片处于演示模式：不调用语音识别和大模型，字幕和片段是编的；裁剪是真实的');
// 同一 IP 或同一访客，10 分钟内最多输错 8 次
const redeemLimiter = createAttemptLimiter(8, 10 * 60_000);

let dsh: DshClient;

// ---------- 小工具 ----------

function visitorOf(req: IncomingMessage, res: ServerResponse): string {
  const m = /(?:^|;\s*)lj_vid=([A-Za-z0-9-]{36})/.exec(req.headers.cookie ?? '');
  if (m) return m[1];
  const id = randomUUID();
  res.appendHeader('Set-Cookie', `lj_vid=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`);
  return id;
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('请求内容过大'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('请求不是合法的 JSON'), { status: 400 }); }
}

/** 把前端最后一条用户消息转成 dsh 的消息内容。 */
function toDshContent(message: any, feature: string | undefined) {
  const content: any[] = [];
  const parts: any[] = Array.isArray(message?.parts) ? message.parts : [];
  const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n').trim();
  for (const p of parts) {
    if (p.type !== 'file' || typeof p.url !== 'string') continue;
    const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(p.url);
    if (m) content.push({ type: 'image', mediaType: m[1], data: m[2], ...(p.filename ? { name: String(p.filename).slice(0, 120) } : {}) });
  }
  const label = feature && FEATURES[feature];
  const body = [label ? `[功能：${label}]` : '', text].filter(Boolean).join(' ');
  if (body) content.unshift({ type: 'text', text: body });
  return { content, text, imageCount: content.filter((c) => c.type === 'image').length };
}

// ---------- 对话 ----------

async function handleChat(req: IncomingMessage, res: ServerResponse, visitorId: string) {
  const body = await readJson(req);
  const chatId = String(body.id ?? '');
  if (!ID_RE.test(chatId)) return json(res, 400, { error: '会话 id 不合法' });
  const last = Array.isArray(body.messages) ? body.messages.at(-1) : null;
  if (last?.role !== 'user') return json(res, 400, { error: '缺少用户消息' });
  const { content, text, imageCount } = toDshContent(last, typeof body.feature === 'string' ? body.feature : undefined);
  if (content.length === 0) return json(res, 400, { error: '消息内容为空' });

  let chat = store.get(chatId, visitorId);
  if (!chat) {
    if (store.exists(chatId)) return json(res, 404, { error: '会话不存在' });
    const created = await dsh.rpc<{ sessionId: string }>('session/create', { request: {} });
    const now = Date.now();
    chat = { chatId, visitorId, sessionId: created.sessionId, title: (text || `${imageCount} 张图片`).slice(0, 40), createdAt: now, updatedAt: now };
    store.put(chat);
  } else {
    store.touch(chatId);
  }
  const sessionId = chat.sessionId;

  // 把这个会话里各任务的最新情况带给 Agent（界面上不显示这段，读历史时会去掉）
  const digest = buildDigest(listTasks({ details, videos, clips, tools: toolService }, chat));
  if (digest) {
    const first = content.find((c) => c.type === 'text');
    if (first) first.text = `${digest}\n${first.text}`; else content.unshift({ type: 'text', text: digest });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'x-vercel-ai-ui-message-stream': 'v1',
  });
  const send = (part: UIPart) => res.write(`data: ${JSON.stringify(part)}\n\n`);

  const translator = new TurnTranslator();
  let finished = false;
  let closeStream: () => void = () => {};
  let idle: NodeJS.Timeout;

  const finish = (extra: UIPart[] = []) => {
    if (finished) return;
    finished = true;
    clearTimeout(idle);
    closeStream();
    for (const p of extra) send(p);
    res.write('data: [DONE]\n\n');
    res.end();
  };
  const bumpIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      dsh.rpc('session/cancel', { request: { sessionId } }).catch(() => {});
      finish([{ type: 'error', errorText: '等待回复超时，请重试' }]);
    }, IDLE_TIMEOUT_MS);
  };

  // 浏览器主动断开（用户点了停止，或关掉页面）：让 dsh 停止这一轮
  res.on('close', () => {
    if (finished) return;
    finished = true;
    clearTimeout(idle);
    closeStream();
    dsh.rpc('session/cancel', { request: { sessionId } }).catch(() => {});
  });

  send({ type: 'start', messageId: randomUUID() });
  bumpIdle();

  try {
    // 先订阅、等到快照，再发消息，这样不会漏掉开头的事件
    let onSnapshot!: () => void;
    const snapshot = new Promise<void>((resolve) => { onSnapshot = resolve; });
    closeStream = await dsh.openStream(
      'session/follow',
      { request: { address: { kind: 'session', sessionId }, assistantStream: true } },
      {
        onItem: (value) => {
          if (value?.type === 'snapshot') return onSnapshot();
          if (finished) return;
          bumpIdle();
          const parts = translator.feed(value);
          for (const part of parts) {
            // Agent 调用了「智能商详」工具：在这里建生成任务。工具调用 id 就是幂等键，重复事件不会建出第二个任务。
            if (part.type === 'tool-input-available' && part.toolName === 'create_product_detail') startDetailRun(chat, String(part.toolCallId), part.input);
            if (part.type === 'tool-input-available' && part.toolName === 'create_product_video') startVideoRun(chat, String(part.toolCallId), part.input);
            if (part.type === 'tool-input-available' && part.toolName === 'create_live_clips') {
              const a = (part.input ?? {}) as Record<string, unknown>;
              const field = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 600) : '');
              clips.create({ chatId: chat.chatId, visitorId: chat.visitorId, toolCallId: String(part.toolCallId), input: { criteria: field(a.criteria), requirements: field(a.requirements), keywords: parseKeywords(a.keywords) } });
            }
            send(part);
          }
          if (translator.done) finish();
        },
        onEnd: (error) => finish(error ? [{ type: 'error', errorText: '与 Agent 的连接中断，请重试' }] : []),
      },
    );
    await snapshot;
    if (finished) return;
    await dsh.rpc('session/prompt', {
      request: { requestId: randomUUID(), sessionId, mode: 'queue', clientTimeZone: 'Asia/Shanghai', content },
    });
  } catch (err) {
    console.error('[bff] 对话失败：', (err as Error).message);
    finish([{ type: 'error', errorText: 'Agent 暂时不可用，请稍后重试' }]);
  }
}

// ---------- 智能商详 ----------

/**
 * 取商品图：优先用对话里上传的；对话里没有时，用被引用的那个任务的商品原图。
 * 这样"用刚才详情页的素材做个视频"不需要用户重新上传。
 */
function sourceLoader(chat: { chatId: string; visitorId: string; sessionId: string }, fromTask: unknown, max: number, preferTask = false) {
  return async () => {
    if (!preferTask || !fromTask) {
      const images = await loadRecentImages(dsh, chat.sessionId, max, preferTask);
      if (images.length || !fromTask) return images;
    }
    return taskSources({ details, videos, clips, tools: toolService }, chat, fromTask, max);
  };
}

function startDetailRun(chat: { chatId: string; visitorId: string; sessionId: string }, toolCallId: string, args: unknown) {
  const a = (args ?? {}) as Record<string, unknown>;
  const field = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  details.create({
    chatId: chat.chatId, visitorId: chat.visitorId, toolCallId,
    input: { product: field(a.product, 200), sellingPoints: field(a.sellingPoints, 2000), requirements: field(a.requirements, 2000) },
    loadSourceImages: sourceLoader(chat, a.fromTask, 4),
  }).catch((err) => console.error('[bff] 创建商详任务失败：', (err as Error).name));
}

// ---------- 直播切片 ----------

const CLIP_RE = /^\/bff\/chats\/([A-Za-z0-9_-]{8,64})\/clip-runs\/([A-Za-z0-9_.:-]{1,128})(?:\/(upload\/start|upload\/finish|confirm|render|resume|cancel|upload\/parts\/(\d{1,5})|clips\/(\d{1,3})\/video))?$/;

/** 读取一片上传的原始数据，超过上限就拒绝。 */
async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('分片过大'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handleClip(req: IncomingMessage, res: ServerResponse, visitorId: string, url: URL, m: RegExpExecArray) {
  const [, chatId, toolCallId, action, partIndex, clipId] = m;
  const run = store.get(chatId, visitorId) && clips.get(chatId, toolCallId);
  if (!run) return json(res, 404, { error: '任务不存在' });

  if (req.method === 'GET') {
    if (!action) return json(res, 200, viewClipRun(run, clips.sourceExpiresAt(run)));
    if (clipId !== undefined) {
      const file = clips.clipPath(run, Number(clipId));
      if (!file) return json(res, 404, { error: '视频不存在' });
      if (url.searchParams.has('download')) trackDownload(metrics, res, visitorId, 'live-clip', run.id, 'video', Number(clipId));
      const title = (run.candidates.find((c) => c.id === Number(clipId))?.title || '直播切片').replace(/[\\/:*?"<>|]/g, ' ').slice(0, 40);
      return sendVideo(req, res, file, url.searchParams.has('download') ? `${title}.mp4` : undefined);
    }
    return json(res, 404, { error: 'not found' });
  }
  if (req.method === 'PUT' && partIndex !== undefined) {
    clips.putPart(run, Number(partIndex), await readRaw(req, clips.partSize));
    return json(res, 200, { received: run.upload?.received.length ?? 0 });
  }
  if (req.method === 'POST' && action) {
    const body = await readJson(req);
    if (action === 'upload/start') clips.startUpload(run, body.name, body.size);
    else if (action === 'upload/finish') await clips.finishUpload(run);
    else if (action === 'confirm') clips.confirm(run, body.keywords);
    else if (action === 'render') clips.render(run, body.ids);
    else if (action === 'resume') clips.resume(run);
    else if (action === 'cancel') clips.cancel(run);
    else return json(res, 404, { error: 'not found' });
    return json(res, 200, viewClipRun(run, clips.sourceExpiresAt(run)));
  }
  return json(res, 404, { error: 'not found' });
}

// ---------- 商品成片 ----------

function startVideoRun(chat: { chatId: string; visitorId: string; sessionId: string }, toolCallId: string, args: unknown) {
  const a = (args ?? {}) as Record<string, unknown>;
  const field = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  videos.create({
    chatId: chat.chatId, visitorId: chat.visitorId, toolCallId,
    input: { title: field(a.product, 200) || '商品', description: [field(a.sellingPoints, 1000), field(a.requirements, 900)].filter(Boolean).join('\n') },
    ratio: field(a.ratio, 10),
    loadSourceImages: sourceLoader(chat, a.fromTask, 5),
  }).catch((err) => console.error('[bff] 创建视频任务失败：', (err as Error).name));
}

const VIDEO_RE = /^\/bff\/chats\/([A-Za-z0-9_-]{8,64})\/video-runs\/([A-Za-z0-9_.:-]{1,128})(?:\/(confirm|resume|cancel|video|sources\/(\d)(\/thumb)?))?$/;

/** 发送视频文件。支持按范围取（浏览器播放器拖动进度、Safari 播放都需要）。 */
function sendVideo(req: IncomingMessage, res: ServerResponse, file: { path: string; size: number }, downloadName?: string) {
  const headers: Record<string, string | number> = {
    'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': downloadName ? 'no-store' : 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
    ...(downloadName ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}` } : {}),
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (!downloadName && m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, file.size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), file.size - 1) : file.size - 1;
    if (start >= file.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${file.size}`, 'Content-Length': end - start + 1 });
    return createReadStream(file.path, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': file.size });
  createReadStream(file.path).pipe(res);
}

async function handleVideo(req: IncomingMessage, res: ServerResponse, visitorId: string, url: URL, chatId: string | null, toolCallId: string, action?: string, sourceIndex?: string, thumb?: string) {
  const run = chatId ? store.get(chatId, visitorId) && videos.get(chatId, toolCallId) : videos.standalone(toolCallId, visitorId);
  if (!run) return json(res, 404, { error: '任务不存在' });

  if (req.method === 'GET') {
    if (!action) return json(res, 200, viewVideoRun(run));
    if (action === 'video') {
      const file = videos.videoPath(run);
      if (!file) return json(res, 404, { error: '视频不存在' });
      if (url.searchParams.has('download')) trackDownload(metrics, res, visitorId, 'product-video', run.id, 'video');
      const name = run.input.title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 40);
      return sendVideo(req, res, file, url.searchParams.has('download') ? `${name}-商品视频.mp4` : undefined);
    }
    if (sourceIndex !== undefined) {
      const data = thumb ? await videos.sourceThumbnail(run, Number(sourceIndex)) : videos.sourceFile(run, Number(sourceIndex));
      return data ? sendFile(res, data, thumb ? 'image/webp' : 'image/png') : json(res, 404, { error: '图片不存在' });
    }
    return json(res, 404, { error: 'not found' });
  }
  if (req.method === 'POST' && action) {
    const body = await readJson(req);
    if (action === 'confirm') videos.confirm(run, body.settings && typeof body.settings === 'object' ? body.settings : {});
    else if (action === 'resume') videos.resume(run);
    else if (action === 'cancel') videos.cancel(run);
    else return json(res, 404, { error: 'not found' });
    return json(res, 200, viewVideoRun(run));
  }
  return json(res, 404, { error: 'not found' });
}

const DETAIL_RE = /^\/bff\/chats\/([A-Za-z0-9_-]{8,64})\/detail-runs\/([A-Za-z0-9_.:-]{1,128})(?:\/(answer|approve|resume|cancel|proposal|long-image|zip|(images|sources)\/(\d{1,2})(\/thumb)?))?$/;

function sendFile(res: ServerResponse, data: Buffer, type: string, downloadName?: string) {
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': data.length,
    // 地址里带版本号，内容不会变，可以长期缓存；private 表示只缓存在访客自己的浏览器里
    'Cache-Control': downloadName ? 'no-store' : 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
    ...(downloadName ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}` } : {}),
  });
  res.end(data);
}

async function handleDetail(req: IncomingMessage, res: ServerResponse, visitorId: string, m: RegExpExecArray) {
  const [, chatId, toolCallId, action, fileKind, fileIndex, thumb] = m;
  // 先确认会话属于这个访客，再去找任务
  const run = store.get(chatId, visitorId) && details.get(chatId, toolCallId);
  if (!run) return json(res, 404, { error: '任务不存在' });
  const base = `/bff/chats/${chatId}/detail-runs/${encodeURIComponent(toolCallId)}`;

  if (req.method === 'GET') {
    if (!action) return json(res, 200, viewRun(run, base));
    const name = (run.plan?.productName || '详情图').replace(/[\\/:*?"<>|]/g, ' ').slice(0, 40);
    const complete = run.pages?.length === run.images.length && run.images.length > 0 &&
      run.images.every(i => i.file && ['checked','generated'].includes(i.state));
    if (fileKind) {
      const index = Number(fileIndex);
      const download = !thumb && fileKind === 'images' && new URL(req.url!, 'http://localhost').searchParams.has('download');
      const kind = fileKind === 'images' ? 'image' : 'source';
      const data = thumb ? await details.thumbnail(run, kind, index) : kind === 'image' ? details.imageFile(run, index) : details.sourceFile(run, index);
      if (complete && data && download) trackDownload(metrics, res, visitorId, 'product-detail', run.id, 'image');
      return data ? sendFile(res, data, thumb ? 'image/webp' : 'image/png', download ? name + '-' + (index + 1) + '.png' : undefined) : json(res, 404, { error: '图片不存在' });
    }
    if (action === 'long-image') {
      const data = await details.longImage(run);
      const preview = !new URL(req.url!, 'http://localhost').searchParams.has('download');
      if (complete && data && !preview) trackDownload(metrics, res, visitorId, 'product-detail', run.id, action);
      return data ? sendFile(res, data, 'image/jpeg', preview ? undefined : `${name}-详情长图.jpg`) : json(res, 404, { error: '图片不存在' });
    }
    if (action === 'zip') {
      const data = await details.zip(run);
      if (complete && data) trackDownload(metrics, res, visitorId, 'product-detail', run.id, action);
      return data ? sendFile(res, data, 'application/zip', `${name}-详情图.zip`) : json(res, 404, { error: '还没有可下载的图片' });
    }
    return json(res, 404, { error: 'not found' });
  }

  if (req.method === 'POST' && action) {
    const body = await readJson(req);
    if (action === 'answer') details.answer(run, body.answers && typeof body.answers === 'object' ? body.answers : {});
    else if (action === 'approve') details.approve(run, body.pages);
    else if (action === 'resume') details.resume(run, Array.isArray(body.retry) ? body.retry.map(Number) : []);
    else if (action === 'cancel') details.cancel(run);
    else if (action === 'proposal') { if (body.accept === true) details.applyProposal(run, body.id); else details.dismissProposal(run, body.id); }
    else return json(res, 404, { error: 'not found' });
    return json(res, 200, viewRun(run, base));
  }
  return json(res, 404, { error: 'not found' });
}

// ---------- 路由 ----------

export async function handleRequest(req: IncomingMessage, res: ServerResponse) {
  try {
    const url = new URL(req.url ?? '/', 'http://bff');
    const path = url.pathname;
    if (req.url?.split('?')[0].startsWith('/media/')) {
      const item = req.method === 'GET' && toolService.media.get(req.url.split('?')[0].slice('/media/'.length));
      if (!item) return json(res,404,{error:'not found'});
      res.writeHead(200,{'Content-Type':item.mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      return res.end(item.data);
    }
    if (path === '/bff/health') return json(res, 200, { ok: true });

    // 只给引擎里的工具用：必须带启动时随机生成的口令。部署时不要把 /internal 暴露到公网
    if (path === '/internal/tool') {
      if (req.method !== 'POST' || req.headers['x-lingji-internal'] !== config.internalToken) return json(res, 404, { error: 'not found' });
      const body = await readJson(req);
      const chat = typeof body.sessionId === 'string' ? store.bySession(body.sessionId) : undefined;
      if (!chat) return json(res, 200, { ok: false, error: '找不到当前会话' });
      if (body.tool === 'use_material_tool') {
        const args = body.args ?? {};
        try {
          const max = args.tool === 'try-on' ? 2 : args.tool === 'image-test' ? 4 : args.tool === 'detail-draft' ? 3 : 1;
          const run = await toolService.draft(chat, args, sourceLoader(chat, args.fromTask, max, true));
          return json(res, 200, { ok: true, status: 'submitted', runId: run.id, message: '工具卡片已出现，请用户确认参数后开始处理。' });
        } catch (err) {
          return json(res, 200, { ok: false, error: (err as {status?:number}).status ? (err as Error).message : '读取素材失败，请重新上传图片' });
        }
      }
      return json(res, 200, handleTool({ details, videos, clips, tools: toolService }, chat, String(body.tool), body.args && typeof body.args === 'object' ? body.args : {}));
    }
    if (!path.startsWith('/bff/')) return json(res, 404, { error: 'not found' });
    const visitorId = visitorOf(req, res);

    if (req.method === 'GET' && path === '/bff/session') return json(res, 200, { authorized: invites.isAuthorized(visitorId) });

    if (req.method === 'POST' && path === '/bff/invite/redeem') {
      // 注意：部署到反向代理后面时，这里拿到的是代理的地址，需要改为读取代理传来的真实 IP
      const keys = [`ip:${req.socket.remoteAddress}`, `v:${visitorId}`];
      if (redeemLimiter.blocked(keys)) return json(res, 429, { error: '尝试次数过多，请 10 分钟后再试' });
      const body = await readJson(req);
      const result = invites.redeem(visitorId, typeof body.code === 'string' ? body.code.slice(0, 100) : '');
      if (result === 'ok') return json(res, 200, { authorized: true });
      redeemLimiter.fail(keys);
      return json(res, 403, { error: result === 'full' ? '这个邀请码的名额已用完' : '邀请码无效或已停用' });
    }

    // 以下所有接口都需要有效的邀请码
    if (!invites.isAuthorized(visitorId)) return json(res, 401, { error: '需要邀请码' });
    if (req.method === 'GET' && path === '/bff/metrics/mine') {
      const result = weeklyAdoption(metrics.versions().filter(v => v.visitorId === visitorId), metrics.events().filter(e => e.visitorId === visitorId), {
        weekOf: url.searchParams.get('week') ?? undefined, windowHours: adoptionWindow(), now: new Date(),
      });
      return json(res, 200, { ...result, windowHours: adoptionWindow() });
    }
    if (path.startsWith('/bff/shop/')) {
      const route = path.slice('/bff/shop/'.length);
      if (req.method === 'GET' && route.startsWith('images/'))
        return sendFile(res, await shop.image(visitorId, route.slice(7)), 'image/webp');
      const body = ['POST','PUT','PATCH'].includes(req.method ?? '') && (Number(req.headers['content-length']) || req.headers['transfer-encoding']) ? await readJson(req) : {};
      return json(res, 200, await shop.request(visitorId, req.method ?? '', route, body));
    }


    if (path === '/bff/tools' && req.method === 'GET') return json(res, 200, { tools: toolService.catalog() });
    if (req.method === 'POST' && ['/bff/tools/detail-draft/copy','/bff/tools/detail-draft/copy/check'].includes(path)) {
      if (!copyFirst()) toolProblem(409,'文案确认功能已关闭');
      const body = await readJson(req,48 * 1024 * 1024);
      const evidence = draftFields(body);
      if (path.endsWith('/check')) {
        const {sections} = validateCopy(body,true);
        return json(res,200,{sections:sections.map((s,i) => ({lines:s.lines.map(line => ({warnings:warnings(evidence,line,i+1)}))}))});
      }
      if (!toolService.mock && !process.env.TEXT_API_KEY) toolProblem(409,'文本模型尚未配置');
      const image = body.image == null || body.image === '' ? undefined : await decode(body.image,'detail-draft');
      return json(res,200,await generateCopy(body,toolService.mock,image?.data));
    }
    if (path === '/bff/tools/selling-points/suggest' && req.method === 'POST')
      return json(res, 200, await toolService.points(await readJson(req, 48 * 1024 * 1024), visitorId));
    if (path === '/bff/tools/runs') {
      if (req.method === 'POST') return json(res, 201, viewToolRun(await toolService.create(visitorId, await readJson(req, 121 * 1024 * 1024))));
      if (req.method === 'GET') return json(res, 200, { runs: toolService.list(visitorId, url.searchParams.get('tool')).slice(0, 50).map(viewToolRun) });
    }
    const toolRoute = /^\/bff\/tools\/runs\/([\w-]+)(?:\/(retry|resume|confirm)|\/(inputs|outputs)\/(\d+)(\/thumb)?)?$/.exec(path);
    if (toolRoute) {
      const [, id, action, group, index, thumb] = toolRoute;
      const record = toolService.get(visitorId, id);
      if (record.status === 'draft' && record.chatId !== url.searchParams.get('chat')) return json(res, 404, {error:'记录不存在'});
      if (!action && !group) {
        if (req.method === 'GET') return json(res, 200, viewToolRun(toolService.get(visitorId, id)));
        if (req.method === 'DELETE') { toolService.delete(visitorId, id); res.writeHead(204); return res.end(); }
      }
      if (action === 'confirm' && req.method === 'POST') return json(res, 200, viewToolRun(await toolService.confirm(visitorId, id, await readJson(req, 121 * 1024 * 1024))));
      if ((action === 'retry' || action === 'resume') && req.method === 'POST')
        return json(res, 200, viewToolRun(toolService.action(visitorId, id, action)));
      if ((group === 'inputs' || group === 'outputs') && req.method === 'GET') {
        const video = record[group][Number(index)];
        if (!thumb && video?.mime === 'video/mp4') {
          const path = join(toolService.root, id, video.file);
          const download = url.searchParams.get('download') === '1';
          if (download && group === 'outputs') trackDownload(metrics, res, visitorId, 'tool', id, 'output');
          return sendVideo(req, res, {path, size: statSync(path).size}, download ? video.file : undefined);
        }
        const f = await toolService.file(visitorId, id, group, Number(index), !!thumb);
        if (group === 'outputs' && !thumb && url.searchParams.get('download') === '1') trackDownload(metrics, res, visitorId, 'tool', id, 'output');
        res.writeHead(200, { 'Content-Type': f.mime, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff',
          ...(url.searchParams.get('download') === '1' ? { 'Content-Disposition': 'attachment; filename="' + f.name + '"' } : {}) });
        return res.end(f.data);
      }
    }

    if (req.method === 'GET' && path === '/bff/delivery/accounts') return json(res, 200, { mock: delivery.mock, accounts: await delivery.accounts(visitorId) });
    if (req.method === 'POST' && path === '/bff/delivery/push') {
      const body = await readJson(req);
      await delivery.push(visitorId, body?.content, body?.accountIds);
      return json(res, 200, await delivery.content(visitorId, body.content));
    }
    if (req.method === 'GET' && path === '/bff/delivery/summary') return json(res, 200, await delivery.summary(visitorId));
    if (req.method === 'GET' && path === '/bff/delivery/content') return json(res, 200, await delivery.content(visitorId, { taskId: url.searchParams.get('taskId'), type: url.searchParams.get('type'), index: url.searchParams.has('index') ? Number(url.searchParams.get('index')) : -1 }));

    const template = /^\/bff\/inspirations\/([^/]+)\/template$/.exec(path);
    if (req.method === 'GET' && template) return json(res, 200, await templates.get(template[1]));
    if (req.method === 'GET' && path === '/bff/similar/estimate') {
      const settings = { duration: Number(url.searchParams.get('duration')), resolution: url.searchParams.get('resolution'), ratio: '9:16' };
      if (!validSettings(settings)) return json(res, 400, { error: '视频规格不合法' });
      return json(res, 200, { units: estimateUnits(settings) });
    }
    if (req.method === 'POST' && path === '/bff/similar') {
      const run = await createSimilar(videos, templates, visitorId, await readJson(req, 68 * 1024 * 1024));
      return json(res, 201, { url: `/similar/${run.reference!.inspirationId}?run=${run.id}`, run: viewVideoRun(run) });
    }
    const similar = /^\/bff\/similar\/([a-f0-9-]{36})(?:\/(resume|cancel|video|sources\/(\d)(\/thumb)?))?$/.exec(path);
    if (similar) return await handleVideo(req, res, visitorId, url, null, similar[1], similar[2], similar[3], similar[4]);

    if (req.method === 'POST' && path === '/bff/chat') return await handleChat(req, res, visitorId);

    if (req.method === 'GET' && path === '/bff/chats') {
      return json(res, 200, { chats: viewChatList(store.list(visitorId), videos.listByVisitor(visitorId), clips.listByVisitor(visitorId)) });
    }

    if (req.method === 'GET' && path === '/bff/assets') {
      const groups = [...viewAssets(details.listByVisitor(visitorId)), ...viewVideoAssets(videos.listByVisitor(visitorId)), ...viewClipAssets(clips.listByVisitor(visitorId)), ...viewToolAssets(toolService.list(visitorId))];
      return json(res, 200, { groups: groups.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
    }

    const clip = CLIP_RE.exec(path);
    if (clip) return await handleClip(req, res, visitorId, url, clip);

    const video = VIDEO_RE.exec(path);
    if (video) return await handleVideo(req, res, visitorId, url, video[1], video[2], video[3], video[4], video[5]);

    const detail = DETAIL_RE.exec(path);
    if (detail) return await handleDetail(req, res, visitorId, detail);

    const m = /^\/bff\/chats\/([A-Za-z0-9_-]{8,64})$/.exec(path);
    if (req.method === 'GET' && m) {
      const chat = store.get(m[1], visitorId);
      if (!chat) return json(res, 404, { error: '会话不存在' });
      const attachmentUrl = (id: string) => `/bff/chats/${chat.chatId}/attachments/${encodeURIComponent(id)}`;
      return json(res, 200, { id: chat.chatId, title: chat.title, messages: await loadHistory(dsh, chat.sessionId, attachmentUrl) });
    }

    const att = /^\/bff\/chats\/([A-Za-z0-9_-]{8,64})\/attachments\/(sha256(?::|%3A)[a-f0-9]{64})$/i.exec(path);
    if (req.method === 'GET' && att) {
      const chat = store.get(att[1], visitorId);
      const image = chat && (await loadAttachment(dsh, chat.sessionId, decodeURIComponent(att[2])));
      if (!image) return json(res, 404, { error: '图片不存在' });
      // 地址里带内容哈希，内容不会变，可以长期缓存；private 表示只缓存在访客自己的浏览器里
      res.writeHead(200, { 'Content-Type': image.mediaType, 'Content-Length': image.data.length, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
      return res.end(image.data);
    }

    return json(res, 404, { error: 'not found' });
  } catch (err) {
    const status = (err as any).status ?? 500;
    if (status === 500) console.error('[bff] 请求出错：', (err as Error).message);
    if (!res.headersSent) json(res, status, { ...((err as any).billed ? {billed:(err as any).billed} : {}), error: status === 500 ? '服务器内部错误' : (err as Error).message });
    else res.end();
  }
}

if (import.meta.main) {
  const dshHandle = await startDsh();
  dsh = new DshClient(dshHandle.baseUrl, dshHandle.token);
  await dsh.ensureConnected();
  console.log(`[bff] dsh 已就绪（${dshHandle.baseUrl}）`);
  const server = createServer(handleRequest);
  server.listen(config.port, '127.0.0.1', () => console.log(`[bff] 监听 http://127.0.0.1:${config.port}`));

  function shutdown() {
    server.close();
    dsh.close();
    dshHandle.child.kill('SIGTERM');
    setTimeout(() => process.exit(0), 800);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  dshHandle.child.once('exit', (code) => { console.error(`[bff] dsh 意外退出（${code}），BFF 随之退出`); process.exit(1); });
}
