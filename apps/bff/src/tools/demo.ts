import sharp from 'sharp';
import type { Run } from './types.ts';
export async function demo(run: Run, image: Buffer, images = [image]) {
  const { width, height } = await sharp(image).metadata();
  const p = run.params;
  if (run.tool === 'detail-draft') {
    let height = 0;
    const layers = [];
    for (const source of images) {
      const {data,info} = await sharp(source).resize({width:640}).png().toBuffer({resolveWithObject:true});
      layers.push({input:data,left:0,top:height});
      height += info.height;
    }
    layers.push({input:Buffer.from('<svg width="120" height="55"><rect width="120" height="55"/><text x="15" y="39" fill="white" font-size="32">演示</text></svg>'),left:0,top:0});
    return sharp({create:{width:640,height,channels:3,background:'white'}}).composite(layers).png().toBuffer();
  }
  const edge = p.resolution === '4k' ? 4096 : 2048;
  if (run.tool === 'upscale')
    return sharp(image)
      .resize(edge,edge,{fit:'inside'})
      .png()
      .toBuffer();
  if (run.tool === 'expand') {
    const pad = (key: string, size: number) => Math.round((Number(p[key]) - 1) * size);
    const left = pad('left', width),
      top = pad('top', height);
    const background = await sharp(image)
      .resize(width + left + pad('right', width), height + top + pad('bottom', height), { fit: 'fill' })
      .blur(16)
      .png()
      .toBuffer();
    return sharp(background)
      .composite([{ input: image, left, top }])
      .png()
      .toBuffer();
  }
  if (run.tool === 'change-background') {
    const svg = Buffer.from(
      `<svg width="${width}" height="${height}"><defs><linearGradient id="g"><stop stop-color="#abceed"/><stop offset="1" stop-color="#f4d8cd"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`,
    );
    return sharp(svg)
      .composite([{ input: image }])
      .png()
      .toBuffer();
  }
  if (run.tool === 'remove-watermark') return sharp(image).png().toBuffer();
  const svg = Buffer.from(
    `<svg width="${width}" height="${height}"><rect width="24%" height="13%" fill="#222"/><text x="2%" y="10%" fill="white" font-size="${Math.min(width, height) * 0.08}">演示</text></svg>`,
  );
  return sharp(image)
    .composite([{ input: svg }])
    .png()
    .toBuffer();
}
