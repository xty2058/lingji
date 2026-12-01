export function estimateCredits(tool:string,resolution:string,length:string,count:number) {
  if (tool === 'upscale') return resolution === '4k' ? 24.8 : 16.8;
  const prices = resolution === '2k' ? [72,140,220] : [60,120,200];
  return prices[['short','medium','long'].indexOf(length)] + count * .8;
}
