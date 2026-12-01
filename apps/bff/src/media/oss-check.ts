import { deleteObject, MediaUploadError, objectKey, presignGet, putObject } from './oss.ts';

// 20 × 16 的 24 位 BMP，64 字节头部加上 960 字节像素。
const image = Buffer.alloc(1024);
image.write('BM');
image.writeUInt32LE(image.length, 2);
image.writeUInt32LE(64, 10);
image.writeUInt32LE(40, 14);
image.writeInt32LE(20, 18);
image.writeInt32LE(16, 22);
image.writeUInt16LE(1, 26);
image.writeUInt16LE(24, 28);
const key = objectKey('bmp');
let uploaded = false;
let step = '上传';
try {
  await putObject(key, image, 'image/bmp');
  uploaded = true;
  console.log('上传成功');
  step = '下载比对';
  const res = await fetch(presignGet(key), {redirect:'error', signal:AbortSignal.timeout(60_000)});
  if (!res.ok) throw new MediaUploadError('下载返回 HTTP ' + res.status);
  if (!image.equals(Buffer.from(await res.arrayBuffer()))) throw new MediaUploadError('下载内容不一致');
  console.log('下载比对成功');
} catch (err) {
  console.error(step + '失败：' + (err instanceof MediaUploadError ? err.message : '请检查网络和地址'));
  process.exitCode = 1;
} finally {
  if (uploaded) {
    if (await deleteObject(key)) console.log('删除成功');
    else process.exitCode = 1;
  }
}
if (!process.exitCode) console.log('OSS 配置可用');
