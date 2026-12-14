import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  IdFactory,
  createChildSpanContext,
  createOtelGenAiTracer,
  parseOrCreateTraceparent,
  parseTraceparent,
} from '@lingshu/shared';
import { registerErrorAndTraceHooks } from '../src/plugins/error-handler.js';

interface CapturedOtlpSpan {
  readonly serviceName: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string;
  readonly name: string;
  readonly attributes: ReadonlyArray<{ readonly key: string; readonly value: Record<string, unknown> }>;
}

describe('Local OTLP/HTTP Collector cross-service traceparent integration (AC-07)', () => {
  let collectorServer: Server;
  let collectorEndpoint: string;
  let app: FastifyInstance;
  const capturedSpans: CapturedOtlpSpan[] = [];

  beforeAll(async () => {
    collectorServer = createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/traces') {
        res.statusCode = 404;
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          resourceSpans?: Array<{
            resource?: { attributes?: Array<{ key: string; value?: { stringValue?: string } }> };
            scopeSpans?: Array<{ spans?: Array<Omit<CapturedOtlpSpan, 'serviceName'>> }>;
          }>;
        };
        for (const rs of parsed.resourceSpans ?? []) {
          const svcAttr = rs.resource?.attributes?.find((a) => a.key === 'service.name');
          const serviceName = svcAttr?.value?.stringValue ?? 'unknown';
          for (const ss of rs.scopeSpans ?? []) {
            for (const sp of ss.spans ?? []) {
              capturedSpans.push({ ...sp, serviceName });
            }
          }
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ partialSuccess: {} }));
      });
    });

    await new Promise<void>((resolve) => {
      collectorServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = collectorServer.address() as AddressInfo;
    collectorEndpoint = `http://127.0.0.1:${addr.port}`;

    app = Fastify({ logger: false });
    const apiTracer = createOtelGenAiTracer({
      serviceName: 'lingshu-api',
      endpoint: collectorEndpoint,
    });
    registerErrorAndTraceHooks(app, { otelTracer: apiTracer });

    const workerTracer = createOtelGenAiTracer({
      serviceName: 'lingshu-agent-worker',
      endpoint: collectorEndpoint,
    });

    app.post('/api/v1/merchant/agent/sessions/:sessionId/messages', async (req) => {
      const tenantId = IdFactory.tenant();
      const sessionId = (req.params as { sessionId: string }).sessionId;
      const parentTurnId = IdFactory.agentTurn();
      const childTurnId = IdFactory.agentTurn();

      // 模拟 api -> agent-worker 父 Turn -> 子委派 Turn 的跨进程 traceparent 链路传递
      const apiTrace = parseOrCreateTraceparent(req.traceContext.traceparent);
      const parentTurnCtx = createChildSpanContext(apiTrace);
      const childTurnCtx = createChildSpanContext(parentTurnCtx);
      const now = Date.now();

      workerTracer.emitSpan({
        name: 'agent.turn.orchestrator',
        traceContext: parentTurnCtx,
        parentSpanId: apiTrace.spanId,
        startTimeMs: now,
        endTimeMs: now + 45,
        operationName: 'invoke_agent',
        tenantId,
        sessionId,
        turnId: parentTurnId,
        agentCode: 'orchestrator',
        consumedCredits: 12,
      });
      workerTracer.emitSpan({
        name: 'agent.turn.ops_analyst',
        traceContext: childTurnCtx,
        parentSpanId: parentTurnCtx.spanId,
        startTimeMs: now + 10,
        endTimeMs: now + 35,
        operationName: 'invoke_agent',
        tenantId,
        sessionId,
        turnId: childTurnId,
        agentCode: 'ops_analyst',
        consumedCredits: 8,
      });
      await workerTracer.flush();

      return { ok: true, traceparent: req.traceContext.traceparent };
    });

    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve, reject) => {
      collectorServer.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('propagates W3C traceparent from api HTTP request to parent and child worker spans over OTLP/HTTP', async () => {
    const incomingTraceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const incomingSpanId = '00f067aa0ba902b7';
    const incomingHeader = `00-${incomingTraceId}-${incomingSpanId}-01`;

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/agent/sessions/${IdFactory.session()}/messages`,
      headers: { traceparent: incomingHeader },
    });

    expect(res.statusCode).toBe(200);
    const replyTraceparent = String(res.headers['traceparent'] ?? '');
    const parsedReply = parseTraceparent(replyTraceparent);
    expect(parsedReply?.traceId).toBe(incomingTraceId);
    expect(parsedReply?.spanId).not.toBe(incomingSpanId);

    // 等待 onResponse 异步 flush 送达本地 OTLP Collector
    await new Promise((resolve) => setTimeout(resolve, 50));

    const apiSpan = capturedSpans.find((s) => s.serviceName === 'lingshu-api');
    const parentSpan = capturedSpans.find(
      (s) => s.serviceName === 'lingshu-agent-worker' && s.name === 'agent.turn.orchestrator',
    );
    const childSpan = capturedSpans.find(
      (s) => s.serviceName === 'lingshu-agent-worker' && s.name === 'agent.turn.ops_analyst',
    );

    expect(apiSpan).toBeDefined();
    expect(parentSpan).toBeDefined();
    expect(childSpan).toBeDefined();

    // 1. 全链路共享同一个 W3C traceId
    expect(apiSpan?.traceId).toBe(incomingTraceId);
    expect(parentSpan?.traceId).toBe(incomingTraceId);
    expect(childSpan?.traceId).toBe(incomingTraceId);

    // 2. 父子 Span 层级严格串联：incoming -> api -> parentTurn -> childTurn
    expect(apiSpan?.parentSpanId).toBe(incomingSpanId);
    expect(parentSpan?.parentSpanId).toBe(apiSpan?.spanId);
    expect(childSpan?.parentSpanId).toBe(parentSpan?.spanId);

    // 3. 标准 OTel GenAI 与灵枢业务属性完整
    expect(parentSpan?.attributes.find((a) => a.key === 'gen_ai.operation.name')?.value).toEqual({
      stringValue: 'invoke_agent',
    });
    expect(childSpan?.attributes.find((a) => a.key === 'lingshu.agent_code')?.value).toEqual({
      stringValue: 'ops_analyst',
    });
  });
});
