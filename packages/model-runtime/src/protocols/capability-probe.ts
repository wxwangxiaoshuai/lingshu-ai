import { z } from 'zod';
import { PLATFORM_TENANT_ID, IdFactory, type ModelProbeEvidenceJson, type ThinkingMode, type TraceId, type UserId } from '@lingshu/shared';
import type { LingShuDb } from '@lingshu/db';
import { mergeAndPruneParams } from '../domain/param-merger.js';
import { recordObservationSafely } from '../core/runtime-pipeline.js';
import type { ChatMessage, DecryptedProviderConfig, ProtocolExecutor } from '../types.js';

export type ProbeItem = 'tool_use' | 'structured' | 'vision' | 'thinking_toggle' | 'audio_in';
export type ProbeOutcomeStatus = 'supported' | 'unsupported' | 'error';

export const DEFAULT_PROBE_ITEMS: readonly ProbeItem[] = ['tool_use', 'structured', 'vision', 'thinking_toggle', 'audio_in'];
export const PROBE_ITEM_TIMEOUT_MS = 12_000;
export const PROBE_THINKING_TIMEOUT_MS = 15_000;
export const PROBE_BATCH_CONCURRENCY = 3;
export const PROBE_PER_MODEL_CONCURRENCY = 2;
/** 单次 HTTP 请求最多探测的模型数（前端多选超出自动分批） */
export const PROBE_MAX_MODELS_PER_REQUEST = 5;

/** 内置零依赖夹具：16×16 纯红 PNG */
const FIXTURE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGO4o6FBEmIY1TCqYfhqAAAyBCwQhvh37QAAAABJRU5ErkJggg==';

/** 内置零依赖夹具：0.3s 16kHz 单声道 16bit 静音 WAV */
export function buildFixtureWavBase64(): string {
  const samples = Math.round(16_000 * 0.3);
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16_000, 24);
  buf.writeUInt32LE(32_000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf.toString('base64');
}

/** BR-06：严格区分传输/限流/鉴权异常（不可覆盖原标签）与业务能力不支持（可写回阴性） */
export function classifyProbeError(err: unknown): { readonly status: 'unsupported' | 'error'; readonly reason: string } {
  const statusCode =
    typeof err === 'object' && err !== null && 'statusCode' in err
      ? Number((err as { statusCode?: unknown }).statusCode)
      : undefined;
  const message = err instanceof Error ? err.message : String(err);
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 408 ||
    statusCode === 429 ||
    (statusCode !== undefined && statusCode >= 500) ||
    /abort|timeout|timed out|fetch failed|econn|enotfound|socket/i.test(message)
  ) {
    return { status: 'error', reason: message.slice(0, 160) };
  }
  if (statusCode === 400 || statusCode === 422) {
    return { status: 'unsupported', reason: message.slice(0, 160) };
  }
  return { status: 'error', reason: message.slice(0, 160) };
}

export interface SingleThinkingProbeResult {
  readonly outcome: 'ok' | 'unsupported' | 'error';
  readonly hasReasoningOutput: boolean;
  readonly errorReason?: string;
}

/**
 * BR-06：thinking_toggle 双探针真值表：
 * - 任一次 error → 整体 error，不覆写原 thinkingMode
 * - 开启有思考且关闭无思考 → toggleable；开启有思考且关闭仍有思考（或关闭报不支持）→ always_on；开启无思考/不支持 → none
 */
export function evaluateThinkingToggleProbe(
  onProbe: SingleThinkingProbeResult,
  offProbe: SingleThinkingProbeResult,
): { readonly status: ProbeOutcomeStatus; readonly thinkingModeDetected?: ThinkingMode; readonly errorReason?: string } {
  if (onProbe.outcome === 'error' || offProbe.outcome === 'error') {
    return { status: 'error', errorReason: onProbe.errorReason ?? offProbe.errorReason ?? '思考开关探测异常' };
  }
  if (onProbe.outcome === 'unsupported' || !onProbe.hasReasoningOutput) {
    return { status: 'unsupported', thinkingModeDetected: 'none' };
  }
  if (offProbe.outcome === 'ok' && !offProbe.hasReasoningOutput) {
    return { status: 'supported', thinkingModeDetected: 'toggleable' };
  }
  return { status: 'unsupported', thinkingModeDetected: 'always_on' };
}

export interface ProbeTarget {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly modelKeyForLog: string;
  readonly items?: readonly ProbeItem[];
}

export interface ProbeModelResult {
  readonly providerModelId: string;
  readonly results: Partial<Record<ProbeItem, { readonly status: ProbeOutcomeStatus; readonly errorReason?: string; readonly thinkingModeDetected?: ThinkingMode }>>;
}

export interface CapabilityProbeDeps {
  readonly db: LingShuDb;
  readonly executor: ProtocolExecutor;
  readonly operatorUserId: UserId;
  readonly traceId: TraceId;
  readonly now?: () => Date;
}

/** 轻量有界并发执行器 */
export async function runBounded<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      out[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return out;
}

const PARAMS_BASE = {
  protocol: 'openai_chat' as const,
  capabilities: ['chat'] as const,
  profileDefaults: { maxOutputTokens: 256, attemptTimeoutMs: PROBE_ITEM_TIMEOUT_MS, totalTimeoutMs: PROBE_THINKING_TIMEOUT_MS },
  modelMaxOutputTokens: 1024,
};

async function callOnce(
  deps: CapabilityProbeDeps,
  target: ProbeTarget,
  messages: ChatMessage[],
  opts: { tools?: boolean; thinking?: 'on' | 'off'; timeoutMs: number; item: ProbeItem },
) {
  const startMs = Date.now();
  const params = {
    ...mergeAndPruneParams({
      ...PARAMS_BASE,
      protocol: target.provider.protocol,
      capabilities: ['chat', 'reasoning'],
      thinkingMode: 'toggleable',
      effectiveThinking: opts.thinking ?? 'inherit',
    }),
  };
  const signal = AbortSignal.timeout(opts.timeoutMs);
  let ok = false;
  let errorCode: string | null = null;
  try {
    const res = await deps.executor.generateText({
      provider: target.provider,
      providerModelId: target.providerModelId,
      messages,
      tools: opts.tools
        ? [{ name: 'get_weather', description: '查询指定城市天气', parameters: z.object({ city: z.string() }) }]
        : undefined,
      params,
      signal,
    });
    ok = true;
    return res;
  } catch (err) {
    errorCode = classifyProbeError(err).status === 'error' ? 'PROBE_TRANSPORT_ERROR' : 'PROBE_UNSUPPORTED';
    throw err;
  } finally {
    // 每次真实探测以平台租户 + COST_ONLY 落盘，严禁扣商家积分；幂等键包含思考态与唯一调用 ID 避免双探针同毫秒碰撞
    const invocationId = IdFactory.modelInvocation();
    recordObservationSafely(deps.db, {
      id: invocationId,
      traceId: deps.traceId,
      idempotencyKey: `probe:${target.modelKeyForLog}:${opts.item}:${opts.thinking ?? 'std'}:${invocationId}`,
      tenantId: PLATFORM_TENANT_ID,
      userId: deps.operatorUserId,
      callMode: 'model',
      capabilityFamily: 'probe.capability',
      resourcePool: 'platform',
      providerId: target.provider.id,
      modelKey: target.modelKeyForLog,
      protocol: target.provider.protocol,
      fallbackTraceJson: [],
      inputUncachedTokens: 0,
      inputCachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalLatencyMs: Date.now() - startMs,
      status: ok ? 'SUCCEEDED' : 'FAILED',
      errorCode,
      billingMode: 'COST_ONLY',
      chargedPoints: 0,
      costCnyMicros: 0,
      costUnpriced: true,
    });
  }
}

type ItemResult = NonNullable<ProbeModelResult['results'][ProbeItem]>;

async function probeSimple(deps: CapabilityProbeDeps, target: ProbeTarget, item: ProbeItem): Promise<ItemResult> {
  try {
    if (item === 'tool_use') {
      const res = await callOnce(deps, target, [{ role: 'user', content: '请查询北京今天的天气，必须调用 get_weather 工具。' }], { tools: true, timeoutMs: PROBE_ITEM_TIMEOUT_MS, item });
      return res.toolCalls.length > 0 ? { status: 'supported' } : { status: 'unsupported' };
    }
    if (item === 'structured') {
      const res = await callOnce(deps, target, [{ role: 'user', content: '仅输出 JSON 对象 {"ok": true}，不要任何其他文字。' }], { timeoutMs: PROBE_ITEM_TIMEOUT_MS, item });
      const cleaned = res.text.replace(/^```(?:json)?|```$/gim, '').trim();
      try {
        const parsed = JSON.parse(cleaned) as { ok?: unknown };
        return parsed && parsed.ok === true ? { status: 'supported' } : { status: 'unsupported' };
      } catch {
        return { status: 'unsupported' };
      }
    }
    if (item === 'vision') {
      await callOnce(
        deps,
        target,
        [{ role: 'user', content: [{ type: 'text', text: '图片是什么颜色？一个词回答。' }, { type: 'image', imageUrl: `data:image/png;base64,${FIXTURE_PNG_BASE64}`, mimeType: 'image/png' }] }],
        { timeoutMs: PROBE_ITEM_TIMEOUT_MS, item },
      );
      return { status: 'supported' };
    }
    await callOnce(
      deps,
      target,
      [{ role: 'user', content: [{ type: 'text', text: '这段音频里有什么？简短回答。' }, { type: 'audio', dataBase64: buildFixtureWavBase64(), format: 'wav' }] }],
      { timeoutMs: PROBE_ITEM_TIMEOUT_MS, item },
    );
    return { status: 'supported' };
  } catch (err) {
    const c = classifyProbeError(err);
    return { status: c.status, errorReason: c.reason };
  }
}

async function probeThinking(deps: CapabilityProbeDeps, target: ProbeTarget): Promise<ItemResult> {
  const one = async (mode: 'on' | 'off'): Promise<SingleThinkingProbeResult> => {
    try {
      const res = await callOnce(deps, target, [{ role: 'user', content: '17*23 等于多少？请简短回答。' }], { thinking: mode, timeoutMs: PROBE_THINKING_TIMEOUT_MS, item: 'thinking_toggle' });
      return { outcome: 'ok', hasReasoningOutput: Boolean(res.reasoningText && res.reasoningText.trim().length > 0) };
    } catch (err) {
      const c = classifyProbeError(err);
      return { outcome: c.status === 'error' ? 'error' : 'unsupported', hasReasoningOutput: false, errorReason: c.reason };
    }
  };
  const [on, off] = await Promise.all([one('on'), one('off')]);
  const verdict = evaluateThinkingToggleProbe(on, off);
  return {
    status: verdict.status,
    ...(verdict.errorReason ? { errorReason: verdict.errorReason } : {}),
    ...(verdict.thinkingModeDetected ? { thinkingModeDetected: verdict.thinkingModeDetected } : {}),
  };
}

/** L3 真实能力微探针（仅人工触发；批次并发 ≤3，单模型内并发 ≤2；单批 ≤5 个模型） */
export async function probeModelCapabilities(
  deps: CapabilityProbeDeps,
  targets: readonly ProbeTarget[],
): Promise<ProbeModelResult[]> {
  if (targets.length > PROBE_MAX_MODELS_PER_REQUEST) {
    throw new RangeError(`单次探针最多 ${PROBE_MAX_MODELS_PER_REQUEST} 个模型，请前端分批请求`);
  }
  return runBounded(targets, PROBE_BATCH_CONCURRENCY, async (target) => {
    const items = target.items ?? DEFAULT_PROBE_ITEMS;
    const pairs = await runBounded(items, PROBE_PER_MODEL_CONCURRENCY, async (item) => {
      const result = item === 'thinking_toggle' ? await probeThinking(deps, target) : await probeSimple(deps, target, item);
      return [item, result] as const;
    });
    return { providerModelId: target.providerModelId, results: Object.fromEntries(pairs) };
  });
}

/** 将探针结论转为落库证据（仅含非 error 项以外也记录 error 原因，便于重试提示） */
export function toProbeEvidence(result: ProbeModelResult, at: Date): ModelProbeEvidenceJson {
  const evidence: ModelProbeEvidenceJson = {};
  for (const [item, r] of Object.entries(result.results)) {
    if (!r) continue;
    evidence[item] = {
      status: r.status,
      probedAt: at.toISOString(),
      ...(r.errorReason ? { errorReason: r.errorReason } : {}),
      ...(r.thinkingModeDetected ? { thinkingModeDetected: r.thinkingModeDetected } : {}),
    };
  }
  return evidence;
}
