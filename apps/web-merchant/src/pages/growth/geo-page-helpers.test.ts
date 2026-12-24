import { describe, expect, it } from 'vitest';
import { citedCountOf, displayFact, displayPoiCopy, normalizeChannelMetrics, publishBlockReason, readableSyndicateFailReason, summarizeSyndicateGenerate } from './geo-page-helpers';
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
    expect(publishBlockReason(page)).toBe('请先保存资料并完成合规检查');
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
});
