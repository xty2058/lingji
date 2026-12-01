// 重点测失败路径：这些是会让用户多花钱或丢进度的地方。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { DetailService } from './service.ts';
import { ModelHttpError } from './errors.ts';
import { klingAspectRatio, type Models, type Recovered } from './models.ts';
import type { DetailRun } from './types.ts';

const png = (color = '#19abff') => sharp({ create: { width: 64, height: 96, channels: 3, background: color } }).png().toBuffer();

interface FakeOptions {
  pages?: number;
  questions?: boolean;
  /** 返回要抛出的错误，或 undefined 表示正常出图。call 是这张图第几次被请求（从 1 开始）。 */
  imageFailure?: (index: number, call: number) => Error | undefined;
  textFailure?: (task: string, call: number) => Error | undefined;
  review?: (call: number) => unknown;
}

function fakeModels(options: FakeOptions = {}) {
  const calls = { image: [] as number[], text: [] as string[] };
  const pages = options.pages ?? 4;
  const models: Models = {
    mock: false,
    text: {
      async structured(req) {
        calls.text.push(req.task);
        const n = calls.text.filter((t) => t === req.task).length;
        const failure = options.textFailure?.(req.task, n);
        if (failure) throw failure;
        const input = req.input as any;
        if (req.task === 'plan') {
          return {
            productName: '保温杯', category: '杯壶', facts: ['图片：银色杯身'],
            missingFields: options.questions && input.allowQuestions ? [{ field: 'audience', question: '卖给谁？', suggestions: ['上班族', '学生', '送礼'] }] : [],
            sections: Array.from({ length: pages }, (_, i) => ({ kind: i ? 'DETAIL' : 'HERO', title: `第${i + 1}屏`, objective: '说明', copy: `标题${i + 1}\n说明文字` })),
          };
        }
        if (req.task === 'direction') return { concept: '简洁', palette: ['#fff'], typography: '黑体', sections: input.plan.sections.map((_: unknown, i: number) => ({ sectionIndex: i, prompt: `画面${i}`, textBlocks: [`标题${i + 1}`] })) };
        if (req.task === 'image_review') return options.review?.(n) ?? { passed: true, issues: [] };
        return { passed: true, issues: [] };
      },
    },
    image: {
      async generate(req) {
        const index = Number(/画面(\d+)/.exec(req.prompt)![1]);
        calls.image.push(index);
        const failure = options.imageFailure?.(index, calls.image.filter((i) => i === index).length);
        if (failure) throw failure;
        return png();
      },
    },
  };
  return { models, calls };
}

const timeout = () => Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
const newDir = () => mkdtempSync(join(tmpdir(), 'lingji-detail-'));
const input = { product: '保温杯', sellingPoints: '保温', requirements: '简洁' };

async function createRun(service: DetailService, toolCallId = 'call-1') {
  const run = await service.create({ chatId: 'chat-0001', visitorId: 'v1', toolCallId, input, loadSourceImages: async () => [await png('#cccccc')] });
  await service.idle(run);
  return run;
}

async function toPrompts(service: DetailService) {
  const run = await createRun(service);
  assert.equal(run.status, 'WAITING_PROMPTS');
  return run;
}

async function approve(service: DetailService, run: DetailRun) {
  service.approve(run, run.pages!.map((p) => ({ prompt: p.prompt, copy: p.copy })));
  await service.idle(run);
}

test('完整流程：规划、分镜、等用户确认、出图、质检，全部通过', async () => {
  const { models, calls } = fakeModels();
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  assert.equal(calls.image.length, 0, '用户确认前不应该出图');
  await approve(service, run);
  assert.equal(run.status, 'COMPLETED');
  assert.deepEqual(calls.image, [0, 1, 2, 3]);
  assert.ok(run.images.every((image) => image.state === 'checked' && image.review?.passed));
  assert.equal(run.setReview?.passed, true);
  assert.ok((await service.longImage(run))!.length > 0);
});

test('同一次工具调用重复建任务，只会有一个任务', async () => {
  const { models, calls } = fakeModels();
  const service = new DetailService(newDir(), models);
  const args = { chatId: 'chat-0001', visitorId: 'v1', toolCallId: 'call-1', input, loadSourceImages: async () => [await png()] };
  const [a, b] = await Promise.all([service.create(args), service.create(args)]);
  await service.idle(a);
  assert.equal(a.id, b.id);
  assert.equal(calls.text.filter((t) => t === 'plan').length, 1);
});

test('没有商品图时不调用任何模型', async () => {
  const { models, calls } = fakeModels();
  const service = new DetailService(newDir(), models);
  const run = await service.create({ chatId: 'chat-0001', visitorId: 'v1', toolCallId: 'c', input, loadSourceImages: async () => [] });
  assert.equal(run.status, 'FAILED');
  assert.equal(run.error?.code, 'NO_PRODUCT_IMAGE');
  assert.equal(calls.text.length, 0);
});

test('缺资料时先追问，用户回答后带着回答重新规划', async () => {
  const { models, calls } = fakeModels({ questions: true });
  const service = new DetailService(newDir(), models);
  const run = await createRun(service);
  assert.equal(run.status, 'WAITING_INPUT');
  service.answer(run, { audience: '上班族', 无关字段: 'x' });
  await service.idle(run);
  assert.equal(run.status, 'WAITING_PROMPTS');
  assert.deepEqual(run.answers, { audience: '上班族' });
  assert.equal(calls.text.filter((t) => t === 'plan').length, 2);
});

test('单张超时：不自动重发，其他图照常生成；没授权时继续也不重发；授权后只重发这一张', async () => {
  const { models, calls } = fakeModels({ imageFailure: (index, call) => (index === 2 && call === 1 ? timeout() : undefined) });
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  await approve(service, run);
  assert.equal(run.status, 'PARTIAL');
  assert.equal(run.images[2].state, 'uncertain');
  assert.equal(run.images[2].error?.code, 'PROVIDER_TIMEOUT');
  assert.deepEqual(calls.image, [0, 1, 2, 3], '超时的那张只请求了一次，其他图不受影响');

  service.resume(run, []);
  await service.idle(run);
  assert.equal(calls.image.length, 4, '用户没有同意重发，不应该再次请求');
  assert.equal(run.images[2].state, 'uncertain');

  service.resume(run, [2]);
  await service.idle(run);
  assert.deepEqual(calls.image, [0, 1, 2, 3, 2], '只重发了第 3 张');
  assert.equal(run.status, 'COMPLETED');
});

test('鉴权失败：停掉整批，不继续烧请求；修好后继续不需要额外授权', async () => {
  let broken = true;
  const { models, calls } = fakeModels({ imageFailure: () => (broken ? new ModelHttpError(401) : undefined) });
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  await approve(service, run);
  assert.equal(run.status, 'FAILED');
  assert.equal(run.error?.code, 'PROVIDER_AUTH_ERROR');
  assert.deepEqual(calls.image, [0], '首图被拒后不再请求后面的图');
  assert.equal(run.images[0].state, 'rejected');

  broken = false;
  service.resume(run, []);
  await service.idle(run);
  assert.equal(run.status, 'COMPLETED');
  assert.deepEqual(calls.image, [0, 0, 1, 2, 3]);
});

test('服务重启：在途请求标为结果不明，重启后不自动重发，已生成的图保留', async () => {
  const dir = newDir();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = fakeModels({});
  const original = first.models.image.generate.bind(first.models.image);
  first.models.image.generate = async (req) => { if (req.prompt.includes('画面1')) await gate; return original(req); };
  const a = new DetailService(dir, first.models);
  const run = await toPrompts(a);
  a.approve(run, run.pages!.map((p) => ({ prompt: p.prompt, copy: p.copy })));
  // 等到首图完成、第 2 张卡在请求途中
  while (run.images[1]?.state !== 'generating') await new Promise((r) => setTimeout(r, 10));

  // 模拟进程被杀后重启：用同一个目录新建服务
  const second = fakeModels();
  const b = new DetailService(dir, second.models);
  const restored = b.get('chat-0001', 'call-1')!;
  assert.equal(restored.status, 'INTERRUPTED');
  assert.equal(restored.images[0].state, 'generated');
  assert.equal(restored.images[1].state, 'uncertain');

  b.resume(restored, []);
  await b.idle(restored);
  assert.ok(!second.calls.image.includes(0), '已生成的首图不重做');
  assert.ok(!second.calls.image.includes(1), '结果不明的那张没有授权不重发');
  assert.equal(restored.status, 'PARTIAL');
  release();
  await a.idle(run);
});

test('规划阶段出错：任务停下并说明原因，继续后重新规划', async () => {
  const { models, calls } = fakeModels({ textFailure: (task, call) => (task === 'plan' && call === 1 ? new ModelHttpError(500) : undefined) });
  const service = new DetailService(newDir(), models);
  const run = await createRun(service);
  assert.equal(run.status, 'FAILED');
  assert.equal(run.error?.code, 'PROVIDER_SERVER_ERROR');
  service.resume(run, []);
  await service.idle(run);
  assert.equal(run.status, 'WAITING_PROMPTS');
  assert.equal(calls.text.filter((t) => t === 'plan').length, 2);
});

test('质检发现严重问题：任务标为部分完成；重新生成这一张后会重新质检', async () => {
  const { models, calls } = fakeModels({ pages: 2, review: (call) => (call === 2 ? { passed: true, issues: [{ kind: 'copy', message: '标题有错字', severity: 'error' }] } : { passed: true, issues: [] }) });
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  await approve(service, run);
  assert.equal(run.status, 'PARTIAL');
  assert.equal(run.images[1].review?.passed, false, '列出了严重问题就按不通过算，即使模型自称通过');

  service.resume(run, [1]);
  await service.idle(run);
  assert.deepEqual(calls.image, [0, 1, 1]);
  assert.equal(run.images[1].version, 2);
  assert.equal(run.status, 'COMPLETED');
});

test('用户可以改提示词和文案；确认时张数必须一致', async () => {
  const { models } = fakeModels({ pages: 2 });
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  assert.throws(() => service.approve(run, [{ prompt: 'x', copy: [] }]), /张数/);
  service.approve(run, [{ prompt: '画面0 改过', copy: ['新标题'] }, { prompt: '画面1', copy: [] }]);
  await service.idle(run);
  assert.equal(run.pages![0].copy[0], '新标题');
  assert.equal(run.status, 'COMPLETED');
});

test('取消：等待确认时取消后不会出图', async () => {
  const { models, calls } = fakeModels();
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  service.cancel(run);
  assert.equal(run.status, 'CANCELED');
  assert.equal(calls.image.length, 0);
});

test('供应商支持凭编号查询时：结果不明的图先查询，查到就直接用，不重发、不重复计费', async () => {
  const { models, calls } = fakeModels({ imageFailure: (index, call) => (index === 1 && call === 1 ? timeout() : undefined) });
  const asked: string[] = [];
  models.image.recover = async (requestId): Promise<Recovered> => { asked.push(requestId); return { state: 'succeeded', data: await png('#00ff00') }; };
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  await approve(service, run);
  assert.equal(run.images[1].state, 'uncertain');
  const sentId = run.requests['GENERATE:1'].requestId;

  service.resume(run, []);
  await service.idle(run);
  assert.deepEqual(asked, [sentId], '用当初那次请求的编号去查');
  assert.deepEqual(calls.image, [0, 1, 2, 3], '没有重新请求出图');
  assert.equal(run.status, 'COMPLETED');
});

test('凭编号查询发现上游没有这个任务：说明当初没送达，自动重发一次', async () => {
  const { models, calls } = fakeModels({ imageFailure: (index, call) => (index === 1 && call === 1 ? timeout() : undefined) });
  models.image.recover = async (): Promise<Recovered> => ({ state: 'not_found' });
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  await approve(service, run);
  service.resume(run, []);
  await service.idle(run);
  assert.deepEqual(calls.image, [0, 1, 2, 3, 1]);
  assert.equal(run.status, 'COMPLETED');
});

test('凭编号查询仍然查不出结果：保持结果不明，不重发', async () => {
  const { models, calls } = fakeModels({ imageFailure: (index, call) => (index === 1 && call === 1 ? timeout() : undefined) });
  models.image.recover = async (): Promise<Recovered> => ({ state: 'unknown' });
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  await approve(service, run);
  service.resume(run, []);
  await service.idle(run);
  assert.equal(calls.image.length, 4);
  assert.equal(run.images[1].state, 'uncertain');
});

test('尺寸换算成可灵支持的宽高比', () => {
  assert.equal(klingAspectRatio('1024x1024'), '1:1');
  assert.equal(klingAspectRatio('1024x1536'), '2:3');
  assert.equal(klingAspectRatio('1536x2048'), '3:4');
  assert.equal(klingAspectRatio('乱写'), '1:1');
});

test('资产：缩略图比原图小且会缓存；压缩包里有每张图和长图；按访客隔离', async () => {
  const { models } = fakeModels({ pages: 3 });
  const service = new DetailService(newDir(), models);
  const run = await toPrompts(service);
  await approve(service, run);
  const thumb = await service.thumbnail(run, 'image', 0);
  assert.equal((await sharp(thumb!).metadata()).format, 'webp');
  assert.deepEqual(await service.thumbnail(run, 'image', 0), thumb, '第二次直接读缓存');
  assert.ok(await service.thumbnail(run, 'source', 0));
  assert.equal(await service.thumbnail(run, 'image', 9), null);
  const { unzipSync } = await import('fflate');
  const names = Object.keys(unzipSync(new Uint8Array((await service.zip(run))!))).sort();
  assert.deepEqual(names, ['01-第1屏.png', '02-第2屏.png', '03-第3屏.png', '详情长图.jpg']);
  assert.equal(service.listByVisitor('v1').length, 1);
  assert.equal(service.listByVisitor('别人').length, 0);
});
