import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { bg0CanvasPatch } from './bg0-canvas-patch';

export default defineConfig({
  // 后台抠图的 Worker 也要经过同一个补丁（见 bg0-canvas-patch.ts）
  worker: { format: 'es', plugins: () => [bg0CanvasPatch()] },
  plugins: [bg0CanvasPatch(), react()],
  // 开发模式下依赖会被预打包，插件改不到；把 @bg0/browser 排除在外，它依赖的 transformers 照常预打包
  optimizeDeps: { exclude: ['@bg0/browser'], include: ['@huggingface/transformers'] },
  server: {
    port: 5173,
    host: '127.0.0.1',
    // 浏览器只访问同源的 /bff，由开发服务器转发给 BFF
    proxy: { '/media': 'http://127.0.0.1:8787', '/bff': { target: 'http://127.0.0.1:8787', changeOrigin: false } },
  },
});
