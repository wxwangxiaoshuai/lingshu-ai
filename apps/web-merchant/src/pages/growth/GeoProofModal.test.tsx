import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { GeoProbeEvidenceDto } from '@lingshu/shared';
import { GeoProofModal } from './GeoProofModal';

afterEach(cleanup);

const failed: GeoProbeEvidenceDto = {
  id: 'prb_1',
  engine: 'CLOUD_OPEN_WEB',
  status: 'FAILED',
  brandMentioned: null,
  brandRank: null,
  answerSummary: '未获得公开检索结果，请检查搜索服务配置后重试。',
  competitorsMentioned: [],
  citedUrlsJson: [],
  citedDomains: [],
  screenshotCosKey: null,
  updatedAt: '2026-12-23T07:42:14.000Z',
};

describe('GeoProofModal', () => {
  it('失败存证把结论放进标题区，空引用不再占正文', () => {
    render(<GeoProofModal proof={failed} onClose={() => undefined} />);
    expect(screen.getByRole('dialog', { name: '搜店存证' })).toBeTruthy();
    expect(screen.getByText('尚未取得有效结果')).toBeTruthy();
    expect(screen.getByText(/全网云端检索/)).toBeTruthy();
    expect(screen.getByText('未获得公开检索结果，请检查搜索服务配置后重试。')).toBeTruthy();
    expect(screen.queryByText('引用来源')).toBeNull();
    expect(screen.queryByText('提及竞品')).toBeNull();
  });

  it('成功提及时展示位次、来源和引用页面', () => {
    render(
      <GeoProofModal
        proof={{
          ...failed,
          status: 'SUCCEEDED',
          brandMentioned: true,
          brandRank: 2,
          answerSummary: '飞扬美发适合做护理。',
          citedDomains: ['dianping.com'],
          competitorsMentioned: ['邻店造型'],
          citedUrlsJson: [{ title: '本地推荐', url: 'https://example.com/a', domain: 'example.com' }],
        }}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText('已提及本品牌')).toBeTruthy();
    expect(screen.getByText('推荐位次第 2 位')).toBeTruthy();
    expect(screen.getByText('AI 回答')).toBeTruthy();
    expect(screen.getByText('dianping.com')).toBeTruthy();
    expect(screen.getByText('邻店造型')).toBeTruthy();
    expect(screen.getByRole('link', { name: '本地推荐 ↗' })).toBeTruthy();
  });
});
