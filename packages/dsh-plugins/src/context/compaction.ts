import { Readable } from 'node:stream';
import type { FileService } from '@lingshu/core-domains/file';
import type { ChatMessage, ModelRuntimeClient } from '@lingshu/model-runtime';
import type { FileId, Logger, TenantContext } from '@lingshu/shared';

const SPILL_PREVIEW_CHARS = 2_000;

/** 轻量字符级 Token 估算器（CJK ~1.8 字符/token，ASCII ~4 字符/token） */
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

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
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
 * 当工具返回超过阈值（默认 8000 字符）时，先脱敏并转存至真实 993 COS `agent/tool_spill`，
 * 仅向模型上下文回传前 2000 字摘要 + spillFileId 指针，避免单次大工具返回挤爆上下文窗口。
 */
export async function spillToolResultIfNeeded(deps: {
  readonly ctx: TenantContext;
  readonly fileService?: FileService;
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
  if (deps.fileService) {
    try {
      const buf = Buffer.from(sanitized, 'utf8');
      const uploaded = await deps.fileService.ingestServerStream(deps.ctx, {
        bizDomain: 'agent',
        bizScene: 'tool_spill',
        fileName: `${deps.toolName}-${deps.toolCallId}.txt`,
        mimeType: 'text/plain',
        contentLength: buf.byteLength,
        idempotencyKey: `tool_spill:${deps.toolCallId}`,
        stream: Readable.from([buf]),
      });
      spillFileId = uploaded.fileId;
    } catch (err) {
      deps.logger.warn(
        { err, traceId: deps.ctx.traceId, tenantId: deps.ctx.tenantId, toolName: deps.toolName },
        'Tool Result Spill 写入 COS 失败，降级为纯内存截断摘要',
      );
    }
  }

  const preview = sanitized.slice(0, SPILL_PREVIEW_CHARS);
  const pointer = spillFileId
    ? `\n...[工具返回共 ${sanitized.length} 字符，完整内容已归档至 spillFileId=${spillFileId}]`
    : `\n...[工具返回共 ${sanitized.length} 字符，已截断保留前 ${SPILL_PREVIEW_CHARS} 字符]`;
  return {
    content: `${preview}${pointer}`,
    spilled: true,
    ...(spillFileId ? { spillFileId } : {}),
  };
}

/**
 * 宏观压缩（Rolling Summary Compaction）：
 * 当历史对话估算 Token 超过预算水位时，保留最近 keepRecent 条原样，
 * 将早期轮次经 979 轻量模型生成结构化滚动摘要替换上下文（COS 全量事件无损保留）。
 */
export async function compactHistoryIfNeeded(deps: {
  readonly ctx: TenantContext;
  readonly modelRuntime?: ModelRuntimeClient;
  readonly historyMessages: readonly ChatMessage[];
  readonly maxHistoryTokens?: number;
  readonly keepRecentMessages?: number;
  readonly idempotencyKey: string;
  readonly logger: Logger;
}): Promise<{
  readonly messages: readonly ChatMessage[];
  readonly compacted: boolean;
  readonly summaryText?: string;
}> {
  const maxTokens = deps.maxHistoryTokens ?? 24_000;
  const keepRecent = deps.keepRecentMessages ?? 6;
  if (
    deps.historyMessages.length <= keepRecent ||
    estimateMessagesTokens(deps.historyMessages) <= maxTokens
  ) {
    return { messages: deps.historyMessages, compacted: false };
  }

  const older = deps.historyMessages.slice(0, deps.historyMessages.length - keepRecent);
  const recent = deps.historyMessages.slice(deps.historyMessages.length - keepRecent);

  const olderTranscript = older
    .map((m) => `${m.role}: ${typeof m.content === 'string' ? m.content : '[多模态消息]'}`)
    .join('\n')
    .slice(0, 12_000);

  let summaryText = `早期 ${older.length} 条历史对话摘要：${olderTranscript.slice(0, 600)}`;
  if (deps.modelRuntime) {
    try {
      const res = await deps.modelRuntime.chat.invoke(deps.ctx, {
        target: { mode: 'profile', profileKey: 'chat.default' },
        idempotencyKey: deps.idempotencyKey,
        messages: [
          {
            role: 'system',
            content: '请用简洁中文总结以下历史对话的关键事实、用户诉求、已确认结论与待办事项（300字以内）。',
          },
          { role: 'user', content: olderTranscript },
        ],
        maxOutputTokens: 512,
        temperature: 0.2,
      });
      if (res.text.trim()) {
        summaryText = res.text.trim();
      }
    } catch (err) {
      deps.logger.warn(
        { err, traceId: deps.ctx.traceId, tenantId: deps.ctx.tenantId },
        '宏观 Compaction 模型摘要失败，降级使用截断摘要',
      );
    }
  }

  return {
    messages: [{ role: 'assistant', content: `[历史对话压缩摘要]\n${summaryText}` }, ...recent],
    compacted: true,
    summaryText,
  };
}
