import type { Redis } from 'ioredis';
import { RedisKeys, createLogger, type ModelCapability, type ThinkingMode } from '@lingshu/shared';
import { inferThinkingMode } from './heuristics.js';

const logger = createLogger('model-runtime:open-catalog');

export const DEFAULT_OPEN_CATALOG_URL = 'https://models.dev/api.json';
const OPEN_CATALOG_TIMEOUT_MS = 5_000;
const OPEN_CATALOG_TTL_SEC = 24 * 60 * 60;

/** L2 开放字典归一化词条 */
export interface OpenCatalogEntry {
  readonly capabilities: readonly ModelCapability[];
  readonly thinkingMode: ThinkingMode;
  readonly contextWindowTokens?: number;
  readonly maxOutputTokens?: number;
}

export interface OpenCatalogSnapshot {
  readonly syncedAt: string;
  /** 以归一化模型 ID 为键 */
  readonly entries: Record<string, OpenCatalogEntry>;
}

export interface OpenCatalogResult {
  readonly state: 'SYNCED' | 'DEGRADED';
  readonly syncedAt?: string;
  readonly modelCount: number;
  readonly message?: string;
  readonly snapshot: OpenCatalogSnapshot | null;
}

export interface OpenCatalogOptions {
  readonly forceRefresh?: boolean;
  readonly primaryUrl?: string;
  readonly mirrorUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/** 模型 ID 模糊规范化：小写、去厂商前缀与日期/版本后缀（如 openai/gpt-4o-2024-08-06 -> gpt-4o） */
export function normalizeOpenCatalogModelId(raw: string): string {
  const base = raw.trim().toLowerCase().split('/').pop() ?? '';
  return base
    .replace(/[:@].*$/, '')
    .replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8}|latest|preview)$/, '')
    .replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, '');
}

function normalizeEntry(raw: Record<string, unknown>, id: string): OpenCatalogEntry {
  const caps = new Set<ModelCapability>();
  const modalities = raw['modalities'] as { input?: unknown } | undefined;
  const inputs = Array.isArray(modalities?.input) ? (modalities.input as unknown[]).map(String) : [];
  if (inputs.includes('image')) caps.add('vision');
  if (inputs.includes('audio')) caps.add('audio_in');
  if (inputs.includes('video')) caps.add('video_in');
  if (inputs.includes('pdf') || inputs.includes('file')) caps.add('file_in');
  if (raw['tool_call'] === true) caps.add('tool_use');
  const reasoning = raw['reasoning'] === true;
  let thinkingMode: ThinkingMode = 'none';
  if (reasoning) {
    caps.add('reasoning');
    // 开放字典无「可否关闭」信息：已知纯推理模型标 always_on，其余保守标 toggleable，交 L3 实测校正
    thinkingMode = inferThinkingMode(id) === 'always_on' ? 'always_on' : 'toggleable';
  }
  const limit = raw['limit'] as { context?: unknown; output?: unknown } | undefined;
  const ctx = typeof limit?.context === 'number' ? limit.context : undefined;
  const out = typeof limit?.output === 'number' ? limit.output : undefined;
  return {
    capabilities: [...caps],
    thinkingMode,
    ...(ctx ? { contextWindowTokens: ctx } : {}),
    ...(out ? { maxOutputTokens: out } : {}),
  };
}

/** 将 models.dev/api.json 原始结构归一化为按模型 ID 索引的词条表 */
export function normalizeOpenCatalogPayload(payload: unknown): Record<string, OpenCatalogEntry> {
  const entries: Record<string, OpenCatalogEntry> = {};
  if (!payload || typeof payload !== 'object') return entries;
  for (const vendor of Object.values(payload as Record<string, unknown>)) {
    const models = (vendor as { models?: Record<string, unknown> } | null)?.models;
    if (!models || typeof models !== 'object') continue;
    for (const [modelId, raw] of Object.entries(models)) {
      if (!raw || typeof raw !== 'object') continue;
      const key = normalizeOpenCatalogModelId(modelId);
      if (!key || entries[key]) continue;
      entries[key] = normalizeEntry(raw as Record<string, unknown>, modelId);
    }
  }
  return entries;
}

async function fetchCatalog(url: string, timeoutMs: number, fetchImpl: typeof fetch): Promise<Record<string, OpenCatalogEntry>> {
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`开放字典 HTTP ${res.status}`);
  const entries = normalizeOpenCatalogPayload(await res.json());
  if (Object.keys(entries).length === 0) throw new Error('开放字典为空');
  return entries;
}

/** 在开放字典中按归一化 ID 查找词条 */
export function lookupOpenCatalog(snapshot: OpenCatalogSnapshot | null, providerModelId: string): OpenCatalogEntry | undefined {
  if (!snapshot) return undefined;
  return snapshot.entries[normalizeOpenCatalogModelId(providerModelId)];
}

/**
 * L2 开放模型元数据字典：Redis 缓存 24h；主源失败试镜像；再失败降级 DEGRADED（L1+L4），整体 ≤ 2×5s
 */
export async function getOpenCatalog(redis: Redis | null, options: OpenCatalogOptions = {}): Promise<OpenCatalogResult> {
  const key = RedisKeys.modelRuntimeOpenCatalog();
  if (redis && !options.forceRefresh) {
    try {
      const cached = await redis.get(key);
      if (cached) {
        const snapshot = JSON.parse(cached) as OpenCatalogSnapshot;
        return { state: 'SYNCED', syncedAt: snapshot.syncedAt, modelCount: Object.keys(snapshot.entries).length, snapshot };
      }
    } catch (err) {
      logger.warn({ err }, '读取开放字典缓存失败，将尝试在线拉取');
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? OPEN_CATALOG_TIMEOUT_MS;
  const urls = [options.primaryUrl || DEFAULT_OPEN_CATALOG_URL, options.mirrorUrl].filter((u): u is string => Boolean(u));
  let lastError = '';
  for (const url of urls) {
    try {
      const entries = await fetchCatalog(url, timeoutMs, fetchImpl);
      const snapshot: OpenCatalogSnapshot = { syncedAt: new Date().toISOString(), entries };
      if (redis) {
        await redis.set(key, JSON.stringify(snapshot), 'EX', OPEN_CATALOG_TTL_SEC).catch((err: unknown) => {
          logger.warn({ err }, '写入开放字典缓存失败（已忽略）');
        });
      }
      return { state: 'SYNCED', syncedAt: snapshot.syncedAt, modelCount: Object.keys(entries).length, snapshot };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logger.warn({ url, err }, '开放字典拉取失败');
    }
  }
  return {
    state: 'DEGRADED',
    modelCount: 0,
    message: `开放模型字典暂不可用（${lastError || '未知原因'}），已降级使用厂商原生元数据与智能推断`,
    snapshot: null,
  };
}
