import type { RemoveBackgroundOptions, RemovalProgress } from '@bg0/browser';

type Options = RemoveBackgroundOptions & {onFallback?: () => void};
type Reply = {id:number} & (RemovalProgress & {type:'progress'} | {type:'done';blob:Blob} | {type:'error';code:string;message:string});
let nextId = 0;

function inWorker(file: Blob, options: Options) {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') throw new Error('浏览器缺少 Worker 或 OffscreenCanvas');
  const worker = new Worker(new URL('./cutout.worker.ts', import.meta.url), { type: 'module' });
  const id = ++nextId;
  const {signal,onProgress,quality} = options;
  let abort: () => void;
  return new Promise<{blob: Blob}>((resolve,reject) => {
    abort = () => reject(signal?.reason);
    signal?.addEventListener('abort',abort,{once:true});
    worker.onerror = event => reject(new Error(event.message || 'Worker 加载失败'));
    worker.onmessageerror = () => reject(new Error('Worker 消息读取失败'));
    worker.onmessage = ({data}: MessageEvent<Reply>) => {
      if (data.id !== id) return;
      if (data.type === 'progress') onProgress?.(data);
      else if (data.type === 'done') resolve({blob:data.blob});
      else reject(Object.assign(new Error(data.message),{code:data.code}));
    };
    worker.postMessage({id,file,options:{quality}});
  }).finally(() => {
    signal?.removeEventListener('abort',abort);
    worker.terminate();
  });
}

const mainThread = async (file: Blob, options: RemoveBackgroundOptions) =>
  (await import('@bg0/browser')).removeBackground(file, options);

export async function removeBackground(file: Blob, options: Options = {}, fallback = mainThread) {
  options.signal?.throwIfAborted();
  try {
    return await inWorker(file,options);
  } catch (error) {
    options.signal?.throwIfAborted();
    console.warn('后台抠图不可用，已回退到主线程',error);
    options.onFallback?.();
    const {signal} = options;
    if (!signal) return fallback(file,options);
    let abort: () => void;
    const cancelled = new Promise<never>((_,reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
      if (signal.aborted) abort();
    });
    try {
      return await Promise.race([fallback(file,options),cancelled]);
    } finally {
      signal.removeEventListener('abort',abort!);
    }
  }
}
