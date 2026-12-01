// Bundled libvips has no BMP loader. Decode uncompressed Windows bitmaps for
// local previews while keeping the dimensions and the uploaded pixels intact.
import sharp from 'sharp';
import { problem } from './types.ts';

export async function bitmapPng(data: Buffer) {
  if (data.length < 54 || data.toString('ascii', 0, 2) !== 'BM') return problem(400, 'BMP 文件头无效');
  const header = data.readUInt32LE(14),
    offset = data.readUInt32LE(10);
  const width = data.readInt32LE(18),
    signedHeight = data.readInt32LE(22),
    height = Math.abs(signedHeight);
  const bits = data.readUInt16LE(28);
  if (
    header < 40 ||
    offset < 14 + header ||
    data.readUInt16LE(26) !== 1 ||
    data.readUInt32LE(30) !== 0 ||
    ![1, 4, 8, 16, 24, 32].includes(bits)
  )
    problem(400, '请将该 BMP 转为普通未压缩 BMP 或 PNG');
  const stride = Math.ceil((width * bits) / 32) * 4;
  if (width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 40_000_000 || offset + height * stride > data.length)
    problem(400, 'BMP 尺寸过大或像素数据不完整');
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const row = offset + (signedHeight > 0 ? height - 1 - y : y) * stride;
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 3;
      let src = row + Math.floor((x * bits) / 8);
      if (bits < 16) {
        const index = (data[src] >> (8 - bits - ((x * bits) % 8))) & ((1 << bits) - 1);
        src = 14 + header + index * 4;
        if (src + 4 > offset) problem(400, 'BMP 调色板无效');
      } else if (bits === 16) {
        const color = data.readUInt16LE(src);
        for (let i = 0; i < 3; i++) pixels[dst + i] = Math.round((((color >> (10 - 5 * i)) & 31) * 255) / 31);
        continue;
      }
      pixels[dst] = data[src + 2];
      pixels[dst + 1] = data[src + 1];
      pixels[dst + 2] = data[src];
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}
