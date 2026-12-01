import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'lingji-business-tools'
export const inject = ['tools']
const text = { type: 'string', required: true } as const
const ratio = { type: 'string', enum: ['9:16', '16:9', '1:1'] } as const
const output = {
  schema: {
    type: 'object', additionalProperties: false,
    properties: {
      status: { type: 'string', enum: ['awaiting_api', 'submitted'], required: true },
      workflow: text,
      request: { type: 'object', additionalProperties: true, required: true },
      message: text,
    },
  },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const
function prepare(workflow: string, request: Record<string, string>, message: string, status: 'awaiting_api' | 'submitted' = 'awaiting_api') {
  for (const [key, value] of Object.entries(request)) {
    if (!value.trim()) throw new HarnessError(`${key} 不能为空`, 'INVALID_ARGS')
  }
  return { status, workflow, request, message }
}
export const productVideo = defineTool({
  name: 'create_product_video',
  description: '商品成片：提交一个商品带货短视频的生成任务。需要商品图：用户在对话里上传过，或者用 fromTask 填一个之前的智能商详或商品成片任务的编号（如 T1）来沿用它的商品图。调用后界面会出现任务卡片，由用户在卡片上确认时长、比例、清晰度和费用后才开始生成；返回 submitted 只表示任务已创建，不表示视频已生成，也不表示已经开始生成。',
  parameters: { product: text, imageSource: text, sellingPoints: { type: 'string' }, requirements: text, ratio, fromTask: { type: 'string' } }, output,
  async execute(args) {
    return prepare('product_video', { product: args.product, imageSource: args.imageSource, requirements: args.requirements, ratio: args.ratio ?? '9:16' }, '视频任务已创建，正在等用户在任务卡片上确认规格和费用，此刻还没有开始生成视频。', 'submitted')
  },
})
export const productDetail = defineTool({
  name: 'create_product_detail',
  description: '智能商详：提交一个商品详情图生成任务。需要商品图：用户在对话里上传过，或者用 fromTask 填一个之前任务的编号（如 T1）来沿用它的商品图。调用后任务在后台分步进行（规划、向用户确认分镜、出图、质检），进度和结果显示在界面的任务卡片里；返回 submitted 只表示任务已提交，不表示图片已生成。',
  parameters: { product: text, imageSource: text, sellingPoints: text, requirements: text, fromTask: { type: 'string' } }, output,
  async execute(args) {
    return prepare('product_detail', { product: args.product, imageSource: args.imageSource, sellingPoints: args.sellingPoints, requirements: args.requirements }, '详情图生成任务已提交。接下来的规划、确认和出图都在界面的任务卡片里进行，此刻还没有生成任何图片。', 'submitted')
  },
})
export const liveClips = defineTool({
  name: 'create_live_clips',
  description: '直播切片：创建一个直播录像切片任务。调用后界面出现任务卡片，用户在卡片里上传直播录像（录像很大，不能发在对话里，所以不需要用户事先上传任何东西），之后自动识别讲解内容、挑出高光片段，由用户选片后剪成竖版带字幕的短视频。返回 submitted 只表示任务已创建，不表示已经有片段。',
  parameters: { criteria: { type: 'string' }, requirements: { type: 'string' }, keywords: { type: 'string', description: '直播里会说到的品牌名、商品名，用逗号分隔，例如「韩束,金刚侠面膜」。用来提高语音识别的准确率，用户没提到就留空。' }, ratio }, output,
  async execute(args) {
    return prepare('live_clips', { criteria: args.criteria || '不限', requirements: args.requirements || '无' }, '切片任务已创建，正在等用户在任务卡片里上传直播录像，此刻还没有任何片段。', 'submitted')
  },
})
// ---------- 查看和修改已有任务 ----------
// 这几个工具回头去问中间层：任务的内容存在那边。会话编号从运行上下文里取，Agent 自己填不了，所以查不到别人的任务。
const anyOutput = {
  schema: { type: 'object', additionalProperties: true, properties: {} },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const
async function askBff(tool: string, args: unknown, exec: { agent?: { id: string }; signal: AbortSignal }): Promise<Record<string, JsonValue>> {
  const url = process.env.LINGJI_BFF_URL
  const token = process.env.LINGJI_INTERNAL_TOKEN
  if (!url || !token || !exec.agent) return { ok: false, error: '任务服务暂时不可用' }
  try {
    const res = await fetch(`${url}/internal/tool`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-lingji-internal': token },
      body: JSON.stringify({ sessionId: exec.agent.id, tool, args }), signal: exec.signal,
    })
    return res.ok ? await res.json() as Record<string, JsonValue> : { ok: false, error: '任务服务暂时不可用' }
  } catch { return { ok: false, error: '任务服务暂时不可用' } }
}
export const materialTool = defineTool({
  name: 'use_material_tool',
  description: '提议处理素材。调用后界面出现工具卡片，用户在卡片上确认参数后才处理。submitted 只表示卡片已出现。imageSource 说明图片来源，fromTask 可指定任务编号，note 保留用户原话。',
  parameters: { tool: { type: 'string', required: true, enum: ['change-background', 'try-on', 'pose-variation', 'garment-detail', 'detail-draft', 'image-to-video', 'expand', 'upscale', 'remove-watermark', 'cutout', 'crop', 'selling-points', 'compose', 'image-test'] }, imageSource: text, fromTask: { type: 'string' }, note: { type: 'string' } },
  output: anyOutput,
  async execute(args, exec) { return askBff('use_material_tool', { ...args, toolCallId: exec.callId }, exec as any) },
})
export const taskDetail = defineTool({
  name: 'get_task_detail',
  description: '查看一个任务的完整内容。task 填任务编号（如 T1，见消息开头的任务动态）。智能商详会返回每张图的标题、图上文字、画面描述和质检问题；直播切片会返回每个片段的时间、标题和主播说的话；商品成片返回规格和状态。只读，不产生费用。你看不到图片和视频本身。',
  parameters: { task: text }, output: anyOutput,
  async execute(args, exec) { return askBff('get_task_detail', args, exec as any) },
})
export const detailEdit = defineTool({
  name: 'request_detail_edit',
  description: '对智能商详任务里已经生成的某一张图提出修改。task 填任务编号，page 填第几张（从 1 开始）。copy 是新的图上文字，一行一条、用换行分隔，要给出这一张的全部文字而不只是改动的那一行；prompt 是新的画面描述，同样要给完整的。两者至少填一个，不改的不填。修改不会立刻执行：它会出现在任务卡片上，用户点确认后才重新生成这一张（消耗一次出图额度）。调用前先用 get_task_detail 看这一张现在的内容。',
  parameters: { task: text, page: { type: 'number', required: true }, copy: { type: 'string' }, prompt: { type: 'string' } }, output: anyOutput,
  async execute(args, exec) { return askBff('request_detail_edit', args, exec as any) },
})
export const clipAdjust = defineTool({
  name: 'adjust_live_clip',
  description: '调整直播切片任务里某个片段的起止时间或标题。task 填任务编号，clip 填片段编号。startSec、endSec 是相对整段录像的秒数，不改的不填；title 是新标题。时间会自动对齐到完整的句子。已经剪好的片段会立刻重新剪辑，不产生模型费用，所以不需要用户确认。调用前先用 get_task_detail 看片段现在的时间和内容。',
  parameters: { task: text, clip: { type: 'number', required: true }, startSec: { type: 'number' }, endSec: { type: 'number' }, title: { type: 'string' } }, output: anyOutput,
  async execute(args, exec) { return askBff('adjust_live_clip', args, exec as any) },
})
export function apply(ctx: Context) {
  ctx.tools.register(productVideo)
  ctx.tools.register(productDetail)
  ctx.tools.register(liveClips)
  ctx.tools.register(materialTool)
  ctx.tools.register(taskDetail)
  ctx.tools.register(detailEdit)
  ctx.tools.register(clipAdjust)
}
