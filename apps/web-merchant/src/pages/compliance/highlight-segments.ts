import type { ComplianceHit } from '@lingshu/shared';

export interface HighlightSegment {
  readonly key: string;
  readonly text: string;
  readonly hit?: ComplianceHit;
  readonly hitIndex?: number;
}

/**
 * 100% 依据后端 ComplianceHit.start / end 区间构建非重叠高亮分段（BR-12）：
 * - 严禁前端二次正则匹配；
 * - 越界坐标自动钳制至 [0, text.length]；
 * - 多词重叠时按 start 升序、BLOCK 优先于 WARN、较长匹配优先，跳过次优先级重叠切片。
 */
export function buildHighlightSegments(
  text: string,
  hits: readonly ComplianceHit[],
): HighlightSegment[] {
  if (!text) return [];
  if (hits.length === 0) return [{ key: 'plain-0', text }];

  const indexed = hits
    .map((hit, hitIndex) => ({
      hit,
      hitIndex,
      start: Math.max(0, Math.min(text.length, hit.start)),
      end: Math.max(0, Math.min(text.length, hit.end)),
    }))
    .filter((item) => item.end > item.start)
    .sort((a, b) => {
      if (a.start !== b.start) return a.start - b.start;
      if (a.hit.severity !== b.hit.severity) return a.hit.severity === 'BLOCK' ? -1 : 1;
      return b.end - a.end;
    });

  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const item of indexed) {
    if (item.start < cursor) continue;
    if (item.start > cursor) {
      segments.push({
        key: `plain-${cursor}`,
        text: text.slice(cursor, item.start),
      });
    }
    segments.push({
      key: `hit-${item.hitIndex}-${item.start}`,
      text: text.slice(item.start, item.end),
      hit: item.hit,
      hitIndex: item.hitIndex,
    });
    cursor = item.end;
  }

  if (cursor < text.length) {
    segments.push({ key: `plain-${cursor}`, text: text.slice(cursor) });
  }
  return segments;
}

/** 按后端 fieldPath（如 'text' / 'title' / 'body' / 'tags[0]'）精确回溯输入原文（DR-06） */
export function resolveFieldTextByPath(
  input: {
    readonly text?: string;
    readonly fields?: Record<string, string | readonly string[]>;
  },
  fieldPath: string,
): string {
  if (fieldPath === 'text') return input.text ?? '';
  const match = /^([a-zA-Z0-9_]+)\[(\d+)\]$/.exec(fieldPath);
  if (match) {
    const arr = input.fields?.[match[1]!];
    return Array.isArray(arr) ? (arr[Number(match[2]!)] ?? '') : '';
  }
  const val = input.fields?.[fieldPath];
  return typeof val === 'string' ? val : '';
}
