import {
  redactInviteSecretsInText,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type FileId,
  type Logger,
  type TenantContext,
} from '@lingshu/shared';
import type { SequencedChatMessage } from './session-format.js';
import type { CoreChatMessage, LlmStreamPort, LlmUsageStats, SpillStoragePort } from './types.js';

const SPILL_PREVIEW_CHARS = 2_000;

/** 轻量字符级 Token 估算器（CJK ~1.5 字符/token，ASCII ~4 字符/token） */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
  }
  const nonCjk = text.length - cjk;
  return Math.ceil(cjk / 1.5 + nonCjk / 4);
}

export function estimateMessagesTokens(messages: readonly CoreChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') {
      total += estimateTextTokens(m.content) + 4;
    } else {
      for (const p of m.content) {
        total += p.type === 'text' ? estimateTextTokens(p.text) : 512;
      }
      total += 4;
    }
  }
  return total;
}

/** 基础日志与外溢脱敏：替换常见手机号与密钥片段 */
export function redactSensitiveText(raw: string): string {
  return raw
    .replace(/\b1[3-9]\d{9}\b/g, (m) => `${m.slice(0, 3)}****${m.slice(7)}`)
    .replace(/\b(sk-[a-zA-Z0-9]{10,})\b/g, 'sk-***REDACTED***');
}

/**
 * 微观压缩（Tool Result Spill）：
 * 当工具返回超过阈值（默认 8000 字符）时，先脱敏并转存至 SpillStoragePort，
 * 仅向模型上下文回传前 2000 字摘要 + spillFileId 指针（支持 read_attachment 按需翻页读取）。
 */
export async function spillToolResultIfNeeded(deps: {
  readonly ctx: TenantContext;
  readonly spillStorage?: SpillStoragePort;
  readonly toolName: string;
  readonly toolCallId: string;
  readonly rawOutput: string;
  readonly thresholdChars?: number;
  readonly logger: Logger;
}): Promise<{ readonly content: string; readonly spilled: boolean; readonly spillFileId?: FileId }> {
  const threshold = deps.thresholdChars ?? 8_000;
  const sanitized = redactSensitiveText(deps.rawOutput);
  if (sanitized.length <= threshold) {
    return { content: sanitized, spilled: false };
  }

  let spillFileId: FileId | undefined;
  if (deps.spillStorage) {
    try {
      spillFileId = await deps.spillStorage.saveSpill(deps.ctx, {
        toolName: deps.toolName,
        toolCallId: deps.toolCallId,
        content: sanitized,
      });
    } catch (err) {
      deps.logger.warn(
        { err, traceId: deps.ctx.traceId, tenantId: deps.ctx.tenantId, toolName: deps.toolName },
        'Tool Result Spill 写入存储失败，降级为纯内存截断摘要',
      );
    }
  }

  const preview = sanitized.slice(0, SPILL_PREVIEW_CHARS);
  const pointer = spillFileId
    ? `\n...[工具返回共 ${sanitized.length} 字符，完整内容已归档至 spillFileId=${spillFileId}，可调用 read_attachment 按需查阅]`
    : `\n...[工具返回共 ${sanitized.length} 字符，已截断保留前 ${SPILL_PREVIEW_CHARS} 字符]`;
  return {
    content: `${preview}${pointer}`,
    spilled: true,
    ...(spillFileId ? { spillFileId } : {}),
  };
}

export interface CompactionResult {
  readonly messages: readonly CoreChatMessage[];
  /** 未被压缩的尾部原始序号消息（含 fileIds 元信息，供 Compaction 当轮继续执行历史多模态分级保留） */
  readonly retainedItems: readonly SequencedChatMessage[];
  readonly compacted: boolean;
  readonly summaryText?: string;
  /** H-01：被压缩早期事件的首尾序号（用于 Format v4 surfaceOp.replace 与精准跳过） */
  readonly startSeq?: number;
  readonly coveredUntilSeq?: number;
  /** H-13：宏观压缩调用模型的真实 Token 与积分消耗，累加至本轮 agent_runs 与预算追踪 */
  readonly usage?: LlmUsageStats;
}

/**
 * 宏观压缩（Rolling Summary Compaction，H-01 & H-13）：
 * 当历史对话估算 Token 超过预算水位时，保留最近 keepRecent 条原样，
 * 将早期轮次经 LLM 摘要生成滚动摘要，并精准回传 coveredUntilSeq 与 usage。
 */
export async function compactHistoryIfNeeded(deps: {
  readonly ctx: TenantContext;
  readonly llmPort?: LlmStreamPort;
  readonly sequencedHistory: readonly SequencedChatMessage[];
  readonly maxHistoryTokens?: number;
  readonly keepRecentMessages?: number;
  readonly profileKey?: string;
  readonly idempotencyKey: string;
  readonly logger: Logger;
}): Promise<CompactionResult> {
  const maxTokens = deps.maxHistoryTokens ?? 24_000;
  const keepRecent = deps.keepRecentMessages ?? 6;
  const allMessages = deps.sequencedHistory.map((item) => item.message);

  if (deps.sequencedHistory.length <= keepRecent || estimateMessagesTokens(allMessages) <= maxTokens) {
    return { messages: allMessages, retainedItems: deps.sequencedHistory, compacted: false };
  }

  const splitIdx = deps.sequencedHistory.length - keepRecent;
  const olderItems = deps.sequencedHistory.slice(0, splitIdx);
  const recentItems = deps.sequencedHistory.slice(splitIdx);
  // 若待压缩区仅含既有摘要而无新增历史消息，跳过无意义重压缩，避免重复消耗摘要 Token
  if (olderItems.every((item) => item.isSummary)) {
    return { messages: allMessages, retainedItems: deps.sequencedHistory, compacted: false };
  }
  const startSeq = Math.min(...olderItems.map((item) => item.seq));
  const coveredUntilSeq = Math.max(...olderItems.map((item) => item.seq));

  const olderTranscript = redactInviteSecretsInText(
    olderItems
      .map((item) => {
        if (typeof item.message.content === 'string') {
          return `${item.message.role}: ${item.message.content}`;
        }
        const parts = item.message.content.map((p) => (p.type === 'text' ? p.text : '[附件]'));
        return `${item.message.role}: ${parts.join(' ').trim() || '[多模态消息]'}`;
      })
      .join('\n')
      .slice(0, 12_000),
  );

  let summaryText = `早期 ${olderItems.length} 条历史对话摘要：${olderTranscript.slice(0, 600)}`;
  let usage: LlmUsageStats | undefined;

  if (deps.llmPort?.summarize) {
    try {
      const res = await deps.llmPort.summarize(deps.ctx, {
        profileKey: deps.profileKey ?? SYSTEM_ROUTING_PROFILE_KEYS.AGENT_UTILITY,
        idempotencyKey: deps.idempotencyKey,
        systemPrompt: '请用简洁中文总结以下历史对话的关键事实、用户诉求、已确认结论与待办事项（300字以内）。',
        userPrompt: olderTranscript,
        maxOutputTokens: 512,
      });
      if (res.text.trim()) {
        summaryText = res.text.trim();
      }
      usage = res.usage;
    } catch (err) {
      deps.logger.warn(
        { err, traceId: deps.ctx.traceId, tenantId: deps.ctx.tenantId },
        '宏观 Compaction 模型摘要失败，降级使用截断摘要',
      );
    }
  }

  return {
    messages: [
      { role: 'assistant', content: `[历史对话压缩摘要]\n${summaryText}` },
      ...recentItems.map((item) => item.message),
    ],
    retainedItems: recentItems,
    compacted: true,
    summaryText,
    startSeq,
    coveredUntilSeq,
    ...(usage ? { usage } : {}),
  };
}
