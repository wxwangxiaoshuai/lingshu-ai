import {
  COMPLIANCE_LIMITS,
  type AiDisclosureCheckResult,
  type ComplianceAiScene,
  type ScheduleCheckResult,
} from '@lingshu/shared';

/**
 * 东八区触达时段校验（只严不宽）与 AI 标识分级校验（纯函数）
 */

const CST_OFFSET_MS = 8 * 60 * 60_000;

/** 校验触达时段是否落在法定红线 [08:00, 21:00] 内且 start < end */
export function isWithinLegalReachWindow(startMinute: number, endMinute: number): boolean {
  return (
    startMinute >= COMPLIANCE_LIMITS.LEGAL_REACH_START_MINUTE &&
    endMinute <= COMPLIANCE_LIMITS.LEGAL_REACH_END_MINUTE &&
    startMinute < endMinute
  );
}

/** 将分钟数格式化为 HH:mm */
export function formatMinuteOfDay(minute: number): string {
  const hh = String(Math.floor(minute / 60)).padStart(2, '0');
  const mm = String(minute % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * 校验目标时间（默认当前时间）是否处于允许的东八区触达时段内；
 * 若越界返回 BLOCK 并推算下一次允许触达的 ISO 时间（UTC 表示）。
 */
export function checkReachSchedule(input: {
  readonly scheduledAt?: string;
  readonly windowStartMinute?: number;
  readonly windowEndMinute?: number;
  readonly now?: Date;
}): ScheduleCheckResult {
  const startMin = input.windowStartMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE;
  const endMin = input.windowEndMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE;
  const target = input.scheduledAt ? new Date(input.scheduledAt) : (input.now ?? new Date());

  const cstMs = target.getTime() + CST_OFFSET_MS;
  const cstDate = new Date(cstMs);
  const minuteOfDay = cstDate.getUTCHours() * 60 + cstDate.getUTCMinutes();

  if (minuteOfDay >= startMin && minuteOfDay < endMin) {
    return {
      allowed: true,
      decision: 'PASS',
      checkedAtIso: target.toISOString(),
      windowStartMinute: startMin,
      windowEndMinute: endMin,
      nextAllowedAtIso: null,
      reason: null,
    };
  }

  // 计算下一个允许时间：当日早于 startMin 则取当日 startMin；否则取次日 startMin
  const baseDayCst = Date.UTC(
    cstDate.getUTCFullYear(),
    cstDate.getUTCMonth(),
    cstDate.getUTCDate(),
    0,
    0,
    0,
    0,
  );
  const dayOffsetMs = minuteOfDay < startMin ? 0 : 24 * 60 * 60_000;
  const nextAllowedUtcMs = baseDayCst + dayOffsetMs + startMin * 60_000 - CST_OFFSET_MS;

  return {
    allowed: false,
    decision: 'BLOCK',
    checkedAtIso: target.toISOString(),
    windowStartMinute: startMin,
    windowEndMinute: endMin,
    nextAllowedAtIso: new Date(nextAllowedUtcMs).toISOString(),
    reason: `${input.scheduledAt ? '计划触达时间' : '当前时间'}不在允许触达时段（东八区 ${formatMinuteOfDay(startMin)}–${formatMinuteOfDay(endMin)}）内`,
  };
}

const STANDARD_AI_DISCLOSURES: Readonly<Record<ComplianceAiScene, string | null>> = {
  outbound_call: '您好，本次致电由 AI 智能助理为您提供服务，通话内容将依法合规留存。',
  public_publish: '内容由 AI 辅助生成，仅供参考，具体体验因人而异。',
  private_assist: '本回复由 AI 智能助理辅助拟定，如需人工进一步确认请随时告知。',
  internal_draft: null,
};

const AI_DISCLOSURE_MARKER_RE = /(?:AI\s*生成|人工智能生成|AI\s*辅助|AI\s*智能助理|由\s*AI)/i;

/**
 * AI 标识分级校验：
 * - outbound_call / public_publish 缺标识返回 BLOCK
 * - private_assist 缺标识返回 WARN
 * - internal_draft 免检返回 PASS
 */
export function checkAiDisclosure(input: {
  readonly scene: ComplianceAiScene;
  readonly aiDisclosureIncluded?: boolean;
  readonly combinedText?: string;
}): AiDisclosureCheckResult {
  const standardText = STANDARD_AI_DISCLOSURES[input.scene];
  if (input.scene === 'internal_draft') {
    return {
      scene: input.scene,
      decision: 'PASS',
      required: false,
      included: true,
      standardDisclosureText: null,
      reason: null,
    };
  }

  const included =
    input.aiDisclosureIncluded === true ||
    (input.aiDisclosureIncluded !== false &&
      Boolean(input.combinedText && AI_DISCLOSURE_MARKER_RE.test(input.combinedText)));

  if (included) {
    return {
      scene: input.scene,
      decision: 'PASS',
      required: true,
      included: true,
      standardDisclosureText: standardText,
      reason: null,
    };
  }

  const isBlock = input.scene === 'outbound_call' || input.scene === 'public_publish';
  return {
    scene: input.scene,
    decision: isBlock ? 'BLOCK' : 'WARN',
    required: true,
    included: false,
    standardDisclosureText: standardText,
    reason: isBlock
      ? '对外外呼或公域发布必须显式附带 AI 生成/辅助标识'
      : '私域辅助沟通建议附带 AI 辅助标识以提升客户信任',
  };
}
