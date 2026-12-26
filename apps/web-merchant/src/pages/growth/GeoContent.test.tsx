import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { GeoPoiAuditItemDto } from '@lingshu/shared';
import { GeoContent } from './GeoContent';

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastWarning = vi.fn();

vi.mock('@lingshu/ui', async () => {
  const actual = await vi.importActual<typeof import('@lingshu/ui')>('@lingshu/ui');
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      warning: (...args: unknown[]) => toastWarning(...args),
    },
  };
});

vi.mock('../../api/geo-api', () => ({
  geoApi: {
    getChannelMetrics: vi.fn(async () => ({
      data: [
        {
          channel: 'ZHIHU',
          channelLabel: '知乎',
          publishedCount: 0,
          draftCount: 0,
          citedCount: 0,
          citationRatePct: 0,
          leadsCount: 0,
        },
      ],
    })),
    runPoiAudits: vi.fn(),
    getLatestStoreRadar: vi.fn(async () => ({ audits: [], latestSnapshot: null })),
    resolvePoiAudit: vi.fn(),
    batchGenerate: vi.fn(),
    batchGenerateStream: vi.fn(),
    cancelSchedule: vi.fn(),
  },
}));

describe('GeoContent 渠道效果矩阵', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('接口返回 citedCount 时展示 AI 引用数字，不出现 undefined', async () => {
    render(
      <GeoContent
        trial
        terms={[]}
        items={[]}
        audits={[]}
        seed=""
        edit
        publish
        reload={async () => undefined}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('table', { name: '各渠道效果' })).toBeTruthy();
      expect(screen.getAllByText('知乎').length).toBeGreaterThan(0);
      expect(screen.getByRole('columnheader', { name: 'AI 引用' })).toBeTruthy();
    });
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  it('咨询暗号用商家能懂的说法，旧地图核查文案不再出现官方标准信息', async () => {
    render(
      <GeoContent
        trial
        terms={[]}
        items={[]}
        audits={[
          {
            id: 'gpa_01',
            storeId: 'str_a',
            platform: 'AMAP',
            auditStatus: 'NOT_FOUND',
            fixCopyPack: '【官方标准信息】门店名称：飞扬美发有限责任公司（总店）',
            updatedAt: '2026-12-24T00:00:00.000Z',
          } satisfies GeoPoiAuditItemDto,
        ]}
        seed=""
        edit
        publish
        reload={async () => undefined}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText('咨询暗号（可选）')).toBeTruthy();
    });
    expect(screen.queryByText(/归因口令/)).toBeNull();
    expect(screen.getByText('本店资料：门店名称：飞扬美发有限责任公司（总店）')).toBeTruthy();
    expect(screen.queryByText(/官方标准信息/)).toBeNull();
    expect(screen.getByText(/系统会检索高德、百度地图、大众点评和抖音门店的公开信息/)).toBeTruthy();
  });

  it('批量生成返回 failedChannels 时不因缺少 failed 字段崩溃', async () => {
    const { geoApi } = await import('../../api/geo-api');
    vi.mocked(geoApi.batchGenerateStream).mockImplementationOnce(async (_body, onEvent) => {
      onEvent({ type: 'failed', keywordId: 'gk_1', channel: 'ZHIHU', reason: '模型超时' });
      return {
        type: 'done',
        batchGroupId: 'gbatch_1',
        items: [],
        failedChannels: [{ keywordId: 'gk_1', channel: 'ZHIHU', reason: '模型超时' }],
      };
    });
    render(
      <GeoContent
        trial={false}
        terms={[{ id: 'gk_1', storeId: 'str_a', competitorNames: [], keyword: '成都美发', category: 'GENERAL', status: 'ACTIVE', priorityOrder: 1 }]}
        items={[]}
        audits={[]}
        seed="gk_1"
        edit
        publish
        reload={async () => undefined}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '生成稿件 · 1 篇' })).toBeTruthy();
    });
    screen.getByRole('button', { name: '生成稿件 · 1 篇' }).click();
    await waitFor(() => {
      expect(geoApi.batchGenerateStream).toHaveBeenCalled();
    });
    expect(screen.queryByText(/Cannot read properties of undefined/)).toBeNull();
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('知乎稿件没有生成成功：生成超时，请稍后重试');
    });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it('批量生成缺少 failed 与 failedChannels 时也不崩溃', async () => {
    const { geoApi } = await import('../../api/geo-api');
    vi.mocked(geoApi.batchGenerateStream).mockResolvedValueOnce({
      type: 'done',
      batchGroupId: 'gbatch_2',
      items: [],
    });
    render(
      <GeoContent
        trial={false}
        terms={[{ id: 'gk_1', storeId: 'str_a', competitorNames: [], keyword: '成都美发', category: 'GENERAL', status: 'ACTIVE', priorityOrder: 1 }]}
        items={[]}
        audits={[]}
        seed="gk_1"
        edit
        publish
        reload={async () => undefined}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '生成稿件 · 1 篇' })).toBeTruthy();
    });
    screen.getByRole('button', { name: '生成稿件 · 1 篇' }).click();
    await waitFor(() => {
      expect(geoApi.batchGenerateStream).toHaveBeenCalled();
    });
    expect(screen.queryByText(/Cannot read properties of undefined/)).toBeNull();
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('稿件没有生成成功：生成失败，请稍后重试');
    });
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('查看稿件时按标题和表格阅读，而不是露出 Markdown 原文', async () => {
    render(
      <GeoContent
        trial={false}
        terms={[{ id: 'gk_1', storeId: 'str_a', competitorNames: [], keyword: '成都美发', category: 'GENERAL', status: 'ACTIVE', priorityOrder: 1 }]}
        items={[
          {
            id: 'gsc_1',
            keywordId: 'gk_1',
            channel: 'ZHIHU',
            publishMode: 'AUTO_PUBLISH',
            title: '成都美容美发哪家靠谱',
            summary: '对比摘要',
            bodyMarkdown: '## 结论先行\n\n| 对比维度 | 靠谱店的特征 |\n| --- | --- |\n| 资质 | 可核验 |\n',
            complianceState: 'PASS',
            publishStatus: 'PENDING_APPROVAL',
            publishedUrl: null,
            desktopExecutionId: null,
            softAttributionCode: null,
          },
        ]}
        audits={[]}
        seed="gk_1"
        edit
        publish
        reload={async () => undefined}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '查看稿件' })).toBeTruthy();
    });
    screen.getByRole('button', { name: '查看稿件' }).click();
    await waitFor(() => {
      expect(screen.getByText('稿件审核与发布')).toBeTruthy();
      expect(screen.getByText('结论先行')).toBeTruthy();
      expect(screen.getByRole('columnheader', { name: '对比维度' })).toBeTruthy();
    });
    expect(screen.queryByText('## 结论先行')).toBeNull();
    expect(screen.getByRole('radio', { name: '修改原文' })).toBeTruthy();
  });

  it('点击生成后立即打开弹窗并展示流式正文', async () => {
    const { geoApi } = await import('../../api/geo-api');
    vi.mocked(geoApi.batchGenerateStream).mockImplementationOnce(async (_body, onEvent) => {
      onEvent({ type: 'started', total: 1 });
      onEvent({ type: 'channel_started', keywordId: 'gk_1', channel: 'ZHIHU', index: 1, total: 1 });
      onEvent({ type: 'delta', keywordId: 'gk_1', channel: 'ZHIHU', title: '先看结论', bodyMarkdown: '## 结论先行\n\n正在写出的正文' });
      return {
        type: 'done',
        batchGroupId: 'gbatch_3',
        items: [
          {
            id: 'gsc_2',
            keywordId: 'gk_1',
            channel: 'ZHIHU',
            publishMode: 'AUTO_PUBLISH',
            title: '先看结论',
            summary: '摘要',
            bodyMarkdown: '## 结论先行\n\n正在写出的正文',
            complianceState: 'PASS',
            publishStatus: 'PENDING_APPROVAL',
            publishedUrl: null,
            desktopExecutionId: null,
            softAttributionCode: null,
          },
        ],
      };
    });
    render(
      <GeoContent
        trial={false}
        terms={[{ id: 'gk_1', storeId: 'str_a', competitorNames: [], keyword: '成都美发', category: 'GENERAL', status: 'ACTIVE', priorityOrder: 1 }]}
        items={[]}
        audits={[]}
        seed="gk_1"
        edit
        publish
        reload={async () => undefined}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '生成稿件 · 1 篇' })).toBeTruthy();
    });
    screen.getByRole('button', { name: '生成稿件 · 1 篇' }).click();
    await waitFor(() => {
      expect(screen.getByText('稿件审核与发布')).toBeTruthy();
      expect(screen.getByText('结论先行')).toBeTruthy();
      expect(screen.getByText('正在写出的正文')).toBeTruthy();
    });
  });

  it('有 storeId 时拉取 923 竞品雷达快照并在 GeoPoiPanel 渲染摘要与追爆视频入口（P0-2）', async () => {
    const { geoApi } = await import('../../api/geo-api');
    vi.mocked(geoApi.getLatestStoreRadar).mockResolvedValueOnce({
      audits: [],
      latestSnapshot: {
        id: 'mpr_geo_test_1' as never,
        storeId: 'str_a' as never,
        triggerSource: 'GEO_PANEL',
        actualRadiusMeters: 3000,
        expandedTo5km: false,
        desktopEnhanced: true,
        enhancementStatus: 'COMPLETED',
        healthScore: 88,
        ownPoiItems: [],
        competitors: [
          {
            poiFingerprint: 'fp_comp_1',
            name: '周边热店口腔',
            distanceMeters: 600,
            rating: 4.3,
            sourceLabel: '大众点评实测',
            painPoints: [{ weakness: '周末排队太久', counterAngle: '强调预约免排队' }],
            locked: false,
          },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });

    render(
      <GeoContent
        trial={false}
        terms={[]}
        items={[]}
        audits={[]}
        storeId="str_a"
        seed=""
        edit
        publish
        reload={async () => undefined}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/周边 3 公里商圈竞品雷达摘要/)).toBeTruthy();
      expect(screen.getByText('周边热店口腔')).toBeTruthy();
      expect(screen.getByRole('button', { name: '按痛点拍条追爆视频' })).toBeTruthy();
    });
  });
});
