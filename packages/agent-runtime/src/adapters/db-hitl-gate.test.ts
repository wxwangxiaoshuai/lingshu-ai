import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  IdFactory,
  type AgentRunId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import * as dbModule from '@lingshu/db';
import {
  createDbHitlGateAdapter,
  resolveHitlStoreId,
  STORE_TARGETED_HITL_TOOLS,
} from './db-hitl-gate.js';
import { AgentToolGovernanceRegistry } from '../core/tool-governance-registry.js';
import { registerSystemPackGovernanceSpecs } from '../core/system-pack-governance.js';

describe('db-hitl-gate: 16 个门店级工具归属、硬红线禁渐进授权、跨店禁渐进授权与事务外执行 customBuilder（P1-01 / P1-6A）', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('resolveHitlStoreId 精确覆盖全部 16 个门店级工具，优先 checkpointRefExtra.targetStoreId 其次 args.storeId 再次 ctx.storeId', () => {
    expect(STORE_TARGETED_HITL_TOOLS.size).toBe(16);
    const ctxStore = 'st_ctx_01' as StoreId;
    const argStore = 'st_arg_02' as StoreId;
    const extraStore = 'st_extra_03' as StoreId;

    for (const toolName of STORE_TARGETED_HITL_TOOLS) {
      expect(resolveHitlStoreId(toolName, { storeId: argStore }, ctxStore)).toBe(argStore);
      expect(
        resolveHitlStoreId(toolName, { storeId: argStore }, ctxStore, { targetStoreId: extraStore }),
      ).toBe(extraStore);
      expect(resolveHitlStoreId(toolName, {}, ctxStore)).toBe(ctxStore);
    }

    // 非门店级工具忽略 args.storeId，回落 ctx.storeId
    expect(resolveHitlStoreId('sys_store_create', { storeId: argStore }, ctxStore)).toBe(ctxStore);
    expect(resolveHitlStoreId('sys_store_create', {}, undefined)).toBeNull();
  });

  it('跨店点名（含 sys_wecom_prepare_handback 经 checkpointRefExtra）严禁读取渐进授权，且 customBuilder 在外层事务外执行', async () => {
    const events: string[] = [];
    let insideTx = false;

    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tenantId, fn) => {
      events.push('tx:start');
      insideTx = true;
      try {
        return await fn({} as never);
      } finally {
        insideTx = false;
        events.push('tx:end');
      }
    });
    const trustSpy = vi
      .spyOn(dbModule.tenantAgentMemoryRepository, 'findProgressiveTrust')
      .mockResolvedValue({
        id: 'mem_trust_1',
        trustState: { consecutiveApprovedCount: 99, upgradedToAuto: true },
      } as never);
    const createApprovalSpy = vi
      .spyOn(dbModule.hitlApprovalRepository, 'replacePendingAndCreate')
      .mockResolvedValue({
        id: IdFactory.hitlApproval(),
      } as never);

    const registry = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(registry);

    const customBuilder = vi.fn(async (_ctx, input) => {
      events.push(`builder:insideTx=${insideTx}`);
      return {
        title: '交回 AI 自动托管',
        summary: '二店企微会话交回 AI',
        cardKind: 'wecom_ops_confirm' as const,
        checkpointRefExtra: { targetStoreId: 'st_store_2' },
        a2uiCard: {
          version: '1.0' as const,
          updateComponents: {
            surfaceId: IdFactory.surface(),
            components: [
              {
                id: 'wecom_ops_1',
                component: 'wecom_ops_confirm',
                props: {
                  approvalId: input.approvalId,
                  canDecide: true,
                  opKind: 'HANDBACK_SESSION',
                  targetLabel: '交回托管',
                  sessionId: 'wsess_1',
                  reasonSummary: '测试',
                },
              },
            ],
          },
        },
      };
    });

    const gate = createDbHitlGateAdapter({
      db: {} as dbModule.LingShuDb,
      toolGovernanceRegistry: registry,
      customCardBuilders: new Map([['sys_wecom_prepare_handback', customBuilder]]),
    });

    const ctx: TenantContext = {
      tenantId: 'ten_hitl_test' as TenantId,
      userId: 'usr_owner_1' as UserId,
      role: 'tenant_owner',
      storeId: 'st_store_1' as StoreId,
      traceId: 'trc_hitl_1' as TraceId,
    };

    const decision = await gate.evaluateBeforeTool({
      ctx,
      sessionId: 'sess_1' as SessionId,
      runId: 'run_1' as AgentRunId,
      agentCode: 'orchestrator',
      toolCallId: 'call_handback_1',
      toolName: 'sys_wecom_prepare_handback',
      args: { sessionId: 'wsess_1' },
    });

    expect(decision.decision).toBe('SUSPEND_HITL');
    // P1-01：customBuilder 必须在 withTenantTransaction 之外完成
    expect(events[0]).toBe('builder:insideTx=false');
    expect(events[1]).toBe('tx:start');
    // BR-01 / R3-03：跨店目标严禁查渐进授权，审批单 storeId 钉死为 targetStoreId（st_store_2）
    expect(trustSpy).not.toHaveBeenCalled();
    expect(createApprovalSpy).toHaveBeenCalledTimes(1);
    const createdRow = createApprovalSpy.mock.calls[0]![2] as { storeId?: string | null };
    expect(createdRow.storeId).toBe('st_store_2');
  });

  it('P1-6A：isHardRedline 工具（sys_wecom_prepare_wakeup / sys_wecom_prepare_moments）严禁读取渐进授权且永不自动升级放行', async () => {
    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tenantId, fn) => {
      return await fn({} as never);
    });
    const trustSpy = vi
      .spyOn(dbModule.tenantAgentMemoryRepository, 'findProgressiveTrust')
      .mockResolvedValue({
        id: 'mem_trust_hard',
        trustState: { consecutiveApprovedCount: 100, upgradedToAuto: true },
      } as never);
    const createApprovalSpy = vi
      .spyOn(dbModule.hitlApprovalRepository, 'replacePendingAndCreate')
      .mockResolvedValue({
        approval: { id: IdFactory.hitlApproval() },
        cancelledApprovalIds: [],
      } as never);

    const registry = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(registry);

    expect(registry.getSpec('sys_wecom_prepare_wakeup')?.isHardRedline).toBe(true);
    expect(registry.getSpec('sys_wecom_prepare_moments')?.isHardRedline).toBe(true);

    const onApprovalCreatedInTx = vi.fn().mockResolvedValue(undefined);
    const gate = createDbHitlGateAdapter({
      db: {} as dbModule.LingShuDb,
      toolGovernanceRegistry: registry,
      onApprovalCreatedInTx,
    });

    const ctx: TenantContext = {
      tenantId: 'ten_hitl_hard' as TenantId,
      userId: 'usr_owner_hard' as UserId,
      role: 'tenant_owner',
      storeId: 'st_store_1' as StoreId,
      traceId: 'trc_hitl_hard' as TraceId,
    };

    for (const toolName of ['sys_wecom_prepare_wakeup', 'sys_wecom_prepare_moments'] as const) {
      const decision = await gate.evaluateBeforeTool({
        ctx,
        sessionId: 'sess_hard' as SessionId,
        runId: 'run_hard' as AgentRunId,
        agentCode: 'orchestrator',
        toolCallId: `call_${toolName}`,
        toolName,
        args: { storeId: 'st_store_1', campaignId: 'wwcamp_1', taskId: 'wmom_1' },
      });
      expect(decision.decision).toBe('SUSPEND_HITL');
    }

    expect(trustSpy).not.toHaveBeenCalled();
    expect(createApprovalSpy).toHaveBeenCalledTimes(2);
    expect(onApprovalCreatedInTx).toHaveBeenCalledTimes(2);
  });
});
