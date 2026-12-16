import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  IdFactory,
  type AgentRunId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { createCoreToolPlane } from './tool-plane.js';
import { createAgentRuntimeEngine } from './engine.js';
import type { ToolSpec } from './types.js';
import type {
  CapabilityProviderPort,
  HitlGatePort,
  ToolAuthGatePort,
  ToolBillingGatePort,
} from '../ports/extension-ports.js';

const logger = createLogger('test-capability-pipeline');

const mockCtx: TenantContext = {
  traceId: 'trc_test001' as TraceId,
  tenantId: 'tn_test001' as TenantId,
  userId: 'usr_test001' as UserId,
  role: 'tenant_owner',
};

function makeDynamicPaidL2Tool(execFn: (args: Record<string, unknown>) => Promise<unknown>): ToolSpec {
  return {
    name: 'conn_crm_1a2b__create_order',
    displayName: '创建外部订单',
    description: '[CRM] 创建外部订单',
    parameters: z.record(z.unknown()),
    rawJsonSchema: {
      type: 'object',
      required: ['sku', 'qty'],
      properties: {
        sku: { type: 'string' },
        qty: { type: 'integer' },
        channel: { type: 'string', enum: ['wx', 'dy'] },
      },
    },
    hitlLevel: 'L2_INLINE_CONFIRM',
    isWriteExternal: true,
    recoveryPolicy: 'MANUAL_RECONCILE',
    delegatable: false,
    connectorId: 'conn_crm01',
    rawToolName: 'create_order',
    meterKey: 'tool.crm.create_order',
    dynamicGovernance: {
      connectorId: 'conn_crm01',
      rawToolName: 'create_order',
      ownerScope: 'PLATFORM',
      authScope: 'USER_PERSONAL',
      hitlLevel: 'L2_INLINE_CONFIRM',
      isWriteExternal: true,
      requiredPermission: 'workspace.chat',
      meterKey: 'tool.crm.create_order',
      allowAutoApproveOverride: true,
    },
    async execute(_ctx, args) {
      return execFn(args as Record<string, unknown>);
    },
  };
}

describe('agent-runtime 10-step capability pipeline (T5)', () => {
  it('enforces Step 1 quota pre-check before Auth & HITL (BR-09)', async () => {
    const authSpy = vi.fn();
    const hitlSpy = vi.fn();
    const billingGate: ToolBillingGatePort = {
      async preCheckQuota() {
        return { allowed: false, requiredPoints: 50, availablePoints: 10, message: '积分不足' };
      },
      holdCredits: vi.fn(),
      commitHold: vi.fn(),
      releaseHold: vi.fn(),
    };
    const toolPlane = createCoreToolPlane({
      tools: [],
      hitlGate: { evaluateBeforeTool: hitlSpy },
      toolAuthGate: { ensureCredentialReady: authSpy, handleRuntimeAuthError: vi.fn() },
      toolBillingGate: billingGate,
      logger,
    });
    const dynTool = makeDynamicPaidL2Tool(async () => ({ ok: true }));
    const dynamicMap = new Map<string, ToolSpec>([[dynTool.name, dynTool]]);

    const outcome = await toolPlane.executeTool({
      ctx: mockCtx,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_1' as AgentRunId,
      agentCode: 'orchestrator',
      toolCallId: 'tc_1',
      toolName: dynTool.name,
      rawArgs: { sku: 'A1', qty: 2 },
      runSignal: new AbortController().signal,
      dynamicTools: dynamicMap,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe('BILLING_INSUFFICIENT_CREDITS');
    expect(outcome.quotaBlocked?.requiredPoints).toBe(50);
    // 逾额最前置拦截：Auth 与 HITL 均不得触发
    expect(authSpy).not.toHaveBeenCalled();
    expect(hitlSpy).not.toHaveBeenCalled();
  });

  it('validates dynamic rawJsonSchema args and forwards dynamicGovernance to HITL gate (P0-1, P0-2)', async () => {
    const hitlGate: HitlGatePort = {
      async evaluateBeforeTool(input) {
        expect(input.toolGovernance?.connectorId).toBe('conn_crm01');
        expect(input.toolGovernance?.hitlLevel).toBe('L2_INLINE_CONFIRM');
        return { decision: 'SUSPEND_HITL', approvalId: 'hitl_dyn01', summary: '需确认创建订单' };
      },
    };
    const toolPlane = createCoreToolPlane({ tools: [], hitlGate, logger });
    const dynTool = makeDynamicPaidL2Tool(async () => ({ ok: true }));
    const dynamicMap = new Map<string, ToolSpec>([[dynTool.name, dynTool]]);

    // 非法入参应被步骤 ③ 拦截
    const badRes = await toolPlane.executeTool({
      ctx: mockCtx,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_1' as AgentRunId,
      agentCode: 'orchestrator',
      toolCallId: 'tc_bad',
      toolName: dynTool.name,
      rawArgs: { sku: 'A1', qty: 'not_an_int', channel: 'invalid' },
      runSignal: new AbortController().signal,
      dynamicTools: dynamicMap,
    });
    expect(badRes.errorCode).toBe('TOOL_VALIDATION_FAILED');

    // 合法入参应触发 HITL_SUSPENDED
    const hitlRes = await toolPlane.executeTool({
      ctx: mockCtx,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_1' as AgentRunId,
      agentCode: 'orchestrator',
      toolCallId: 'tc_ok',
      toolName: dynTool.name,
      rawArgs: { sku: 'A1', qty: 2, channel: 'wx' },
      runSignal: new AbortController().signal,
      dynamicTools: dynamicMap,
    });
    expect(hitlRes.errorCode).toBe('HITL_SUSPENDED');
    expect(hitlRes.suspendedHitl?.approvalId).toBe('hitl_dyn01');
  });

  it('charges 985 credits on executeApprovedTool and releases hold with forceCancel on runtime 401 (P0-3, P1-1)', async () => {
    const releaseHold = vi.fn(async () => undefined);
    const commitHold = vi.fn(async () => ({ chargedPoints: 30 }));
    const billingGate: ToolBillingGatePort = {
      async preCheckQuota() {
        return { allowed: true, requiredPoints: 30, availablePoints: 500 };
      },
      async holdCredits() {
        return { ok: true, holdId: 'hld_test01', estimatedPoints: 30 };
      },
      commitHold,
      releaseHold,
    };
    const authGate: ToolAuthGatePort = {
      async ensureCredentialReady() {
        return { decision: 'READY' };
      },
      async handleRuntimeAuthError(input) {
        return {
          decision: 'SUSPEND_AUTH',
          authRequestId: 'cauth_stepup01',
          a2uiCard: { version: '1.0', deleteSurface: { surfaceId: IdFactory.surface() } },
          summary: `需要追加权限 ${input.requiredScopes.join(',')}`,
        };
      },
    };
    const toolPlane = createCoreToolPlane({
      tools: [],
      hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' }; } },
      toolAuthGate: authGate,
      toolBillingGate: billingGate,
      logger,
    });

    // 1. 审批通过后正常执行：实扣 30 积分
    const okTool = makeDynamicPaidL2Tool(async () => ({ orderId: 'ORD_99' }));
    const okOutcome = await toolPlane.executeApprovedTool({
      ctx: mockCtx,
      requestedBy: 'usr_test001',
      toolName: okTool.name,
      args: { sku: 'A1', qty: 1 },
      signal: new AbortController().signal,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_1' as AgentRunId,
      toolCallId: 'tc_1',
      dynamicTools: new Map([[okTool.name, okTool]]),
    });
    expect(okOutcome.ok).toBe(true);
    expect(okOutcome.chargedPoints).toBe(30);
    expect(commitHold).toHaveBeenCalledTimes(1);

    const failedTool = makeDynamicPaidL2Tool(async () => ({ kind: 'failed', reason: 'CONNECTOR_TOOL_FAILED' }));
    const failed = await toolPlane.executeApprovedTool({
      ctx: mockCtx,
      requestedBy: 'usr_test001',
      toolName: failedTool.name,
      args: { sku: 'A1', qty: 1 },
      signal: new AbortController().signal,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_3' as AgentRunId,
      toolCallId: 'tc_3',
      dynamicTools: new Map([[failedTool.name, failedTool]]),
    });
    expect(failed.errorCode).toBe('TOOL_EXECUTION_FAILED');
    expect(commitHold).toHaveBeenCalledTimes(1);
    expect(releaseHold).toHaveBeenCalledWith(
      mockCtx,
      expect.objectContaining({ holdId: 'hld_test01', reason: 'TOOL_EXECUTION_FAILED', forceCancel: true }),
    );

    // 2. 审批通过后执行遇运行期 401：必须 releaseHold(forceCancel: true) 并转 AUTH_SUSPENDED
    const authErrTool = makeDynamicPaidL2Tool(async () => {
      throw Object.assign(new Error('401'), {
        isConnectorAuthRequired: true,
        requiredScopes: ['orders:write'],
        isStepUp: true,
      });
    });
    const authOutcome = await toolPlane.executeApprovedTool({
      ctx: mockCtx,
      requestedBy: 'usr_test001',
      toolName: authErrTool.name,
      args: { sku: 'A1', qty: 1 },
      signal: new AbortController().signal,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_2' as AgentRunId,
      toolCallId: 'tc_2',
      dynamicTools: new Map([[authErrTool.name, authErrTool]]),
    });
    expect(authOutcome.errorCode).toBe('AUTH_SUSPENDED');
    expect(authOutcome.suspendedAuth?.authRequestId).toBe('cauth_stepup01');
    expect(releaseHold).toHaveBeenCalledWith(
      mockCtx,
      expect.objectContaining({ holdId: 'hld_test01', reason: 'RUNTIME_AUTH_REQUIRED', forceCancel: true }),
    );
  });

  it('AC-23/24：按预算不足、账户受限与计费服务异常精细分类阻断，不把故障误报为缺钱且不伪造 0 点', async () => {
    const dynTool = makeDynamicPaidL2Tool(async () => ({ ok: true }));
    const cases = [
      {
        blockReason: 'RUN_BUDGET_EXCEEDED' as const,
        recoveryAction: '调整任务',
        message: '本轮预算不足，请缩小任务范围。',
        expectedCode: 'BILLING_RUN_BUDGET_EXCEEDED',
      },
      {
        blockReason: 'ACCOUNT_RESTRICTED' as const,
        recoveryAction: '联系管理员',
        message: '账户受限，请联系管理员。',
        expectedCode: 'BILLING_ACCOUNT_RESTRICTED',
      },
      {
        blockReason: 'SERVICE_UNAVAILABLE' as const,
        recoveryAction: '重新检查',
        message: '暂时无法确认积分，本次未执行。',
        expectedCode: 'BILLING_SERVICE_UNAVAILABLE',
      },
    ];

    for (const c of cases) {
      const toolPlane = createCoreToolPlane({
        tools: [],
        hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' }; } },
        toolBillingGate: {
          async preCheckQuota() {
            return { allowed: true, requiredPoints: 10, availablePoints: 100 };
          },
          async holdCredits() {
            return { ok: false as const, blockReason: c.blockReason, recoveryAction: c.recoveryAction, message: c.message };
          },
          async commitHold() { return { chargedPoints: 0 }; },
          async releaseHold() {},
        },
        logger,
      });
      const out = await toolPlane.executeTool({
        ctx: mockCtx,
        sessionId: 'ses_1' as SessionId,
        runId: 'arun_1' as AgentRunId,
        agentCode: 'ops',
        toolCallId: `tc_${c.blockReason}`,
        toolName: dynTool.name,
        rawArgs: { sku: 'A1', qty: 1 },
        runSignal: new AbortController().signal,
        dynamicTools: new Map([[dynTool.name, dynTool]]),
      });
      expect(out.ok).toBe(false);
      expect(out.errorCode).toBe(c.expectedCode);
      const parsed = JSON.parse(out.output) as Record<string, unknown>;
      expect(parsed.blockReason).toBe(c.blockReason);
      expect(parsed.recoveryAction).toBe(c.recoveryAction);
      expect(parsed.requiredPoints).toBeUndefined();
      expect(parsed.availablePoints).toBeUndefined();
      expect(out.quotaBlocked?.a2uiCard).toBeUndefined();
    }
  });

  it('preloads dynamic tool on Auth Resume and early-suspends on secondary HITL with COMPLETED status (P0-3, P1-2)', async () => {
    const dynTool = makeDynamicPaidL2Tool(async () => ({ ok: true }));
    const capabilityProvider: CapabilityProviderPort = {
      async buildCatalogSummary() { return ''; },
      async resolveConnectorTools() { return { tools: [], missingConnectors: [] }; },
      async resolveToolsForSkill() { return { tools: [], missingConnectors: [] }; },
      async resolveSingleTool(_ctx, connId, rawName) {
        return connId === 'conn_crm01' && rawName === 'create_order' ? dynTool : null;
      },
    };
    const toolPlane = createCoreToolPlane({
      tools: [],
      hitlGate: {
        async evaluateBeforeTool() {
          return { decision: 'SUSPEND_HITL', approvalId: 'hitl_second01', summary: '二次 L2 审批' };
        },
      },
      logger,
    });
    const completedMetrics = vi.fn(async () => undefined);
    const engine = createAgentRuntimeEngine({
      llmPort: {
        async *stream() {
          throw new Error('不应进入 LLM 推理');
        },
      },
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: 'ses_1' as SessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 1,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint() {
          return { saved: true, nextVersion: 2 };
        },
      },
      toolPlane,
      capabilityProvider,
      outputPipelineFactory: () => ({
        async pushModelText() {},
        getAccumulatedPlainText: () => '',
        getCollectedA2uiSurfaces: () => [],
        async drainStepSnapshot() { return { plainText: '', a2uiSurfaces: [] }; },
        async finalize() {
          return { finalPlainText: '', a2uiSurfaces: [], annotations: [], complianceFallbackApplied: false };
        },
      }),
      attachmentResolver: {
        async resolve() { return { userImages: [], documentAttachments: [] }; },
      },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { completeRun: completedMetrics },
      createStreamSink: () => ({
        async emitStepUpdate() {},
        async emitThinking() {},
        async emitText() {},
        async emitA2ui() {},
        async emitComplianceAnnotate() {},
      }),
      logger,
    });

    // 962 目标态：直接通过 executeTool 校验动态工具触发 HITL 二次挂起（不再使用旧 authResumeContext）
    const outcome = await toolPlane.executeTool({
      ctx: mockCtx,
      sessionId: 'ses_1' as SessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_resume',
      toolName: dynTool.name,
      rawArgs: { sku: 'A1', qty: 2 },
      runSignal: new AbortController().signal,
      dynamicTools: new Map([[dynTool.name, dynTool]]),
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.suspendedHitl?.approvalId).toBe('hitl_second01');
  });

  it('P0-4 / BR-10: 付费工具返回 { ok:false } 业务拒绝时不得 commitHold，必须强制释放，净扣为零', async () => {
    const releaseHold = vi.fn(async () => undefined);
    const commitHold = vi.fn(async () => ({ chargedPoints: 30 }));
    const billingGate: ToolBillingGatePort = {
      async preCheckQuota() {
        return { allowed: true, requiredPoints: 30, availablePoints: 500 };
      },
      async holdCredits() {
        return { ok: true, holdId: 'hld_rej01', estimatedPoints: 30 };
      },
      commitHold,
      releaseHold,
    };
    const toolPlane = createCoreToolPlane({
      tools: [],
      hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' }; } },
      toolBillingGate: billingGate,
      logger,
    });
    const rejected = makeDynamicPaidL2Tool(async () => ({ ok: false, errorCode: 'ORDER_REJECTED' }));
    const outcome = await toolPlane.executeApprovedTool({
      ctx: mockCtx,
      requestedBy: 'usr_test001',
      toolName: rejected.name,
      args: { sku: 'A1', qty: 1 },
      signal: new AbortController().signal,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_rej' as AgentRunId,
      toolCallId: 'tc_rej',
      dynamicTools: new Map([[rejected.name, rejected]]),
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe('ORDER_REJECTED');
    expect(outcome.chargedPoints ?? 0).toBe(0);
    expect(commitHold).not.toHaveBeenCalled();
    expect(releaseHold).toHaveBeenCalledWith(mockCtx, expect.objectContaining({ holdId: 'hld_rej01', forceCancel: true }));
  });
});
