import { describe, expect, it, vi } from 'vitest';
import { IdFactory, type TenantContext } from '@lingshu/shared';
import { evaluateTempHireEntryGate } from './engine-prepare.js';
import type { DurableStepContext } from './step-loop-tools.js';
import type { ExecuteAgentRunInput, StreamSinkPort } from './types.js';
import type { TempHireGatePort } from './hitl-types.js';

function makeInput(): ExecuteAgentRunInput {
  const ctx: TenantContext = {
    tenantId: IdFactory.tenant(),
    userId: IdFactory.user(),
    role: 'tenant_owner',
    traceId: IdFactory.trace(),
  };
  return {
    ctx,
    sessionId: IdFactory.session(),
    runId: IdFactory.agentRun(),
    agentCode: 'copywriter',
    userText: '帮我写一段活动文案',
  };
}

describe('evaluateTempHireEntryGate - BLOCK_CREDIT_INSUFFICIENT 幂等重入', () => {
  it('turn/end 已存在时直接返回，不重复 pushEvent / emit / commitMilestone', async () => {
    const input = makeInput();
    const tempHireGate: TempHireGatePort = {
      evaluateBeforeRun: vi.fn().mockResolvedValue({
        decision: 'BLOCK_CREDIT_INSUFFICIENT',
        requiredPoints: 20,
        availablePoints: 0,
        signedNetAvailablePoints: 0,
        assistantText: '当前可用积分不足，请充值后重试。',
        a2uiSurfaces: [],
      }),
    };
    const pushEvent = vi.fn();
    const sink: StreamSinkPort = {
      emitText: vi.fn(),
      emitA2ui: vi.fn(),
      emitToolEvent: vi.fn(),
      emitThinking: vi.fn(),
      emitStatus: vi.fn(),
      emitError: vi.fn(),
    } as unknown as StreamSinkPort;
    const commitMilestone = vi.fn();
    const durableCtx: DurableStepContext = {
      threadId: IdFactory.agentThread(),
      turnId: IdFactory.agentTurn(),
      fencingToken: 1,
      retryCount: 0,
      durableStore: {
        hasTurnEventType: vi.fn().mockImplementation(async (_tenantId, _turnId, eventType) => eventType === 'turn/end'),
        commitMilestone,
      } as unknown as DurableStepContext['durableStore'],
    };

    const outcome = await evaluateTempHireEntryGate({
      tempHireGate,
      input,
      agentCode: 'copywriter',
      durableCtx,
      sink,
      pushEvent,
    });

    expect(outcome).toEqual({
      kind: 'BLOCK_CREDIT_INSUFFICIENT',
      assistantText: '当前可用积分不足，请充值后重试。',
      a2uiSurfaces: [],
    });
    expect(pushEvent).not.toHaveBeenCalled();
    expect(sink.emitText).not.toHaveBeenCalled();
    expect(sink.emitA2ui).not.toHaveBeenCalled();
    expect(commitMilestone).not.toHaveBeenCalled();
  });

  it('turn/end 不存在且无 user/message 时正常追加并提交里程碑', async () => {
    const input = makeInput();
    const tempHireGate: TempHireGatePort = {
      evaluateBeforeRun: vi.fn().mockResolvedValue({
        decision: 'BLOCK_CREDIT_INSUFFICIENT',
        requiredPoints: 20,
        availablePoints: 5,
        signedNetAvailablePoints: 5,
        assistantText: '积分不足，请充值。',
      }),
    };
    const pushEvent = vi.fn();
    const sink: StreamSinkPort = {
      emitText: vi.fn().mockResolvedValue(undefined),
      emitA2ui: vi.fn().mockResolvedValue(undefined),
    } as unknown as StreamSinkPort;
    const commitMilestone = vi.fn().mockResolvedValue(undefined);
    const durableCtx: DurableStepContext = {
      threadId: IdFactory.agentThread(),
      turnId: IdFactory.agentTurn(),
      fencingToken: 1,
      retryCount: 0,
      durableStore: {
        hasTurnEventType: vi.fn().mockResolvedValue(false),
        commitMilestone,
      } as unknown as DurableStepContext['durableStore'],
    };

    const outcome = await evaluateTempHireEntryGate({
      tempHireGate,
      input,
      agentCode: 'copywriter',
      durableCtx,
      sink,
      pushEvent,
    });

    expect(outcome?.kind).toBe('BLOCK_CREDIT_INSUFFICIENT');
    expect(pushEvent).toHaveBeenCalledTimes(4);
    expect(sink.emitText).toHaveBeenCalledWith('积分不足，请充值。');
    expect(commitMilestone).toHaveBeenCalledTimes(1);
  });
});
