export type CopyLine = {text:string; source:number[]; warnings:string[]; edited?:boolean};
export type CopySection = {title:string; lines:CopyLine[]};
export type DraftCopy = {facts:{index:number;text:string}[]; sections:CopySection[]};
export function sourceLabel(line:CopyLine) {
  if (line.edited) return '已手改';
  return '出自 '+line.source.map(n => n<=20 ? String.fromCharCode(0x245f+n) : '（'+n+'）').join('');
}
export function editLine(line:CopyLine,text:string):CopyLine {
  return {...line,text,edited:true,warnings:[]};
}
