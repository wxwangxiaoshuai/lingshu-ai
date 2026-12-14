import { z } from 'zod';
import {
  AgentRunIdSchema,
  AgentThreadIdSchema,
  AgentTurnIdSchema,
  SessionIdSchema,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantId,
} from './ids.js';

/**
 * W3C Trace Context Level 1 编解码与轻量 OTel GenAI Semantic Conventions 桥接（零重依赖）
 * - 同时兼容 Node 24 与浏览器 Web Crypto（不引入 node:crypto）
 * - 未配置 OTEL_EXPORTER_OTLP_ENDPOINT 时静默降级为调试日志回调，零报错、零阻塞
 */

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ALL_ZERO_RE = /^0+$/;

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export interface W3CTraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceFlags: string;
  readonly traceparent: string;
}

/** 解析 W3C traceparent，格式非法或全零返回 null */
export function parseTraceparent(header?: string | null): W3CTraceContext | null {
  if (!header) return null;
  const normalized = header.trim().toLowerCase();
  const match = TRACEPARENT_RE.exec(normalized);
  if (!match) return null;
  const traceId = match[1]!;
  const spanId = match[2]!;
  const traceFlags = match[3]!;
  if (ALL_ZERO_RE.test(traceId) || ALL_ZERO_RE.test(spanId)) return null;
  return {
    traceId,
    spanId,
    traceFlags,
    traceparent: `00-${traceId}-${spanId}-${traceFlags}`,
  };
}

/** 按 W3C Trace Context Level 1 格式化 traceparent */
export function formatTraceparent(
  traceId: string,
  spanId: string,
  traceFlags = '01',
): string {
  return `00-${traceId.toLowerCase()}-${spanId.toLowerCase()}-${traceFlags.toLowerCase()}`;
}

/** 解析入站 traceparent；无效或缺失时生成全新 W3C 上下文 */
export function parseOrCreateTraceparent(header?: string | null): W3CTraceContext {
  const parsed = parseTraceparent(header);
  if (parsed) return parsed;
  const traceId = randomHex(16);
  const spanId = randomHex(8);
  return {
    traceId,
    spanId,
    traceFlags: '01',
    traceparent: formatTraceparent(traceId, spanId, '01'),
  };
}

/** 沿父上下文派生子 Span（保留 traceId 与 traceFlags，生成新 spanId） */
export function createChildSpanContext(parent: W3CTraceContext): W3CTraceContext {
  const spanId = randomHex(8);
  return {
    traceId: parent.traceId,
    spanId,
    traceFlags: parent.traceFlags,
    traceparent: formatTraceparent(parent.traceId, spanId, parent.traceFlags),
  };
}

/** Agent 链路与模型调用日志精确对账标识（写入 model_invocation_logs.agent_trace_json） */
export const AgentTraceLinkSchema = z.object({
  sessionId: SessionIdSchema,
  threadId: AgentThreadIdSchema,
  turnId: AgentTurnIdSchema,
  runId: AgentRunIdSchema,
  stepSeq: z.number().int().nonnegative(),
  agentCode: z.string().trim().min(1).max(64),
});

export interface AgentTraceLink {
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly runId: AgentRunId;
  readonly stepSeq: number;
  readonly agentCode: string;
}

export interface OtelGenAiSpanInput {
  readonly name: string;
  readonly traceContext: W3CTraceContext;
  readonly parentSpanId?: string;
  readonly startTimeMs: number;
  readonly endTimeMs: number;
  readonly status?: 'OK' | 'ERROR';
  readonly errorMessage?: string;
  readonly operationName: string;
  readonly system?: string;
  readonly tenantId?: TenantId | string;
  readonly sessionId?: string;
  readonly threadId?: string;
  readonly turnId?: string;
  readonly runId?: string;
  readonly stepSeq?: number;
  readonly entryKind?: string;
  readonly agentCode?: string;
  readonly consumedCredits?: number;
  readonly extraAttributes?: Readonly<Record<string, string | number | boolean>>;
}

export interface OtelGenAiTracer {
  readonly enabled: boolean;
  readonly serviceName: string;
  emitSpan(input: OtelGenAiSpanInput): void;
  flush(): Promise<void>;
}

export interface CreateOtelGenAiTracerOptions {
  readonly serviceName?: string;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
  readonly maxBatchSize?: number;
  readonly onFallbackLog?: (span: Record<string, unknown>) => void;
  readonly fetchImpl?: typeof fetch;
}

interface OtlpAttribute {
  readonly key: string;
  readonly value: { stringValue?: string; intValue?: string; boolValue?: boolean };
}

function toOtlpAttributes(input: OtelGenAiSpanInput): OtlpAttribute[] {
  const raw: Record<string, string | number | boolean | undefined> = {
    'gen_ai.system': input.system ?? 'lingshu',
    'gen_ai.operation.name': input.operationName,
    'lingshu.tenant_id': input.tenantId,
    'lingshu.session_id': input.sessionId,
    'lingshu.thread_id': input.threadId,
    'lingshu.turn_id': input.turnId,
    'lingshu.run_id': input.runId,
    'lingshu.step_seq': input.stepSeq,
    'lingshu.entry_kind': input.entryKind,
    'lingshu.agent_code': input.agentCode,
    'lingshu.consumed_credits': input.consumedCredits,
    ...input.extraAttributes,
  };
  const attrs: OtlpAttribute[] = [];
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    if (typeof val === 'boolean') attrs.push({ key, value: { boolValue: val } });
    else if (typeof val === 'number') attrs.push({ key, value: { intValue: String(Math.trunc(val)) } });
    else attrs.push({ key, value: { stringValue: val } });
  }
  return attrs;
}

function toOtlpSpan(input: OtelGenAiSpanInput): Record<string, unknown> {
  return {
    traceId: input.traceContext.traceId,
    spanId: input.traceContext.spanId,
    parentSpanId: input.parentSpanId ?? '',
    name: input.name,
    kind: 1,
    startTimeUnixNano: String(BigInt(Math.trunc(input.startTimeMs)) * 1_000_000n),
    endTimeUnixNano: String(BigInt(Math.trunc(input.endTimeMs)) * 1_000_000n),
    attributes: toOtlpAttributes(input),
    status: {
      code: input.status === 'ERROR' ? 2 : 1,
      message: input.errorMessage ?? '',
    },
  };
}

/**
 * 创建轻量 OTel GenAI Tracer：
 * - 未配置 OTLP 端点时静默走 onFallbackLog（不抛出、不发网络请求）
 * - 配置端点后异步批量 POST OTLP/HTTP JSON，超时 2s 自动放弃，永不阻塞业务主链路
 */
export function createOtelGenAiTracer(opts: CreateOtelGenAiTracerOptions = {}): OtelGenAiTracer {
  const endpoint = opts.endpoint?.trim() || '';
  const serviceName = opts.serviceName?.trim() || 'lingshu-service';
  const timeoutMs = opts.timeoutMs ?? 2_000;
  const maxBatchSize = opts.maxBatchSize ?? 32;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const enabled = endpoint.length > 0;
  const buffer: Record<string, unknown>[] = [];
  let flushing: Promise<void> | null = null;

  async function sendBatch(spans: Record<string, unknown>[]): Promise<void> {
    if (!enabled || spans.length === 0) return;
    const url = endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/+$/, '')}/v1/traces`;
    const body = JSON.stringify({
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: serviceName } }],
          },
          scopeSpans: [
            {
              scope: { name: 'lingshu.genai', version: '1.0.0' },
              spans,
            },
          ],
        },
      ],
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: controller.signal,
      });
    } catch {
      // 观测上报失败严禁反向影响业务主链路
    } finally {
      clearTimeout(timer);
    }
  }

  async function flush(): Promise<void> {
    if (!enabled || buffer.length === 0) return;
    if (flushing) return flushing;
    const batch = buffer.splice(0, buffer.length);
    flushing = sendBatch(batch).finally(() => {
      flushing = null;
    });
    return flushing;
  }

  function emitSpan(input: OtelGenAiSpanInput): void {
    const otlpSpan = toOtlpSpan(input);
    if (!enabled) {
      opts.onFallbackLog?.({
        serviceName,
        traceId: input.traceContext.traceId,
        spanId: input.traceContext.spanId,
        name: input.name,
        operationName: input.operationName,
        durationMs: Math.max(0, input.endTimeMs - input.startTimeMs),
        status: input.status ?? 'OK',
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        turnId: input.turnId,
        agentCode: input.agentCode,
      });
      return;
    }
    buffer.push(otlpSpan);
    if (buffer.length >= maxBatchSize) {
      void flush();
    }
  }

  return { enabled, serviceName, emitSpan, flush };
}
