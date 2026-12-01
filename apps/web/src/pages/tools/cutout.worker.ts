import { installCutoutCompat } from './cutout-compat';
import type { RemoveBackgroundOptions } from '@bg0/browser';

self.onmessage = async ({data}: MessageEvent<{id:number; file:Blob; options:Pick<RemoveBackgroundOptions,'quality'>}>) => {
  const {id,file,options} = data;
  try {
    installCutoutCompat();
    // 验证当前浏览器的后台画布能改尺寸并作为 drawImage 的输入（打包补丁在后台线程里用的就是它）。
    if (typeof OffscreenCanvas === 'undefined') throw new Error('后台画布不可用');
    const mask = new OffscreenCanvas(1, 1);
    mask.width = 2;
    mask.height = 3;
    const ctx = new OffscreenCanvas(1, 1).getContext('2d');
    if (mask.width !== 2 || mask.height !== 3 || !ctx) throw new Error('后台画布不可用');
    ctx.drawImage(mask, 0, 0);
    const {removeBackground} = await import('@bg0/browser');
    const {blob} = await removeBackground(file, {...options,
      onProgress: p => self.postMessage({id,type:'progress',...p}),
    });
    self.postMessage({id,type:'done',blob});
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : 'worker-error';
    // 库会把底层错误包成「模型加载不了」，把原因一起带回去，主线程回退时打印出来便于排查
    const cause = error && typeof error === 'object' && 'cause' in error ? (error as {cause?: unknown}).cause : undefined;
    const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : cause ? String(cause) : '';
    self.postMessage({id,type:'error',code,message:(error instanceof Error ? error.message : String(error)) + (detail ? `（原因：${detail.slice(0, 300)}）` : '')});
  }
};
