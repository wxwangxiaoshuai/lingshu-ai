import type { A2UIUserAction, AgentRunId, AgentThinkingMode, FileId, TraceId, UserId, UserRole } from '@lingshu/shared';
import type { HitlResumeContext } from '../core/hitl-types.js';

/** 排队等待合并或独占续跑的消息载荷（序列化存入 Redis LIST） */
export interface QueuedMessagePayload {
  readonly kind?: 'USER_MESSAGE' | 'HITL_RESUME';
  readonly idempotencyKey: string;
  readonly triggeredBy: UserId;
  /** 保留入队发起人/审批人角色，杜绝交接继承旧 Run 角色 */
  readonly role?: UserRole;
  readonly traceId: TraceId;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly selectedSkillCodes?: readonly string[];
  readonly a2uiAction?: A2UIUserAction;
  readonly thinkingMode: AgentThinkingMode;
  readonly enqueuedAtIso: string;
  readonly presetVersion?: number;
  readonly resumeContext?: HitlResumeContext;
}

/** 排队合并后生成的下一轮 Run 输入 */
export interface CoalescedRunInput {
  readonly idempotencyKey: string;
  readonly triggeredBy: UserId;
  readonly traceId: TraceId;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly selectedSkillCodes?: readonly string[];
  readonly a2uiAction?: A2UIUserAction;
  readonly thinkingMode: AgentThinkingMode;
  readonly coalescedMessageCount: number;
}

/**
 * 确定性合并 1~5 条排队消息（F-02）：
 * - 文本按入队先后换行拼接；
 * - fileIds 保序去重合并；
 * - 任一条为 DEEP 则整体升级为 DEEP；
 * - triggeredBy / traceId 取末条消息发送人；
 * - idempotencyKey 固化为 coalesce:{prevRunId}:{nextRunId}。
 */
export function coalesceQueuedMessages(
  prevRunId: AgentRunId,
  nextRunId: AgentRunId,
  items: readonly QueuedMessagePayload[],
): CoalescedRunInput {
  if (items.length === 0) {
    throw new Error('coalesceQueuedMessages 至少需要 1 条排队消息');
  }
  const last = items[items.length - 1]!;
  const seenFiles = new Set<FileId>();
  const mergedFileIds: FileId[] = [];
  const seenSkills = new Set<string>();
  const mergedSkillCodes: string[] = [];
  let lastA2uiAction: A2UIUserAction | undefined;
  let thinkingMode: AgentThinkingMode = 'AUTO';

  for (const item of items) {
    if (item.thinkingMode === 'DEEP') {
      thinkingMode = 'DEEP';
    }
    if (item.a2uiAction) {
      lastA2uiAction = item.a2uiAction;
    }
    for (const fid of item.fileIds) {
      if (!seenFiles.has(fid)) {
        seenFiles.add(fid);
        mergedFileIds.push(fid);
      }
    }
    for (const code of item.selectedSkillCodes ?? []) {
      if (!seenSkills.has(code)) {
        seenSkills.add(code);
        mergedSkillCodes.push(code);
      }
    }
  }

  return {
    idempotencyKey: `coalesce:${prevRunId}:${nextRunId}`,
    triggeredBy: last.triggeredBy,
    traceId: last.traceId,
    content: items
      .map((i) => i.content.trim())
      .filter(Boolean)
      .join('\n'),
    fileIds: mergedFileIds,
    ...(mergedSkillCodes.length > 0 ? { selectedSkillCodes: mergedSkillCodes } : {}),
    ...(lastA2uiAction ? { a2uiAction: lastA2uiAction } : {}),
    thinkingMode,
    coalescedMessageCount: items.length,
  };
}
