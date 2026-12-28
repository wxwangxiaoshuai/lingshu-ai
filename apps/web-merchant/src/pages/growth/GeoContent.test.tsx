import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { GeoKeywordItemDto, GeoSyndicateItemDto } from '@lingshu/shared';
import { GeoContent } from './GeoContent';
import {
  applyStreamEventToSlots,
  buildBatchDispatchItems,
  summarizeBatchDispatchResult,
  type GeoStudioVariantState,
} from './useGeoContentStudio';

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
          publishedCount: 3,
          draftCount: 1,
          citedCount: 2,
          citationRatePct: 66,
          leadsCount: 4,
        },
      ],
    })),
    getTenantPlaybook: vi.fn(async () => ({
      data: {
        id: 'ten_1',
        name: '飞扬美发',
        industry: 'LOCAL_LIFE',
        industryLabel: '本地生活',
        subIndustry: null,
        subIndustryLabel: null,
        canEditIndustry: true,
        playbook: {
          displayName: '美业门店',
          recommendedChannels: ['ZHIHU', 'XIAOHONGSHU'],
          contentAngleHints: [],
          antiDiversionStrict: false,
        },
      },
    })),
    batchGenerateStream: vi.fn(),
    batchDispatch: vi.fn(async () => ({
      data: {
        dispatched: [{ contentId: 'gsc_1', executionId: 'exe_1', status: 'DISPATCHING' }],
        scheduled: [],
        queuedOffline: [],
        failed: [],
      },
    })),
    listSyndicate: vi.fn(async () => ({ data: [] })),
    publicationCode: vi.fn(async () => ({
      data: {
        downloadUrl: 'https://cdn.example.com/qr.png',
        expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
      },
    })),
    refreshVerifyMedia: vi.fn(async () => ({ data: {} })),
    cancel: vi.fn(async () => ({ data: {} })),
    cancelSchedule: vi.fn(),
    publish: vi.fn(async () => ({ data: { content: {} } })),
    updateVariant: vi.fn(),
    submitBacklink: vi.fn(),
  },
}));

const sampleTerm: GeoKeywordItemDto = {
  id: 'gk_1',
  storeId: 'str_a',
  keyword: '春熙路哪家美发店好',
  category: 'GENERAL',
  status: 'ACTIVE',
  priorityOrder: 1,
  competitorNames: [],
};

const sampleItem: GeoSyndicateItemDto = {
  id: 'gsc_1',
  keywordId: 'gk_1',
  channel: 'ZHIHU',
  publishMode: 'AUTO_DRAFT',
  title: '春熙路高口碑理发店实测',
  summary: '真实体验分享',
  bodyMarkdown: '正文内容',
  complianceState: 'PASS',
  publishStatus: 'DRAFT',
  publishedUrl: null,
  desktopExecutionId: null,
  softAttributionCode: null,
  updatedAt: '2026-12-28T00:00:00.000Z',
};

describe('GeoContent 精简汇总条与统一多平台创作审稿弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('首屏展示 1 行汇总条与文章列表，点击「看每个平台的效果 →」弹出明细表', async () => {
    render(
      <MemoryRouter>
        <GeoContent
          trial={false}
          terms={[sampleTerm]}
          items={[sampleItem]}
          storeId="str_a"
          days="30"
          edit
          publish
          reload={async () => undefined}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/累计已发/)).toBeTruthy();
      expect(screen.getByText('春熙路高口碑理发店实测')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '看每个平台的效果 →' }));
    expect(await screen.findByRole('table', { name: '各平台效果明细' })).toBeTruthy();
    expect(screen.getByText('已被 AI 引用')).toBeTruthy();
  });

  it('打开「帮我写新文章」自动拉取同行推荐平台并高亮推荐标签', async () => {
    render(
      <MemoryRouter>
        <GeoContent
          trial={false}
          terms={[sampleTerm]}
          items={[]}
          storeId="str_a"
          days="30"
          edit
          publish
          reload={async () => undefined}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '帮我写新文章' }));
    expect(await screen.findByText(/美业门店/)).toBeTruthy();
    expect(screen.getAllByText('同行最容易被 AI 引用').length).toBeGreaterThan(0);
    expect(screen.getAllByText('防限流不留电话').length).toBeGreaterThan(0);
  });

  it('多平台流式生成按 keywordId:channel 独立归档，不覆盖前一篇，失败槽位不可勾选', () => {
    const base: Record<string, GeoStudioVariantState> = {
      'gk_1:ZHIHU': {
        key: 'gk_1:ZHIHU',
        keywordId: 'gk_1',
        channel: 'ZHIHU',
        status: 'pending',
        streamTitle: '',
        streamBody: '',
        checked: false,
        publishMode: 'AUTO_DRAFT',
      },
      'gk_1:XIAOHONGSHU': {
        key: 'gk_1:XIAOHONGSHU',
        keywordId: 'gk_1',
        channel: 'XIAOHONGSHU',
        status: 'pending',
        streamTitle: '',
        streamBody: '',
        checked: false,
        publishMode: 'AUTO_DRAFT',
      },
    };
    const afterZhihu = applyStreamEventToSlots(base, { type: 'item', item: sampleItem });
    const afterXhsFail = applyStreamEventToSlots(afterZhihu, {
      type: 'failed',
      keywordId: 'gk_1',
      channel: 'XIAOHONGSHU',
      reason: '模型超时',
    });

    expect(afterXhsFail['gk_1:ZHIHU']?.status).toBe('ready');
    expect(afterXhsFail['gk_1:ZHIHU']?.checked).toBe(true);
    expect(afterXhsFail['gk_1:ZHIHU']?.item?.title).toBe('春熙路高口碑理发店实测');
    expect(afterXhsFail['gk_1:XIAOHONGSHU']?.status).toBe('failed');
    expect(afterXhsFail['gk_1:XIAOHONGSHU']?.checked).toBe(false);
  });

  it('批量派发在预约模式下自动剥离 MANUAL_PACK 的 scheduleAt，并正确汇总四数组回执', () => {
    const slots: GeoStudioVariantState[] = [
      {
        key: 'gk_1:ZHIHU',
        keywordId: 'gk_1',
        channel: 'ZHIHU',
        status: 'ready',
        streamTitle: '知乎',
        streamBody: '正文',
        item: { ...sampleItem, id: 'gsc_zhihu', channel: 'ZHIHU' },
        checked: true,
        publishMode: 'AUTO_PUBLISH',
      },
      {
        key: 'gk_1:MANUAL_PACK',
        keywordId: 'gk_1',
        channel: 'MANUAL_PACK',
        status: 'ready',
        streamTitle: '人工包',
        streamBody: '正文',
        item: { ...sampleItem, id: 'gsc_manual', channel: 'MANUAL_PACK' },
        checked: true,
        publishMode: 'MANUAL_COPY_PACK',
      },
    ];
    const items = buildBatchDispatchItems(slots, {
      draftOnly: false,
      scheduleAt: '2026-12-29T02:00:00.000Z',
    });
    expect(items).toEqual([
      { contentId: 'gsc_zhihu', publishMode: 'AUTO_PUBLISH', scheduleAt: '2026-12-29T02:00:00.000Z' },
      { contentId: 'gsc_manual', publishMode: 'MANUAL_COPY_PACK' },
    ]);

    const summary = summarizeBatchDispatchResult(
      {
        dispatched: [{ contentId: 'gsc_manual', executionId: 'e1', status: 'APPROVED' }],
        scheduled: [{ contentId: 'gsc_zhihu', scheduledAt: '2026-12-29T02:00:00.000Z', scheduleNonce: 'n1' }],
        queuedOffline: [],
        failed: [{ contentId: 'gsc_x', code: 'ERR', message: 'TIMEOUT' }],
      },
      true,
    );
    expect(summary.tone).toBe('warning');
    expect(summary.message).toContain('已发起 1 篇');
    expect(summary.message).toContain('已预约 1 篇');
    expect(summary.message).toContain('失败 1 篇');
    expect(summary.message).toContain('人工图文包已立即准备好可直接复制');
  });

  it('C-01 回归：公众号群发派发后刷新为 NEED_HUMAN 时弹窗保持打开并原位展示扫码确认码', async () => {
    const { geoApi } = await import('../../api/geo-api');
    const wechatItem: GeoSyndicateItemDto = {
      ...sampleItem,
      id: 'gsc_wx_1',
      channel: 'WECHAT_MP',
      publishMode: 'WECHAT_DRAFT_ONLY',
      title: '春熙路理发店真实评测',
    };
    vi.mocked(geoApi.listSyndicate).mockResolvedValueOnce({
      data: [
        {
          ...wechatItem,
          publishMode: 'WECHAT_MASS_SEND',
          publishStatus: 'NEED_HUMAN',
          desktopExecutionId: 'dexec_wx_99',
        },
      ],
    });

    render(
      <MemoryRouter>
        <GeoContent
          trial={false}
          terms={[sampleTerm]}
          items={[wechatItem]}
          storeId="str_a"
          days="30"
          edit
          publish
          reload={async () => undefined}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '看看并发布' }));
    expect(await screen.findByText('审阅并发布文章')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /正式群发/ }));
    fireEvent.click(screen.getByRole('button', { name: /一键全部发布/ }));

    await waitFor(() => {
      expect(geoApi.batchDispatch).toHaveBeenCalledTimes(1);
      expect(geoApi.publicationCode).toHaveBeenCalledWith('dexec_wx_99');
    });
    // 弹窗保持打开并原位渲染扫码图
    expect(screen.getByText('审阅并发布文章')).toBeTruthy();
    expect(await screen.findByAltText('公众号管理员本次群发确认码')).toBeTruthy();
  });

  it('TRIAL 分流：体验版审稿态点「核准图文包」走单条 publish(MANUAL_COPY_PACK) 且不调 batchDispatch', async () => {
    const { geoApi } = await import('../../api/geo-api');
    vi.mocked(geoApi.publish).mockResolvedValueOnce({
      data: { content: { ...sampleItem, publishStatus: 'APPROVED' } },
    });

    render(
      <MemoryRouter>
        <GeoContent
          trial
          terms={[sampleTerm]}
          items={[sampleItem]}
          storeId="str_a"
          days="30"
          edit
          publish
          reload={async () => undefined}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '看看并发布' }));
    fireEvent.click(await screen.findByRole('button', { name: '核准图文包' }));

    await waitFor(() => {
      expect(geoApi.publish).toHaveBeenCalledWith(
        'gsc_1',
        expect.objectContaining({ publishMode: 'MANUAL_COPY_PACK' }),
      );
    });
    expect(geoApi.batchDispatch).not.toHaveBeenCalled();
  });

  it('C-04 回归：弹窗打开期间父级 terms 刷新不重置勾选状态，且重复打开复用 playbook 缓存', async () => {
    const { geoApi } = await import('../../api/geo-api');
    const secondTerm: GeoKeywordItemDto = { ...sampleTerm, id: 'gk_2', keyword: '太古里染发哪家好' };

    const { rerender } = render(
      <MemoryRouter>
        <GeoContent
          trial={false}
          terms={[sampleTerm, secondTerm]}
          items={[]}
          storeId="str_a"
          days="30"
          edit
          publish
          reload={async () => undefined}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '帮我写新文章' }));
    expect(await screen.findByText(/美业门店/)).toBeTruthy();
    expect(geoApi.getTenantPlaybook).toHaveBeenCalledTimes(1);

    // 勾选第二个问题
    fireEvent.click(screen.getByRole('checkbox', { name: '太古里染发哪家好' }));
    expect(screen.getByText(/已选 2 个问题/)).toBeTruthy();

    // 父级刷新传入新引用数组，不应重置已勾选问题
    rerender(
      <MemoryRouter>
        <GeoContent
          trial={false}
          terms={[{ ...sampleTerm }, { ...secondTerm }]}
          items={[]}
          storeId="str_a"
          days="30"
          edit
          publish
          reload={async () => undefined}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/已选 2 个问题/)).toBeTruthy();

    // 关闭后再打开，复用缓存不重复请求 getTenantPlaybook
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '帮我写新文章' }));
    await waitFor(() => {
      expect(screen.getByText('写文章抢 AI 推荐')).toBeTruthy();
    });
    expect(geoApi.getTenantPlaybook).toHaveBeenCalledTimes(1);
  });
});
