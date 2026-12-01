export type FeatureKey = 'product-video' | 'product-detail' | 'live-clip';

export interface Feature {
  key: FeatureKey;
  title: string;
  subtitle: string;
  image: string;
  hoverImage: string;
}

export const features: Feature[] = [
  { key: 'product-video', title: '商品成片', subtitle: '商品图生成带货短视频', image: '/brand/cards/video.svg', hoverImage: '/brand/cards/video-hover.svg' },
  { key: 'product-detail', title: '智能商详', subtitle: '一键生成商品详情图', image: '/brand/cards/detail.svg', hoverImage: '/brand/cards/detail-hover.svg' },
  { key: 'live-clip', title: '直播切片', subtitle: '识别高光片段并成片', image: '/brand/cards/live.svg', hoverImage: '/brand/cards/live-hover.svg' },
];
