import type { DetailRun } from '../detail/types.ts';
import type { VideoRun } from '../video/types.ts';
import type { ClipRun } from '../clip/types.ts';
import type { Content } from './source.ts';
export function ownsCompletedContent(c: Content, runs: { details: DetailRun[]; videos: VideoRun[]; clips: ClipRun[] }): boolean {
  if (c.type === 'product-detail') { const r = runs.details.find(r => r.id === c.taskId); return !!r && r.status !== 'CANCELED' && ['generated', 'checked'].includes(r.images[c.index]?.state) && !!r.images[c.index]?.file; }
  if (c.type === 'product-video') return c.index === 0 && runs.videos.some(r => r.id === c.taskId && r.status === 'COMPLETED' && !!r.file);
  return runs.clips.some(r => r.id === c.taskId && r.status !== 'CANCELED' && r.clips.some(p => p.candidateId === c.index && p.state === 'done' && !!p.file));
}
