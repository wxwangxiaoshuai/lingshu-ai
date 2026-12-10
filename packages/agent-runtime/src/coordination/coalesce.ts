import type { AgentRunId, AgentThinkingMode, FileId, TraceId, UserId, UserRole } from '@lingshu/shared';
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
  let thinkingMode: AgentThinkingMode = 'AUTO';

  for (const item of items) {
    if (item.thinkingMode === 'DEEP') {
      thinkingMode = 'DEEP';
    }
    for (const fid of item.fileIds) {
      if (!seenFiles.has(fid)) {
        seenFiles.add(fid);
        mergedFileIds.push(fid);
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
    thinkingMode,
    coalescedMessageCount: items.length,
  };
}
