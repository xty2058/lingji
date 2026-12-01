import type { DetailService } from '../detail/service.ts';
import type { ToolService } from '../tools/service.ts';
import { bitmapPng } from '../tools/bitmap.ts';
import { fail, type Ref } from './store.ts';

export function shopAssets(
  details: Pick<DetailService, 'listByVisitor' | 'imageFile'>,
  tools: Pick<ToolService, 'get' | 'file'>,
) {
  function detail(visitor: string, id: string) {
    const run = details.listByVisitor(visitor).find((r) => r.id === id);
    if (!run || run.status !== 'COMPLETED')
      return fail('找不到已完成的商详任务', 404);
    return run;
  }
  return {
    full(visitor: string, id: string): Ref[] {
      return detail(visitor, id).images.map((_, index) => ({
        type: 'product-detail',
        taskId: id,
        index,
      }));
    },
    async resolve(visitor: string, ref: Ref) {
      if (ref.type === 'product-detail') {
        const run = detail(visitor, ref.taskId);
        if (!['checked', 'generated'].includes(run.images[ref.index]?.state))
          return fail('图片尚未完成');
        return details.imageFile(run, ref.index) ?? fail('图片不存在', 404);
      }
      const run = tools.get(visitor, ref.taskId);
      if (
        run.status !== 'succeeded' ||
        !run.outputs[ref.index]?.mime.startsWith('image/')
      )
        return fail('请选择已完成的图片');
      const f = await tools.file(
        visitor,
        ref.taskId,
        'outputs',
        ref.index,
        false,
      );
      return f.mime === 'image/bmp' ? bitmapPng(f.data) : f.data;
    },
  };
}
