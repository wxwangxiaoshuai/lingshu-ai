import { AppError } from './errors.js';
import { assertPermission } from './permissions.js';
import type { UserRole } from './enums.js';

/**
 * 企微私域无 I/O 纯函数工具与标准文案（前后端共用，严禁引入任何 Node 专属模块）
 */

/** 系统默认 L0 必转人工词（全行业通用高危投诉/退款/监管/直接找人工/议价承诺词，对齐 PRD §8.2） */
export const SYSTEM_DEFAULT_HANDOFF_KEYWORDS: readonly string[] = [
  '转人工',
  '找人工',
  '要真人',
  '人工客服',
  '找你们老板',
  '找店长',
  '最低价',
  '底价',
  '打几折',
  '签合同',
  '保底',
  '投诉',
  '举报',
  '12315',
  '工商局',
  '退款',
  '退钱',
  '退费',
  '假货',
  '骗子',
  '欺诈',
  '维权',
  '起诉',
  '律师',
  '报警',
  '曝光',
  '差评',
] as const;

/** 标准规范文案常量（PRD COPY-01 ~ COPY-06） */
export const WECOM_STANDARD_COPY = {
  COPY_01_TRIAL_BANNER:
    '当前为体验版，支持在下方 3 步演练私域 AI 接待与转人工流程；升级至轻量版或全能版即可接入真实企业微信。',
  COPY_02_MUTE_BANNER: (remainingMinutes: number) =>
    `人工接管中，AI 已静音（预计 ${Math.max(1, remainingMinutes)} 分钟后自动恢复，员工回复将自动顺延 2 小时）`,
  COPY_03_MUTE_REMIND: (customerNickname: string) =>
    `【灵枢私域提醒】您正在接待的微信客户「${customerNickname}」将于 15 分钟后恢复 AI 自动托管，如需继续人工跟进请在企微回复任意消息自动顺延 2 小时。`,
  COPY_04_WINDOW_LIMIT:
    '本轮 48 小时互动窗口内已达微信客服官方 5 条消息上限，需客户再次发消息后方可继续发送。',
  COPY_05_OVERDRAFT_WARNING: (usedPoints: number, limitPoints = 50) =>
    `当前算力已进入私域应急透支保护（已使用 ${usedPoints}/${limitPoints} 点），为避免接待中断请尽快充值加油包。`,
  COPY_06_UNSUPPORTED_MEDIA_FALLBACK:
    '抱歉，我暂时无法直接查看这条语音或附件内容，麻烦您用文字简单说明一下您的需求，或者我也可以为您安排门店专属顾问跟进~',
  DEFAULT_WELCOME_FALLBACK: '您好，欢迎咨询！请问有什么可以帮您？',
} as const;

/** 规范化转人工关键词（NFKC、去首尾空白、转小写） */
export function normalizeHandoffTerm(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase();
}

export interface HandoffTermMatch {
  readonly layer: 'SYSTEM' | 'CUSTOM';
  readonly term: string;
  readonly normalized: string;
}

/**
 * 关键词字面子串匹配（v1.4 §2.3.7 / R3-08）：
 * - 前后端共用，确保试测与生产 FR-07 L0 判定完全一致；
 * - 统一 NFKC、去首尾空白、转小写、纯字面子串匹配（不接受正则）；
 * - 系统词优先，自定义词其次，同层按配置顺序返回全部命中项。
 */
export function matchHandoffTerms(
  inputText: string,
  customKeywords: readonly string[] = [],
): readonly HandoffTermMatch[] {
  const normalizedInput = normalizeHandoffTerm(inputText);
  if (!normalizedInput) return [];

  const matches: HandoffTermMatch[] = [];
  const seen = new Set<string>();

  for (const term of SYSTEM_DEFAULT_HANDOFF_KEYWORDS) {
    const normalized = normalizeHandoffTerm(term);
    if (!normalized || seen.has(normalized)) continue;
    if (normalizedInput.includes(normalized)) {
      seen.add(normalized);
      matches.push({ layer: 'SYSTEM', term, normalized });
    }
  }

  for (const term of customKeywords) {
    const normalized = normalizeHandoffTerm(term);
    if (!normalized || seen.has(normalized)) continue;
    if (normalizedInput.includes(normalized)) {
      seen.add(normalized);
      matches.push({ layer: 'CUSTOM', term: term.trim(), normalized });
    }
  }

  return matches;
}

/** 欢迎语模板允许的变量白名单与中文标签 */
export const WELCOME_TEMPLATE_VARIABLES = {
  customerName: '客户昵称',
  sourceIntent: '来源意图',
  promisedOffer: '预约福利',
  storeName: '门店名称',
} as const;

export type WelcomeTemplateVariableKey = keyof typeof WELCOME_TEMPLATE_VARIABLES;

const ALLOWED_WELCOME_VAR_SET = new Set<string>(Object.keys(WELCOME_TEMPLATE_VARIABLES));
const TEMPLATE_VAR_RE = /\{([a-zA-Z0-9_]+)\}/gu;
const SENTENCE_SPLIT_RE = /(?<=[。！？\n])/u;

export interface WelcomeTemplateValidationResult {
  readonly valid: boolean;
  readonly error?: string;
}

/**
 * 校验欢迎语模板（v1.4 §2.3.7）：
 * 1. 拒绝未知 `{xxx}` 变量；
 * 2. `{promisedOffer}` 必须独立成句，禁止与其他变量混在同一句中（保证无福利时可干净删句不留残句）。
 */
export function validateWelcomeTemplate(templateText: string): WelcomeTemplateValidationResult {
  const trimmed = templateText.trim();
  if (!trimmed) {
    return { valid: true };
  }
  if (trimmed.length > 600) {
    return { valid: false, error: '欢迎语模板长度不能超过 600 字' };
  }

  const allVars = [...trimmed.matchAll(TEMPLATE_VAR_RE)].map((m) => m[1]!);
  for (const key of allVars) {
    if (!ALLOWED_WELCOME_VAR_SET.has(key)) {
      return { valid: false, error: `欢迎语模板包含未支持的变量：{${key}}` };
    }
  }

  const sentences = trimmed.split(SENTENCE_SPLIT_RE);
  for (const sentence of sentences) {
    const varsInSentence = [...sentence.matchAll(TEMPLATE_VAR_RE)].map((m) => m[1]!);
    if (varsInSentence.includes('promisedOffer')) {
      const otherVars = varsInSentence.filter((v) => v !== 'promisedOffer');
      if (otherVars.length > 0) {
        return {
          valid: false,
          error: '预约福利变量 {promisedOffer} 必须独立成句，不能与其他变量混在同一句中',
        };
      }
    }
  }

  return { valid: true };
}

/** 本地安全过滤动态称呼（防注入/控制字符/异常超长，异常降级为通用称呼） */
export function sanitizeWelcomeDynamicValue(raw: string | null | undefined, fallback = ''): string {
  if (!raw) return fallback;
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[\r\n\t\0<>`{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, 60);
}

/**
 * 渲染欢迎语模板（v1.4 §2.3.7 / R3-05）：
 * - 按中文句末标点（。！？）与换行分句；
 * - 任一句中存在缺失值的变量时整句舍弃，避免残句；
 * - 单次正则替换，严禁递归解析用户昵称等动态内容中的花括号；
 * - 入口失效或渲染结果为空时，回退至预审通用问候。
 */
export function renderWelcomeTemplate(
  templateText: string,
  values: Readonly<Partial<Record<WelcomeTemplateVariableKey, string | null | undefined>>>,
  validEntry = true,
): string {
  if (!validEntry) return WECOM_STANDARD_COPY.DEFAULT_WELCOME_FALLBACK;
  const trimmed = templateText.trim();
  if (!trimmed) return WECOM_STANDARD_COPY.DEFAULT_WELCOME_FALLBACK;

  const safeValues: Record<WelcomeTemplateVariableKey, string> = {
    customerName: sanitizeWelcomeDynamicValue(values.customerName, '朋友'),
    sourceIntent: sanitizeWelcomeDynamicValue(values.sourceIntent, ''),
    promisedOffer: sanitizeWelcomeDynamicValue(values.promisedOffer, ''),
    storeName: sanitizeWelcomeDynamicValue(values.storeName, ''),
  };

  const sentences = trimmed.split(SENTENCE_SPLIT_RE);
  const kept = sentences.filter((sentence) => {
    const matches = [...sentence.matchAll(TEMPLATE_VAR_RE)];
    return matches.every((m) => {
      const key = m[1] as WelcomeTemplateVariableKey;
      return ALLOWED_WELCOME_VAR_SET.has(key) && Boolean(safeValues[key]);
    });
  });

  const rendered = kept
    .join('')
    .replace(/\{(customerName|sourceIntent|promisedOffer|storeName)\}/gu, (_, key: string) => {
      return safeValues[key as WelcomeTemplateVariableKey] ?? '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return rendered || WECOM_STANDARD_COPY.DEFAULT_WELCOME_FALLBACK;
}

/** 租户级企微配置写权限守卫（叠加标准 RBAC 权限 + 多店仅限 tenant_owner，P1-6 / R3-07） */
export function assertWecomTenantConfigPermission(ctx: {
  readonly role: UserRole;
  readonly activeStoreCount: number;
}): void {
  assertPermission(ctx, 'connector.manage');
  if (ctx.role !== 'tenant_owner' && !(ctx.activeStoreCount === 1 && ctx.role === 'store_manager')) {
    throw AppError.forbidden('多门店企业下，企业微信租户级连接与全局规则配置仅限企业老板操作');
  }
}
