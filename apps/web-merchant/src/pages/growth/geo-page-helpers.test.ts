import { describe, expect, it } from 'vitest';
import {
  buildGeoConciergePrompt,
  citedCountOf,
  computeActionGuide,
  computeAnchorCompleteness,
  displayFact,
  displayPoiCopy,
  isFirstTimeEmpty,
  keywordMentionState,
  normalizeChannelMetrics,
  publishBlockReason,
  readableSyndicateFailReason,
  summarizeSyndicateGenerate,
} from './geo-page-helpers';
import type { GeoAnchorPageItemDto } from '@lingshu/shared';

describe('GEO 页面展示辅助', () => {
  it('渠道矩阵读取 citedCount，避免把缺失的 aiCitedCount 渲染成 undefined', () => {
    expect(citedCountOf({ citedCount: 3 })).toBe(3);
    expect(citedCountOf({ aiCitedCount: 2 })).toBe(2);
    expect(citedCountOf({})).toBe(0);
    expect(normalizeChannelMetrics([{ channel: 'ZHIHU', publishedCount: 0, leadsCount: 0 }])[0]?.citedCount).toBe(0);
  });

  it('空资料显示未填写，上线阻断给出下一步', () => {
    expect(displayFact('')).toBe('未填写');
    expect(displayFact('成都')).toBe('成都');
    const page = {
      adminForceOffline: false,
      factsComplete: true,
      complianceState: 'PENDING',
    } as GeoAnchorPageItemDto;
    expect(publishBlockReason(page)).toBe('请先保存资料并完成内容安全检查');
  });

  it('旧地图核查文案不再把本店资料说成官方标准信息', () => {
    expect(displayPoiCopy('【官方标准信息】门店名称：飞扬美发')).toBe('本店资料：门店名称：飞扬美发');
    expect(displayPoiCopy('本店资料：门店名称：飞扬美发')).toBe('本店资料：门店名称：飞扬美发');
    expect(displayPoiCopy(null)).toBe('');
  });

  it('渠道全部失败时给出可读错误，不提示生成成功', () => {
    expect(summarizeSyndicateGenerate({
      items: [],
      failedChannels: [{ channel: 'ZHIHU', reason: '路由策略 经营对话默认策略 当前无可用模型通道（全部熔断或未配置可用模型）' }],
    })).toEqual({
      tone: 'error',
      message: '知乎稿件没有生成成功：内容生成服务暂时不可用，请稍后重试',
    });
  });

  it('结构化输出失败不会被误判成合规拦截', () => {
    expect(readableSyndicateFailReason('模型结构化输出校验失败（L3 纠错后仍不合规）：JSON 语法错误')).toBe(
      '稿件格式没有整理成功，请再生成一次',
    );
  });

  it('正确判定 0 数据迎新态与行动指引优先级（名片 > 地图信息 > 未推荐问题）', () => {
    expect(isFirstTimeEmpty({ termsCount: 0, anchorsCount: 0, itemsCount: 0 })).toBe(true);
    expect(isFirstTimeEmpty({ termsCount: 1, anchorsCount: 0, itemsCount: 0 })).toBe(false);

    const g1 = computeActionGuide({
      anchor: { factsComplete: false, indexState: 'DRAFT', adminForceOffline: false } as GeoAnchorPageItemDto,
      mismatchPoiCount: 2,
      unmentionedKeywordCount: 3,
    });
    expect(g1.targetTab).toBe('anchors');
    expect(g1.secondaryTab).toBe('poi');

    const readyAnchor = { factsComplete: true, indexState: 'INDEXABLE', adminForceOffline: false } as GeoAnchorPageItemDto;
    const g2 = computeActionGuide({ anchor: readyAnchor, mismatchPoiCount: 1, unmentionedKeywordCount: 2 });
    expect(g2.targetTab).toBe('poi');
    expect(g2.secondaryTab).toBe('keywords');

    const g3 = computeActionGuide({ anchor: readyAnchor, mismatchPoiCount: 0, unmentionedKeywordCount: 2 });
    expect(g3.targetTab).toBe('keywords');

    const g4 = computeActionGuide({ anchor: readyAnchor, mismatchPoiCount: 0, unmentionedKeywordCount: 0 });
    expect(g4.tone).toBe('success');
    expect(g4.targetTab).toBe('syndicate');
    expect(buildGeoConciergePrompt('春熙路店', g3)).toContain('春熙路店');
  });

  it('正确判定问题推荐状态与名片资料完善度', () => {
    expect(keywordMentionState('k1', [])).toBe('unprobed');
    expect(keywordMentionState('k1', [
      { id: 'p1', keywordId: 'k1', engine: 'DOUBAO', status: 'SUCCEEDED', brandRank: null, brandMentioned: false, createdAt: '' },
    ])).toBe('unmentioned');
    expect(keywordMentionState('k1', [
      { id: 'p1', keywordId: 'k1', engine: 'DOUBAO', status: 'SUCCEEDED', brandRank: 2, brandMentioned: true, createdAt: '' },
    ])).toBe('mentioned');

    const comp = computeAnchorCompleteness({ storeName: '春熙路店', mainBusiness: '川菜', city: '成都' });
    expect(comp.filled).toBe(3);
    expect(comp.total).toBe(7);
    expect(comp.missing).toContain('详细地址');
  });
});
