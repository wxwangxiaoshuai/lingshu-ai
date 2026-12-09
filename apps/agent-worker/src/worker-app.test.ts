import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger, IdFactory } from '@lingshu/shared';
import { createInFlightRegistry } from './in-flight-registry.js';
import {
  startAgentWorkerInternalServer,
  type AgentWorkerInternalServer,
  type RunDispatchPayload,
} from './internal-server.js';

describe('T6 apps/agent-worker internal server & graceful drain (AC-01)', () => {
  const token = 'test-internal-token-with-sufficient-length-32';
  const dispatched: RunDispatchPayload[] = [];
  const inFlight = createInFlightRegistry(1);
  let server: AgentWorkerInternalServer;

  beforeAll(async () => {
    server = await startAgentWorkerInternalServer({
      host: '127.0.0.1',
      port: 0,
      internalToken: token,
      isReady: async () => inFlight.canAccept(),
      canAccept: () => inFlight.canAccept(),
      inFlightCount: () => inFlight.count(),
      onDispatch: (p) => dispatched.push(p),
      logger: createLogger('test-agent-worker'),
    });
  });

  afterAll(async () => {
    await server.close();
  });

  it('serves /healthz, /readyz, rejects invalid token, accepts valid dispatch, and drains cleanly', async () => {
    const base = `http://127.0.0.1:${server.port}`;

    const hRes = await fetch(`${base}/healthz`);
    expect(hRes.status).toBe(200);

    const rRes = await fetch(`${base}/readyz`);
    expect(rRes.status).toBe(200);

    const unauth = await fetch(`${base}/internal/runs/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': 'wrong' },
      body: '{}',
    });
    expect(unauth.status).toBe(401);

    const runId = IdFactory.agentRun();
    const okDispatch = await fetch(`${base}/internal/runs/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': token },
      body: JSON.stringify({
        runId,
        sessionId: IdFactory.session(),
        tenantId: IdFactory.tenant(),
        userId: IdFactory.user(),
        role: 'tenant_owner',
        traceId: IdFactory.trace(),
        userText: '帮我分析本周客流',
      }),
    });
    expect(okDispatch.status).toBe(202);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.runId).toBe(runId);

    // Begin graceful drain -> /readyz must immediately return 503
    await inFlight.beginGracefulDrain(100);
    const drainingReady = await fetch(`${base}/readyz`);
    expect(drainingReady.status).toBe(503);
  });
});
