import { createHash, randomUUID } from 'node:crypto';
import { decode } from '../tools/validation.ts';
import { validSettings, type VideoService } from '../video/service.ts';
import { lookup, problem, type Templates } from './templates.ts';
import { similarPrompt } from './prompt.ts';

export async function createSimilar(videos: VideoService, templates: Templates, visitorId: string, body: Record<string, unknown>) {
  const item = lookup(String(body?.inspirationId));
  const { sellingPoints, style, images } = body;
  if (!validSettings(body)) problem(400,'视频规格不合法');
  if (typeof style !== 'string' || !['商品展示','种草讲解','开箱体验','场景穿搭'].includes(style)) problem(400,'请选择创作风格');
  if (typeof sellingPoints !== 'string' || !sellingPoints.trim()) problem(400,'请填写商品卖点');
  if (!Array.isArray(images) || images.length < 1 || images.length > 5) problem(400,'请上传 1–5 张商品图');
  const requestId = body.requestId ?? randomUUID();
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)) problem(400,'提交编号无效');
  const toolCallId = createHash('sha256').update(JSON.stringify([visitorId,item.id,requestId])).digest('hex');
  const existing = videos.get(null, toolCallId);
  if (existing) return existing;
  const sources: Buffer[] = [];
  for (const image of images) {
    if (typeof image !== 'string' || !/^data:image\/(png|jpeg|webp);/.test(image)) continue;
    try { sources.push((await decode(image)).data); } catch (e) {
      if ((e as {status?: number}).status !== 400) throw e;
    }
  }
  if (!sources.length) problem(400,'商品图无法使用，请换一张不超过 4000 万像素的图片');
  const template = body.titleOnly === true ? null : await templates.get(item.id).catch(() => null);
  const run = await videos.create({ chatId:null, toolCallId, visitorId,
    confirmedSettings:{ ratio:body.ratio, duration:body.duration, resolution:body.resolution },
    reference:{ inspirationId:item.id, title:item.title, template },
    input:{ title:item.title, description:similarPrompt(sellingPoints.trim(),style,item.title,item.tag,template) },
    loadSourceImages:async () => sources });
  return run;
}
