import { describe, expect, it, vi } from 'vitest';
import { IdFactory, type TenantContext } from '@lingshu/shared';
import { detectSalesRoleplayState, evaluateTempHireEntryGate } from './engine-prepare.js';
import type { DurableStepContext } from './step-loop-tools.js';
import type { ExecuteAgentRunInput, LingshuSessionEvent, StreamSinkPort } from './types.js';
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

describe('detectSalesRoleplayState - AI 销冠教练多轮实战对练续态防漂移', () => {
  const userEvt = (
    seq: number,
    text: string,
    selectedSkillCodes?: string[],
    turnId?: string,
  ): LingshuSessionEvent => ({
    type: 'user/message',
    seq,
    time: Date.now() + seq,
    data: {
      text,
      ...(selectedSkillCodes ? { selectedSkillCodes } : {}),
      ...(turnId ? { turnId } : {}),
    },
  });

  it('首轮通过 selectedSkillCodes 启动后，第 2~8 轮（跨越压缩窗口）保持 CONTINUE，说结束对练转 WRAP_UP', () => {
    const events: LingshuSessionEvent[] = [
      userEvt(1, '开始新人实战对练', ['sales_newbie_roleplay']),
      userEvt(2, '您好，我们套餐包含全套护理'),
      userEvt(3, '咱们用的是进口仪器，质保一年'),
      userEvt(4, '老客复购率很高，您今天预约可以送体验券'),
      userEvt(5, '价格透明没有隐形消费'),
      userEvt(6, '我可以帮您锁定周五下午的档期'),
      userEvt(7, '对比别家我们多了三次免费复查'),
    ];
    expect(detectSalesRoleplayState(events, '您看周六上午方便到店体验吗？', [])).toBe('CONTINUE');
    expect(detectSalesRoleplayState(events, '好的，结束对练吧，帮我总评一下', [])).toBe('WRAP_UP');

    // 已经出现过结束对练记录后，下一轮恢复 NONE
    const afterWrap = [...events, userEvt(8, '结束对练')];
    expect(detectSalesRoleplayState(afterWrap, '帮我看看今天线索', [])).toBe('NONE');
  });

  it('Durable 重试（loadedEvents 已包含本轮 turnId 的 user/message）时正确忽略本轮事件，不丢失 WRAP_UP 且不多计轮次', () => {
    const events: LingshuSessionEvent[] = [
      userEvt(1, '开始新人实战对练', ['sales_newbie_roleplay'], 'turn_1'),
      userEvt(2, '您好，我们采用进口设备', undefined, 'turn_2'),
      userEvt(3, '结束对练，请给我总评', undefined, 'turn_3_retry'),
    ];
    // 不排除本轮 turnId 时会被误判为历史已退出；传入 excludeTurnId='turn_3_retry' 后准确返回 WRAP_UP
    expect(detectSalesRoleplayState(events, '结束对练，请给我总评', [], 'turn_3_retry')).toBe('WRAP_UP');

    // 常规第 12 轮边界重试：历史 12 轮 + 本轮重入，排除本轮后仍保持 CONTINUE
    const twelveTurns: LingshuSessionEvent[] = [
      userEvt(1, '开始新人实战对练', ['sales_newbie_roleplay'], 'turn_0'),
      ...Array.from({ length: 12 }, (_, idx) => userEvt(idx + 2, `第 ${idx + 1} 轮回复`, undefined, `turn_${idx + 1}`)),
      userEvt(14, '最后一轮回复', undefined, 'turn_13_retry'),
    ];
    expect(detectSalesRoleplayState(twelveTurns, '最后一轮回复', [], 'turn_13_retry')).toBe('CONTINUE');
  });

  it('通过 tool/result(skill_load) 激活同样续态；显式切入其他技能立即退出对练', () => {
    const events: LingshuSessionEvent[] = [
      userEvt(1, '陪我练一下报价异议'),
      {
        type: 'tool/result',
        seq: 2,
        time: Date.now(),
        data: { toolName: 'skill_load', output: JSON.stringify({ ok: true, skillCode: 'sales_newbie_roleplay' }) },
      },
      userEvt(3, '亲，我们这个方案性价比很高'),
    ];
    expect(detectSalesRoleplayState(events, '给您申请一个新客体验价', [])).toBe('CONTINUE');
    expect(detectSalesRoleplayState(events, '帮我做一次门店体检', ['bi_business_health_check'])).toBe('NONE');
    // 本轮已显式预载对练技能本身时返回 NONE（避免重复注入）
    expect(detectSalesRoleplayState(events, '继续对练', ['sales_newbie_roleplay'])).toBe('NONE');
  });
});
