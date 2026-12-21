import { AppError, GEO_RESERVED_SLUGS } from '@lingshu/shared';

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

/** 规范化公开路径 Slug（转小写、合并非法字符为连字符） */
export function normalizeGeoSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** 校验公开路径 Slug 格式与保留字（全环境无 /p/ 前缀，严禁占用系统根路由） */
export function validateGeoSlug(raw: string, label = '页面路径'): string {
  const normalized = raw.trim().toLowerCase();
  if (!SLUG_PATTERN.test(normalized) || normalized.length < 2) {
    throw new AppError({
      code: 'GEO_INVALID_SLUG',
      httpStatus: 400,
      message: `${label}仅支持 2-48 位小写字母、数字和短横线，且须以字母或数字开头结尾`,
    });
  }
  if (GEO_RESERVED_SLUGS.has(normalized)) {
    throw new AppError({
      code: 'GEO_RESERVED_SLUG',
      httpStatus: 400,
      message: `${label}「${normalized}」为系统保留路径，请更换`,
    });
  }
  return normalized;
}

/** 构造公开托管名片页完整 URL（由单一配置 GEO_PUBLIC_BASE_URL 生成，全环境无 /p/ 前缀） */
export function buildPublicAnchorUrl(
  publicBaseUrl: string,
  tenantSlug: string,
  storeSlug?: string | null,
): string {
  const base = publicBaseUrl.replace(/\/+$/, '');
  const t = tenantSlug.trim().toLowerCase();
  const s = storeSlug?.trim().toLowerCase();
  return s ? `${base}/${t}/${s}` : `${base}/${t}`;
}

/** 东八区自然月 YYYY-MM（用于月度桌面真探针词次账期） */
export function formatShanghaiYearMonth(now: Date = new Date()): string {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  const yyyy = cst.getUTCFullYear();
  const mm = String(cst.getUTCMonth() + 1).padStart(2, '0');
  return `${yyyy}-${mm}`;
}

/** 东八区自然日 YYYYMMDD（用于 30 天滑动窗口爬虫按日分桶） */
export function formatShanghaiDay(now: Date = new Date()): string {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  const yyyy = cst.getUTCFullYear();
  const mm = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(cst.getUTCDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

/** 识别主流搜索与 AI 爬虫 UA */
export function isKnownSearchOrAiCrawler(userAgent: string | undefined): boolean {
  if (!userAgent) return false;
  return /(baiduspider|bytespider|googlebot|bingbot|gptbot|oai-searchbot|claudebot|perplexitybot|sogou|360spider|yisouspider|deepseek|doubao|yuanbao|qwen)/i.test(
    userAgent,
  );
}
