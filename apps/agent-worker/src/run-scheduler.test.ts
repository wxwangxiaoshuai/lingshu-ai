import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { AgentRunExecutor, RedisAgentCoordinator } from '@lingshu/agent-runtime';
import { AppError, createLogger, IdFactory, type SseEvent } from '@lingshu/shared';
import { loadAgentWorkerEnv } from './config/env.js';
import { createInFlightRegistry } from './in-flight-registry.js';
import type { RunDispatchPayload } from './internal-server.js';
import { createAgentRunScheduler } from './run-scheduler.js';

const silentLogger = createLogger('test-run-scheduler');

function makeEnv() {
  return loadAgentWorkerEnv({
    DATABASE_URL: 'postgres://test:test@localhost:5432/test',
    REDIS_URL: 'redis://localhost:6379/0',
  });
}

function makePayload(): RunDispatchPayload {
  return {
    runId: IdFactory.agentRun(),
    sessionId: IdFactory.session(),
    tenantId: IdFactory.tenant(),
    userId: IdFactory.user(),
    role: 'tenant_owner',
    traceId: IdFactory.trace(),
    agentCode: 'orchestrator',
    userText: '测试消息',
    fileIds: [],
  };
}

function createMockPubSub() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    subscribe: vi.fn(async () => 1),
    unsubscribe: vi.fn(async () => 0),
  });
}

describe('agent-worker RunScheduler Hardening Tests (H-04 / H-07 / H-12)', () => {
  it('H-07: emits SseEvent.error with TOPUP_CREDITS when executor returns BILLING_INSUFFICIENT_CREDITS', async () => {
    const emitted: Array<Omit<SseEvent, 'id'>> = [];
    const coordinator = {
      finishOrDequeue: vi.fn(async () => ({ outcome: 'RELEASED' as const })),
      releaseConcurrencySlot: vi.fn(async () => {}),
      releaseLockIfOwner: vi.fn(async () => true),
      appendStreamEvent: vi.fn(async (input: { event: Omit<SseEvent, 'id'> }) => {
        emitted.push(input.event);
        return '1-0';
      }),
    } as unknown as RedisAgentCoordinator;

    const payload = makePayload();
    const executor = {
      executeRun: vi.fn(async () => ({
        runId: payload.runId,
        sessionId: payload.sessionId,
        status: 'FAILED' as const,
        turnEndReason: 'MODEL_ERROR' as const,
        abortTiming: null,
        finalText: '',
        consumedCredits: 0,
        stepCount: 1,
        stablePrefixHash: 'abc',
        errorCode: 'BILLING_INSUFFICIENT_CREDITS',
        appError: AppError.insufficientCredits('算力积分不足'),
      })),
      launcher: {} as never,
    } as AgentRunExecutor;

    const inFlight = createInFlightRegistry(10);
    const scheduler = createAgentRunScheduler({
      env: makeEnv(),
      db: {} as never,
      pubsub: createMockPubSub() as never,
      coordinator,
      executor,
      inFlight,
      logger: silentLogger,
    });

    scheduler.scheduleRun(payload);
    await inFlight.beginGracefulDrain(2000);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.event).toBe('error');
    expect(emitted[0]?.data).toMatchObject({
      code: 'BILLING_INSUFFICIENT_CREDITS',
      action: 'TOPUP_CREDITS',
    });
  });

  it('H-04: releases lock/slot and writes fallback SYS_INTERNAL_ERROR frame when unexpected error throws', async () => {
    const emitted: Array<Omit<SseEvent, 'id'>> = [];
    const releaseLockIfOwner = vi.fn(async () => true);
    const releaseConcurrencySlot = vi.fn(async () => {});
    const coordinator = {
      finishOrDequeue: vi.fn(async () => {
        throw new Error('redis boom');
      }),
      releaseConcurrencySlot,
      releaseLockIfOwner,
      appendStreamEvent: vi.fn(async (input: { event: Omit<SseEvent, 'id'> }) => {
        emitted.push(input.event);
        return '1-0';
      }),
    } as unknown as RedisAgentCoordinator;

    const payload = makePayload();
    const executor = {
      executeRun: vi.fn(async () => ({
        runId: payload.runId,
        sessionId: payload.sessionId,
        status: 'COMPLETED' as const,
        turnEndReason: 'COMPLETED' as const,
        abortTiming: null,
        finalText: 'ok',
        consumedCredits: 1,
        stepCount: 1,
        stablePrefixHash: 'abc',
      })),
      launcher: {} as never,
    } as AgentRunExecutor;

    const inFlight = createInFlightRegistry(10);
    const scheduler = createAgentRunScheduler({
      env: makeEnv(),
      db: {} as never,
      pubsub: createMockPubSub() as never,
      coordinator,
      executor,
      inFlight,
      logger: silentLogger,
    });

    scheduler.scheduleRun(payload);
    await inFlight.beginGracefulDrain(2000);

    expect(releaseLockIfOwner).toHaveBeenCalledWith(payload.tenantId, payload.sessionId, payload.runId);
    expect(releaseConcurrencySlot).toHaveBeenCalledWith(payload.tenantId, payload.runId);
    expect(emitted[0]?.event).toBe('error');
    expect(emitted[0]?.data).toMatchObject({ code: 'SYS_INTERNAL_ERROR' });
  });

  it('H-12: COALESCE_NEXT blocks nextRunId when credit balance <= 0 and emits SseEvent.error(TOPUP_CREDITS)', async () => {
    const emitted: Array<Omit<SseEvent, 'id'>> = [];
    const nextRunId = IdFactory.agentRun();
    const releaseLockIfOwner = vi.fn(async () => true);
    const releaseConcurrencySlot = vi.fn(async () => {});
    const coordinator = {
      finishOrDequeue: vi.fn(async () => ({
        outcome: 'COALESCE_NEXT' as const,
        nextRunId,
        items: [
          {
            idempotencyKey: 'k1',
            triggeredBy: IdFactory.user(),
            traceId: IdFactory.trace(),
            content: '追问消息',
            fileIds: [],
            thinkingMode: 'AUTO' as const,
            enqueuedAtIso: new Date().toISOString(),
          },
        ],
      })),
      releaseConcurrencySlot,
      releaseLockIfOwner,
      appendStreamEvent: vi.fn(async (input: { event: Omit<SseEvent, 'id'> }) => {
        emitted.push(input.event);
        return '1-0';
      }),
    } as unknown as RedisAgentCoordinator;

    const payload = makePayload();
    const executor = {
      executeRun: vi.fn(async () => ({
        runId: payload.runId,
        sessionId: payload.sessionId,
        status: 'COMPLETED' as const,
        turnEndReason: 'COMPLETED' as const,
        abortTiming: null,
        finalText: '首轮完成',
        consumedCredits: 5,
        stepCount: 1,
        stablePrefixHash: 'abc',
      })),
      launcher: {} as never,
    } as AgentRunExecutor;

    const creditQueryPort: CreditQueryPort = {
      getAccountSummary: vi.fn(async () => ({
        tenantId: payload.tenantId,
        status: 'ACTIVE' as const,
        availablePoints: 0,
        heldPoints: 0,
        signedNetAvailablePoints: 0,
        overdraftPoints: 0,
        updatedAt: new Date().toISOString(),
      })),
    } as unknown as CreditQueryPort;

    const inFlight = createInFlightRegistry(10);
    const scheduler = createAgentRunScheduler({
      env: makeEnv(),
      db: {} as never,
      pubsub: createMockPubSub() as never,
      coordinator,
      executor,
      inFlight,
      creditQueryPort,
      logger: silentLogger,
    });

    scheduler.scheduleRun(payload);
    await inFlight.beginGracefulDrain(2000);

    expect(releaseLockIfOwner).toHaveBeenCalledWith(payload.tenantId, payload.sessionId, nextRunId);
    expect(releaseConcurrencySlot).toHaveBeenCalledWith(payload.tenantId, payload.runId);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.event).toBe('error');
    expect(emitted[0]?.data).toMatchObject({
      code: 'BILLING_INSUFFICIENT_CREDITS',
      action: 'TOPUP_CREDITS',
    });
  });
});
