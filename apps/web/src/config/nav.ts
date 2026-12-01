export interface NavItem {
  path: string;
  label: string;
  icon: string;
  activeIcon: string;
}

const base = '/brand/nav';
export const navItems: NavItem[] = [
  { path: '/', label: '首页', icon: `${base}/home.svg`, activeIcon: `${base}/home-active.svg` },
  { path: '/create', label: '自由创作', icon: `${base}/create.svg`, activeIcon: `${base}/create-active.svg` },
  { path: '/live', label: '直播切片', icon: `${base}/live.svg`, activeIcon: `${base}/live-active.svg` },
  { path: '/tools', label: '素材工具', icon: `${base}/tools.svg`, activeIcon: `${base}/tools-active.svg` },
  { path: '/assets', label: '资产', icon: `${base}/assets.svg`, activeIcon: `${base}/assets-active.svg` },
  { path: '/shop', label: '我的店铺', icon: `${base}/shop.svg`, activeIcon: `${base}/shop-active.svg` },
];
