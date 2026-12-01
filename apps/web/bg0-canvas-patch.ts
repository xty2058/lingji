// 让 @bg0/browser 能在 Web Worker 里运行（抠图移到后台线程，页面不再卡住）。
//
// 这个库只有 dist/image.js 里的两处 document.createElement('canvas') 依赖页面主线程。
// 2026-11-27 实测：在 Worker 里伪造一个全局 document 不可行——transformers.js / onnxruntime
// 会用 typeof document 判断「是否在页面里」，误判后调用 document.querySelector 等页面专有方法，
// 模型加载失败。所以不伪造全局对象，改为打包时只替换这两处：有 document 时照旧，没有时用 OffscreenCanvas。
//
// 库升级后如果这两处代码变了，构建直接报错，提醒重新核对，而不是悄悄失效。
import type { Plugin } from 'vite';

const TARGET = /[\\/]@bg0[\\/]browser[\\/]dist[\\/]image\.js(\?.*)?$/;
const CALL = "document.createElement('canvas')";
const EXPECTED = 2;

export const CANVAS_HELPER = `
function __bg0Canvas() {
  if (typeof document !== 'undefined') return document.createElement('canvas');
  const canvas = new OffscreenCanvas(1, 1);
  canvas.toBlob = (callback, type = 'image/png') => { canvas.convertToBlob({ type }).then(callback, () => callback(null)); };
  return canvas;
}
`;

export function patchBg0Image(code: string): string {
  const count = code.split(CALL).length - 1;
  if (count !== EXPECTED) {
    throw new Error(`@bg0/browser 的 image.js 里 ${CALL} 出现了 ${count} 次（预期 ${EXPECTED} 次）：库可能升级了，请重新核对后台抠图的兼容处理`);
  }
  return code.split(CALL).join('__bg0Canvas()') + CANVAS_HELPER;
}

export function bg0CanvasPatch(): Plugin {
  return {
    name: 'lingji-bg0-canvas-patch',
    enforce: 'pre',
    transform(code, id) {
      if (!TARGET.test(id)) return null;
      return { code: patchBg0Image(code), map: null };
    },
  };
}
