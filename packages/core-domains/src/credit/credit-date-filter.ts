import { z } from 'zod';

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 东八区（Asia/Shanghai）日期闭区间预处理：
 * 纯日期 YYYY-MM-DD 的起止边界分别补齐当日 00:00:00.000+08:00 与 23:59:59.999+08:00，
 * 避免 UTC 截断导致的当天流水漏查（BR-09）。
 */
export function createAsiaShanghaiDateBoundSchema(bound: 'start' | 'end') {
  return z.preprocess((v) => {
    if (v === '' || v === undefined || v === null) return undefined;
    if (typeof v === 'string' && DATE_ONLY_RE.test(v.trim())) {
      const suffix = bound === 'start' ? 'T00:00:00.000+08:00' : 'T23:59:59.999+08:00';
      return `${v.trim()}${suffix}`;
    }
    return v;
  }, z.coerce.date().optional());
}
