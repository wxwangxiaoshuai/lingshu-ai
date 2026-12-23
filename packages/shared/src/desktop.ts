import { z } from 'zod';

/**
 * 935/933 桌面端执行平台枚举（SSOT，全小写规范）
 * 供 apps/api 路由、packages/core-domains 适配器与前端桌面端控制台共用
 */
export const DESKTOP_PLATFORMS = [
  'zhihu',
  'baijiahao',
  'wechat_mp',
  'toutiao',
  'xiaohongshu',
  'sohu',
  'douyin',
  'wechat_channels',
  'generic',
] as const;

export const DesktopPlatformSchema = z.enum(DESKTOP_PLATFORMS);
export type DesktopPlatform = z.infer<typeof DesktopPlatformSchema>;

/** 桌面端平台中文展示名（严禁界面暴露英文枚举） */
export const DESKTOP_PLATFORM_LABELS: Readonly<Record<DesktopPlatform, string>> = {
  zhihu: '知乎',
  baijiahao: '百家号',
  wechat_mp: '微信公众号',
  toutiao: '今日头条',
  xiaohongshu: '小红书',
  sohu: '搜狐号',
  douyin: '抖音',
  wechat_channels: '视频号',
  generic: '通用浏览',
};
