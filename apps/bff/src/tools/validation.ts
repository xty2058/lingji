import { draftFields, validateCopy } from './draft-copy.ts';
import { bitmapPng } from './bitmap.ts';
import sharp from 'sharp';
import { browser, edits, names, problem, type Tool, type Params } from './types.ts';

export async function decode(value: unknown, tool?: Tool, allowGif = false) {
  const match =
    typeof value === 'string' &&
    /^data:image\/(png|jpeg|webp|tiff|bmp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || (match[1] === "gif" && !allowGif)) return problem(400, '请上传有效的图片 data URL');
  const data = Buffer.from(match[2], 'base64');
  const kling = tool === 'detail-draft' || tool === 'upscale';
  const limit = kling ? 30 : 10;
  if (data.length > limit * 1024 ** 2) problem(400, `单张图片不能超过 ${limit}MB`);
  if (kling) {
    const source = match[1] === 'bmp' ? await bitmapPng(data) : data;
    const png = sharp(source);
    const {width,height,format} = await png.metadata().catch(()=>problem(400,'无法读取图片'));
    if (width < 300 || height < 300 || width/height < .4 || width/height > 2.5) problem(400,'图片宽高均须至少 300 像素，宽高比须在 2:5–5:2 之间');
    if (match[1] !== 'bmp' && format !== match[1]) problem(400,'图片内容与格式不符');
    if (format === 'jpeg' || format === 'png') {
      await png.clone().stats().catch(()=>problem(400,'无法解码图片，请检查文件是否完整'));
    }
    const converted = format === 'jpeg' || format === 'png' ? source : await png.png().toBuffer().catch(()=>problem(400,'无法解码图片'));
    if (converted.length > limit * 1024 ** 2) problem(400,'转换后的图片不能超过 30MB');
    return {data:converted,mime:format === 'jpeg' ? 'image/jpeg' : 'image/png'};
  }
  if (tool === 'try-on' && !['jpeg','png','webp'].includes(match[1])) problem(400,'试穿支持 JPG、JPEG、PNG、WebP');
  if (match[1] === 'bmp') {
    if (tool === 'change-background') problem(400, '请上传已抠好的透明底 PNG');
    const png = await bitmapPng(data);
    if (tool && edits.has(tool)) {
      const { width, height } = await sharp(png).metadata();
      if ([width, height].some((n) => n < 512 || n > 4096)) problem(400, '图片宽高均须在 512–4096 像素之间');
    }
    return { data, mime: 'image/bmp' };
  }
  const meta = await sharp(data)
    .metadata()
    .catch(() => problem(400, '无法读取图片，请检查格式'));
  if (meta.width > 8192 || meta.height > 8192 || meta.width * meta.height * (meta.pages ?? 1) > 40_000_000)
    problem(400, '图片单边不能超过 8192 像素，总像素不能超过 4000 万');
  if (meta.format !== match[1]) problem(400, '图片内容与格式不符');
  if (tool && edits.has(tool) && [meta.width, meta.height].some((n) => n < 512 || n > 4096))
    problem(400, '图片宽高均须在 512–4096 像素之间');
  if (tool === 'try-on') {
    const scale = Math.min(1, 2048 / Math.max(meta.width, meta.height));
    if (Math.round(Math.min(meta.width, meta.height) * scale) <= 300)
      problem(400,'试穿图片短边须大于 300 像素（最长边缩放至 2048 后）');
    if (scale < 1) {
      const resized = await sharp(data).rotate().resize(2048,2048,{fit:'inside'}).toBuffer();
      if (resized.length > 10 * 1024 * 1024) problem(400,'缩放后的图片不能超过 10MB');
      return {data:resized, mime:'image/' + meta.format};
    }
  }
  const background = tool === 'change-background';
  if (background && (meta.format !== 'png' || !meta.hasAlpha)) problem(400, '请上传已抠好的透明底 PNG');
  const decoder = sharp(data, {animated:true, limitInputPixels:40_000_000});
  const pixels = await (background ? decoder.extractChannel('alpha') : decoder.greyscale().removeAlpha())
    .raw().toBuffer().catch(() => problem(400, '无法解码图片，请检查文件是否完整'));
  if (background && !pixels.some(alpha => alpha < 255)) problem(400, '请上传已抠好的透明底 PNG');
  return { data, mime: 'image/' + match[1] };
}
export async function validate(body: any) {
  if (typeof body?.tool !== 'string' || !Object.hasOwn(names, body.tool)) problem(400, '未知工具');
  const tool = body.tool as Tool;
  const raw: Params = body.params ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) problem(400, '参数格式有误');
  const fields: Partial<Record<Tool, string[]>> = {
    upscale:['resolution'], 'detail-draft':['product','facts','style','length','resolution','copy'],
    expand: ['top','bottom','left','right','prompt'], 'try-on': ['keep_face','keep_pose','keep_background'], 'image-test': ['product'],
    'image-to-video': ['duration','prompt'], 'change-background': ['prompt'],
    'pose-variation': ['poses','product'], 'garment-detail': ['details','product'],
  };
  const p: Params = Object.fromEntries((fields[tool] ?? []).filter(k => Object.hasOwn(raw,k)).map(k => [k,raw[k]]));
  if (tool === 'upscale' || tool === 'detail-draft') {
    const draft = tool === 'detail-draft';
    p.resolution ??= draft ? '1k' : '2k';
    if (typeof p.resolution !== 'string' || !(draft ? ['1k','2k'] : ['2k','4k']).includes(String(p.resolution))) problem(400,'清晰度无效');
    if (draft) {
      p.length ??= 'short';
      draftFields(p);
      if ('copy' in p) p.copy = validateCopy(p.copy);
    }
  }
  const n = body.images?.length;
  if (
    !Array.isArray(body.images) ||
    (tool === 'detail-draft' ? n < 1 || n > 3 : tool === 'image-test' ? n < 2 || n > 4 : n !== (tool === 'try-on' ? 2 : 1))
  )
    problem(400, '输入图片数量不符合要求');
  if (browser.has(tool) && (!Array.isArray(body.outputs) || !body.outputs.length))
    problem(400, '请提供合成结果图');
  if (!browser.has(tool) && body.outputs !== undefined) problem(400, '该工具由服务端生成结果');
  if (
    tool === 'expand' &&
    ['top', 'bottom', 'left', 'right'].some(
      (k) => typeof p[k] !== 'number' || Number(p[k]) < 1 || Number(p[k]) > 2,
    )
  )
    problem(400, '扩图比例应为 1–2');
  if (tool === 'expand' && ['top','bottom','left','right'].every(k => p[k] === 1)) problem(400,'请至少向一个方向扩展');
  if (tool === 'expand' && [...String(p.prompt ?? '')].length > 500) problem(400,'扩图描述最多 500 字');
  if (typeof p.product === 'string' && [...p.product].length > 100) problem(400,'商品名称最多 100 字');
  if (tool === 'try-on' && Object.values(p).some(v => typeof v !== 'boolean')) problem(400,'试穿开关须为布尔值');
  if (tool === 'image-to-video' && p.duration !== 5 && p.duration !== 10) problem(400, '时长应为 5 或 10 秒');
  if (p.prompt !== undefined && typeof p.prompt !== 'string') problem(400, '描述应为文本');
  if (
    tool === 'change-background' &&
    (typeof p.prompt !== 'string' || !p.prompt.trim() || [...p.prompt].length > 200)
  )
    problem(400, '场景描述须为 1–200 字');
  if (tool === 'image-to-video' && [...String(p.prompt ?? '')].length > 500)
    problem(400, '视频描述最多 500 字');
  if (p.product !== undefined && typeof p.product !== 'string') problem(400, '商品名称应为文本');
  const labels = tool === 'pose-variation' ? p.poses : tool === 'garment-detail' ? p.details : [names[tool]];
  if (
    !Array.isArray(labels) ||
    labels.length < 1 ||
    labels.length > 3 ||
    labels.some((s) => typeof s !== 'string' || !s.trim())
  )
    return problem(400, '请提供 1–3 个非空的姿势或部位描述');
  if (labels.some(s => [...s].length > 40)) problem(400,'姿势或部位描述每项最多 40 字');
  const inputs = [];
  const outputs = [];
  for (const image of body.images) inputs.push(await decode(image,tool));
  for (const image of body.outputs ?? []) outputs.push(await decode(image));
  return { tool, params: p, labels: labels as string[], inputs, outputs };
}
