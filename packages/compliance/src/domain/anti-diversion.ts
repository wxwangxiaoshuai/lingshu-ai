import type { ComplianceChannel, ComplianceHit, ComplianceWordId } from '@lingshu/shared';
import { normalizeWithIndexMap } from './normalizer.js';

/**
 * 小红书 / 抖音强反导流合规扫描引擎（内聚于 packages/compliance，零 I/O 纯函数）
 *
 * 覆盖路径：
 * - 路径 A（保长半角）：拦截外链/短链域名、带横杠/空格手机号、座机与 400/800、常规微信/私信导流
 * - 路径 B（normalizeWithIndexMap 紧凑扫描）：拦截插空/零宽/全角混淆手机号与微信号（如 微*信abc12345、138*1234*5678）
 *   并通过 normToOrigStart/normToOrigEnd 精确回溯原文 [start, end] 区间，驱动前端精准标红
 */

export const ANTI_DIVERSION_COMPLIANCE_CHANNELS: ReadonlySet<ComplianceChannel> = new Set([
  'XIAOHONGSHU',
  'DOUYIN',
]);

// 路径 A：保留分隔符的半角扫描（捕获 URL、400/座机、带横杠/空格手机号、常规微信号）
const URL_RE =
  /(?:https?:\/\/|www\.)[^\s\u4e00-\u9fa5]+|\b(?:p\.lingshu\.ai|bit\.ly|b23\.tv|t\.cn|dwz\.cn|[a-z0-9-]+\.(?:com|cn|net|org|io|ai|top|me|cc|tv|ly))\b/gi;
const PHONE_SEP_RE =
  /(?<!\d)(?:1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}|(?:400|800)[-\s]?\d{3}[-\s]?\d{4}|0\d{2,3}[-\s]\d{7,8})(?!\d)/g;
const WECHAT_RAW_RE =
  /(?:微信号|加我微信|加我微|加微|威信|微❤|v信|加v|➕v|\bvx\b|\bwx\b|wechat)[\s:：_-]{0,4}[a-zA-Z0-9_-]{4,24}/gi;

// 路径 B：经 normalizeWithIndexMap 剔除插空干扰符后的紧凑扫描（拦截 微*信abc12345 / 138*1234*5678 / 138\u200B...）
const COMPACT_MOBILE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const COMPACT_WECHAT_RE =
  /(?:微信号|加我微信|加我微|加微|微信|威信|微❤|v信|加v|➕v|vx|wx|wechat)[:：]?[a-z0-9]{5,24}/gi;

function toHalfWidthPreserveLength(raw: string): string {
  return raw.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** 合规反导流规则固定 ComplianceWordId（满足 ComplianceWordIdSchema cword_ 前缀契约） */
const ANTI_DIVERSION_WORD_IDS = {
  url: 'cword_anti_diversion_url' as ComplianceWordId,
  phone: 'cword_anti_diversion_phone' as ComplianceWordId,
  wechat: 'cword_anti_diversion_wechat' as ComplianceWordId,
  mobile_obfuscated: 'cword_anti_diversion_mobile_obf' as ComplianceWordId,
  wechat_obfuscated: 'cword_anti_diversion_wechat_obf' as ComplianceWordId,
} as const;

export function scanAntiDiversionHits(
  channel: ComplianceChannel,
  original: string,
): readonly ComplianceHit[] {
  if (!ANTI_DIVERSION_COMPLIANCE_CHANNELS.has(channel) || !original) return [];

  const hits: ComplianceHit[] = [];
  const seen = new Set<string>();

  const pushHit = (
    ruleId: keyof typeof ANTI_DIVERSION_WORD_IDS,
    start: number,
    end: number,
    reason: string,
  ) => {
    const key = `${start}:${end}`;
    if (seen.has(key) || start >= end) return;
    seen.add(key);
    const matchedText = original.slice(start, end);
    hits.push({
      wordId: ANTI_DIVERSION_WORD_IDS[ruleId],
      word: matchedText,
      normalizedWord: normalizeWithIndexMap(matchedText).normalized,
      matchedText,
      start,
      end,
      severity: 'BLOCK',
      layer: 'PLATFORM_CHANNEL',
      category: 'ANTI_DIVERSION',
      legalBasis: `平台反导流规范：${reason}`,
      suggestedReplacement: null,
    });
  };

  // A. 保长半角扫描（start/end 与 original 下标 1:1 对齐）
  const half = toHalfWidthPreserveLength(original);
  for (const [ruleId, re, reason] of [
    ['url', URL_RE, '严禁出现外部链接或域名（含名片页链接与短链）'],
    ['phone', PHONE_SEP_RE, '严禁出现手机号、座机号或 400/800 电话'],
    ['wechat', WECHAT_RAW_RE, '严禁出现微信号或站外加微导流话术'],
  ] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(half)) !== null) {
      pushHit(ruleId, m.index, m.index + m[0].length, reason);
    }
  }

  // B. 去干扰符紧凑扫描（通过 normToOrigStart/End 精准回溯原文区间）
  const mapped = normalizeWithIndexMap(original);
  for (const [ruleId, re, reason] of [
    ['mobile_obfuscated', COMPACT_MOBILE_RE, '严禁出现变体/插空手机号'],
    ['wechat_obfuscated', COMPACT_WECHAT_RE, '严禁出现变体/插空微信号'],
  ] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(mapped.normalized)) !== null) {
      const origStart = mapped.normToOrigStart[m.index];
      const origEnd = mapped.normToOrigEnd[m.index + m[0].length - 1];
      if (origStart !== undefined && origEnd !== undefined) {
        pushHit(ruleId, origStart, origEnd, reason);
      }
    }
  }

  return hits;
}
