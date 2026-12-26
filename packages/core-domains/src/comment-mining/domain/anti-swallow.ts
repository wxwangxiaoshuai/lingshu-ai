export interface AntiSwallowRule {
  readonly pattern: RegExp;
  readonly label: string;
  readonly replacement: string;
}

/**
 * 公域防吞评确定性词表与安全替换映射（零外部依赖、0ms，作为 980 合规闸门前置确定性护栏 BR-05）
 */
export const ANTI_SWALLOW_RULES: readonly AntiSwallowRule[] = [
  {
    pattern: /(?:加\s*)?(?:微\s*信\s*号?|v\s*信|v\s*x|w\s*x|威\s*信|加\s*v|加\s*我\s*微|微\s*我)/gi,
    label: '站外微信号引流词',
    replacement: '看主页置顶说明',
  },
  {
    pattern: /(?:留\s*个?\s*)?(?:手\s*机\s*号?|电\s*话\s*号?|联\s*系\s*电\s*话|联\s*系\s*方\s*式)/gi,
    label: '公开索要手机号或联系方式',
    replacement: '私信留个称呼',
  },
  {
    pattern: /1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}/g,
    label: '疑似手机号原文',
    replacement: '主页置顶指引',
  },
  {
    pattern: /二\s*维\s*码|扫\s*码\s*加|扫\s*一\s*扫/gi,
    label: '二维码引流词',
    replacement: '主页置顶指引',
  },
  {
    pattern: /私\s*聊\s*发\s*微|私\s*信\s*发\s*v|私\s*我\s*发\s*微/gi,
    label: '私聊导流高危词',
    replacement: '已私你详情',
  },
  {
    pattern: /q\s*q\s*号?|扣\s*扣\s*号?|加\s*群\s*领/gi,
    label: '站外群或即时通讯导流词',
    replacement: '看主页置顶说明',
  },
];

export interface AntiSwallowCheckResult {
  readonly passed: boolean;
  readonly hits: readonly string[];
  readonly sanitizedText: string;
}

/** 检查公域回复是否触发防吞评高危引流词并产出安全替换版本 */
export function checkAndSanitizeAntiSwallow(text: string): AntiSwallowCheckResult {
  const hits: string[] = [];
  let sanitized = text;
  for (const rule of ANTI_SWALLOW_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(sanitized)) {
      hits.push(rule.label);
      rule.pattern.lastIndex = 0;
      sanitized = sanitized.replace(rule.pattern, rule.replacement);
    }
    rule.pattern.lastIndex = 0;
  }
  return {
    passed: hits.length === 0,
    hits,
    sanitizedText: sanitized,
  };
}

/** 体验版 TRIAL 同行第 4 条起锁定态脱敏昵称（服务端脱敏防抓包绕过） */
export function maskNicknameForLockedTrial(nickname: string): string {
  const trimmed = nickname.trim();
  if (trimmed.length <= 1) return `${trimmed || '用'}**`;
  return `${trimmed.slice(0, 1)}***`;
}
