import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  it('失败回答把结论放进标题区，空引用不再占正文', () => {
    render(<GeoProofModal proof={failed} onClose={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'AI 是这样回答的' })).toBeTruthy();
    expect(screen.getByText('暂未拿到有效回答')).toBeTruthy();
    expect(screen.getByText(/全网云端检索/)).toBeTruthy();
    expect(screen.getByText('未获得公开检索结果，请检查搜索服务配置后重试。')).toBeTruthy();
    expect(screen.queryByText('AI 引用的网站')).toBeNull();
    expect(screen.queryByText('顺带提到的同行')).toBeNull();
  });

  it('成功提及时展示位次、来源、引用页面与写文章直达按钮', () => {
    const onCompose = vi.fn();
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
        keywordId="kw_1"
        onCompose={onCompose}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText('已推荐本店')).toBeTruthy();
    expect(screen.getByText('推荐排在第 2 位')).toBeTruthy();
    expect(screen.getByText('AI 原话摘要')).toBeTruthy();
    expect(screen.getByText('dianping.com')).toBeTruthy();
    expect(screen.getByText('邻店造型')).toBeTruthy();
    expect(screen.getByRole('link', { name: '本地推荐 ↗' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '针对这个结果写文章抢推荐 →' }));
    expect(onCompose).toHaveBeenCalledWith('kw_1');
  });
});
