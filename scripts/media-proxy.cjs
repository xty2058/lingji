// 只放行临时图片的小代理：隧道只连到这里，公网上只能访问 /media/<token>，后台其余接口（包括 /internal）都访问不到。
// 由 scripts/tunnel.sh 启动，一般不用手动运行。
const http = require('http');

const PORT = Number(process.env.MEDIA_PROXY_PORT || 8790);
const BFF = { host: '127.0.0.1', port: Number(process.env.BFF_PORT || 8787) };
const ALLOWED = /^\/media\/[A-Za-z0-9_-]{20,128}$/;

http.createServer((req, res) => {
  const path = (req.url || '').split('?')[0];
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !ALLOWED.test(path)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found');
  }
  const upstream = http.request({ ...BFF, method: req.method, path, headers: { accept: req.headers.accept || '*/*' } }, (up) => {
    const headers = {};
    for (const k of ['content-type', 'content-length', 'cache-control', 'x-content-type-options']) if (up.headers[k]) headers[k] = up.headers[k];
    res.writeHead(up.statusCode || 502, headers);
    up.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  upstream.end();
}).listen(PORT, '127.0.0.1', () => console.log(`[media-proxy] 监听 http://127.0.0.1:${PORT}，只转发 /media/<token> 到 ${BFF.host}:${BFF.port}`));
