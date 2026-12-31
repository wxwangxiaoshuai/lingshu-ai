import { describe, expect, it, vi } from 'vitest';
import {
  createSystemCapabilityPackRegistry,
  type HandsDispatchPort,
} from '@lingshu/agent-runtime';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import { IdFactory, type TenantContext } from '@lingshu/shared';
import { createMockWebSearchAdapter } from '../infra/web-search/mock-web-search.adapter.js';
import { createOpenMediaCardBuilders, createOpenMediaPack } from './open-media.pack.js';
import { createOpenWebPack } from './open-web.pack.js';

const mockCtx: TenantContext = {
  tenantId: IdFactory.tenant(),
  userId: IdFactory.user(),
  role: 'tenant_owner',
  traceId: IdFactory.trace(),
  entitlements: {
    planCode: 'PRO',
  } as TenantContext['entitlements'],
};

function makeDeps(overrides?: {
  availablePoints?: number;
  complianceBlocked?: boolean;
  routeAvailable?: boolean;
}) {
  const handsDispatcher: HandsDispatchPort = {
    channel: 'MODEL_ASYNC',
    dispatchExecution: vi.fn().mockResolvedValue({
      status: 'ACCEPTED',
      externalJobId: 'maj_01hqtest',
      billingHoldId: null,
      timeoutMs: 900_000,
      evidenceRefs: { modelAsyncJobId: 'maj_01hqtest' },
    }),
    queryExecution: vi.fn().mockResolvedValue({ status: 'COMPLETED', output: '{"ok":true}' }),
    cancelExecution: vi.fn().mockResolvedValue({ status: 'CANCELLED' }),
  };

  const modelRuntime = {
    estimateMediaRoute: vi.fn().mockResolvedValue(
      overrides?.routeAvailable === false
        ? { available: false, unavailableReason: '暂未配置视频生成模型' }
        : { available: true, modelKey: 'media.video.kling', estimatedUnits: 5, platformAbsorbed: false },
    ),
  } as unknown as ModelRuntimeClient;

  const pricingService = {
    getActiveMeterByKey: vi.fn().mockResolvedValue({
      meterKey: 'media.video.kling',
      displayName: '视频生成',
      mode: 'FLAT_UNIT',
      status: 'ACTIVE',
      version: 1,
      costConfig: { mode: 'FLAT_UNIT', unitName: '秒', unitStep: 1, roundingMode: 'CEIL', unitCostMicros: 10_000 },
      chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 16 },
      freeOnFailure: true,
      planDiscountBps: { TRIAL: 10_000, LITE: 10_000, PRO: 10_000, ENTERPRISE: 10_000 },
    }),
  } as unknown as PricingService;

  const creditQueryPort = {
    getAccountSummary: vi.fn().mockResolvedValue({
      availablePoints: overrides?.availablePoints ?? 1000,
      frozenPoints: 0,
      totalPoints: overrides?.availablePoints ?? 1000,
    }),
    getSpendableSummary: vi.fn().mockResolvedValue({
      tenantId: mockCtx.tenantId,
      status: 'ACTIVE',
      availablePoints: overrides?.availablePoints ?? 1000,
      spendableNetAvailablePoints: overrides?.availablePoints ?? 1000,
      totalNetAvailablePoints: overrides?.availablePoints ?? 1000,
      hasRefundPausedBuckets: false,
      heldPoints: 0,
      overdraftPoints: 0,
    }),
  } as unknown as CreditQueryPort;

  const complianceGuard = {
    checkFields: vi.fn().mockResolvedValue(
      overrides?.complianceBlocked
        ? {
            decision: 'BLOCK',
            fields: [
              {
                decision: 'BLOCK',
                fieldPath: 'prompt',
                blockCount: 1,
                warnCount: 0,
                hits: [{ severity: 'BLOCK', word: '全网第一' }],
              },
            ],
          }
        : { decision: 'PASS', fields: [] },
    ),
  } as unknown as ComplianceGuardService;

  return { handsDispatcher, modelRuntime, pricingService, creditQueryPort, complianceGuard };
}

describe('open_media 异步媒资生成能力包', () => {
  it('L1 生图派发返回 billingHoldId=null 与 GENERATING 卡片；L2 视频审批通过后返回 cardStateUpdate', async () => {
    const deps = makeDeps();
    const pack = createOpenMediaPack(deps);
    const imgTool = pack.tools.find((t) => t.name === 'media_generate_image')!;
    const vidTool = pack.tools.find((t) => t.name === 'media_generate_video')!;

    expect(imgTool.hitlLevel).toBe('L1_AUTO');
    expect(imgTool.recoveryPolicy).toBe('VERIFY_BEFORE_RETRY');
    expect(imgTool.billingOwnership).toBe('DOWNSTREAM_SERVICE');
    expect(vidTool.hitlLevel).toBe('L2_INLINE_CONFIRM');
    expect(vidTool.recoveryPolicy).toBe('VERIFY_BEFORE_RETRY');

    const ctrl = new AbortController();
    const execId1 = IdFactory.agentLedgerEntry();
    const turnId = IdFactory.agentTurn();
    const imgMarker = (await imgTool.execute(
      mockCtx,
      { prompt: '一杯拉花拿铁特写', aspectRatio: '1:1', quality: 'standard', n: 1 },
      ctrl.signal,
      { executionId: execId1, turnId },
    )) as { __asyncDispatched: boolean; billingHoldId: null; a2uiCard?: unknown };

    expect(imgMarker.__asyncDispatched).toBe(true);
    expect(imgMarker.billingHoldId).toBeNull();
    expect(imgMarker.a2uiCard).toBeDefined();

    const execId2 = IdFactory.agentLedgerEntry();
    const vidMarker = (await vidTool.execute(
      mockCtx,
      { prompt: '招牌咖啡制作过程', aspectRatio: '9:16', durationSeconds: 5, resolution: '720p', generateAudio: false },
      ctrl.signal,
      {
        executionId: execId2,
        turnId,
        approvedHitlContext: { approvalId: 'hitl_01hqabc', decidedBy: mockCtx.userId, decidedByRole: 'tenant_owner' },
      },
    )) as {
      __asyncDispatched: boolean;
      cardStateUpdate?: { refId: string; status: string; mediaPatch?: { executionId?: string } };
    };

    expect(vidMarker.__asyncDispatched).toBe(true);
    expect(vidMarker.cardStateUpdate?.refId).toBe('hitl_01hqabc');
    expect(vidMarker.cardStateUpdate?.status).toBe('GENERATING');
    expect(vidMarker.cardStateUpdate?.mediaPatch?.executionId).toBe(execId2);
  });

  it('AC-05：余额不足与提示词违禁词均在最前置阻断，且 L2 确认卡复用动态估价', async () => {
    const lowBalanceDeps = makeDeps({ availablePoints: 10 });
    const lowPack = createOpenMediaPack(lowBalanceDeps);
    const vidTool = lowPack.tools.find((t) => t.name === 'media_generate_video')!;
    const est = await vidTool.resolveDynamicQuotaEstimate!(mockCtx, {
      prompt: '门店探店视频',
      durationSeconds: 5,
      resolution: '720p',
    });
    expect(est.available).toBe(true);
    expect(est.estimatedPoints).toBe(80);
    expect(est.quotaBlocked?.requiredPoints).toBe(80);
    expect(est.quotaBlocked?.availablePoints).toBe(10);
    expect(est.quotaBlocked?.a2uiCard).toBeDefined();

    const blockedDeps = makeDeps({ complianceBlocked: true });
    const blockedPack = createOpenMediaPack(blockedDeps);
    const blockedVid = blockedPack.tools.find((t) => t.name === 'media_generate_video')!;
    await expect(
      blockedVid.beforeHitlGuard!(mockCtx, {
        prompt: '全网第一咖啡品牌',
        aspectRatio: '9:16',
        durationSeconds: 5,
        resolution: '720p',
        generateAudio: false,
      }),
    ).rejects.toThrow(/全网第一/);

    // L2 确认卡构建器复用同一估价
    const builders = new Map(createOpenMediaCardBuilders(makeDeps()));
    const card = (await builders.get('media_generate_video')!(mockCtx, {
      approvalId: 'hitl_01hqconfirm',
      toolName: 'media_generate_video',
      args: { prompt: '门店探店', durationSeconds: 5, resolution: '720p', aspectRatio: '9:16' },
      level: 'L2_INLINE_CONFIRM',
    })) as { updateComponents?: { components: Array<{ props: { estimatedPoints?: number; status?: string } }> } };
    expect(card.updateComponents?.components[0]?.props.status).toBe('AWAITING_CONFIRM');
    expect(card.updateComponents?.components[0]?.props.estimatedPoints).toBe(80);
  });

  it('AC-06：无人值守只读模式放行 open_web、硬拦截 open_media', () => {
    const deps = makeDeps();
    const registry = createSystemCapabilityPackRegistry([
      createOpenWebPack({ searchProvider: createMockWebSearchAdapter(), ssrfFetch: fetch }),
      createOpenMediaPack(deps),
    ]);
    const normal = registry.pruneForContext(mockCtx, 'PRO', { unattendedReadOnlyMode: false });
    expect(normal.preloadedTools.map((t) => t.name)).toContain('web_search');
    expect(normal.onDemandPacks.has('open_media')).toBe(true);

    const unattended = registry.pruneForContext(mockCtx, 'PRO', { unattendedReadOnlyMode: true });
    expect(unattended.preloadedTools.map((t) => t.name)).toContain('web_search');
    expect(unattended.preloadedTools.map((t) => t.name)).toContain('web_fetch');
    expect(unattended.onDemandPacks.has('open_media')).toBe(false);
  });
});
