import type { ClipRunView } from '../components/ClipRunCard';
import type { DetailRunView } from '../components/DetailRunCard';
import type { VideoRunView } from '../components/VideoRunCard';

const picture = (id: string) => `/dev-samples/${id}.webp`;
const detailProduct = '智利车厘子 JJJ级 1kg礼盒';
export const detailSource = picture('detail-source');
const videoSource = picture('video-source');
const clipPoster = picture('thermos-frame');
const updatedAt = '2026-11-22T13:20:00+08:00';

const detailPages: DetailRunView['pages'] = [
  { kind: 'HERO', title: detailProduct, copy: ['智利车厘子', 'JJJ级 1kg礼盒'] },
  { kind: 'DETAIL', title: '挑车厘子 先看果梗', copy: ['挑车厘子 先看果梗', '观察果梗的颜色和状态'] },
  { kind: 'DETAIL', title: '凑近看 更放心', copy: ['凑近看 更放心', '果皮和果形看得清楚'] },
  { kind: 'DETAIL', title: '好状态 藏在细节里', copy: ['好状态 藏在细节里', '近看果面与果梗的细节'] },
  { kind: 'DETAIL', title: '什么时候都想抓一颗', copy: ['什么时候都想抓一颗', '午后小食，和家人一起分享'] },
  { kind: 'DETAIL', title: '智利车厘子 规格一目了然', copy: ['智利车厘子 规格一目了然', 'JJJ级 · 1kg礼盒'] },
  { kind: 'DETAIL', title: '收到这样吃', copy: ['收到这样吃', '冷藏保存，食用前用清水洗净'] },
];

const detailBase: DetailRunView = {
  id: 'demo-detail', status: 'RUNNING', stage: 'PLAN', mock: true, productName: detailProduct, updatedAt,
  facts: ['智利产地', 'JJJ级', '1kg礼盒'], concept: '用自然光呈现车厘子的色泽、果梗和果面，搭配礼盒与食用场景。',
  questions: [], pages: [], images: [], setReview: null, proposals: [], longImageUrl: null, error: null,
};
const detailImages: DetailRunView['images'] = detailPages.map((_, i) => ({
  state: 'checked', url: picture(`detail-${i}`), error: null, review: { passed: true, issues: [] },
}));

export const completedDetailRun: DetailRunView = {
  ...detailBase, status: 'COMPLETED', stage: 'DONE', pages: detailPages, longImageUrl: picture('detail-long'),
  images: detailImages.map((image, i) => i !== 4 ? image : ({
    ...image, review: { passed: false, issues: [{ kind: 'copy', message: '图上小字较小，建议放大核对', severity: 'warning' }] },
  })),
};

export const detailCards = [
  { label: '规划中', run: detailBase },
  {
    label: '等你补充信息',
    run: {
      ...detailBase, id: 'demo-detail-input', status: 'WAITING_INPUT', stage: 'INPUT',
      questions: [{ field: 'fruitDiameter', question: '果径是多少？', suggestions: ['26–28mm', '28–30mm', '30mm 以上'] }],
    },
  },
  {
    label: '等你确认分镜',
    run: {
      ...detailBase, id: 'demo-detail-prompts', status: 'WAITING_PROMPTS', stage: 'PROMPTS',
      pages: detailPages.map((page, i) => i === 0 ? { ...page, thumbnail: detailSource } : page),
    },
  },
  {
    label: '出图中（3/7）',
    run: {
      ...detailBase, stage: 'GENERATE', pages: detailPages,
      images: detailImages.map((image, i) => i < 3 ? image : ({
        state: i === 3 ? 'generating' : 'pending', url: null, error: null, review: null,
      })),
    },
  },
  {
    label: '已完成（含 1 张有质检问题）',
    run: completedDetailRun,
  },
  {
    label: '部分完成',
    run: {
      ...completedDetailRun, status: 'PARTIAL', longImageUrl: null,
      images: detailImages.map((image, i) => i < 6 ? image : ({
        state: 'uncertain', url: null, review: null, error: { code: 'DEMO_TIMEOUT', message: '暂时查不到这张图的生成结果。' },
      })),
    },
  },
  {
    label: '失败',
    run: { ...detailBase, status: 'FAILED', stage: 'GENERATE', error: { code: 'DEMO_TIMEOUT', message: '出图服务响应超时，可以继续当前任务。' } },
  },
  { label: '已中断', run: { ...detailBase, status: 'INTERRUPTED', stage: 'GENERATE' } },
  { label: '已取消', run: { ...detailBase, status: 'CANCELED', stage: 'PROMPTS' } },
] satisfies Array<{ label: string; run: DetailRunView }>;

const videoBase: VideoRunView = {
  id: 'demo-video', status: 'WAITING_CONFIRM', mock: true, title: '香辣笋干 开袋即食', updatedAt,
  description: '展示包装、开袋过程和香辣笋干的色泽与纹理。',
  settings: { duration: 15, ratio: '9:16', resolution: '720p' },
  estimatedUnits: 25.5, billedUnits: null, submitted: false, videoUrl: null, durationSec: null, error: null,
  sources: [{ url: videoSource, thumbUrl: videoSource }],
};

export const videoCards: Array<{ label: string; run: VideoRunView; poster?: string }> = [
  { label: '等你确认（含费用）', run: videoBase },
  { label: '生成中', run: { ...videoBase, status: 'RUNNING', submitted: true } },
  { label: '已完成', run: { ...videoBase, status: 'COMPLETED', submitted: true, billedUnits: 25.5, durationSec: 15 }, poster: videoSource },
  { label: '未生成', run: { ...videoBase, status: 'FAILED', error: { code: 'DEMO_FAILED', message: '视频服务暂时不可用。' } } },
  { label: '已暂停', run: { ...videoBase, status: 'INTERRUPTED', submitted: true } },
  { label: '已取消', run: { ...videoBase, status: 'CANCELED' } },
];

const candidates: ClipRunView['candidates'] = [
  { id: 1, start: 68, end: 104, title: '单手开盖演示', kind: '功能演示', product: '通勤保温杯', reason: '演示完整，打开杯盖的动作清晰。', score: 92, selected: true },
  { id: 2, start: 212, end: 242, title: '通勤携带实测', kind: '使用场景', product: '通勤保温杯', reason: '讲解了放进通勤包的尺寸和防漏表现。', score: 88, selected: true },
  { id: 3, start: 360, end: 386, title: '如何拆洗杯盖', kind: '答疑', product: '通勤保温杯', reason: '回答了直播间观众的清洁问题。', score: 80, selected: false },
];
const clips: ClipRunView['clips'] = candidates.slice(0, 2).map(({ id, start, end, title }) => ({
  id, start, end, title, state: 'done', url: null, error: null,
}));
const clipBase: ClipRunView = {
  id: 'demo-clip', status: 'WAITING_UPLOAD', stage: 'UPLOAD', mock: true, criteria: '', updatedAt, upload: null, source: null,
  progress: { chunksDone: 3, chunksTotal: 8, windowsDone: 0, windowsTotal: 0, clipsDone: 0, clipsTotal: 0 },
  hasUncertain: false, candidates: [], clips: [], error: null,
};
const source = { name: '保温杯新品直播回放.mp4', durationSec: 2420, width: 1920, height: 1080, removed: false, expiresAt: null };

export const clipCards: Array<{ label: string; run: ClipRunView; posters?: Record<number, string> }> = [
  { label: '等你上传录像', run: clipBase },
  { label: '等你确认识别', run: { ...clipBase, status: 'WAITING_CONFIRM', source } },
  { label: '识别中', run: { ...clipBase, status: 'RUNNING', stage: 'ASR', source } },
  { label: '挑片段中', run: { ...clipBase, status: 'RUNNING', stage: 'FIND', source, progress: { ...clipBase.progress, windowsDone: 2, windowsTotal: 5 } } },
  { label: '等你选片', run: { ...clipBase, status: 'WAITING_REVIEW', stage: 'REVIEW', source, candidates } },
  {
    label: '剪辑中',
    run: { ...clipBase, status: 'RUNNING', stage: 'RENDER', source, clips: [clips[0], { ...clips[1], state: 'rendering' }], progress: { ...clipBase.progress, clipsDone: 1, clipsTotal: 2 } },
    posters: { 1: clipPoster },
  },
  { label: '已完成', run: { ...clipBase, status: 'COMPLETED', stage: 'DONE', source, clips, candidates }, posters: { 1: clipPoster, 2: clipPoster } },
  {
    label: '部分完成', run: {
      ...clipBase, status: 'PARTIAL', stage: 'RENDER', source, candidates,
      clips: [clips[0], { ...clips[1], state: 'failed' }],
    },
    posters: { 1: clipPoster },
  },
  { label: '失败', run: { ...clipBase, status: 'FAILED', stage: 'ASR', source, error: { code: 'DEMO_FAILED', message: '录像识别失败，可以继续。' } } },
  { label: '已中断', run: { ...clipBase, status: 'INTERRUPTED', stage: 'ASR', source } },
  { label: '已取消', run: { ...clipBase, status: 'CANCELED', source } },
];
