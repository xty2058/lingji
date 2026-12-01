// Worker 里没有 localStorage，抠图库用它记录「这台浏览器 WebGPU 失败过」。给一个内存版即可。
// 注意：不要在这里伪造全局 document——transformers.js / onnxruntime 会据此误判为页面环境而加载失败；
// 画布的处理在打包时完成，见 apps/web/bg0-canvas-patch.ts。
export function installCutoutCompat(scope: object = globalThis) {
  if (!('localStorage' in scope)) {
    const values = new Map<string, string>();
    Object.assign(scope, {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    });
  }
}
