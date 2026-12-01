import type { Template } from './templates.ts';

/** 2026-11-26 实测：成片里出现过商品图里没有的瓶子。参考视频只提供节奏和讲法，画面里的商品只能是用户上传的这一件。 */
export const SIMILAR_RULES = '画面中出现的商品只能是商品图里的这一件，外观、颜色、包装与商品图一致；不要出现参考视频里的商品或品牌，不要添加商品图里没有的瓶罐、包装盒、赠品等其他商品和道具。镜头结构只作节奏和讲法参考。';
export function similarPrompt(points: string, style: string, title: string, tag: string, template: Template | null) {
  const reference = template
    ? '参考以下镜头结构与讲法：' + template.shots.map(s => `${s.index}.${s.role}：${s.description}`).join(' ') + '\n整体风格：' + template.style
    : `参考视频标题与类型：${title} · ${tag}`;
  // 约束放在最前面，保证截断到 2000 字时不会被截掉
  return `${SIMILAR_RULES}\n商品卖点：${points.slice(0,1200)}\n创作风格：${style}\n${reference}`.slice(0,2000);
}
