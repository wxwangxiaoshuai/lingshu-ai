import { describe, expect, it, vi } from 'vitest';
import {
  IdFactory,
  createLogger,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  applyStaticReplacementsReverse,
  checkAiDisclosure,
  checkReachSchedule,
  compileDfa,
  computeWilsonScoreBps,
  createComplianceGuardService,
  createVersionedSnapshotCache,
  isEligibleWordLevelCandidate,
  isWithinLegalReachWindow,
  meetsPromotionThreshold,
  normalizeComplianceWord,
  scanWithDfa,
  shouldPromoteCandidateOverIncumbent,
  type ComplianceRewritePort,
  type DfaRuleEntry,
  type RedisVersionClient,
} from './index.js';

const testCtx: TenantContext = {
  traceId: 'trc_test_001' as TraceId,
  tenantId: 'tn_test_a' as TenantId,
  userId: 'usr_test_001' as UserId,
  role: 'tenant_owner',
};

function makeRule(overrides: Partial<DfaRuleEntry> & { word: string }): DfaRuleEntry {
  return {
    wordId: IdFactory.complianceWord(),
    word: overrides.word,
    normalizedWord: overrides.normalizedWord ?? normalizeComplianceWord(overrides.word),
    matchMode: overrides.matchMode ?? 'CONTAINS',
    safePhrases: overrides.safePhrases ?? [],
    severity: overrides.severity ?? 'BLOCK',
    allowTenantWhitelist: overrides.allowTenantWhitelist ?? false,
    layer: overrides.layer ?? 'PLATFORM_BASE',
    category: overrides.category ?? '广告法极限词',
    legalBasis: overrides.legalBasis ?? '广告法第九条',
    suggestedReplacement: overrides.suggestedReplacement ?? null,
  };
}

describe('抗变体归一化、防误杀 DFA 与重叠区间归并（AC-02 / DR-04 / NFR-01）', () => {
  it('精准命中插空/零宽/全角变体，零误杀 safePhrases 与 WORD_BOUNDARY', () => {
    const dfa = compileDfa([
      makeRule({ word: '最有效', suggestedReplacement: '口碑较好' }),
      makeRule({ word: '第一', safePhrases: ['第一时间'], suggestedReplacement: '领先' }),
      makeRule({ word: 'vx', matchMode: 'WORD_BOUNDARY', suggestedReplacement: '私信了解' }),
    ]);

    const text = '这款最 * 有\u200b效！我们将第一时间回复您。支持 avx 指令集，请勿加我 ＶＸ 123。';
    const hits = scanWithDfa(dfa, text);

    // 应命中 "最 * 有\u200b效" 和 "ＶＸ"，不误杀 "第一时间" 和 "avx"
    expect(hits).toHaveLength(2);
    expect(hits[0]!.normalizedWord).toBe('最有效');
    expect(text.slice(hits[0]!.start, hits[0]!.end)).toBe('最 * 有\u200b效');
    expect(hits[1]!.normalizedWord).toBe('vx');
    expect(text.slice(hits[1]!.start, hits[1]!.end)).toBe('ＶＸ');
  });

  it('DR-04：嵌套重叠违禁词（"全网第一" 与 "第一"）倒序静态替换不撕裂原文', () => {
    const dfa = compileDfa([
      makeRule({ word: '全网第一', suggestedReplacement: '广受好评' }),
      makeRule({ word: '第一', suggestedReplacement: '领先' }),
    ]);
    const text = '这是全网第一的护肤品，体验很棒';
    const hits = scanWithDfa(dfa, text);
    expect(hits.length).toBeGreaterThanOrEqual(2);

    const out = applyStaticReplacementsReverse(text, hits, (h) => h.suggestedReplacement);
    expect(out.text).toBe('这是广受好评的护肤品，体验很棒');
  });

  it('NFR-01：5,000 条词库规模下 2,000 字文本 DFA 检查 P95 <= 15ms', () => {
    const rules: DfaRuleEntry[] = [];
    for (let i = 0; i < 5000; i++) {
      rules.push(makeRule({ word: `违禁测试词${i}` }));
    }
    rules.push(makeRule({ word: '全网第一', suggestedReplacement: '广受好评' }));
    const dfa = compileDfa(rules);
    const longText = '日常门店运营与优质体验分享，欢迎到店咨询体验服务。'.repeat(85) + '全网第一';
    expect(longText.length).toBeGreaterThanOrEqual(2000);

    // 先进行 5 次 JIT 预热，避免冷启动编译噪声
    for (let w = 0; w < 5; w++) scanWithDfa(dfa, longText);

    const durations: number[] = [];
    for (let run = 0; run < 50; run++) {
      const start = performance.now();
      const hits = scanWithDfa(dfa, longText);
      durations.push(performance.now() - start);
      expect(hits.length).toBe(1);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1]!;
    expect(p95).toBeLessThanOrEqual(15);
  });
});

describe('触达时段与 AI 标识分级校验（AC-04）', () => {
  it('校验触达时段法定边界与越界推算次日允许时间', () => {
    expect(isWithinLegalReachWindow(450, 1320)).toBe(false); // 07:30-22:00 越界
    expect(isWithinLegalReachWindow(540, 1140)).toBe(true); // 09:00-19:00 合法

    // 东八区 2026-12-06 19:30 -> UTC 11:30
    const res = checkReachSchedule({
      scheduledAt: '2026-12-06T11:30:00.000Z',
      windowStartMinute: 540, // 09:00
      windowEndMinute: 1140, // 19:00
    });
    expect(res.allowed).toBe(false);
    expect(res.decision).toBe('BLOCK');
    expect(res.reason).toContain('计划触达时间');
    // 下一次允许时间应为东八区次日 09:00（UTC 2026-12-07T01:00:00.000Z）
    expect(res.nextAllowedAtIso).toBe('2026-12-07T01:00:00.000Z');
  });

  it('校验 AI 标识分级规则与标准中文声明文案', () => {
    const pub = checkAiDisclosure({ scene: 'public_publish', aiDisclosureIncluded: false });
    expect(pub.decision).toBe('BLOCK');
    expect(pub.standardDisclosureText).toContain('AI');

    const priv = checkAiDisclosure({ scene: 'private_assist', aiDisclosureIncluded: false });
    expect(priv.decision).toBe('WARN');
    expect(priv.standardDisclosureText).toContain('AI');

    const draft = checkAiDisclosure({ scene: 'internal_draft', aiDisclosureIncluded: false });
    expect(draft.decision).toBe('PASS');
  });
});

describe('分层改写、二次 DFA 复检、进化纯函数与缓存降级（AC-03 / AC-05 / AC-06）', () => {
  it('多字段检查、Tier 1 静态优先、Tier 2 兜底二次复检拦截与词级候选记录', async () => {
    const rules = [
      makeRule({ word: '全网第一', suggestedReplacement: '广受好评' }),
      makeRule({ word: '100%见效', suggestedReplacement: null }),
    ];
    let pVer = 1;
    const redisMock: RedisVersionClient = {
      mget: vi.fn(async () => [String(pVer), '1']),
      incr: vi.fn(async () => ++pVer),
    };
    const cache = createVersionedSnapshotCache({
      redis: redisMock,
      logger: createLogger('compliance-test'),
      loader: {
        async load() {
          return {
            rules,
            activeWhitelist: new Set<string>(),
            evolvedReplacements: new Map<string, string>(),
            reachStartMinute: 510,
            reachEndMinute: 1200,
          };
        },
      },
    });

    const recordedPairs: Array<{ normalizedWord: string; replacement: string }> = [];
    const llmMock: ComplianceRewritePort = {
      rewrite: vi.fn(async (inp) => {
        if (inp.text.includes('顽固违禁')) {
          // 模拟 LLM 改写仍含违禁词
          return { rewrittenText: '依然是全网第一', wordPairs: [] };
        }
        return {
          rewrittenText: inp.text.replace('100%见效', '口碑体验良好'),
          wordPairs: inp.text.includes('100%见效')
            ? [{ originalWord: '100%见效', normalizedWord: '100%见效', replacement: '口碑体验良好' }]
            : [],
        };
      }),
    };

    const guard = createComplianceGuardService({
      snapshotCache: cache,
      logger: createLogger('compliance-test'),
      rewritePort: llmMock,
      candidateRecorder: {
        async recordWordCandidates(_tid, pairs) {
          recordedPairs.push(...pairs);
        },
      },
    });

    // AC-03：多字段结构化检查
    const checkRes = await guard.checkFields(testCtx, {
      fields: {
        title: '全网第一护肤品',
        body: '日常补水保湿分享',
        tags: ['护肤', '100%见效'],
      },
      channel: 'XIAOHONGSHU',
    });
    expect(checkRes.decision).toBe('BLOCK');
    expect(checkRes.fields.find((f) => f.fieldPath === 'body')?.decision).toBe('PASS');
    expect(checkRes.affectedFields).toEqual(['title', 'tags[1]']);

    // AC-05 (1)：全有静态词走 Tier 1 不调 LLM
    const tier1 = await guard.rewriteFields(testCtx, {
      text: '全网第一护肤品',
      mode: 'auto',
      channel: 'GENERAL',
    });
    expect(tier1.passed).toBe(true);
    expect(tier1.providerMode).toBe('rule_static');
    expect(tier1.rewrittenText).toBe('广受好评护肤品');
    expect(llmMock.rewrite).not.toHaveBeenCalled();

    const polished = await guard.rewriteFields(testCtx, {
      text: '早上好，今天正常营业',
      mode: 'full_polish',
      channel: 'GENERAL',
    });
    expect(polished.providerMode).toBe('llm');
    expect(polished.rewrittenText).toContain('早上好');
    expect(llmMock.rewrite).toHaveBeenCalled();

    // AC-05 (2)：无静态词走 Tier 2 并通过二次复检写入候选池
    const tier2 = await guard.rewriteFields(testCtx, {
      text: '这款产品100%见效',
      mode: 'auto',
      channel: 'GENERAL',
    });
    expect(tier2.passed).toBe(true);
    expect(tier2.providerMode).toBe('llm');
    expect(tier2.rewrittenText).toBe('这款产品口碑体验良好');
    expect(recordedPairs).toHaveLength(1);
    expect(recordedPairs[0]!.replacement).toBe('口碑体验良好');

    // AC-05 (3)：二次复检仍违规绝不返回 passed=true
    const failedRecheck = await guard.rewriteFields(testCtx, {
      text: '顽固违禁 100%见效',
      mode: 'auto',
      channel: 'GENERAL',
    });
    expect(failedRecheck.passed).toBe(false);
    expect(failedRecheck.decision).toBe('BLOCK');
  });

  it('校验词级准入、Wilson 采纳率与 +1000 bps 防抖裁决及 Redis 故障降级', async () => {
    expect(isEligibleWordLevelCandidate('最有效', '体验较好')).toBe(true);
    expect(isEligibleWordLevelCandidate('最有效', '这是一个非常长的整句改写。包含句号。')).toBe(false);

    const w3 = computeWilsonScoreBps(3, 0);
    expect(w3).toBeGreaterThanOrEqual(6000);
    expect(meetsPromotionThreshold(3, w3)).toBe(true);
    expect(meetsPromotionThreshold(2, computeWilsonScoreBps(2, 0))).toBe(false);

    expect(shouldPromoteCandidateOverIncumbent({ winner: 'candidate', scoreDeltaBps: 1200 })).toBe(true);
    expect(shouldPromoteCandidateOverIncumbent({ winner: 'candidate', scoreDeltaBps: 800 })).toBe(false);

    // AC-06：Redis 故障降级复用本地快照
    let shouldFail = false;
    const redisFlaky: RedisVersionClient = {
      async mget() {
        if (shouldFail) throw new Error('ECONNREFUSED');
        return ['1', '1'];
      },
      async incr() {
        return 2;
      },
    };
    const loadSpy = vi.fn(async () => ({
      rules: [makeRule({ word: '全网第一' })],
      activeWhitelist: new Set<string>(),
      evolvedReplacements: new Map<string, string>(),
      reachStartMinute: 510,
      reachEndMinute: 1200,
    }));
    const cache = createVersionedSnapshotCache({
      redis: redisFlaky,
      loader: { load: loadSpy },
      logger: createLogger('cache-test'),
    });

    const snap1 = await cache.getSnapshot({ tenantId: testCtx.tenantId, channel: 'GENERAL' });
    expect(snap1.dfa.ruleCount).toBe(1);
    shouldFail = true;
    const snap2 = await cache.getSnapshot({ tenantId: testCtx.tenantId, channel: 'GENERAL' });
    expect(snap2.dfa.ruleCount).toBe(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it('936 D20：高基数容量有界、租户隔离、超陈旧期强制回源、双故障/版本变更故障 fail-closed 与写失败先清本机', async () => {
    let clock = 10_000;
    let redisDown = false;
    let pgDown = false;
    let tenantVer = '1';
    let currentWords = ['全网第一'];

    const redisClient: RedisVersionClient = {
      async mget() {
        if (redisDown) throw new Error('ECONNREFUSED');
        return ['1', tenantVer];
      },
      async incr() {
        if (redisDown) throw new Error('REDIS_WRITE_FAIL');
        tenantVer = String(Number(tenantVer) + 1);
        return Number(tenantVer);
      },
    };

    const loadSpy = vi.fn(async () => {
      if (pgDown) throw new Error('PG_UNAVAILABLE');
      return {
        rules: currentWords.map((word) => makeRule({ word })),
        activeWhitelist: new Set<string>(),
        evolvedReplacements: new Map<string, string>(),
        reachStartMinute: 510,
        reachEndMinute: 1200,
      };
    });

    const cache = createVersionedSnapshotCache({
      redis: redisClient,
      loader: { load: loadSpy },
      logger: createLogger('d20-test'),
      maxEntries: 500,
      maxStaleMs: 30_000,
      now: () => clock,
    });
    const guard = createComplianceGuardService({
      snapshotCache: cache,
      logger: createLogger('d20-guard-test'),
    });

    // 1. 高基数 600 个租户×渠道组合压测 -> 内存严格有界 <= 500
    for (let i = 0; i < 600; i++) {
      await cache.getSnapshot({ tenantId: `tn_bulk_${i}` as TenantId, channel: 'GENERAL' });
    }
    expect(cache.getStats!().currentSize).toBe(500);
    expect(cache.getStats!().evictions).toBe(100);

    // 2. 租户 A 正常加载，Redis 断连 10s 内复用宽限，超 30s 强制回源命中新违禁词
    const snapA1 = await cache.getSnapshot({ tenantId: testCtx.tenantId, channel: 'GENERAL' });
    expect(snapA1.version).toBe('p1:t1');

    redisDown = true;
    clock += 10_000;
    currentWords = ['全网第一', '绝对根治'];
    const withinGrace = await guard.checkFields(testCtx, { text: '本品绝对根治', channel: 'GENERAL' });
    expect(withinGrace.decision).toBe('PASS'); // 宽限期内沿用旧快照

    clock += 25_000; // 距上次验证 35s > 30s -> 强制回源 PG 命中新词
    const afterStale = await guard.checkFields(testCtx, { text: '本品绝对根治', channel: 'GENERAL' });
    expect(afterStale.decision).toBe('BLOCK');
    expect(afterStale.snapshotVersion).toBe('degraded:local');

    // 3. Redis 故障超期 + PG 故障 -> fail-closed 抛 COMPLIANCE_UNAVAILABLE (503)
    clock += 35_000;
    pgDown = true;
    await expect(
      guard.checkFields(testCtx, { text: '任意文本', channel: 'GENERAL' }),
    ).rejects.toMatchObject({ code: 'COMPLIANCE_UNAVAILABLE', httpStatus: 503, retryable: true });

    // 4. Redis 恢复并升版至 t2，但 PG 故障 -> 已知版本变更绝不复用旧词库，直接 503
    redisDown = false;
    tenantVer = '2';
    await expect(
      guard.checkFields(testCtx, { text: '任意文本', channel: 'GENERAL' }),
    ).rejects.toMatchObject({ code: 'COMPLIANCE_UNAVAILABLE', httpStatus: 503 });

    // 5. PG 恢复 -> 收敛至真实版本 p1:t2
    pgDown = false;
    const recovered = await guard.checkFields(testCtx, { text: '本品绝对根治', channel: 'GENERAL' });
    expect(recovered.decision).toBe('BLOCK');
    expect(recovered.snapshotVersion).toBe('p1:t2');

    // 6. bumpTenantVersion 在 Redis 写失败时先清本机缓存再抛错，且记录 invalidationFailures
    redisDown = true;
    const beforeFail = cache.getStats!().invalidationFailures;
    await expect(cache.bumpTenantVersion(testCtx.tenantId)).rejects.toThrow('REDIS_WRITE_FAIL');
    expect(cache.getStats!().invalidationFailures).toBe(beforeFail + 1);
    // 本机缓存已被清除，即使在宽限时间内也必须回源 PG（不再命中旧快照）
    const loadsBefore = loadSpy.mock.calls.length;
    await cache.getSnapshot({ tenantId: testCtx.tenantId, channel: 'GENERAL' });
    expect(loadSpy.mock.calls.length).toBe(loadsBefore + 1);
  });
});
