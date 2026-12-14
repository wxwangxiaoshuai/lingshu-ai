import { describe, expect, it, vi } from 'vitest';
import {
  createChildSpanContext,
  createOtelGenAiTracer,
  formatTraceparent,
  parseOrCreateTraceparent,
  parseTraceparent,
} from './trace-context.js';

describe('W3C traceparent & OTel GenAI tracer', () => {
  it('parses valid W3C traceparent and rejects invalid or all-zero values', () => {
    const valid = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const parsed = parseTraceparent(valid);
    expect(parsed).toEqual({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      traceFlags: '01',
      traceparent: valid,
    });
    expect(parseTraceparent('00-00000000000000000000000000000000-00f067aa0ba902b7-01')).toBeNull();
    expect(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01')).toBeNull();
    expect(parseTraceparent('invalid-header')).toBeNull();
  });

  it('creates valid child span preserving traceId and flags', () => {
    const root = parseOrCreateTraceparent(undefined);
    expect(root.traceparent).toBe(formatTraceparent(root.traceId, root.spanId, root.traceFlags));
    const child = createChildSpanContext(root);
    expect(child.traceId).toBe(root.traceId);
    expect(child.traceFlags).toBe(root.traceFlags);
    expect(child.spanId).not.toBe(root.spanId);
  });

  it('silently falls back to log callback when OTEL endpoint is unset', async () => {
    const logs: Record<string, unknown>[] = [];
    const tracer = createOtelGenAiTracer({
      serviceName: 'lingshu-api',
      endpoint: '',
      onFallbackLog: (span) => logs.push(span),
    });
    expect(tracer.enabled).toBe(false);
    const ctx = parseOrCreateTraceparent(undefined);
    tracer.emitSpan({
      name: 'agent.turn',
      operationName: 'invoke_agent',
      traceContext: ctx,
      startTimeMs: 1000,
      endTimeMs: 1250,
      tenantId: 'tn_demo',
      agentCode: 'orchestrator',
    });
    await tracer.flush();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.durationMs).toBe(250);
  });

  it('exports OTLP/HTTP JSON and swallows network errors without throwing', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('network down'));
    const tracer = createOtelGenAiTracer({
      serviceName: 'lingshu-agent-worker',
      endpoint: 'http://localhost:4318',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(tracer.enabled).toBe(true);
    const ctx = parseOrCreateTraceparent(undefined);
    tracer.emitSpan({
      name: 'llm.stream',
      operationName: 'chat',
      traceContext: ctx,
      startTimeMs: 2000,
      endTimeMs: 2500,
      consumedCredits: 12,
    });
    await expect(tracer.flush()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:4318/v1/traces');
  });
});
