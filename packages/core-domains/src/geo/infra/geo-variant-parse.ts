import { z } from 'zod';

const STRING_KEYS = ['title', 'summary', 'bodyMarkdown'] as const;
const ALL_KEYS = ['title', 'summary', 'bodyMarkdown', 'tags', 'infoCardSlides'] as const;

export const GeoChannelVariantOutputSchema = z.object({
  title: z.string().trim().min(2).max(160),
  summary: z.string().trim().max(400),
  bodyMarkdown: z.string().trim().min(20).max(20_000),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
  infoCardSlides: z
    .array(
      z.object({
        heading: z.string().trim().min(1).max(60),
        bullets: z.array(z.string().trim().min(1).max(120)).min(1).max(5),
        footerLabel: z.string().trim().max(40).default(''),
      }),
    )
    .max(4)
    .default([]),
});

export type GeoChannelVariantDraft = z.infer<typeof GeoChannelVariantOutputSchema>;

function stripModelFence(raw: string): string {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  const inner = (fence?.[1] ?? trimmed).trim();
  const start = inner.indexOf('{');
  return start >= 0 ? inner.slice(start) : inner;
}

function unescapeJsonFragment(fragment: string): string {
  try {
    return JSON.parse(`"${fragment}"`) as string;
  } catch {
    try {
      return JSON.parse(`"${fragment.replace(/(^|[^\\])"/g, '$1\\"')}"`) as string;
    } catch {
      return fragment.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
}

function nextKeysAfter(key: string): readonly string[] {
  const idx = ALL_KEYS.indexOf(key as (typeof ALL_KEYS)[number]);
  return idx >= 0 ? ALL_KEYS.slice(idx + 1) : [];
}

function looksLikeFieldEnd(rest: string, nextKeys: readonly string[]): boolean {
  const trimmed = rest.trimStart();
  if (!trimmed || trimmed.startsWith('}')) return true;
  if (!trimmed.startsWith(',')) return false;
  const afterComma = trimmed.slice(1).trimStart();
  if (!afterComma) return true;
  return nextKeys.some((next) => afterComma.startsWith(`"${next}"`));
}

/** 模型常在 Markdown 里写未转义英文引号，按后续字段名收口，避免正文被截断 */
function extractLooseString(raw: string, key: string): string | undefined {
  const keyIdx = raw.indexOf(`"${key}"`);
  if (keyIdx < 0) return undefined;
  const colon = raw.indexOf(':', keyIdx + key.length + 2);
  if (colon < 0) return undefined;
  const startQuote = raw.indexOf('"', colon + 1);
  if (startQuote < 0) return undefined;

  const nextKeys = nextKeysAfter(key);
  let fragment = '';
  for (let i = startQuote + 1; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      fragment += ch + raw[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === '"') {
      if (looksLikeFieldEnd(raw.slice(i + 1), nextKeys)) {
        return unescapeJsonFragment(fragment);
      }
      fragment += '"';
      continue;
    }
    fragment += ch;
  }
  return unescapeJsonFragment(fragment);
}

function extractJsonValue(raw: string, key: string): unknown {
  const keyIdx = raw.indexOf(`"${key}"`);
  if (keyIdx < 0) return undefined;
  const colon = raw.indexOf(':', keyIdx + key.length + 2);
  if (colon < 0) return undefined;
  const slice = raw.slice(colon + 1).trimStart();
  if (!slice) return undefined;
  const opener = slice[0];
  if (opener !== '[' && opener !== '{') return undefined;
  const closer = opener === '[' ? ']' : '}';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < slice.length; i += 1) {
    const ch = slice[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === opener) depth += 1;
    if (ch === closer) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(slice.slice(0, i + 1)) as unknown;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

function normalizeSlides(value: unknown): GeoChannelVariantDraft['infoCardSlides'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((slide) => {
    if (!slide || typeof slide !== 'object') return [];
    const row = slide as Record<string, unknown>;
    const heading = typeof row.heading === 'string' ? row.heading : typeof row.headline === 'string' ? row.headline : '';
    const bullets = Array.isArray(row.bullets) ? row.bullets.filter((item): item is string => typeof item === 'string') : [];
    if (!heading.trim() || bullets.length === 0) return [];
    return [
      {
        heading: heading.trim().slice(0, 60),
        bullets: bullets.map((item) => item.trim().slice(0, 120)).filter(Boolean).slice(0, 5),
        footerLabel: typeof row.footerLabel === 'string' ? row.footerLabel.trim().slice(0, 40) : '',
      },
    ];
  }).slice(0, 4);
}

function normalizeDraft(input: Record<string, unknown>): GeoChannelVariantDraft {
  const tags = Array.isArray(input.tags)
    ? input.tags.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean).slice(0, 10)
    : [];
  return GeoChannelVariantOutputSchema.parse({
    title: typeof input.title === 'string' ? input.title : '',
    summary: typeof input.summary === 'string' ? input.summary : '',
    bodyMarkdown: typeof input.bodyMarkdown === 'string' ? input.bodyMarkdown : '',
    tags,
    infoCardSlides: normalizeSlides(input.infoCardSlides),
  });
}

function tryDirectParse(raw: string): GeoChannelVariantDraft | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return undefined;
    return normalizeDraft(parsed as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

/** 流式预览只抽取已写出的标题和正文，解析失败时返回空对象 */
export function peekGeoVariantPartial(raw: string): { title?: string; bodyMarkdown?: string } {
  const text = stripModelFence(raw);
  const title = extractLooseString(text, 'title');
  const bodyMarkdown = extractLooseString(text, 'bodyMarkdown');
  return {
    ...(title ? { title } : {}),
    ...(bodyMarkdown ? { bodyMarkdown } : {}),
  };
}

/** 先按标准 JSON 解析，失败后再按字段 salvage，保住可阅读稿件 */
export function parseGeoVariantText(raw: string): GeoChannelVariantDraft {
  const text = stripModelFence(raw);
  const direct = tryDirectParse(text);
  if (direct) return direct;

  const salvaged: Record<string, unknown> = {};
  for (const key of STRING_KEYS) {
    const value = extractLooseString(text, key);
    if (value) salvaged[key] = value;
  }
  salvaged.tags = extractJsonValue(text, 'tags') ?? [];
  salvaged.infoCardSlides = extractJsonValue(text, 'infoCardSlides') ?? [];
  return normalizeDraft(salvaged);
}
