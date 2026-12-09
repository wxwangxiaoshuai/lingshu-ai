import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';
import type { ComplianceAnnotationItem, FileId, SessionId } from '@lingshu/shared';
import type { ChatMessage, ChatToolCall } from '@lingshu/model-runtime';

const zstdCompressAsync = promisify(zstdCompress);
const zstdDecompressAsync = promisify(zstdDecompress);

/** 对齐 @deepseek-ai/dsh-session Format v4 的归档头信封 */
export interface LingshuSessionHeader {
  readonly version: 4;
  readonly id: SessionId;
  readonly createdAt: number;
  readonly isSeeded: boolean;
  readonly parentSession?: SessionId;
  readonly rootSession?: SessionId;
  readonly agentPreset?: string;
}

/** 对齐 DSH SessionEvent 的单条事件信封（支持灵枢 ignorable: true 扩展事件） */
export interface LingshuSessionEvent {
  readonly type:
    | 'user/message'
    | 'assistant/message'
    | 'tool/call'
    | 'tool/result'
    | 'turn/start'
    | 'turn/end'
    | 'step/start'
    | 'step/end'
    | 'compaction/summary'
    | 'session/title'
    | 'session/end-seed'
    | 'plugin:lingshu/compliance-annotate'
    | 'plugin:lingshu/handoff-seed';
  readonly seq: number;
  readonly time: number;
  readonly data: Record<string, unknown>;
  readonly ignorable?: true;
  readonly surfaceOp?: 'append' | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number };
  readonly sourceEventSeqs?: readonly number[];
}

export interface SessionArchiveHeaderLine {
  readonly kind: 'header';
  readonly header: LingshuSessionHeader;
  readonly inheritedEventCount: number;
}

/** 面向前端详情页投影的结构化展示消息 */
export interface ProjectedSessionMessage {
  readonly seq: number;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly thinking?: string;
  readonly fileIds?: readonly FileId[];
  readonly toolCalls?: readonly ChatToolCall[];
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly annotations?: readonly ComplianceAnnotationItem[];
  readonly createdAt: string;
}

/** F-08：使用 Node 24 原生异步 Zstd 编码为 .jsonl.zst（不阻塞主事件循环） */
export async function encodeSessionArchiveZstd(
  header: LingshuSessionHeader,
  inheritedEventCount: number,
  events: readonly LingshuSessionEvent[],
): Promise<Buffer> {
  const lines = [
    JSON.stringify({ kind: 'header', header, inheritedEventCount } satisfies SessionArchiveHeaderLine),
    ...events.map((evt) => JSON.stringify(evt)),
  ];
  return zstdCompressAsync(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
}

/** F-08：使用 Node 24 原生异步 Zstd 解压并还原归档头与完整事件序列 */
export async function decodeSessionArchiveZstd(compressed: Buffer): Promise<{
  readonly header: LingshuSessionHeader;
  readonly inheritedEventCount: number;
  readonly events: readonly LingshuSessionEvent[];
}> {
  const raw = (await zstdDecompressAsync(compressed)).toString('utf8').trim();
  if (!raw) {
    throw new Error('会话归档内容为空');
  }
  const [first, ...rest] = raw.split('\n');
  const parsedHeader = JSON.parse(first!) as SessionArchiveHeaderLine;
  const events = rest.filter(Boolean).map((line) => JSON.parse(line) as LingshuSessionEvent);
  return {
    header: parsedHeader.header,
    inheritedEventCount: parsedHeader.inheritedEventCount,
    events,
  };
}

/** 将会话事件投影为发给 979 Model Runtime 的历史 ChatMessage 列表（尊重最新 compaction/summary 切分） */
export function projectHistoryToChatMessages(events: readonly LingshuSessionEvent[]): ChatMessage[] {
  let startIndex = 0;
  const messages: ChatMessage[] = [];

  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]!.type === 'compaction/summary') {
      const summary = String(events[i]!.data['summary'] ?? '');
      if (summary) {
        messages.push({
          role: 'assistant',
          content: `[历史对话压缩摘要]\n${summary}`,
        });
      }
      startIndex = i + 1;
      break;
    }
  }

  for (let i = startIndex; i < events.length; i += 1) {
    const evt = events[i]!;
    if (evt.type === 'user/message') {
      messages.push({ role: 'user', content: String(evt.data['text'] ?? '') });
    } else if (evt.type === 'assistant/message') {
      const toolCalls = Array.isArray(evt.data['toolCalls'])
        ? (evt.data['toolCalls'] as ChatToolCall[])
        : undefined;
      messages.push({
        role: 'assistant',
        content: String(evt.data['text'] ?? ''),
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
      });
    } else if (evt.type === 'tool/result') {
      messages.push({
        role: 'tool',
        toolCallId: String(evt.data['toolCallId'] ?? ''),
        toolName: String(evt.data['toolName'] ?? 'tool'),
        content: String(evt.data['output'] ?? ''),
      });
    }
  }
  return messages;
}

/** 将会话事件投影为商家端详情页展示消息列表（合并尾帧合规高亮快照） */
export function projectDisplayMessages(events: readonly LingshuSessionEvent[]): ProjectedSessionMessage[] {
  const result: ProjectedSessionMessage[] = [];
  for (const evt of events) {
    if (evt.type === 'user/message') {
      const fileIds = Array.isArray(evt.data['fileIds']) ? (evt.data['fileIds'] as FileId[]) : undefined;
      result.push({
        seq: evt.seq,
        role: 'user',
        content: String(evt.data['text'] ?? ''),
        ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
        createdAt: new Date(evt.time).toISOString(),
      });
    } else if (evt.type === 'assistant/message') {
      const toolCalls = Array.isArray(evt.data['toolCalls'])
        ? (evt.data['toolCalls'] as ChatToolCall[])
        : undefined;
      const thinking = typeof evt.data['thinking'] === 'string' ? evt.data['thinking'] : undefined;
      result.push({
        seq: evt.seq,
        role: 'assistant',
        content: String(evt.data['text'] ?? ''),
        ...(thinking ? { thinking } : {}),
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
        createdAt: new Date(evt.time).toISOString(),
      });
    } else if (evt.type === 'tool/result') {
      result.push({
        seq: evt.seq,
        role: 'tool',
        content: String(evt.data['output'] ?? ''),
        toolCallId: String(evt.data['toolCallId'] ?? ''),
        toolName: String(evt.data['toolName'] ?? 'tool'),
        createdAt: new Date(evt.time).toISOString(),
      });
    } else if (evt.type === 'plugin:lingshu/compliance-annotate') {
      const annotations = Array.isArray(evt.data['annotations'])
        ? (evt.data['annotations'] as ComplianceAnnotationItem[])
        : [];
      const lastAssistant = [...result].reverse().find((m) => m.role === 'assistant');
      if (lastAssistant && annotations.length > 0) {
        const idx = result.indexOf(lastAssistant);
        result[idx] = { ...lastAssistant, annotations };
      }
    }
  }
  return result;
}
