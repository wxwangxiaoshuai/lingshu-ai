import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';
import {
  extractInviteTokensFromSurface,
  redactInviteSecretsInText,
  type A2UIV1Message,
  type AssetId,
  type ComplianceAnnotationItem,
  type FileId,
  type ProjectedSessionMessage,
  type ProjectedSessionToolCall,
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
  /** 对应 Turn ID（用于重试时内存排除当轮已落库 user/message 防双 user，以及关联 attachment/materialized） */
  readonly turnId?: string;
  /** 本条用户消息附带的附件 ID 列表（供多轮 NATIVE 分级保留） */
  readonly fileIds?: readonly FileId[];
}

interface StoredMaterializedRecord {
  readonly fileId: string;
  readonly fileName: string;
  readonly modality: string;
  readonly mode: 'INLINE' | 'POINTER' | 'NATIVE';
  readonly inlineText?: string;
  readonly summaryPreview?: string;
  readonly charCount?: number;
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

function eventToChatMessage(
  evt: LingshuSessionEvent,
  sessionTokens: readonly string[] = [],
): CoreChatMessage | null {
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
      content: redactInviteSecretsInText(String(evt.data['text'] ?? ''), sessionTokens),
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
    };
  }
  if (evt.type === 'tool/result') {
    return {
      role: 'tool',
      toolCallId: String(evt.data['toolCallId'] ?? ''),
      toolName: String(evt.data['toolName'] ?? 'tool'),
      content: redactInviteSecretsInText(String(evt.data['output'] ?? ''), sessionTokens),
    };
  }
  if (evt.type === 'plugin:lingshu/hitl-resumed' && typeof evt.data['summaryText'] === 'string') {
    return { role: 'user', content: evt.data['summaryText'] };
  }
  return null;
}

function formatMaterializedHistorySuffix(records: readonly StoredMaterializedRecord[]): string {
  const blocks: string[] = [];
  for (const r of records) {
    if (r.mode === 'INLINE' && r.inlineText) {
      blocks.push(`[附件内容：${r.fileName}]\n${r.inlineText}`);
    } else if (r.mode === 'POINTER') {
      const preview = r.summaryPreview ? `，前段摘要：${r.summaryPreview}` : '';
      const chars = r.charCount ? `（共 ${r.charCount} 字）` : '';
      blocks.push(
        `[附件：${r.fileName}(fileId=${r.fileId})${chars}${preview}，如需查阅全文请调用 read_attachment 工具]`,
      );
    }
  }
  return blocks.join('\n\n');
}

function eventToSequencedMessage(
  evt: LingshuSessionEvent,
  materializedByTurn: ReadonlyMap<string, readonly StoredMaterializedRecord[]>,
  sessionTokens: readonly string[] = [],
): SequencedChatMessage | null {
  if (evt.type === 'user/message') {
    const turnId = typeof evt.data['turnId'] === 'string' ? evt.data['turnId'] : undefined;
    const fileIds = Array.isArray(evt.data['fileIds'])
      ? (evt.data['fileIds'] as FileId[])
      : undefined;
    let text = String(evt.data['text'] ?? '');
    if (turnId) {
      const mats = materializedByTurn.get(turnId);
      if (mats && mats.length > 0) {
        const suffix = formatMaterializedHistorySuffix(mats);
        if (suffix) {
          text = text ? `${text}\n\n${suffix}` : suffix;
        }
      }
    }
    return {
      seq: evt.seq,
      message: { role: 'user', content: text },
      ...(turnId ? { turnId } : {}),
      ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
    };
  }
  const msg = eventToChatMessage(evt, sessionTokens);
  return msg ? { seq: evt.seq, message: msg } : null;
}

/** 收集会话历史事件中所有 WAL 回执卡片可能遗留的邀请 token，用于模型上下文精确剥离 */
export function collectSessionInviteTokens(events: readonly LingshuSessionEvent[]): string[] {
  const tokenSet = new Set<string>();
  for (const evt of events) {
    if (evt.type !== 'a2ui/surface') continue;
    const rawCard = (evt.data['message'] ?? evt.data['a2uiMessage'] ?? evt.data['a2uiCard']) as A2UIV1Message | undefined;
    if (!rawCard) continue;
    for (const token of extractInviteTokensFromSurface(rawCard)) {
      tokenSet.add(token);
    }
  }
  return [...tokenSet];
}

/**
 * H-01：带事件序号投影历史消息，严格按最新 compaction/summary 的 coveredUntilSeq 跳过已被压缩的早期事件，
 * 无损保留 [summary] + keepRecent + 压缩后所有轮次消息；同步合并 attachment/materialized 物化文本供次轮零扣费追问。
 */
export function projectHistoryWithSeqs(events: readonly LingshuSessionEvent[]): SequencedChatMessage[] {
  const sessionTokens = collectSessionInviteTokens(events);
  const materializedByTurn = new Map<string, readonly StoredMaterializedRecord[]>();
  for (const evt of events) {
    if (evt.type === 'attachment/materialized') {
      const turnId = typeof evt.data['turnId'] === 'string' ? evt.data['turnId'] : undefined;
      const items = Array.isArray(evt.data['items'])
        ? (evt.data['items'] as StoredMaterializedRecord[])
        : undefined;
      if (turnId && items && items.length > 0) {
        materializedByTurn.set(turnId, items);
      }
    }
  }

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
      const summary = redactInviteSecretsInText(String(evt.data['summary'] ?? ''), sessionTokens);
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
      const item = eventToSequencedMessage(evt, materializedByTurn, sessionTokens);
      if (item) result.push(item);
    }
    return result;
  }

  // 兼容早期未写 coveredUntilSeq 的旧归档：从摘要事件之后继续投影
  const startIndex = latestSummaryIdx >= 0 ? latestSummaryIdx + 1 : 0;
  for (let i = startIndex; i < events.length; i += 1) {
    const evt = events[i]!;
    const item = eventToSequencedMessage(evt, materializedByTurn, sessionTokens);
    if (item) result.push(item);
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

/** 提取 web_sources 或 kb_citations 业务卡的 surfaceId（同 Turn 复用固定 surfaceId 原位覆盖去重） */
function extractReplaceableSurfaceId(frame: A2UIV1Message): string | null {
  if (!('updateComponents' in frame)) return null;
  const replaceable = frame.updateComponents.components.some(
    (c) => c.component === 'web_sources' || c.component === 'kb_citations',
  );
  return replaceable ? frame.updateComponents.surfaceId : null;
}

/** 回放 card/state_updated 事实事件，原地合并 media_generation 卡片的 mediaPatch（还原 executionId 与终态） */
function applyMediaCardPatchInPlace(
  messages: ProjectedSessionMessage[],
  refId: string,
  mediaPatch: Record<string, unknown>,
): void {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const surfaces = messages[i]!.a2uiSurfaces;
    if (!surfaces || surfaces.length === 0) continue;
    let messageChanged = false;
    const nextSurfaces = surfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      let surfaceChanged = false;
      const nextComponents = surface.updateComponents.components.map((comp) => {
        if (comp.component !== 'media_generation') return comp;
        const p = comp.props as Record<string, unknown>;
        if (p['executionId'] !== refId && p['approvalId'] !== refId) return comp;
        surfaceChanged = true;
        return {
          ...comp,
          props: {
            ...p,
            ...mediaPatch,
            ...(mediaPatch['status'] !== 'AWAITING_CONFIRM' ? { canDecide: false } : {}),
          },
        };
      });
      if (!surfaceChanged) return surface;
      messageChanged = true;
      return {
        ...surface,
        updateComponents: {
          ...surface.updateComponents,
          components: nextComponents,
        },
      };
    });
    if (messageChanged) {
      messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
      return;
    }
  }
}

/** 回放 card/state_updated 事实事件，原地合并 lead_handoff 卡片补丁（双锚点 cardRefId || handoffId 匹配） */
function applyLeadHandoffCardPatchInPlace(
  messages: ProjectedSessionMessage[],
  refId: string,
  patch: Record<string, unknown>,
): void {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const surfaces = messages[i]!.a2uiSurfaces;
    if (!surfaces || surfaces.length === 0) continue;
    let messageChanged = false;
    const nextSurfaces = surfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      let surfaceChanged = false;
      const nextComponents = surface.updateComponents.components.map((comp) => {
        if (comp.component !== 'lead_handoff') return comp;
        const p = comp.props as Record<string, unknown>;
        if (p['cardRefId'] !== refId && p['handoffId'] !== refId) return comp;
        surfaceChanged = true;
        return {
          ...comp,
          props: {
            ...p,
            ...patch,
            ...(patch['status'] !== 'DEGRADED' ? { canRetry: false } : {}),
          },
        };
      });
      if (!surfaceChanged) return surface;
      messageChanged = true;
      return {
        ...surface,
        updateComponents: {
          ...surface.updateComponents,
          components: nextComponents,
        },
      };
    });
      if (messageChanged) {
      messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
      return;
    }
  }
}

/** R2-P1-2：回放 card/state_updated 事实事件，原地合并 map_lead_radar 卡片入池状态（防刷新复活） */
function applyMapLeadRadarCardPatchInPlace(
  messages: ProjectedSessionMessage[],
  refId: string,
  patch: Record<string, unknown>,
): void {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const surfaces = messages[i]!.a2uiSurfaces;
    if (!surfaces || surfaces.length === 0) continue;
    let messageChanged = false;
    const nextSurfaces = surfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      let surfaceChanged = false;
      const nextComponents = surface.updateComponents.components.map((comp) => {
        if (comp.component !== 'map_lead_radar') return comp;
        const p = comp.props as Record<string, unknown>;
        if (p['batchId'] !== refId) return comp;
        surfaceChanged = true;
        return {
          ...comp,
          props: {
            ...p,
            ...(Array.isArray(patch['importedPoiKeys']) ? { importedPoiKeys: patch['importedPoiKeys'] } : {}),
          },
        };
      });
      if (!surfaceChanged) return surface;
      messageChanged = true;
      return {
        ...surface,
        updateComponents: { ...surface.updateComponents, components: nextComponents },
      };
    });
    if (messageChanged) {
      messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
      return;
    }
  }
}

/** R2-P1-2：回放 card/state_updated 事实事件，原地合并 map_poi_competitor_radar 桌面端异步增强补丁 */
function applyMapPoiRadarCardPatchInPlace(
  messages: ProjectedSessionMessage[],
  refId: string,
  patch: Record<string, unknown>,
): void {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const surfaces = messages[i]!.a2uiSurfaces;
    if (!surfaces || surfaces.length === 0) continue;
    let messageChanged = false;
    const nextSurfaces = surfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      let surfaceChanged = false;
      const nextComponents = surface.updateComponents.components.map((comp) => {
        if (comp.component !== 'map_poi_competitor_radar') return comp;
        const p = comp.props as Record<string, unknown>;
        if (p['snapshotId'] !== refId) return comp;
        surfaceChanged = true;
        return {
          ...comp,
          props: {
            ...p,
            ...patch,
          },
        };
      });
      if (!surfaceChanged) return surface;
      messageChanged = true;
      return {
        ...surface,
        updateComponents: { ...surface.updateComponents, components: nextComponents },
      };
    });
    if (messageChanged) {
      messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
      return;
    }
  }
}

/** 回放态合并 desktop_execution 桌面执行终态补丁，防止刷新后回退 AWAITING_CONFIRM */
function applyDesktopExecutionCardPatchInPlace(
  messages: ProjectedSessionMessage[],
  refId: string,
  patch: Record<string, unknown>,
): void {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const surfaces = messages[i]!.a2uiSurfaces;
    if (!surfaces?.length) continue;
    let messageChanged = false;
    const nextSurfaces = surfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      let surfaceChanged = false;
      const nextComponents = surface.updateComponents.components.map((comp) => {
        if (
          comp.component === 'desktop_execution' &&
          (comp.props['executionId'] === refId || comp.props['approvalId'] === refId)
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              ...patch,
              ...(typeof patch['lifecycle'] === 'string' && patch['lifecycle'] !== 'AWAITING_CONFIRM'
                ? { canDecide: false }
                : {}),
            },
          };
        }
        return comp;
      });
      if (!surfaceChanged) return surface;
      messageChanged = true;
      return {
        ...surface,
        updateComponents: { ...surface.updateComponents, components: nextComponents },
      };
    });
    if (messageChanged) {
      messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
      return;
    }
  }
}

/** 回放态合并 desktop_asset_sync_card 桌面素材同步终态补丁 */
function applyDesktopAssetSyncCardPatchInPlace(
  messages: ProjectedSessionMessage[],
  refId: string,
  patch: Record<string, unknown>,
): void {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const surfaces = messages[i]!.a2uiSurfaces;
    if (!surfaces?.length) continue;
    let messageChanged = false;
    const nextSurfaces = surfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      let surfaceChanged = false;
      const nextComponents = surface.updateComponents.components.map((comp) => {
        if (
          comp.component === 'desktop_asset_sync_card' &&
          (comp.props['executionId'] === refId || comp.props['batchId'] === refId)
        ) {
          surfaceChanged = true;
          return { ...comp, props: { ...comp.props, ...patch } };
        }
        return comp;
      });
      if (!surfaceChanged) return surface;
      messageChanged = true;
      return {
        ...surface,
        updateComponents: { ...surface.updateComponents, components: nextComponents },
      };
    });
    if (messageChanged) {
      messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
      return;
    }
  }
}

/** 将 a2ui/surface 卡片挂载到最近一条 assistant 消息；对 manual_reconcile / web_sources 原位覆盖防双卡 */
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
  const replaceableSid = extractReplaceableSurfaceId(card);
  if (replaceableSid) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const surfaces = messages[i]!.a2uiSurfaces;
      if (!surfaces) continue;
      const hitIdx = surfaces.findIndex((s) => extractReplaceableSurfaceId(s) === replaceableSid);
      if (hitIdx >= 0) {
        const nextSurfaces = [...surfaces];
        nextSurfaces[hitIdx] = card;
        messages[i] = { ...messages[i]!, a2uiSurfaces: nextSurfaces };
        return;
      }
    }
  }
  // 若事件带 turnId，则只挂载到同轮 assistant 消息；避免 A2UI 先到时误挂到上一轮
  const lastAssistant = evt.turnId
    ? [...messages].reverse().find((m) => m.role === 'assistant' && m.turnId === evt.turnId)
    : [...messages].reverse().find((m) => m.role === 'assistant');
  if (lastAssistant) {
    const idx = messages.indexOf(lastAssistant);
    messages[idx] = { ...lastAssistant, a2uiSurfaces: [...(lastAssistant.a2uiSurfaces ?? []), card] };
  } else {
    messages.push({
      seq: evt.seq,
      role: 'assistant',
      ...(evt.turnId ? { turnId: evt.turnId } : {}),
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
      const selectedAssetIds = Array.isArray(evt.data['selectedAssetIds'])
        ? (evt.data['selectedAssetIds'] as AssetId[])
        : undefined;
      const selectedSkillCodes = Array.isArray(evt.data['selectedSkillCodes'])
        ? (evt.data['selectedSkillCodes'] as string[])
        : undefined;
      result.push({
        seq: evt.seq,
        role: 'user',
        ...(evt.turnId ? { turnId: evt.turnId } : {}),
        content: String(evt.data['text'] ?? ''),
        ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
        ...(selectedAssetIds && selectedAssetIds.length > 0 ? { selectedAssetIds } : {}),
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
        ...(evt.turnId ? { turnId: evt.turnId } : {}),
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
        ...(evt.turnId ? { turnId: evt.turnId } : {}),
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
    } else if (evt.type === 'card/state_updated') {
      const cardKind = evt.data['cardKind'];
      const refId = typeof evt.data['refId'] === 'string' ? evt.data['refId'] : '';
      const mediaPatch = evt.data['mediaPatch'];
      if (
        cardKind === 'media_generation' &&
        refId &&
        mediaPatch &&
        typeof mediaPatch === 'object' &&
        !Array.isArray(mediaPatch)
      ) {
        applyMediaCardPatchInPlace(result, refId, mediaPatch as Record<string, unknown>);
      }
      const leadHandoffPatch = evt.data['leadHandoffPatch'];
      if (
        cardKind === 'lead_handoff' &&
        refId &&
        leadHandoffPatch &&
        typeof leadHandoffPatch === 'object' &&
        !Array.isArray(leadHandoffPatch)
      ) {
        applyLeadHandoffCardPatchInPlace(result, refId, leadHandoffPatch as Record<string, unknown>);
      }
      const mapLeadRadarPatch = evt.data['mapLeadRadarPatch'];
      if (
        cardKind === 'map_lead_radar' &&
        refId &&
        mapLeadRadarPatch &&
        typeof mapLeadRadarPatch === 'object' &&
        !Array.isArray(mapLeadRadarPatch)
      ) {
        applyMapLeadRadarCardPatchInPlace(result, refId, mapLeadRadarPatch as Record<string, unknown>);
      }
      const mapPoiRadarPatch = evt.data['mapPoiRadarPatch'];
      if (
        cardKind === 'map_poi_competitor_radar' &&
        refId &&
        mapPoiRadarPatch &&
        typeof mapPoiRadarPatch === 'object' &&
        !Array.isArray(mapPoiRadarPatch)
      ) {
        applyMapPoiRadarCardPatchInPlace(result, refId, mapPoiRadarPatch as Record<string, unknown>);
      }
      const desktopPatch = evt.data['desktopPatch'];
      if (
        cardKind === 'desktop_execution' &&
        refId &&
        desktopPatch &&
        typeof desktopPatch === 'object' &&
        !Array.isArray(desktopPatch)
      ) {
        applyDesktopExecutionCardPatchInPlace(result, refId, desktopPatch as Record<string, unknown>);
      }
      const desktopAssetSyncPatch = evt.data['desktopAssetSyncPatch'];
      if (
        cardKind === 'desktop_asset_sync' &&
        refId &&
        desktopAssetSyncPatch &&
        typeof desktopAssetSyncPatch === 'object' &&
        !Array.isArray(desktopAssetSyncPatch)
      ) {
        applyDesktopAssetSyncCardPatchInPlace(result, refId, desktopAssetSyncPatch as Record<string, unknown>);
      }
    }
  }
  return result;
}
