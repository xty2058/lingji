// 让 Agent 知道任务卡片里发生了什么，并能在对话里对任务动手。
//
// 三件事：
// 1. digest：用户每次发消息时，把这个会话里各任务的最新情况整理成一小段文字带给 Agent。
// 2. 查询：Agent 想看细节时，凭任务编号（T1、T2…）查完整内容。
// 3. 修改：Agent 可以对智能商详提出修改（要用户在卡片上确认才执行，因为要花钱），
//    可以直接调整直播切片的时间和标题（重新剪辑不产生模型费用）。
//
// 任务编号只在一个会话内有效，按创建顺序排；查不到别的会话的任务。
import type { DetailService } from './detail/service.ts';
import type { DetailRun } from './detail/types.ts';
import type { ClipService } from './clip/service.ts';
import type { ClipRun } from './clip/types.ts';
import type { VideoService } from './video/service.ts';
import { estimateUnits, type VideoRun } from './video/types.ts';

import type { ToolService } from './tools/service.ts';
import { names, type Run } from './tools/types.ts';
export interface Services { tools?: ToolService; details: DetailService; videos: VideoService; clips: ClipService }
export interface ChatRef { chatId: string; visitorId: string }

export type Task =
  | { ref: string; kind: 'material'; run: Run }
  | { ref: string; kind: 'detail'; run: DetailRun }
  | { ref: string; kind: 'video'; run: VideoRun }
  | { ref: string; kind: 'clip'; run: ClipRun };

const KIND_NAME = { material: '素材工具', detail: '智能商详', video: '商品成片', clip: '直播切片' } as const;
const STATUS: Record<string, string> = {
  draft: '待确认', running: '处理中', succeeded: '已完成', failed: '失败', uncertain: '结果不明', interrupted: '已中断',
  RUNNING: '进行中', WAITING_INPUT: '等用户在卡片里补充信息', WAITING_PROMPTS: '等用户在卡片里确认分镜', WAITING_CONFIRM: '等用户在卡片里确认', WAITING_UPLOAD: '等用户在卡片里上传录像',
  WAITING_REVIEW: '等用户在卡片里选片', COMPLETED: '已完成', PARTIAL: '部分完成', FAILED: '已暂停（出错）', INTERRUPTED: '已中断', CANCELED: '已取消',
};
const clock = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** 这个会话里的全部任务，按创建时间排，编号 T1、T2… */
export function listTasks(s: Services, chat: ChatRef): Task[] {
  const slots = (s.tools?.deletedSlots ?? []).filter(r => r.visitorId === chat.visitorId);
  const all = [
    ...slots.map(run => ({kind:'deleted' as const,run})),
    ...[...(s.tools?.records.values() ?? [])].filter(r => r.visitorId === chat.visitorId).map(run => ({ kind: 'material' as const, run })),
    ...s.details.listByVisitor(chat.visitorId).map((run) => ({ kind: 'detail' as const, run })),
    ...s.videos.listByVisitor(chat.visitorId).map((run) => ({ kind: 'video' as const, run })),
    ...s.clips.listByVisitor(chat.visitorId).map((run) => ({ kind: 'clip' as const, run })),
  ].filter((t) => t.run.chatId === chat.chatId).sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt) || a.run.id.localeCompare(b.run.id));
  return all.flatMap((t, i) => t.kind === "deleted" ? [] : [{ ...t, ref: `T${i + 1}` }]) as Task[];
}

const nameOf = (task: Task) => (task.kind === 'material' ? names[task.run.tool] : task.kind === 'detail' ? task.run.plan?.productName || task.run.input.product : task.kind === 'video' ? task.run.input.title : task.run.source?.name) || '未命名';

function imageNote(run: DetailRun, i: number): string {
  const image = run.images[i];
  if (!image) return '未开始';
  if (image.state === 'checked') {
    const errors = image.review?.issues.filter((x) => x.severity === 'error').length ?? 0;
    return errors > 0 ? `质检发现 ${errors} 个问题` : '质检通过';
  }
  return ({ pending: '排队中', generating: '生成中', generated: '已生成未质检', uncertain: '结果不明', rejected: '没有生成' } as Record<string, string>)[image.state] ?? image.state;
}

function summarize(task: Task): string {
  const head = `${task.ref} ${KIND_NAME[task.kind]}「${nameOf(task)}」：${STATUS[task.run.status] ?? task.run.status}`;
  if (task.kind === 'detail') {
    const run = task.run;
    const pages = (run.pages ?? []).map((p, i) => `${i + 1}.${p.title}${run.images.length ? `（${imageNote(run, i)}）` : ''}`).join('；');
    const pending = (run.proposals ?? []).map((p) => `第 ${p.page + 1} 张`).join('、');
    return [head, pages && `共 ${run.pages!.length} 张：${pages}`, run.setReview?.issues.length ? `整套检查有 ${run.setReview.issues.length} 个问题` : '', pending && `有修改在等用户确认：${pending}`, run.error && `原因：${run.error.message}`].filter(Boolean).join('。');
  }
  if (task.kind === 'video') {
    const run = task.run;
    return [head, `${run.settings.duration} 秒 ${run.settings.ratio} ${run.settings.resolution}`, run.error && `原因：${run.error.message}`].filter(Boolean).join('。');
  }
  if (task.kind === 'material') return head;
  const run = task.run;
  const clips = run.candidates.map((c) => {
    const clip = run.clips.find((x) => x.candidateId === c.id);
    return `片段${c.id}「${c.title}」${clock(c.start)}–${clock(c.end)}${clip ? (clip.state === 'done' ? '已剪好' : clip.state === 'failed' ? '剪辑失败' : '剪辑中') : ''}`;
  }).join('；');
  return [head, run.source && `录像时长 ${clock(run.source.durationSec)}`, clips, run.error && `原因：${run.error.message}`].filter(Boolean).join('。');
}

const MAX_DIGEST = 1800;

/** 带给 Agent 的任务动态。没有任务时返回空字符串。太长时从最早的任务开始省略。 */
export function buildDigest(tasks: Task[]): string {
  if (tasks.length === 0) return '';
  const lines = tasks.map(summarize);
  let omitted = 0;
  while (lines.length > 1 && lines.join('\n').length > MAX_DIGEST) { lines.shift(); omitted += 1; }
  const body = lines.map((l) => l.slice(0, MAX_DIGEST)).join('\n');
  return `[任务动态]\n${omitted > 0 ? `（更早的 ${omitted} 个任务已省略，可用 get_task_detail 查看）\n` : ''}${body}\n[/任务动态]`;
}

/** 一个任务的完整内容，给 Agent 的查询工具用。 */
export function describeTask(s: Services, task: Task): Record<string, unknown> {
  const base = { task: task.ref, type: KIND_NAME[task.kind], name: nameOf(task), status: STATUS[task.run.status] ?? task.run.status, error: task.run.error?.message ?? null };
  if (task.kind === 'detail') {
    const run = task.run;
    return {
      ...base,
      userRequest: run.input,
      productFacts: run.plan?.facts ?? [],
      visualConcept: run.artDirection?.concept ?? null,
      pages: (run.pages ?? []).map((p, i) => ({
        page: i + 1, kind: p.kind === 'HERO' ? '首图' : '详情图', title: p.title, copyOnImage: p.copy, sceneDescription: p.prompt,
        state: imageNote(run, i), reviewIssues: run.images[i]?.review?.issues.map((x) => `${x.severity === 'error' ? '严重' : '提醒'}：${x.message}`) ?? [],
      })),
      setReviewIssues: run.setReview?.issues.map((x) => `${x.pages.length ? `第 ${x.pages.map((p) => p + 1).join('、')} 张：` : ''}${x.message}`) ?? [],
      editsWaitingForUser: (run.proposals ?? []).map((p) => ({ page: p.page + 1, newCopy: p.copy ?? null, sceneChanged: !!p.prompt })),
      note: '你只能看到文字和质检结论，看不到图片本身。',
    };
  }
  if (task.kind === 'video') {
    const run = task.run;
    return { ...base, productTitle: run.input.title, description: run.input.description, settings: run.settings, estimatedUnits: estimateUnits(run.settings), generated: !!run.file, note: '你看不到视频内容。这个视频由模型一次生成，不能局部修改，只能重新创建任务。' };
  }
  if (task.kind === 'material') return { ...base, params: task.run.params, resultCount: task.run.outputs.length, score: task.run.result, imageSource: task.run.imageSource, note: task.run.note };
  const run = task.run;
  const lines = s.clips.lines(run);
  return {
    ...base,
    recording: run.source ? { name: run.source.name, duration: clock(run.source.durationSec) } : null,
    userCriteria: run.input.criteria,
    clips: run.candidates.map((c) => {
      const clip = run.clips.find((x) => x.candidateId === c.id);
      return {
        clip: c.id, title: c.title, kind: c.kind, product: c.product, startSec: c.start, endSec: c.end, time: `${clock(c.start)}–${clock(c.end)}`, whyPicked: c.reason,
        state: clip ? ({ done: '已剪好', failed: '剪辑失败', rendering: '剪辑中', pending: '等待剪辑' } as Record<string, string>)[clip.state] : '候选，未剪辑',
        // 这个片段里主播说的话，可以用来提炼卖点
        transcript: lines.filter((l) => l.end > c.start && l.start < c.end).map((l) => l.text).join('').slice(0, 800),
      };
    }),
    note: '你看不到画面，只能看到主播说的话。',
  };
}

/** 引擎里的工具调过来：查询或修改任务。出错时返回 ok:false 和原因，让 Agent 能看懂并转告用户。 */
export function handleTool(s: Services, chat: ChatRef, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const tasks = listTasks(s, chat);
  const find = () => tasks.find((t) => t.ref.toLowerCase() === String(args.task ?? '').trim().toLowerCase());
  const missing = () => ({ ok: false, error: tasks.length === 0 ? '这个会话里还没有任何任务' : `没有编号为 ${args.task} 的任务，可用的编号是 ${tasks.map((t) => t.ref).join('、')}` });
  try {
    if (tool === 'get_task_detail') {
      const task = find();
      return task ? { ok: true, ...describeTask(s, task) } : missing();
    }
    if (tool === 'request_detail_edit') {
      const task = find();
      if (!task) return missing();
      if (task.kind !== 'detail') return { ok: false, error: `${task.ref} 是${KIND_NAME[task.kind]}任务，这个工具只能修改智能商详的图` };
      const proposal = s.details.proposeEdit(task.run, Number(args.page) - 1, { copy: args.copy, prompt: args.prompt });
      return { ok: true, status: 'waiting_for_user', message: `修改已经放到 ${task.ref} 的任务卡片上，等用户点「确认并重新生成」才会执行（会重新生成第 ${proposal.page + 1} 张，消耗一次出图额度）。现在还没有修改，也没有重新生成。` };
    }
    if (tool === 'adjust_live_clip') {
      const task = find();
      if (!task) return missing();
      if (task.kind !== 'clip') return { ok: false, error: `${task.ref} 是${KIND_NAME[task.kind]}任务，这个工具只能调整直播切片` };
      const { candidate, rerendering } = s.clips.adjust(task.run, args.clip, { start: args.startSec, end: args.endSec, title: args.title });
      return { ok: true, clip: candidate.id, title: candidate.title, startSec: candidate.start, endSec: candidate.end, time: `${clock(candidate.start)}–${clock(candidate.end)}`, message: `${rerendering ? '已调整，正在重新剪辑这个片段，稍后在卡片里查看。' : '已调整。'}起止时间已对齐到完整的句子，可能和要求的时间差一点。` };
    }
    return { ok: false, error: '不支持的操作' };
  } catch (err) {
    // 只有我们自己抛出的、给用户看的错误（带 status）才原样返回
    return { ok: false, error: (err as { status?: number }).status ? (err as Error).message : '操作失败，请稍后重试' };
  }
}

export function taskSources(s: Services, chat: ChatRef, fromTask: unknown, max: number): Buffer[] {
  const ref = String(fromTask ?? '').trim().toLowerCase();
  const task = listTasks(s, chat).find(t => t.ref.toLowerCase() === ref);
  if (task?.kind === 'detail') return s.details.sourceImages(task.run).slice(0, max);
  if (task?.kind === 'video') return s.videos.sourceImages(task.run).slice(0, max);
  if (task?.kind === 'material') return s.tools!.sourceImages(task.run, true).slice(0, max);
  return [];
}
