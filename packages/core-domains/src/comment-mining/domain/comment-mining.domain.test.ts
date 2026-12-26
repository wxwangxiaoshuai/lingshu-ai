import { describe, expect, it } from 'vitest';
import type { StoreId } from '@lingshu/shared';
import {
  checkAndSanitizeAntiSwallow,
  maskNicknameForLockedTrial,
} from './anti-swallow.js';
import { buildCommentDedupFingerprint } from './dedup.js';
import { isLocalIpMatch, matchStoreByIpLocation, normalizeIpLocation } from './local-match.js';
import {
  computeNicknameSimilarity,
  isSoftAttributionMatch,
  normalizeNickname,
} from './nickname-match.js';
import { verifyAndSanitizePublicReply } from '../services/comment-analysis.service.js';
import {
  COMMENT_MINING_PLAN_QUOTAS,
  evaluateScanQuota,
  isItemEffectivelyLocked,
  startOfChinaTodayUtc,
} from './quota.js';
import { resolveSafeCommentTargetUrl, validateCommentScanTarget } from './url-whitelist.js';

describe('comment-mining pure domain', () => {
  describe('url-whitelist & platform boundaries (BR-02)', () => {
    it('accepts valid douyin / xiaohongshu / zhihu TARGET_WORK URLs', () => {
      expect(
        validateCommentScanTarget({
          mode: 'TARGET_WORK',
          workUrl: 'https://www.douyin.com/video/739000111222',
        }),
      ).toMatchObject({ ok: true, platform: 'douyin' });

      expect(
        validateCommentScanTarget({
          mode: 'TARGET_WORK',
          workUrl: 'https://www.xiaohongshu.com/explore/65aabbcc',
        }),
      ).toMatchObject({ ok: true, platform: 'xiaohongshu' });

      expect(
        validateCommentScanTarget({
          mode: 'TARGET_WORK',
          workUrl: 'https://www.zhihu.com/question/12345/answer/67890',
        }),
      ).toMatchObject({ ok: true, platform: 'zhihu' });
    });

    it('rejects spoofed domain suffix and non-http protocols', () => {
      expect(
        validateCommentScanTarget({
          mode: 'TARGET_WORK',
          workUrl: 'https://douyin.com.evil.com/video/1',
        }),
      ).toMatchObject({ ok: false, code: 'UNSUPPORTED_URL' });

      expect(
        validateCommentScanTarget({
          mode: 'TARGET_WORK',
          workUrl: 'javascript:alert(1)',
        }),
      ).toMatchObject({ ok: false, code: 'UNSUPPORTED_URL' });
    });

    it('rejects wechat_channels TARGET_WORK but allows OWN_WORKS', () => {
      expect(
        validateCommentScanTarget({
          mode: 'TARGET_WORK',
          workUrl: 'https://channels.weixin.qq.com/platform/comment',
        }),
      ).toMatchObject({ ok: false, code: 'WECHAT_CHANNELS_TARGET_UNSUPPORTED' });

      expect(
        validateCommentScanTarget({
          mode: 'OWN_WORKS',
          platform: 'wechat_channels',
        }),
      ).toMatchObject({ ok: true, platform: 'wechat_channels', normalizedUrl: null });
    });

    it('falls back to safe creator URL when workUrl is empty or invalid', () => {
      expect(
        resolveSafeCommentTargetUrl({ platform: 'douyin', scanMode: 'OWN_WORKS', workUrl: 'javascript:bad' }),
      ).toContain('creator.douyin.com');
    });
  });

  describe('quota matrix & dynamic TRIAL unlock (BR-10 / F-07)', () => {
    it('enforces TRIAL lifetime limits and target visible cap = 3', () => {
      const ok = evaluateScanQuota({ planCode: 'TRIAL', mode: 'TARGET_WORK', usedCount: 0 });
      expect(ok).toEqual({ allowed: true, maxComments: 50, visibleHighCap: 3, remaining: 1 });

      const blocked = evaluateScanQuota({ planCode: 'TRIAL', mode: 'TARGET_WORK', usedCount: 1 });
      expect(blocked).toMatchObject({ allowed: false, suggestUpgrade: true });
    });

    it('unlocks historically locked TRIAL items after upgrading to paid plan', () => {
      expect(isItemEffectivelyLocked('TRIAL', true)).toBe(true);
      expect(isItemEffectivelyLocked('LITE', true)).toBe(false);
      expect(isItemEffectivelyLocked('PRO', true)).toBe(false);
      expect(COMMENT_MINING_PLAN_QUOTAS.PRO.maxPatrolAccounts).toBe(2);
      expect(COMMENT_MINING_PLAN_QUOTAS.ENTERPRISE.maxPatrolAccounts).toBe(10);
    });

    it('computes CST day start accurately', () => {
      // 2026-12-26 00:30 CST = 2026-12-25 16:30 UTC -> CST day start is 2026-12-25 16:00:00Z
      const d = new Date('2026-12-25T16:30:00.000Z');
      expect(startOfChinaTodayUtc(d).toISOString()).toBe('2026-12-25T16:00:00.000Z');
    });
  });

  describe('dedup fingerprint (BR-06)', () => {
    it('prefers externalCommentId and falls back deterministically when absent', () => {
      const fp1 = buildCommentDedupFingerprint({
        platform: 'douyin',
        externalCommentId: 'c_1001',
        workId: 'w_1',
        authorNickname: 'Alice',
        commentText: '多少钱',
      });
      const fp2 = buildCommentDedupFingerprint({
        platform: 'douyin',
        externalCommentId: 'c_1001',
        workId: 'w_1',
        authorNickname: 'Alice改名',
        commentText: '多少钱？',
      });
      expect(fp1).toBe(fp2);
      expect(fp1).toHaveLength(32);

      const fb1 = buildCommentDedupFingerprint({
        platform: 'xiaohongshu',
        workId: 'note_9',
        authorNickname: '小美✨',
        commentText: '  在哪里   预约 ',
      });
      const fb2 = buildCommentDedupFingerprint({
        platform: 'xiaohongshu',
        workId: 'note_9',
        authorNickname: '小美',
        commentText: '在哪里 预约',
      });
      expect(fb1).toBe(fb2);
    });
  });

  describe('anti-swallow deterministic guard (BR-05)', () => {
    it('detects and sanitizes wechat / phone / qrcode variants', () => {
      const res = checkAndSanitizeAntiSwallow('亲，加我V信或者留个手机号 13812345678 扫码加群领优惠');
      expect(res.passed).toBe(false);
      expect(res.hits.length).toBeGreaterThanOrEqual(3);
      expect(res.sanitizedText).not.toMatch(/V信|13812345678|手机号/i);

      const clean = checkAndSanitizeAntiSwallow('感谢关注，门店位置和预约说明都在主页置顶啦～');
      expect(clean.passed).toBe(true);
      expect(clean.hits).toEqual([]);
      expect(maskNicknameForLockedTrial('城西陈先生')).toBe('城***');
    });

    it('verifyAndSanitizePublicReply returns passed=true after anti-swallow auto-sanitization passes recheck (P0-3)', async () => {
      const dummyCtx = {
        traceId: 'trc_p03' as import('@lingshu/shared').TraceId,
        tenantId: 'tn_p03' as import('@lingshu/shared').TenantId,
        userId: 'usr_p03' as import('@lingshu/shared').UserId,
        role: 'tenant_owner' as const,
      };
      const res = await verifyAndSanitizePublicReply(dummyCtx, '加微信了解详细套餐');
      expect(res.passed).toBe(true);
      expect(res.blockedReasons).toEqual([]);
      expect(res.sanitizedHints.length).toBeGreaterThan(0);
      expect(res.finalText).not.toMatch(/微信|vx/i);

      const blocked = await verifyAndSanitizePublicReply(dummyCtx, '全网第一最低价', {
        async checkAndRewritePublicReply(_ctx, text) {
          return { passed: false, finalText: text, blockedReasons: ['绝对化用语'] };
        },
      });
      expect(blocked.passed).toBe(false);
      expect(blocked.blockedReasons).toContain('绝对化用语');
    });
  });

  describe('local IP matching & nickname soft attribution (FR-02 / FR-06)', () => {
    it('normalizes IP location and matches multi-store candidates', () => {
      expect(normalizeIpLocation('IP属地：浙江省')).toBe('浙江');
      expect(isLocalIpMatch('IP属地：上海市', { city: '上海', province: '上海市' })).toBe(true);
      expect(isLocalIpMatch('IP属地：广东', { city: '深圳', province: '广东省' })).toBe(true);
      expect(isLocalIpMatch('IP属地：北京', { city: '上海', province: '上海' })).toBe(false);

      const storeA = 'st_sh' as StoreId;
      const storeB = 'st_hz' as StoreId;
      expect(
        matchStoreByIpLocation('IP属地：浙江', [
          { storeId: storeA, city: '上海', province: '上海' },
          { storeId: storeB, city: '杭州', province: '浙江' },
        ]),
      ).toBe(storeB);
    });

    it('matches similar nicknames ignoring emojis and avoids 1-char false positives', () => {
      expect(normalizeNickname('🌸林小姐_SH!!')).toBe('林小姐sh');
      expect(isSoftAttributionMatch('林小姐✨', '林小姐')).toBe(true);
      expect(computeNicknameSimilarity('城西陈先生', '城西陈先生A')).toBeGreaterThanOrEqual(0.75);
      expect(isSoftAttributionMatch('王', '王小明')).toBe(false);
    });
  });
});
