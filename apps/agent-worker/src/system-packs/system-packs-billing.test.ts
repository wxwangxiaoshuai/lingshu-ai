import { describe, expect, it, vi } from 'vitest';
import { createLogger, IdFactory, type TenantContext } from '@lingshu/shared';
import { createNoopHitlGatePort, createToolPlane } from '@lingshu/agent-runtime';
import { createSysGeoPack } from './sys-geo.pack.js';
import { createSysViralPack } from './sys-viral.pack.js';
import { createSysRoutinePack } from './sys-routine.pack.js';

const testCtx: TenantContext = {
  traceId: IdFactory.trace(),
  tenantId: IdFactory.tenant(),
  userId: IdFactory.user(),
  role: 'tenant_owner',
};

describe('Feature 900: 5 个总管家工具移除 agent.llm_step 并走 DOWNSTREAM_SERVICE', () => {
  it('sys_geo / sys_viral / sys_routine 关键工具均为 meterKey: null 且 billingOwnership: DOWNSTREAM_SERVICE', async () => {
    const geoPack = createSysGeoPack({});
    const viralPack = createSysViralPack({});
    const routinePack = createSysRoutinePack({
      db: {} as never,
      routineExecutor: {
        testRunRoutine: vi.fn().mockResolvedValue({ ok: true, runId: 'run_1' }),
      } as never,
    });
    const allTools = [...geoPack.tools, ...viralPack.tools, ...routinePack.tools];
    const targetNames = [
      'geo_trigger_probe',
      'geo_draft_syndicate_content',
      'viral_feed_and_deconstruct',
      'viral_generate_drafts',
      'sys_routine_run_now',
    ];

    for (const name of targetNames) {
      const tool = allTools.find((t) => t.name === name);
      expect(tool, `缺少工具 ${name}`).toBeDefined();
      expect(tool?.meterKey).toBeNull();
      expect(tool?.billingOwnership).toBe('DOWNSTREAM_SERVICE');
    }

    const preCheckQuota = vi.fn();
    const holdCredits = vi.fn();
    const plane = createToolPlane({
      tools: allTools,
      hitlGate: createNoopHitlGatePort(),
      toolBillingGate: {
        preCheckQuota,
        holdCredits,
        commitHold: vi.fn().mockResolvedValue({ chargedPoints: 0 }),
        releaseHold: vi.fn().mockResolvedValue(undefined),
      },
      logger: createLogger('test-billing-packs', 'silent'),
    });

    await plane.executeTool({
      ctx: testCtx,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_routine_1',
      toolName: 'sys_routine_run_now',
      rawArgs: { routineId: 'rtn_123456' },
      runSignal: new AbortController().signal,
    });

    expect(preCheckQuota).not.toHaveBeenCalled();
    expect(holdCredits).not.toHaveBeenCalled();
  });
});
