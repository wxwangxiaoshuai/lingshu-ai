import type { A2UICatalogId, A2UIV1Message } from './a2ui.js';
import { validateA2UIMessage } from './a2ui-catalog.js';

/**
 * A2UIMixedStreamParser：自然语言与 `<a2ui>` JSONL 交错流式解析状态机
 * - 围栏外文本按 chunk 实时产出 text.delta；
 * - 维护尾部前缀缓冲，彻底避免 `<a2ui>` / `</a2ui>` 被分片截断时发生标签或原始 JSON 泄漏；
 * - 围栏内逐行解析 JSONL 并调用 validateA2UIMessage 护栏，单行坏 JSON 仅隔离降级，不中断后续流。
 */

const OPEN_TAG = '<a2ui>';
const CLOSE_TAG = '</a2ui>';

export type MixedStreamChunk =
  | { readonly kind: 'text.delta'; readonly delta: string }
  | { readonly kind: 'a2ui.surface'; readonly message: A2UIV1Message }
  | {
      readonly kind: 'a2ui.degraded';
      readonly surfaceId?: string;
      readonly fallbackText: string;
      readonly reason: string;
      readonly escalateDomain?: string;
    };

export interface A2UIMixedStreamParserOptions {
  readonly allowServerBusinessCatalog?: boolean;
}

export interface A2UIMixedStreamParser {
  push(chunk: string): MixedStreamChunk[];
  flush(): MixedStreamChunk[];
}

interface SurfaceTracker {
  componentCount: number;
  catalogId: A2UICatalogId;
}

/** 计算 buffer 中可以安全输出的前缀长度，保留末尾可能构成 targetTag 前缀的字符 */
function computeSafeFlushLength(buffer: string, targetTag: string): number {
  const maxOverlap = Math.min(buffer.length, targetTag.length - 1);
  for (let len = maxOverlap; len >= 1; len--) {
    if (buffer.endsWith(targetTag.slice(0, len))) {
      return buffer.length - len;
    }
  }
  return buffer.length;
}

function extractSurfaceId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  for (const key of ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface']) {
    const inner = obj[key];
    if (inner && typeof inner === 'object' && typeof (inner as Record<string, unknown>).surfaceId === 'string') {
      return (inner as Record<string, unknown>).surfaceId as string;
    }
  }
  return undefined;
}

function parseAndGuardJsonlLine(
  line: string,
  surfaceState: Map<string, SurfaceTracker>,
  opts: A2UIMixedStreamParserOptions,
): MixedStreamChunk {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(line);
  } catch {
    return {
      kind: 'a2ui.degraded',
      fallbackText: '已自动降级为纯文本摘要（JSONL 行解析失败）',
      reason: 'JSONL 行格式非法',
    };
  }

  const surfaceId = extractSurfaceId(parsedJson);
  const tracker = surfaceId ? surfaceState.get(surfaceId) : undefined;
  const result = validateA2UIMessage(parsedJson, {
    allowServerBusinessCatalog: opts.allowServerBusinessCatalog,
    existingComponentCount: tracker?.componentCount ?? 0,
    catalogId: tracker?.catalogId,
  });

  if (!result.ok) {
    return {
      kind: 'a2ui.degraded',
      surfaceId,
      fallbackText: result.fallbackText,
      reason: result.reason,
      escalateDomain: result.escalateDomain,
    };
  }

  const msg = result.message;
  if ('createSurface' in msg) {
    surfaceState.set(msg.createSurface.surfaceId, {
      componentCount: 0,
      catalogId: msg.createSurface.catalogId,
    });
  } else if ('updateComponents' in msg) {
    const prev = surfaceState.get(msg.updateComponents.surfaceId);
    surfaceState.set(msg.updateComponents.surfaceId, {
      componentCount: (prev?.componentCount ?? 0) + msg.updateComponents.components.length,
      catalogId: prev?.catalogId ?? 'lingshu.basic',
    });
  } else if ('deleteSurface' in msg) {
    surfaceState.delete(msg.deleteSurface.surfaceId);
  }

  return { kind: 'a2ui.surface', message: msg };
}

/** 创建增量流式混合解析器实例 */
export function createA2UIMixedStreamParser(
  opts: A2UIMixedStreamParserOptions = {},
): A2UIMixedStreamParser {
  let mode: 'TEXT' | 'A2UI_JSONL' = 'TEXT';
  let buffer = '';
  const surfaceState = new Map<string, SurfaceTracker>();

  function push(chunk: string): MixedStreamChunk[] {
    buffer += chunk;
    const outputs: MixedStreamChunk[] = [];
    while (buffer.length > 0) {
      if (mode === 'TEXT') {
        const idx = buffer.indexOf(OPEN_TAG);
        if (idx >= 0) {
          if (idx > 0) outputs.push({ kind: 'text.delta', delta: buffer.slice(0, idx) });
          buffer = buffer.slice(idx + OPEN_TAG.length);
          mode = 'A2UI_JSONL';
          continue;
        }
        const safeLen = computeSafeFlushLength(buffer, OPEN_TAG);
        if (safeLen > 0) {
          outputs.push({ kind: 'text.delta', delta: buffer.slice(0, safeLen) });
          buffer = buffer.slice(safeLen);
        }
        break;
      }

      const closeIdx = buffer.indexOf(CLOSE_TAG);
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx >= 0 && (closeIdx < 0 || newlineIdx < closeIdx)) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line) outputs.push(parseAndGuardJsonlLine(line, surfaceState, opts));
        continue;
      }
      if (closeIdx >= 0) {
        const tail = buffer.slice(0, closeIdx).trim();
        if (tail) outputs.push(parseAndGuardJsonlLine(tail, surfaceState, opts));
        buffer = buffer.slice(closeIdx + CLOSE_TAG.length);
        mode = 'TEXT';
        continue;
      }
      break;
    }
    return outputs;
  }

  function flush(): MixedStreamChunk[] {
    const outputs: MixedStreamChunk[] = [];
    if (buffer.length === 0) return outputs;
    if (mode === 'TEXT') {
      outputs.push({ kind: 'text.delta', delta: buffer });
    } else if (buffer.trim()) {
      outputs.push(parseAndGuardJsonlLine(buffer.trim(), surfaceState, opts));
    }
    buffer = '';
    return outputs;
  }

  return { push, flush };
}
