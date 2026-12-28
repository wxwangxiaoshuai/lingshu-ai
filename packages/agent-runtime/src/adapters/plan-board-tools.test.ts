import { describe, expect, it } from 'vitest';
import {
  IdFactory,
  validateA2UIMessage,
  type PlanBoardState,
  type TenantContext,
} from '@lingshu/shared';
import {
  buildPlanBoardSurfaceMessages,
  createPlanBoardTools,
  formatActivePlanBoardTailHint,
  isToolA2uiResultMarker,
  type PlanBoardStorePort,
} from '../index.js';

const ctx: TenantContext = {
  tenantId: 'ten_plan' as TenantContext['tenantId'],
  userId: 'usr_owner' as TenantContext['userId'],
  role: 'tenant_owner',
  traceId: 'trc_plan' as TenantContext['traceId'],
};

describe('plan_write / plan_step_update 与 A2UI v1.0 固定 surfaceId 更新', () => {
  it('plan_write 产出 [createSurface, updateComponents]，plan_step_update 同 surfaceId 原地更新且全完成自动折叠', async () => {
    let stored: PlanBoardState | null = null;
    const store: PlanBoardStorePort = {
      async getPlanBoard() {
        return stored;
      },
      async upsertPlanBoard(_ctx, _threadId, mutate) {
        stored = mutate(stored);
        return stored;
      },
    };

    const threadId = IdFactory.agentThread();
    const [planWrite, planStepUpdate] = createPlanBoardTools({ store, threadId });

    const writeRes = await planWrite!.execute(
      ctx,
      {
        goal: '排查并修正门店退款政策切片',
        steps: [
          { stepId: 's1', title: '检索命中切片', ownerLabel: 'AI 总管家' },
          { stepId: 's2', title: '提交 L2 切片微调', ownerLabel: 'AI 总管家' },
        ],
      },
      new AbortController().signal,
    );

    expect(isToolA2uiResultMarker(writeRes)).toBe(true);
    if (!isToolA2uiResultMarker(writeRes)) throw new Error('expected marker');
    expect(writeRes.__a2uiSurfaces).toHaveLength(2);
    expect('createSurface' in writeRes.__a2uiSurfaces[0]!).toBe(true);
    expect('updateComponents' in writeRes.__a2uiSurfaces[1]!).toBe(true);

    const planId = (writeRes.data as { planId: string }).planId;
    expect(formatActivePlanBoardTailHint(stored!)).toContain(`planId=${planId}`);

    await planStepUpdate!.execute(
      ctx,
      { planId, stepId: 's1', status: 'completed', summary: '命中切片 chk_1' },
      new AbortController().signal,
    );
    const doneRes = await planStepUpdate!.execute(
      ctx,
      { planId, stepId: 's2', status: 'completed', summary: '切片已更新' },
      new AbortController().signal,
    );

    expect(isToolA2uiResultMarker(doneRes)).toBe(true);
    if (!isToolA2uiResultMarker(doneRes)) throw new Error('expected marker');
    expect(doneRes.__a2uiSurfaces).toHaveLength(1);
    const updateMsg = doneRes.__a2uiSurfaces[0]!;
    expect('updateComponents' in updateMsg).toBe(true);
    if ('updateComponents' in updateMsg) {
      expect(updateMsg.updateComponents.surfaceId).toBe(`sfc_plan_${planId}`);
      expect(updateMsg.updateComponents.components[0]?.props.collapsedByDefault).toBe(true);
    }
    expect(validateA2UIMessage(updateMsg, { allowServerBusinessCatalog: true }).ok).toBe(true);
    expect(formatActivePlanBoardTailHint(stored!)).toBeNull();
  });

  it('plan_close 不得把已完成计划覆盖为 CANCELLED', async () => {
    let stored: PlanBoardState | null = {
      planId: 'p_done',
      goal: '已完成计划',
      status: 'COMPLETED',
      steps: [{ stepId: 's1', title: '步骤 1', ownerLabel: 'AI 总管家', status: 'completed' }],
      updatedAtIso: new Date().toISOString(),
      collapsedByDefault: true,
    };
    const store: PlanBoardStorePort = {
      async getPlanBoard() {
        return stored;
      },
      async upsertPlanBoard(_ctx, _threadId, mutate) {
        stored = mutate(stored);
        return stored!;
      },
    };
    const tools = createPlanBoardTools({ store, threadId: IdFactory.agentThread() });
    const planClose = tools.find((tool) => tool.name === 'plan_close');
    expect(planClose).toBeTruthy();
    const closeRes = await planClose!.execute(
      ctx,
      { planId: 'p_done', reason: '误关' },
      new AbortController().signal,
    );
    expect(stored?.status).toBe('COMPLETED');
    expect(stored?.cancelReason).toBeUndefined();
    expect(isToolA2uiResultMarker(closeRes)).toBe(true);
    if (!isToolA2uiResultMarker(closeRes)) throw new Error('expected marker');
    expect(closeRes.data).toMatchObject({ ok: true, planId: 'p_done', status: 'COMPLETED' });
  });

  it('buildPlanBoardSurfaceMessages 严格输出标准 A2UI v1.0 帧且通过共享校验器', () => {
    const msgs = buildPlanBoardSurfaceMessages(
      {
        planId: 'p_abc',
        goal: '测试目标',
        steps: [
          { stepId: 's1', title: '步骤 1', ownerLabel: 'AI 总管家', status: 'completed' },
          { stepId: 's2', title: '步骤 2', ownerLabel: 'AI 总管家', status: 'skipped' },
        ],
        updatedAtIso: new Date().toISOString(),
      },
      true,
    );
    expect(msgs[0]).toMatchObject({
      version: '1.0',
      createSurface: {
        surfaceId: 'sfc_plan_p_abc',
        catalogId: 'lingshu.business',
        catalogVersion: '1.0',
      },
    });
    expect(msgs[1]).toMatchObject({
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_plan_p_abc',
        components: [{ component: 'plan_board', props: { collapsedByDefault: true } }],
      },
    });
    for (const msg of msgs) {
      expect(validateA2UIMessage(msg, { allowServerBusinessCatalog: true }).ok).toBe(true);
    }
  });
});
