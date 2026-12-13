import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createLogger, IdFactory, type TenantContext } from '@lingshu/shared';
import { createAgentSseStreamHub } from './agent-sse-hub.js';
import { createMerchantAgentSessionOperations } from './agent-session.service.js';

const silentLogger = createLogger('test-api-agent-hardening');

function createMockPubSubHandle() {
  const emitter = new EventEmitter();
  const subscribe = vi.fn(async () => 1);
  const unsubscribe = vi.fn(async () => 0);
  return {
    emitter,
    subscribe,
    unsubscribe,
    handle: {
      client: Object.assign(emitter, { subscribe, unsubscribe }) as never,
      ping: vi.fn(async () => true),
      close: vi.fn(async () => {}),
    },
  };
}

describe('API Agent Hardening Tests (H-08 / H-11 / H-12)', () => {
  it('H-11: AgentSseStreamHub shares 1 Pub/Sub connection across concurrent subscribers and enforces maxConnections (503)', async () => {
    const mockPubSub = createMockPubSubHandle();
    const hub = createAgentSseStreamHub({
      redisUrl: 'redis://localhost:6379/0',
      maxConnections: 2,
      pubsubHandleOverride: mockPubSub.handle,
      logger: silentLogger,
    });

    const release1 = hub.acquireConnection();
    const release2 = hub.acquireConnection();
    expect(hub.activeConnectionCount()).toBe(2);

    // 超出单实例最大连接数上限抛 503 AGENT_SSE_CAPACITY_EXCEEDED
    expect(() => hub.acquireConnection()).toThrowError(/连接数已达上限/);

    const channel = 'ls:tn_1:agent:stream_notify:arun_1';
    const sub1 = await hub.subscribeChannel(channel);
    const sub2 = await hub.subscribeChannel(channel);
    // 同一频道多并发订阅只向 Redis 发一次 SUBSCRIBE
    expect(mockPubSub.subscribe).toHaveBeenCalledTimes(1);

    const ac = new AbortController();
    const w1 = sub1.wait(5000, ac.signal);
    const w2 = sub2.wait(5000, ac.signal);
    mockPubSub.emitter.emit('message', channel, '1');
    expect(await Promise.all([w1, w2])).toEqual(['notified', 'notified']);

    await sub1.unsubscribe();
    expect(mockPubSub.unsubscribe).not.toHaveBeenCalled();
    await sub2.unsubscribe();
    expect(mockPubSub.unsubscribe).toHaveBeenCalledTimes(1);

    release1();
    release2();
    expect(hub.activeConnectionCount()).toBe(0);
    await hub.close();
  });

  it('H-12: rejects invalid agentCode on createSession and forbids store_operator from promoting to TENANT_SHARED', async () => {
    const tenantId = IdFactory.tenant();
    const operatorCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      userId: IdFactory.user(),
      role: 'store_operator',
    };

    const ops = createMerchantAgentSessionOperations({
      db: {} as never,
      redis: { get: vi.fn(async () => null) } as never,
      fileQueryPort: {} as never,
    });

    await expect(
      ops.createSession(operatorCtx, { agentCode: 'unknown_bot' }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_INVALID', httpStatus: 422 });

    await expect(
      ops.createSession(operatorCtx, { agentCode: 'orchestrator', visibilityScope: 'TENANT_SHARED' }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN', httpStatus: 403 });
  });

  it('HR-04: rolls back channelListeners when initial Redis SUBSCRIBE fails so subsequent subscribers retry SUBSCRIBE', async () => {
    const mockPubSub = createMockPubSubHandle();
    mockPubSub.subscribe
      .mockRejectedValueOnce(new Error('transient redis subscribe failure'))
      .mockResolvedValueOnce(1);

    const hub = createAgentSseStreamHub({
      redisUrl: 'redis://localhost:6379/0',
      maxConnections: 10,
      pubsubHandleOverride: mockPubSub.handle,
      logger: silentLogger,
    });

    const channel = 'ls:tn_1:agent:stream_notify:arun_retry';
    await expect(hub.subscribeChannel(channel)).rejects.toThrowError(/transient redis subscribe failure/);

    // 首次失败已回滚，第二次订阅同一频道必须重新调用 Redis SUBSCRIBE 并正常接收唤醒信号
    const sub = await hub.subscribeChannel(channel);
    expect(mockPubSub.subscribe).toHaveBeenCalledTimes(2);

    const ac = new AbortController();
    const waitPromise = sub.wait(5000, ac.signal);
    mockPubSub.emitter.emit('message', channel, '1');
    expect(await waitPromise).toBe('notified');

    await sub.unsubscribe();
    expect(mockPubSub.unsubscribe).toHaveBeenCalledTimes(1);
    await hub.close();
  });

  it('961: subscribeChannelPayload shares Pub/Sub connection and delivers live preview payloads', async () => {
    const mockPubSub = createMockPubSubHandle();
    const hub = createAgentSseStreamHub({
      redisUrl: 'redis://localhost:6379/0',
      maxConnections: 10,
      pubsubHandleOverride: mockPubSub.handle,
      logger: silentLogger,
    });
    const received: string[] = [];
    const liveCh = 'ls:tn_1:agent:session:ses_1:live';
    const unsub1 = await hub.subscribeChannelPayload(liveCh, (p) => received.push(`a:${p}`));
    const unsub2 = await hub.subscribeChannelPayload(liveCh, (p) => received.push(`b:${p}`));
    expect(mockPubSub.subscribe).toHaveBeenCalledTimes(1);

    mockPubSub.emitter.emit('message', liveCh, '{"event":"text.delta","delta":"你好"}');
    expect(received).toEqual([
      'a:{"event":"text.delta","delta":"你好"}',
      'b:{"event":"text.delta","delta":"你好"}',
    ]);

    await unsub1();
    expect(mockPubSub.unsubscribe).not.toHaveBeenCalled();
    await unsub2();
    expect(mockPubSub.unsubscribe).toHaveBeenCalledTimes(1);
    await hub.close();
  });
});
