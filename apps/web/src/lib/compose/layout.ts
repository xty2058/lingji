type Measure = (value: string, size: number) => number;

export function fitText(text: string, width: number, base: number, measure: Measure) {
  const tokens = text.trim().match(/[a-zA-Z0-9]+|\s+|[^\s]/gu) ?? [];
  for (const factor of [1, .95, .9, .85, .8, .75, .7]) {
    const size = base * factor;
    const lines: string[] = [];
    let current = '';
    for (const token of tokens) {
      if (current && measure((current + token).trimEnd(), size) > width) {
        lines.push(current.trimEnd());
        current = '';
      }
      current = current ? current + token : token.trimStart();
    }
    if (current.trim()) lines.push(current.trimEnd());
    if (lines.length <= 2 && lines.every(line => measure(line, size) <= width)) return { size, lines };
    if (factor === .7) {
      const overflow = lines.findIndex(line => measure(line, size) > width);
      const visible = lines.slice(0, overflow < 0 ? 2 : Math.min(2, overflow + 1));
      const last = Array.from(visible.pop() ?? '');
      while (last.length && measure(last.join('') + '…', size) > width) last.pop();
      visible.push(measure('…', size) <= width ? last.join('').trimEnd() + '…' : '');
      return { size, lines: visible };
    }
  }
  return { size: base, lines: [] };
}

export function layoutTags(points:string[], w:number, h:number, side:boolean, measure:Measure) {
  const pad = Math.min(w,h)*.015;
  const width = side ? w*.34 : w;
  const available = width - pad*2;
  const limit = h*(side ? .45 : .18);
  const labels = points.map(point=>point.trim()).filter(Boolean);
  if (!labels.length) return {height:0,width,rows:[],size:0,pad};
  let size = Math.min(w,h)*.045;
  for (;;) {
    const rows: {text:string;x:number}[][] = [[]];
    let x = pad;
    let fits = true;
    for (const label of labels) {
      const fitted = fitText(label,available,size,measure);
      const span = measure(label,size);
      if (fitted.lines.length !== 1 || span > available) { fits=false; break; }
      if (rows.at(-1)!.length && (side || x+span > width-pad)) {rows.push([]);x=pad;}
      rows.at(-1)!.push({text:label,x});
      x += span + 2*pad;
    }
    const height = rows.length*size*1.45 + 2*pad;
    if (fits && (side || rows.length <= 2) && height <= limit) return {rows,height,width,size,pad};
    size *= .9;
  }
}
