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
  'dianping',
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
  dianping: '大众点评',
  generic: '通用浏览',
};

/** 925 公域站内搜爆款与单条深挖支持的平台（按默认优先级排序：抖音 > 小红书 > 知乎） */
export const CONTENT_INTEL_PLATFORMS = ['douyin', 'xiaohongshu', 'zhihu'] as const;
export const ContentIntelPlatformSchema = z.enum(CONTENT_INTEL_PLATFORMS);
export type ContentIntelPlatform = z.infer<typeof ContentIntelPlatformSchema>;

/** 925 追爆作品真实效果回采支持的平台（视频号仅限创作者后台自家作品回采） */
export const VIRAL_METRICS_PLATFORMS = ['douyin', 'xiaohongshu', 'zhihu', 'wechat_channels'] as const;
export type ViralMetricsPlatform = (typeof VIRAL_METRICS_PLATFORMS)[number];

/** 925 桌面端新增内容情报与多引擎 GEO 实时探针动作码 */
export const DESKTOP_INTEL_ACTION_CODES = [
  'content.search',
  'content.inspect',
  'geo.probe.batch',
] as const;
export const DesktopIntelActionCodeSchema = z.enum(DESKTOP_INTEL_ACTION_CODES);
export type DesktopIntelActionCode = z.infer<typeof DesktopIntelActionCodeSchema>;

/** 924 桌面端公域评论区只读巡检与安全辅助预填动作码（物理零自动发送） */
export const DESKTOP_COMMENT_ACTION_CODES = [
  'comments.scan',
  'comments.prefill_reply',
] as const;
export const DesktopCommentActionCodeSchema = z.enum(DESKTOP_COMMENT_ACTION_CODES);
export type DesktopCommentActionCode = z.infer<typeof DesktopCommentActionCodeSchema>;

/** 923 桌面端门店 POI 与公开评价只读采集动作码（物理零写操作） */
export const DESKTOP_MAP_POI_ACTION_CODES = ['poi.reviews.scan'] as const;
export const DesktopMapPoiActionCodeSchema = z.enum(DESKTOP_MAP_POI_ACTION_CODES);
export type DesktopMapPoiActionCode = z.infer<typeof DesktopMapPoiActionCodeSchema>;
