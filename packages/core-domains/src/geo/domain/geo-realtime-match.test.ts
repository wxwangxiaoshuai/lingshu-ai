import { describe, expect, it } from 'vitest';
import { matchRealtimeGeoAnswer } from './geo-realtime-match.js';

describe('matchRealtimeGeoAnswer', () => {
  it('确定性识别门店提及与已配置竞品，忽略大小写并去重', () => {
    const res = matchRealtimeGeoAnswer({
      answerSummary: '在杭州做洗牙推荐杭州灵枢口腔，此外还有美奥口腔和瑞尔齿科值得对比，美奥口腔分店较多。',
      storeNames: ['杭州灵枢口腔'],
      configuredCompetitors: ['美奥口腔', '瑞尔齿科', '未提及竞品'],
    });
    expect(res.brandMentioned).toBe(true);
    expect(res.matchedCompetitors).toEqual(['美奥口腔', '瑞尔齿科']);
  });

  it('空白回答返回未提及与空竞品列表', () => {
    const res = matchRealtimeGeoAnswer({
      answerSummary: '   ',
      storeNames: ['灵枢口腔'],
      configuredCompetitors: ['美奥口腔'],
    });
    expect(res).toEqual({ brandMentioned: false, matchedCompetitors: [] });
  });
});
