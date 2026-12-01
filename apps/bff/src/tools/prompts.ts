export function imagePrompt(pose: boolean, label: string) {
  return `保持人物和服饰与参考图一致，不添加参考图里没有的图案和文字。${pose ? '调整人物姿势' : '展示服饰部位特写'}：${label}`;
}
/** 商品换背景：参考图是抠好的透明底商品图。2026-11-26 用可灵 Image 4.0 实测，商品数量、形状、颜色、高光都能保持。 */
export function backgroundPrompt(scene: string) {
  return `商品摄影。把参考图中的商品原样放进这个场景：${scene}。商品的数量、形状、颜色、材质、文字和细节必须与参考图完全一致，不要增加、删除或改变任何商品，不要添加文字、水印和其他商品；光线和投影要与场景自然融合。`;
}
/** 服饰上身（不走专用试穿接口时）：参考图 1 是模特，参考图 2 是服饰。2026-11-26 用可灵 Image 4.0 实测，服饰细节和模特、背景都能保持。 */
export function tryOnPrompt(keep: { keep_face?: unknown; keep_pose?: unknown; keep_background?: unknown }) {
  const face = keep.keep_face === false ? '模特的脸可以随服饰风格自然变化，但保持肤色和体型' : '模特的脸、发型和五官与第一张参考图完全一致';
  const pose = keep.keep_pose === false ? '姿势可以为了更好地展示服饰自然调整' : '姿势、身体朝向和位置与第一张参考图完全一致';
  const bg = keep.keep_background === false ? '背景换成与服饰风格协调的新场景' : '背景与第一张参考图完全一致';
  return `虚拟试穿。让第一张参考图中的模特穿上第二张参考图中的服饰。${face}；${pose}；${bg}。服饰的款式、颜色、面料纹理、图案和细节与第二张参考图完全一致，自然贴合身体，有真实的褶皱和光影。不要添加文字、水印和其他服饰。`;
}
export const scorePrompt =
  '根据主体清晰度、卖点传达、构图、点击吸引力综合给每张图打 0–100 分。这是 AI 预估，非真实投放数据。返回 JSON {recommended,items:[{index,score,strengths,issues}],summary}。下标从 0 开始，优缺点为中文字符串数组。如果所有图片都不适合作为该商品的主图（例如图片与商品不符），recommended 填 null，并在 summary 里说明原因。';

export const upscalePrompt = '高清放大 @src 这张图片。画面内容、构图、颜色必须与原图完全一致，图中所有文字的内容、字体、位置原样保留，一个字都不能改、不能增删；只提升清晰度和细节，不要重新设计。';
export function draftPrompt(p:Record<string,unknown>) {
  const base = `只能使用下面给出的商品事实。事实里没有的数字一律不要出现，包括尺寸、尺码表、重量、含量、百分比、时长、价格、评分和刻度条。不要添加事实里没有的规格档位、卖点、产地、工厂、农场、人物故事或指定使用场景之外的情节。配色按风格要求。以 @product 为商品参考图，为「${p.product}」生成整页电商草稿。只使用给定的商品事实，不编造参数和产地画面。文字用简体中文，按风格要求配色。商品事实：${p.facts}。风格要求：${p.style || '无'}。`;
  const copy = p.copy as import('./draft-copy.ts').Copy | undefined;
  if (!copy) return base;
  return base + '整页只能出现下面给出的文字，逐字照写，不得增加、删减或改写任何文字，也不要出现其他文字（商品本身印有的图案文字除外）。共'+copy.sections.length+'段，按顺序：'+
    copy.sections.map((s,i) => '第'+(i+1)+'段 标题「'+s.title+'」，正文'+s.lines.map(l => '「'+l+'」').join('')).join('；');
}
