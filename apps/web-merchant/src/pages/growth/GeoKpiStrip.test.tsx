import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { GeoOverviewDto } from '@lingshu/shared';
import { GeoKpiStrip } from './GeoKpiStrip';

const report = {
  profileReady: true,
  keywordRoiRows: [],
  recentProbes: [],
  planCode: 'TRIAL',
  subscriptionStatus: 'ACTIVE',
  mentionRatePct: 0,
  activeKeywordCount: 0,
  maxIntentKeywords: 5,
  monthlyProbeUsed: 0,
  monthlyProbeLimit: 0,
  indexedAnchorCount: 0,
  maxIndexedStores: 0,
  crawlerHits30d: 0,
  geoLeadsCount: 0,
  geoWonDealAmountCents: null,
  allowFullRoiFunnel: false,
  downgradeGraceDeadlineAt: null,
} as GeoOverviewDto;

describe('GeoKpiStrip', () => {
  it('咨询和成交入口放在对应卡片内，并展示大白话指标与提及率环形图', () => {
    const onLeads = vi.fn();
    const onRoi = vi.fn();
    render(<GeoKpiStrip report={report} days="30" tab="keywords" onLeads={onLeads} onRoi={onRoi} />);
    expect(screen.getByText('AI 推荐到你的比例')).toBeTruthy();
    expect(screen.getByText('AI 来读过你名片')).toBeTruthy();
    expect(screen.getByRole('img', { name: '尚无有效推荐比例' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看咨询客户' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看套餐说明' })).toBeTruthy();
  });
});
