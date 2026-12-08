const ASIA_SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 获取指定时间在东八区（UTC+8）下的 YYYY-MM-DD 日期字符串 */
export function getAsiaShanghaiDateOnly(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + ASIA_SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 将 ISO 时间戳还原为东八区（UTC+8）YYYY-MM-DD 日期字符串 */
export function isoToAsiaShanghaiDateOnly(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (!Number.isNaN(parsed.getTime())) {
    return getAsiaShanghaiDateOnly(parsed);
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return match ? match[1]! : null;
}

/**
 * 将东八区日期（YYYY-MM-DD）序列化为当日 23:59:59+08:00 对应的标准 UTC ISO 字符串（Z 后缀），
 * 兼容默认严格的 Zod datetime 校验与数据库 timestamptz 存储。
 */
export function dateOnlyToAsiaShanghaiEndOfDayIso(dateOnly: string): string {
  return new Date(`${dateOnly}T23:59:59+08:00`).toISOString();
}

/**
 * 将东八区当日 HH:mm 序列化为标准 UTC ISO 字符串（Z 后缀），用于合规试跑触达时段检测。
 */
export function timeToAsiaShanghaiTodayIso(
  hour: string,
  minute: string,
  now: Date = new Date(),
): string {
  const todayCst = getAsiaShanghaiDateOnly(now);
  return new Date(`${todayCst}T${hour}:${minute}:00+08:00`).toISOString();
}
