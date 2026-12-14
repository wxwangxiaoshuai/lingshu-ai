import { createHash } from 'node:crypto';
import type { EvidenceRefItem, ForkEvidenceDiffItem } from '@lingshu/shared';

function shortSha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function truncateDigest(text: string, max = 240): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function tryParseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return raw;
  try {
    return JSON.parse(trimmed);
  } catch {
    return raw;
  }
}

/** 将工具参数做键序归一化，供 PINNED_EVIDENCE 精确匹配 */
export function normalizeToolArgsForPinning(args: unknown): string {
  if (args === null || args === undefined) return '{}';
  if (typeof args !== 'object') return JSON.stringify(args);
  if (Array.isArray(args)) {
    return `[${args.map((v) => normalizeToolArgsForPinning(v)).join(',')}]`;
  }
  const keys = Object.keys(args as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${normalizeToolArgsForPinning((args as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

/**
 * 证据固定纯函数（FR-08 / §2.3.4）：
 * - kb_search：按每条 hit 提取 documentId/documentTitle + 内容 SHA-256 前 16 位 + 前 240 字摘要
 * - read_attachment / 只读查询 / 外部只读连接器：按返回对象或条目列表抽取稳定哈希快照
 */
export function extractPinnedEvidences(
  toolName: string,
  rawOutput: unknown,
  capturedAt: string = new Date().toISOString(),
): EvidenceRefItem[] {
  const parsed = tryParseJson(rawOutput);
  if (!parsed || typeof parsed !== 'object') return [];

  if (toolName === 'kb_search') {
    const hits = (parsed as { hits?: unknown }).hits;
    if (!Array.isArray(hits)) return [];
    const items: EvidenceRefItem[] = [];
    for (const hit of hits) {
      if (!hit || typeof hit !== 'object') continue;
      const rec = hit as Record<string, unknown>;
      const docId = String(rec.documentId ?? rec.chunkId ?? '').trim();
      if (!docId) continue;
      const title = String(rec.documentTitle ?? docId).slice(0, 200);
      const content = String(rec.content ?? '');
      items.push({
        sourceType: 'KB_DOCUMENT',
        sourceId: docId.slice(0, 128),
        sourceTitle: title || '知识库片段',
        versionOrHash: shortSha256(`${String(rec.chunkId ?? '')}:${content}`),
        snippetDigest: truncateDigest(content, 240),
        capturedAt,
      });
    }
    return items;
  }

  if (toolName === 'read_attachment') {
    const rec = parsed as Record<string, unknown>;
    const fileId = String(rec.fileId ?? rec.id ?? '').trim();
    if (!fileId) return [];
    const text = String(rec.content ?? rec.text ?? rec.summary ?? '');
    return [
      {
        sourceType: 'ATTACHMENT',
        sourceId: fileId.slice(0, 128),
        sourceTitle: String(rec.fileName ?? rec.title ?? fileId).slice(0, 200),
        versionOrHash: shortSha256(text || JSON.stringify(rec)),
        snippetDigest: truncateDigest(text || JSON.stringify(rec), 240),
        capturedAt,
      },
    ];
  }

  // 通用只读查询工具或外部只读连接器：从 items/records/data/list 或顶层对象固定摘要
  const rec = parsed as Record<string, unknown>;
  const list = Array.isArray(rec.items)
    ? rec.items
    : Array.isArray(rec.records)
      ? rec.records
      : Array.isArray(rec.data)
        ? rec.data
        : null;
  const sourceType: EvidenceRefItem['sourceType'] =
    toolName.startsWith('conn_') || toolName.includes('connector') ? 'EXTERNAL_CONNECTOR' : 'TENANT_RECORD';

  if (list && list.length > 0) {
    return list.slice(0, 20).map((entry, idx) => {
      const serialized = JSON.stringify(entry);
      const obj = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
      const sourceId = String(obj.id ?? obj.code ?? `${toolName}#${idx}`).slice(0, 128);
      const sourceTitle = String(obj.name ?? obj.title ?? sourceId).slice(0, 200);
      return {
        sourceType,
        sourceId,
        sourceTitle,
        versionOrHash: shortSha256(serialized),
        snippetDigest: truncateDigest(serialized, 240),
        capturedAt,
      };
    });
  }

  // 单对象查询结果（排除错误或无实质内容的回执）
  if (rec.ok === false || rec.dryRunIntercepted === true) return [];
  const serialized = JSON.stringify(rec);
  if (serialized.length < 4) return [];
  return [
    {
      sourceType,
      sourceId: String(rec.id ?? toolName).slice(0, 128),
      sourceTitle: String(rec.title ?? rec.name ?? toolName).slice(0, 200),
      versionOrHash: shortSha256(serialized),
      snippetDigest: truncateDigest(serialized, 240),
      capturedAt,
    },
  ];
}

/** 对比历史固定证据集与 LIVE_REQUERY 实时证据集，输出结构化 diff */
export function diffEvidenceSets(
  toolName: string,
  pinned: readonly EvidenceRefItem[],
  live: readonly EvidenceRefItem[],
): ForkEvidenceDiffItem {
  const pinnedMap = new Map(pinned.map((item) => [item.sourceId, item.versionOrHash]));
  const liveMap = new Map(live.map((item) => [item.sourceId, item.versionOrHash]));

  const addedIds: string[] = [];
  const removedIds: string[] = [];
  const changedIds: string[] = [];

  for (const [id, hash] of liveMap.entries()) {
    const prev = pinnedMap.get(id);
    if (prev === undefined) addedIds.push(id);
    else if (prev !== hash) changedIds.push(id);
  }
  for (const id of pinnedMap.keys()) {
    if (!liveMap.has(id)) removedIds.push(id);
  }

  return {
    toolName,
    hasChanges: addedIds.length > 0 || removedIds.length > 0 || changedIds.length > 0,
    addedIds,
    removedIds,
    changedIds,
  };
}
