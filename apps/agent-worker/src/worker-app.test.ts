import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '@lingshu/shared';
import { createInFlightRegistry } from './in-flight-registry.js';
import {
  startAgentWorkerInternalServer,
  type AgentWorkerInternalServer,
} from './internal-server.js';

describe('apps/agent-worker internal server (CHG-02: no /internal/runs/dispatch)', () => {
  const token = 'test-internal-token-with-sufficient-length-32';
  const inFlight = createInFlightRegistry(1);
  let server: AgentWorkerInternalServer;

  beforeAll(async () => {
    server = await startAgentWorkerInternalServer({
      host: '127.0.0.1',
      port: 0,
      internalToken: token,
      isReady: async () => inFlight.canAccept(),
      inFlightCount: () => inFlight.count(),
      logger: createLogger('test-agent-worker'),
    });
  });

  afterAll(async () => {
    await server.close();
  });

  it('serves /healthz & /readyz, returns 404 on deleted /internal/runs/dispatch, checks auth on /fork, and drains cleanly', async () => {
    const base = `http://127.0.0.1:${server.port}`;

    const hRes = await fetch(`${base}/healthz`);
    expect(hRes.status).toBe(200);

    const rRes = await fetch(`${base}/readyz`);
    expect(rRes.status).toBe(200);

    // CHG-02: /internal/runs/dispatch must be permanently removed (404)
    const dispatchRes = await fetch(`${base}/internal/runs/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': token },
      body: '{}',
    });
    expect(dispatchRes.status).toBe(404);

    const unauthFork = await fetch(`${base}/internal/runs/fork`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': 'wrong' },
      body: '{}',
    });
    expect(unauthFork.status).toBe(401);

    await inFlight.beginGracefulDrain(100);
    const drainingReady = await fetch(`${base}/readyz`);
    expect(drainingReady.status).toBe(503);
  });
});
