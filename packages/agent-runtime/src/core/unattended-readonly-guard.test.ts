import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createLogger,
  type AgentRunId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createCoreToolPlane,
  isAllowedInUnattendedReadOnlyMode,
} from './tool-plane.js';
import {
  createSystemCapabilityPackRegistry,
  type SystemCapabilityPack,
} from './system-capability-pack.js';
import type { ToolSpec } from './types.js';

const mockCtx: TenantContext = {
  traceId: 'trc_guard_test' as TraceId,
  tenantId: 'tn_guard_test' as TenantId,
  userId: 'usr_owner' as UserId,
  role: 'tenant_owner',
};

describe('无人值守白名单只读双层安全红线（AC-06 / D3）', () => {
  const readOnlyTool: ToolSpec = {
    name: 'sys_routine_list',
    description: '只读查询托管任务',
    parameters: z.object({}),
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    hitlLevel: 'L1_AUTO',
    async execute() {
      return { ok: true, items: [] };
    },
  };

  const l1WriteTool: ToolSpec = {
    name: 'sys_memory_save_personal_preference',
    description: 'L1 写库工具（未标 isReadOnly）',
    parameters: z.object({ content: z.string() }),
    requiredPermission: 'workspace.chat',
    hitlLevel: 'L1_AUTO',
    async execute() {
      return { ok: true };
    },
  };

  const l2WriteTool: ToolSpec = {
    name: 'sys_routine_propose_create',
    description: 'L2 强写确认工具',
    parameters: z.object({ name: z.string() }),
    requiredPermission: 'workspace.chat',
    hitlLevel: 'L2_INLINE_CONFIRM',
    isReadOnly: false,
    async execute() {
      return { ok: true };
    },
  };

  it('isAllowedInUnattendedReadOnlyMode 严格白名单放行，拦截缺省 isReadOnly 的 L1 写库工具', () => {
    expect(isAllowedInUnattendedReadOnlyMode(readOnlyTool, 'L1_AUTO')).toBe(true);
    expect(isAllowedInUnattendedReadOnlyMode(l1WriteTool, 'L1_AUTO')).toBe(false);
    expect(isAllowedInUnattendedReadOnlyMode(l2WriteTool, 'L2_INLINE_CONFIRM')).toBe(false);
    expect(
      isAllowedInUnattendedReadOnlyMode({ ...readOnlyTool, isWriteExternal: true }, 'L1_AUTO'),
    ).toBe(false);
  });

  it('第一层前置剪枝：pruneForContext(unattendedReadOnlyMode=true) 剔除非只读工具与纯写能力包', () => {
    const mixedPack: SystemCapabilityPack = {
      packCode: 'sys_routine',
      displayName: '主动托管',
      description: '托管管理',
      executionMode: 'sync',
      preload: false,
      requiredPermissions: ['workspace.chat'],
      minPlanCode: 'TRIAL',
      usageGuide: 'guide',
      tools: [readOnlyTool, l2WriteTool],
    };
    const writeOnlyPack: SystemCapabilityPack = {
      packCode: 'sys_memory',
      displayName: '记忆',
      description: '记忆写入',
      executionMode: 'sync',
      preload: false,
      requiredPermissions: ['workspace.chat'],
      minPlanCode: 'TRIAL',
      usageGuide: 'guide',
      tools: [l1WriteTool],
    };
    const registry = createSystemCapabilityPackRegistry([mixedPack, writeOnlyPack]);
    const pruned = registry.pruneForContext(mockCtx, 'PRO', { unattendedReadOnlyMode: true });

    expect(pruned.onDemandPacks.has('sys_memory')).toBe(false);
    const routinePack = pruned.onDemandPacks.get('sys_routine');
    expect(routinePack?.tools.map((t) => t.name)).toEqual(['sys_routine_list']);
  });

  it('第二层执行期硬闸门：executeTool Step 4 硬拦 L1 写库与 L2 写工具且绝不触发 HITL 审批', async () => {
    const evaluateBeforeTool = vi.fn().mockResolvedValue({ decision: 'PROCEED' });
    const plane = createCoreToolPlane({
      tools: [readOnlyTool, l1WriteTool, l2WriteTool],
      hitlGate: { evaluateBeforeTool },
      logger: createLogger('test-unattended-guard'),
    });

    const controller = new AbortController();
    const baseInput = {
      ctx: mockCtx,
      sessionId: 'ses_1' as SessionId,
      runId: 'arun_1' as AgentRunId,
      agentCode: 'orchestrator',
      runSignal: controller.signal,
      unattendedReadOnlyMode: true,
    };

    const okRes = await plane.executeTool({
      ...baseInput,
      toolCallId: 'tc_1',
      toolName: 'sys_routine_list',
      rawArgs: {},
    });
    expect(okRes.ok).toBe(true);

    const denyL1 = await plane.executeTool({
      ...baseInput,
      toolCallId: 'tc_2',
      toolName: 'sys_memory_save_personal_preference',
      rawArgs: { content: '注入写入' },
    });
    expect(denyL1.ok).toBe(false);
    expect(denyL1.errorCode).toBe('TOOL_DENIED_BY_POLICY');

    const denyL2 = await plane.executeTool({
      ...baseInput,
      toolCallId: 'tc_3',
      toolName: 'sys_routine_propose_create',
      rawArgs: { name: '恶意新建' },
    });
    expect(denyL2.ok).toBe(false);
    expect(denyL2.errorCode).toBe('TOOL_DENIED_BY_POLICY');
    // 绝不触发 HITL 审批挂起
    expect(evaluateBeforeTool).toHaveBeenCalledTimes(1); // 仅 readOnlyTool 走过
  });
});
