import { layoutTags, fitText } from './layout';
export function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}
export interface Artwork {
  title: string;
  points: string[];
  price: string;
  color: string;
  layout: string;
  square: boolean;
}
export function drawArtwork(canvas: HTMLCanvasElement, image: HTMLImageElement, options: Artwork, maxEdge = Infinity) {
  const { title, points, price, color, layout, square } = options;
  const factor = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  const w = (canvas.width = square ? 800 : Math.max(1, Math.round(image.naturalWidth * factor)));
  const h = (canvas.height = square ? 800 : Math.max(1, Math.round(image.naturalHeight * factor)));
  const ctx = canvas.getContext('2d')!;
  const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
  const iw = image.naturalWidth * scale,
    ih = image.naturalHeight * scale;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(image, (w - iw) / 2, (h - ih) / 2, iw, ih);
  const side = layout === 'side';
  if (!square) {
    const tags = layoutTags(points,w,h,side,(line,size)=>{
      ctx.font = `600 ${size}px sans-serif`;
      return ctx.measureText(line).width;
    });
    const x = side ? w-tags.width : 0;
    const y = side ? h*.06 : h-tags.height;
    ctx.globalAlpha = .85;
    ctx.fillStyle = color;
    ctx.fillRect(x,y,tags.width,tags.height);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'white';
    ctx.textBaseline = 'middle';
    ctx.font = `600 ${tags.size}px sans-serif`;
    tags.rows.forEach((row,i)=>row.forEach(tag=>ctx.fillText(tag.text,x+tag.x,y+tags.pad+(i+.5)*tags.size*1.45)));
    return;
  }
  const x = side ? w * .67 : 0;
  const width = w - x;
  const pad = Math.min(w, h) * .018;
  const base = Math.min(w, h) * (side ? .04 : .05);
  function block(value: string, font: number, available: number) {
    const text = fitText(value, available - 2 * pad, font, (line, size) => {
      ctx.font = `600 ${size}px sans-serif`;
      return ctx.measureText(line).width;
    });
    return { ...text, height: text.lines.length * text.size * 1.2 + 2 * pad };
  }
  function paint(row: ReturnType<typeof block>, left: number, top: number, span: number) {
    ctx.fillStyle = color;
    ctx.fillRect(left, top, span, row.height);
    ctx.fillStyle = 'white';
    ctx.textBaseline = 'middle';
    ctx.font = `600 ${row.size}px sans-serif`;
    row.lines.forEach((line, i) => ctx.fillText(line, left + pad, top + pad + (i + .5) * row.size * 1.2));
  }
  const rows = [...(title ? [block(title, base * 1.15, width)] : []),
    ...points.filter(Boolean).map(value => block(value, base, width))];
  const footer = price && block(price, base, w);
  const bottom = h - (footer ? footer.height : 0);
  const height = rows.reduce((total, row) => total + row.height, 0);
  let y = side ? Math.min(h * .06, bottom - height) : layout === 'top' ? 0 : bottom - height;
  for (const row of rows) {
    paint(row, x, y, width);
    y += row.height;
  }
  if (footer) paint(footer, 0, bottom, w);
}
export function renderCrop(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  area: { x: number; y: number; width: number; height: number },
) {
  canvas.width = area.width;
  canvas.height = area.height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
}
