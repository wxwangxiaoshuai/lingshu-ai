import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';
import type {
  A2UIV1Message,
  ComplianceAnnotationItem,
  FileId,
  ProjectedSessionMessage,
  ProjectedSessionToolCall,
} from '@lingshu/shared';
import type {
  CoreChatMessage,
  CoreToolCall,
  LingshuSessionEvent,
  LingshuSessionHeader,
} from './types.js';

export type { LingshuSessionEvent, LingshuSessionHeader, ProjectedSessionMessage };

const zstdCompressAsync = promisify(zstdCompress);
const zstdDecompressAsync = promisify(zstdDecompress);

export interface SessionArchiveHeaderLine {
  readonly kind: 'header';
  readonly header: LingshuSessionHeader;
  readonly inheritedEventCount: number;
}

export interface SequencedChatMessage {
  readonly seq: number;
  readonly message: CoreChatMessage;
  /** 标记该条为历史压缩摘要，防止二次 Compaction 时仅对摘要本身做无意义重压缩 */
  readonly isSummary?: true;
}

/** 使用 Node 24 原生异步 Zstd 编码为 Session Format v4 的 .jsonl.zst 归档（不阻塞主事件循环） */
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

/** 使用 Node 24 原生异步 Zstd 解压并还原归档头与完整事件序列 */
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

function eventToChatMessage(evt: LingshuSessionEvent): CoreChatMessage | null {
  if (evt.type === 'user/message') {
    return { role: 'user', content: String(evt.data['text'] ?? '') };
  }
  if (evt.type === 'user/steer') {
    return { role: 'user', content: `[运行中纠偏指令]\n${String(evt.data['text'] ?? '')}` };
  }
  if (evt.type === 'assistant/message') {
    const toolCalls = Array.isArray(evt.data['toolCalls'])
      ? (evt.data['toolCalls'] as CoreToolCall[])
      : undefined;
    return {
      role: 'assistant',
      content: String(evt.data['text'] ?? ''),
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
    };
  }
  if (evt.type === 'tool/result') {
    return {
      role: 'tool',
      toolCallId: String(evt.data['toolCallId'] ?? ''),
      toolName: String(evt.data['toolName'] ?? 'tool'),
      content: String(evt.data['output'] ?? ''),
    };
  }
  if (evt.type === 'plugin:lingshu/hitl-resumed' && typeof evt.data['summaryText'] === 'string') {
    return { role: 'user', content: evt.data['summaryText'] };
  }
  return null;
}

/**
 * H-01：带事件序号投影历史消息，严格按最新 compaction/summary 的 coveredUntilSeq 跳过已被压缩的早期事件，
 * 无损保留 [summary] + keepRecent + 压缩后所有轮次消息。
 */
export function projectHistoryWithSeqs(events: readonly LingshuSessionEvent[]): SequencedChatMessage[] {
  const result: SequencedChatMessage[] = [];
  let latestSummaryIdx = -1;
  let coveredUntilSeq: number | undefined;

  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i]!;
    if (evt.type === 'compaction/summary') {
      latestSummaryIdx = i;
      if (typeof evt.data['coveredUntilSeq'] === 'number') {
        coveredUntilSeq = evt.data['coveredUntilSeq'];
      } else if (evt.surfaceOp && typeof evt.surfaceOp === 'object' && evt.surfaceOp.op === 'replace') {
        coveredUntilSeq = evt.surfaceOp.endSeq;
      }
      const summary = String(evt.data['summary'] ?? '');
      if (summary) {
        result.push({
          // 使用 coveredUntilSeq 保持投影序列单调不降，避免二次 Compaction 误跳过后续 keepRecent 消息
          seq: coveredUntilSeq ?? evt.seq,
          isSummary: true,
          message: { role: 'assistant', content: `[历史对话压缩摘要]\n${summary}` },
        });
      }
      break;
    }
  }

  if (latestSummaryIdx >= 0 && coveredUntilSeq !== undefined) {
    for (const evt of events) {
      if (evt.seq <= coveredUntilSeq || evt.type === 'compaction/summary') continue;
      const msg = eventToChatMessage(evt);
      if (msg) result.push({ seq: evt.seq, message: msg });
    }
    return result;
  }

  // 兼容早期未写 coveredUntilSeq 的旧归档：从摘要事件之后继续投影
  const startIndex = latestSummaryIdx >= 0 ? latestSummaryIdx + 1 : 0;
  for (let i = startIndex; i < events.length; i += 1) {
    const evt = events[i]!;
    const msg = eventToChatMessage(evt);
    if (msg) result.push({ seq: evt.seq, message: msg });
  }
  return result;
}

/** 将会话事件投影为发给 LLM 的历史 ChatMessage 列表 */
export function projectHistoryToChatMessages(events: readonly LingshuSessionEvent[]): CoreChatMessage[] {
  return projectHistoryWithSeqs(events).map((item) => item.message);
}

/** 提取 manual_reconcile 业务卡的稳定组件 ID（reconcile_${entryId}）用于同卡覆盖去重 */
function extractReconcileComponentId(frame: A2UIV1Message): string | null {
  if (!('updateComponents' in frame)) return null;
  const comp = frame.updateComponents.components.find((c) => c.component === 'manual_reconcile');
  return comp?.id ?? null;
}

/** 将 a2ui/surface 卡片挂载到最近一条 assistant 消息；对 manual_reconcile 按组件 ID 原位覆盖防双卡 */
function upsertSurfaceIntoMessages(
  messages: ProjectedSessionMessage[],
  card: A2UIV1Message,
  evt: LingshuSessionEvent,
): void {
  const reconcileCompId = extractReconcileComponentId(card);
  if (reconcileCompId) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const surfaces = messages[i]!.a2uiSurfaces;
      if (!surfaces) continue;
      const hitIdx = surfaces.findIndex((s) => extractReconcileComponentId(s) === reconcileCompId);
      if (hitIdx >= 0) {
        const nextSurfaces = [...surfaces];
        nextSurfaces[hitIdx] = card;
        messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
        return;
      }
    }
  }
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  if (lastAssistant) {
    const idx = messages.indexOf(lastAssistant);
    messages[idx] = { ...lastAssistant, a2uiSurfaces: [...(lastAssistant.a2uiSurfaces ?? []), card] };
  } else {
    messages.push({
      seq: evt.seq,
      role: 'assistant',
      content: '',
      a2uiSurfaces: [card],
      createdAt: new Date(evt.time).toISOString(),
    });
  }
}

/** 将会话事件投影为商家端详情页展示消息列表（含 H-06 结构化 a2uiSurfaces、manual_reconcile 去重与合规高亮快照） */
export function projectDisplayMessages(events: readonly LingshuSessionEvent[]): ProjectedSessionMessage[] {
  const result: ProjectedSessionMessage[] = [];
  for (const evt of events) {
    if (evt.type === 'user/message') {
      const fileIds = Array.isArray(evt.data['fileIds']) ? (evt.data['fileIds'] as FileId[]) : undefined;
      const selectedSkillCodes = Array.isArray(evt.data['selectedSkillCodes'])
        ? (evt.data['selectedSkillCodes'] as string[])
        : undefined;
      result.push({
        seq: evt.seq,
        role: 'user',
        content: String(evt.data['text'] ?? ''),
        ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
        ...(selectedSkillCodes && selectedSkillCodes.length > 0 ? { selectedSkillCodes } : {}),
        createdAt: new Date(evt.time).toISOString(),
      });
    } else if (evt.type === 'assistant/message') {
      const toolCalls = Array.isArray(evt.data['toolCalls'])
        ? (evt.data['toolCalls'] as ProjectedSessionToolCall[])
        : undefined;
      const a2uiSurfaces = Array.isArray(evt.data['a2uiSurfaces'])
        ? (evt.data['a2uiSurfaces'] as A2UIV1Message[])
        : undefined;
      const thinking = typeof evt.data['thinking'] === 'string' ? evt.data['thinking'] : undefined;
      const usagePoints = typeof evt.data['usagePoints'] === 'number' ? evt.data['usagePoints'] : undefined;
      result.push({
        seq: evt.seq,
        role: 'assistant',
        content: String(evt.data['text'] ?? ''),
        ...(thinking ? { thinking } : {}),
        ...(usagePoints !== undefined ? { usagePoints } : {}),
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
        ...(a2uiSurfaces && a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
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
    } else if (
      (evt.type === 'plugin:lingshu/hitl-suspended' || evt.type === 'plugin:lingshu/auth-suspended') &&
      evt.data['a2uiCard']
    ) {
      upsertSurfaceIntoMessages(result, evt.data['a2uiCard'] as A2UIV1Message, evt);
    } else if (evt.type === 'a2ui/surface') {
      // 兼容实时 SSE（message）、崩溃恢复（a2uiMessage）与历史事件（a2uiCard）三种载荷键名
      const card = (evt.data['message'] ?? evt.data['a2uiMessage'] ?? evt.data['a2uiCard']) as A2UIV1Message | undefined;
      if (card) upsertSurfaceIntoMessages(result, card, evt);
    }
  }
  return result;
}
