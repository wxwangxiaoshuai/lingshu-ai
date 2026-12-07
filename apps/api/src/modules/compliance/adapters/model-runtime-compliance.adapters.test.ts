import { describe, expect, it, vi } from 'vitest';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  createModelRuntimeCandidateScorerAdapter,
  createModelRuntimeComplianceRewriteAdapter,
  createModelRuntimeSemanticReviewAdapter,
} from './model-runtime-compliance.adapters.js';

const ctx: TenantContext = {
  traceId: IdFactory.trace() as TraceId,
  tenantId: 'tn_merchant_01' as TenantId,
  userId: 'usr_owner_01' as UserId,
  role: 'tenant_owner',
};

describe('980 x 979 合规模型运行时适配器', () => {
  it('AC-07: 改写与语义复核强制传 bypass_for_compliance 阻断递归；词库裁决器使用 tn_platform 并透传 calibrated=false', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        text: '{}',
        object: {
          rewrittenText: '本店口碑广受好评',
          confidenceBps: 9100,
          wordPairs: [{ originalWord: '全网第一', normalizedWord: '全网第一', replacement: '广受好评' }],
        },
        toolCalls: [],
        meta: {},
      })
      .mockResolvedValueOnce({
        text: '{}',
        object: { decision: 'PASS', confidenceBps: 8800, reason: '无违规承诺' },
        toolCalls: [],
        meta: {},
      });

    const choice = vi.fn(async () => ({
      winnerKey: 'candidate' as const,
      confidenceBps: 7800,
      probabilities: { incumbent: 1200, candidate: 7800, tie: 1000 },
      calibrated: false,
      degradedReason: '无 logprobs',
      reason: '降级自评',
      meta: {},
    }));
    const noul = vi.fn(async () => ({
      passed: true,
      confidenceBps: 7600,
      calibrated: false,
      reason: '通用',
      meta: {},
    }));
    const score = vi.fn(async () => ({
      scoreBps: 8000,
      confidenceBps: 7600,
      calibrated: false,
      reason: '质量高',
      meta: {},
    }));

    const runtime = {
      chat: { invoke, stream: vi.fn() },
      jev: { choice, noul, score },
      adminOps: { probeProvider: vi.fn(), discoverVendorModels: vi.fn() },
    } as unknown as ModelRuntimeClient;

    const rewriteAdapter = createModelRuntimeComplianceRewriteAdapter(runtime);
    const rw = await rewriteAdapter.rewrite({
      ctx,
      fieldPath: 'content',
      text: '本店全网第一',
      hits: [],
      mode: 'auto',
    });
    expect(rw.rewrittenText).toBe('本店口碑广受好评');
    expect(invoke).toHaveBeenNthCalledWith(
      1,
      ctx,
      expect.objectContaining({
        guardMode: 'bypass_for_compliance',
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_REWRITE },
      }),
    );

    const reviewAdapter = createModelRuntimeSemanticReviewAdapter(runtime);
    const rv = await reviewAdapter.review({ ctx, text: '欢迎光临', dfaHits: [] });
    expect(rv.decision).toBe('PASS');
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      ctx,
      expect.objectContaining({
        guardMode: 'bypass_for_compliance',
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_SEMANTIC_REVIEW },
      }),
    );

    const scorerAdapter = createModelRuntimeCandidateScorerAdapter(runtime);
    const verdict = await scorerAdapter.compare({
      word: '全网第一',
      incumbentReplacement: '领先',
      candidateReplacement: '广受好评',
      incumbentStats: { accepted: 5, rejected: 2, wilsonScoreBps: 5000 },
      candidateStats: { accepted: 10, rejected: 1, wilsonScoreBps: 7500 },
    });
    expect(verdict.calibrated).toBe(false);
    expect(verdict.winner).toBe('candidate');
    expect(choice).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: PLATFORM_TENANT_ID }),
      expect.objectContaining({ guardMode: 'bypass_for_compliance' }),
    );
  });
});
