import { describe, expect, it, vi } from 'vitest';
import { createLogger, type TenantContext, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import {
  compileDfa,
  createComplianceGuardService,
  scanAntiDiversionHits,
  type VersionedSnapshotCache,
} from './index.js';

describe('933 T3 / TC-04: 反导流双路扫描与 ComplianceGuardService 内聚复检', () => {
  const ctx: TenantContext = {
    tenantId: 'tn_anti_diversion_test' as TenantId,
    userId: 'usr_owner_1' as UserId,
    role: 'tenant_owner',
    traceId: 'trc_anti_diversion_1' as TraceId,
  };

  const emptySnapshotCache: VersionedSnapshotCache = {
    async getSnapshot() {
      return {
        version: 'v1',
        dfa: compileDfa([]),
        activeWhitelist: new Set(),
        evolvedReplacements: new Map(),
        reachStartMinute: 510,
        reachEndMinute: 1200,
        compiledAtMs: Date.now(),
      };
    },
    async bumpPlatformVersion() { return 1; },
    async bumpTenantVersion() { return 1; },
    clearLocalCache() {},
  };

  it('精准拦截 URL/短链/全角域名/座机/400/插空零宽手机号与谐音拆字微信号，且 [start, end] 切片严格等于原文', () => {
    const attackSamples = [
      '详见 https://p.lingshu.ai/demo 预约',
      '官网 www.demo.top 立即查看',
      '点击 bit.ly/abc 或 b23.tv/xyz 领券',
      '访问 ｈｔｔｐｓ：／／ｐ．ｌｉｎｇｓｈｕ．ａｉ 了解',
      '咨询电话 138-1234-5678 随到随看',
      '热线 138 1234 5678 或 400-888-9999',
      '座机 021-66668888 欢迎垂询',
      '防吞号 138*1234*5678 联系我',
      '零宽号 138\u200B1234\u200B5678 联系我',
      '请加微信号：abc12345 领资料',
      '私信加我微：abc12345 免费评估',
      '加我 微*信abc12345 预约到店',
      '直接 v信：abc12345 或 威信abc12345',
      '找我 ➕v abc12345 或 wx_dental88',
    ];

    for (const sample of attackSamples) {
      const hits = scanAntiDiversionHits('XIAOHONGSHU', sample);
      expect(hits.length, `样本应被拦截: ${sample}`).toBeGreaterThan(0);
      for (const h of hits) {
        expect(h.severity).toBe('BLOCK');
        expect(h.layer).toBe('PLATFORM_CHANNEL');
        expect(h.wordId.startsWith('cword_anti_diversion_')).toBe(true);
        expect(sample.slice(h.start, h.end)).toBe(h.matchedText);
      }
    }

    // 抖音渠道同样强制拦截
    expect(scanAntiDiversionHits('DOUYIN', '加微*信abc12345 看案例').length).toBeGreaterThan(0);
    // 非反导流渠道（如 GENERAL）不触发平台反导流拦截
    expect(scanAntiDiversionHits('GENERAL', '欢迎访问 https://p.lingshu.ai/demo')).toHaveLength(0);
  });

  it('合法正例（商圈地址、3D 数字化、营业时间）零误杀', () => {
    const safeText = '本店位于静安寺商圈，提供 3D 数字化口腔检查，营业时间 09:00-20:00，周末正常接诊。';
    expect(scanAntiDiversionHits('XIAOHONGSHU', safeText)).toHaveLength(0);
    expect(scanAntiDiversionHits('DOUYIN', safeText)).toHaveLength(0);
  });

  it('ComplianceGuardService.checkFields 与 rewriteFields 二次复检同步执行反导流硬闸门', async () => {
    const rewritePort = {
      rewrite: vi
        .fn()
        // 模拟第一次改写只删了外链但仍残留插空微信号
        .mockResolvedValueOnce({
          rewrittenText: '口腔体检限时体验，详情加微*信abc12345',
          wordPairs: [],
        })
        // 第二次改写彻底清除导流信息
        .mockResolvedValueOnce({
          rewrittenText: '口腔体检限时体验，欢迎在评论区留言咨询。',
          wordPairs: [],
        }),
    };

    const guard = createComplianceGuardService({
      snapshotCache: emptySnapshotCache,
      logger: createLogger('test:compliance-anti-diversion'),
      rewritePort,
    });

    const checkRes = await guard.checkFields(ctx, {
      channel: 'XIAOHONGSHU',
      industry: 'beauty_health',
      fields: {
        bodyMarkdown: '详见 https://p.lingshu.ai/demo，或加微*信abc12345',
      },
    });
    expect(checkRes.decision).toBe('BLOCK');
    expect(checkRes.blockCount).toBeGreaterThanOrEqual(2);

    const rewriteRes = await guard.rewriteFields(ctx, {
      channel: 'XIAOHONGSHU',
      industry: 'beauty_health',
      mode: 'auto',
      fields: {
        bodyMarkdown: '详见 https://p.lingshu.ai/demo，或加微*信abc12345',
      },
    });
    expect(rewritePort.rewrite).toHaveBeenCalledTimes(2);
    expect(rewriteRes.passed).toBe(true);
    expect(rewriteRes.decision).toBe('PASS');
  });
});
