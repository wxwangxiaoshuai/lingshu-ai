import { describe, expect, it } from 'vitest';
import {
  calculateAggregateEngagementRate,
  canTransitionPublishItem,
  deriveParentTaskStatus,
  estimateSpokenDurationSec,
} from './publish-state-machine.js';
import { checkCrossPlatformDifferentiation } from './differentiation.js';
import { mergeLatestMetricsSnapshot, resolveRecoveryWindows } from './metrics-window.js';
import {
  evaluateBenchmarkHighPotential,
  evaluateKeywordHighPotential,
  type EngagementSample,
} from './radar-scoring.js';
import { computeContentSnapshotHash, computeTargetSnapshotHash } from './snapshot-hash.js';
import type { DesktopSlotId } from '@lingshu/shared';

describe('Feature 931 pure domain logic (AC-19/20/23/24/31/32/33)', () => {
  it('AC-24: evaluates benchmark high potential with integer math and strict sample checks', () => {
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const peers: EngagementSample[] = Array.from({ length: 5 }, (_, idx) => ({
      workId: `w_${idx}`,
      authorId: 'auth_1',
      publishedAtMs: now - (idx + 1) * 24 * 3_600_000,
      likes: 60,
      collects: 20,
      comments: 20, // 每条 100，均值 100
    }));

    const mkCand = (score: number): EngagementSample => ({
      workId: 'w_cand',
      authorId: 'auth_1',
      publishedAtMs: now,
      likes: score,
      collects: 0,
      comments: 0,
    });

    expect(evaluateBenchmarkHighPotential(mkCand(199), peers, 'STANDARD').isHighPotential).toBe(false);
    expect(evaluateBenchmarkHighPotential(mkCand(200), peers, 'STANDARD').isHighPotential).toBe(true);
    expect(evaluateBenchmarkHighPotential(mkCand(150), peers, 'LOOSE').isHighPotential).toBe(true);
    expect(evaluateBenchmarkHighPotential(mkCand(299), peers, 'STRICT').isHighPotential).toBe(false);
    expect(evaluateBenchmarkHighPotential(mkCand(300), peers, 'STRICT').isHighPotential).toBe(true);
    // 样本不足 5 条
    expect(evaluateBenchmarkHighPotential(mkCand(500), peers.slice(0, 4), 'LOOSE').isHighPotential).toBe(false);
    // 匿名或缺失字段
    expect(
      evaluateBenchmarkHighPotential({ ...mkCand(500), authorId: null }, peers, 'LOOSE').isHighPotential,
    ).toBe(false);
    expect(
      evaluateBenchmarkHighPotential({ ...mkCand(500), comments: null }, peers, 'LOOSE').isHighPotential,
    ).toBe(false);
  });

  it('AC-31: evaluates keyword high potential with hot list and independent origin verification', () => {
    expect(
      evaluateKeywordHighPotential({
        hasVerifiableUrlAndTime: true,
        publishedWithin7d: true,
        industryMatched: true,
        keywordMatched: true,
        onPublicHotList: true,
        distinctIndependentOrigins: 1,
      }).isHighPotential,
    ).toBe(true);

    expect(
      evaluateKeywordHighPotential({
        hasVerifiableUrlAndTime: true,
        publishedWithin7d: true,
        industryMatched: true,
        keywordMatched: true,
        onPublicHotList: false,
        distinctIndependentOrigins: 2,
      }).isHighPotential,
    ).toBe(true);

    expect(
      evaluateKeywordHighPotential({
        hasVerifiableUrlAndTime: true,
        publishedWithin7d: true,
        industryMatched: true,
        keywordMatched: true,
        onPublicHotList: false,
        distinctIndependentOrigins: 1,
      }).isHighPotential,
    ).toBe(false);
  });

  it('AC-33: blocks near-identical cross-platform copy including case/token/1-char bypasses', () => {
    const base = {
      opening: '千万别乱花钱做种植牙，今天店长带你算清真实成本',
      body: '我们静安店采用数字化导板种植，全程透明报价无隐形消费，术前免费拍片出方案',
      cta: '评论区扣666或私信领取本周免费拍片名额',
    };
    // 仅换平台名/大小写暗号与 1 个语气词 -> 必须拦截
    const bypass = checkCrossPlatformDifferentiation([
      { draftId: 'd1', platform: 'douyin', sections: base, stripTokens: ['抖音', 'CODE-A'] },
      {
        draftId: 'd2',
        platform: 'xiaohongshu',
        sections: {
          opening: `${base.opening}呀`,
          body: `${base.body}！`,
          cta: `${base.cta} code-a 小红书`,
        },
        stripTokens: ['小红书', 'CODE-A'],
      },
    ]);
    expect(bypass.ok).toBe(false);

    // 仅改 1 段仍拦截
    const oneChanged = checkCrossPlatformDifferentiation([
      { draftId: 'd1', platform: 'douyin', sections: base, stripTokens: [] },
      {
        draftId: 'd2',
        platform: 'xiaohongshu',
        sections: {
          opening: '探店实测：上海静安这家口腔诊所居然敢公开全部耗材进价',
          body: base.body,
          cta: base.cta,
        },
        stripTokens: [],
      },
    ]);
    expect(oneChanged.ok).toBe(false);

    // 实质改写 2 段通过
    const twoChanged = checkCrossPlatformDifferentiation([
      { draftId: 'd1', platform: 'douyin', sections: base, stripTokens: [] },
      {
        draftId: 'd2',
        platform: 'xiaohongshu',
        sections: {
          opening: '姐妹们避坑！整理了上海种植牙选医院最关键的 3 个自检清单',
          body: '先看医生执业年限，再查植体防伪溯源码，最后确认术后质保协议是否写进合同',
          cta: base.cta,
        },
        stripTokens: [],
      },
    ]);
    expect(twoChanged.ok).toBe(true);
  });

  it('AC-32 & AC-20: merges recovery windows with 24h grace and handles out-of-order / downward metrics', () => {
    const pub = Date.UTC(2026, 11, 20, 0, 0, 0);
    // 80h 离线恢复：仅补 72H，24H 标 SKIPPED
    const r80 = resolveRecoveryWindows(pub, pub + 80 * 3_600_000, new Set());
    expect(r80.toCollect).toBe('72H');
    expect(r80.toSkip).toEqual(['24H']);

    // 96h 恰过 72H 宽限（左闭右开）：跳过 24H/72H，等待 168H
    const r96 = resolveRecoveryWindows(pub, pub + 96 * 3_600_000, new Set());
    expect(r96.toCollect).toBeNull();
    expect(r96.toSkip).toEqual(['24H', '72H']);
    expect(r96.nextDueWindow).toBe('168H');

    // 192h 停采
    const r192 = resolveRecoveryWindows(pub, pub + 192 * 3_600_000, new Set());
    expect(r192.toCollect).toBeNull();
    expect(r192.toSkip).toEqual(['24H', '72H', '168H']);

    // 乱序/下修/缺失不覆盖/零值覆盖
    const m72 = mergeLatestMetricsSnapshot(null, {
      impressions: null,
      plays: 150,
      likes: 10,
      collects: 5,
      comments: 2,
      shares: 1,
      collectedAtMs: pub + 72 * 3_600_000,
      revision: 2,
    });
    expect(m72.effective.plays).toBe(150);
    // 迟到 48h 不回退
    const late48 = mergeLatestMetricsSnapshot(m72.effective, {
      impressions: null,
      plays: 120,
      likes: 8,
      collects: 4,
      comments: 1,
      shares: 0,
      collectedAtMs: pub + 48 * 3_600_000,
      revision: 3,
    });
    expect(late48.updated).toBe(false);
    expect(late48.effective.plays).toBe(150);
    // 下修到 140
    const down = mergeLatestMetricsSnapshot(m72.effective, {
      impressions: null,
      plays: 140,
      likes: null,
      collects: 0,
      comments: null,
      shares: null,
      collectedAtMs: pub + 80 * 3_600_000,
      revision: 4,
    });
    expect(down.updated).toBe(true);
    expect(down.effective.plays).toBe(140);
    expect(down.effective.likes).toBe(10); // 缺失不覆盖
    expect(down.effective.collects).toBe(0); // 0 为有效值覆盖
  });

  it('AC-19 & AC-23: validates conservative state machine, parent status and ROI rate calculation', () => {
    expect(canTransitionPublishItem('DISPATCHING', 'NEEDS_RECONCILE')).toBe(true);
    expect(canTransitionPublishItem('FAILED', 'DISPATCHING', { failureConfirmedUnsubmitted: false })).toBe(false);
    expect(canTransitionPublishItem('FAILED', 'DISPATCHING', { failureConfirmedUnsubmitted: true })).toBe(true);
    expect(deriveParentTaskStatus(['PUBLISHED', 'FAILED', 'NEEDS_RECONCILE'])).toBe('NEEDS_RECONCILE');
    expect(deriveParentTaskStatus(['PUBLISHED', 'FAILED'])).toBe('PARTIAL_SUCCESS');

    // (10 + 10) / (100 + 300) = 0.05，零曝光作品被排除
    const rate = calculateAggregateEngagementRate([
      { isVideo: true, plays: 100, impressions: null, likes: 5, collects: 3, comments: 2, shares: 0 },
      { isVideo: false, plays: null, impressions: 300, likes: 6, collects: 2, comments: 1, shares: 1 },
      { isVideo: false, plays: null, impressions: 0, likes: 99, collects: 0, comments: 0, shares: 0 },
    ]);
    expect(rate).toBe(0.05);
    expect(calculateAggregateEngagementRate([{ isVideo: true, plays: 0, impressions: 0, likes: 0, collects: 0, comments: 0, shares: 0 }])).toBeNull();

    // 两层哈希与时长预估
    const cHash = computeContentSnapshotHash({
      title: '标题',
      bodyText: '正文',
      sections: { opening: '开场', body: '主体', cta: '引导' },
      hashtags: ['#标签'],
      storyboard: [],
      videoPack: {},
    });
    const t1 = computeTargetSnapshotHash({
      contentSnapshotHash: cHash,
      platform: 'douyin',
      accountSlotId: 'dslot_1' as DesktopSlotId,
      scheduledAt: null,
    });
    const t2 = computeTargetSnapshotHash({
      contentSnapshotHash: cHash,
      platform: 'douyin',
      accountSlotId: 'dslot_2' as DesktopSlotId,
      scheduledAt: null,
    });
    expect(t1).not.toBe(t2);
    expect(estimateSpokenDurationSec([{ spokenText: '一'.repeat(275) }])).toBeGreaterThan(60);
  });
});
