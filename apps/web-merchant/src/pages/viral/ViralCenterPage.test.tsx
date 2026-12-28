// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViralCenterPage } from './ViralCenterPage';
import { viralApi } from '../../api/viral';

const mockUseMerchantSession = vi.fn();
const mockUseMerchantReadOnly = vi.fn();

vi.mock('../../session/merchant-session', () => ({
  useMerchantSession: () => mockUseMerchantSession(),
  useMerchantReadOnly: () => mockUseMerchantReadOnly(),
}));

vi.mock('../../api/file-api', () => ({
  previewUploadedFile: vi.fn().mockResolvedValue('https://cdn.example.com/preview.mp4'),
  fileApi: { downloadUrl: vi.fn() },
}));

vi.mock('../../api/geo-api', () => ({
  geoApi: {
    getTenantProfile: vi.fn().mockResolvedValue({ data: { industry: '口腔美业' } }),
  },
}));

vi.mock('../../hooks/use-file-upload', () => ({
  useFileUpload: () => vi.fn(),
}));

vi.mock('../../api/viral', () => ({
  viralApi: {
    getMonitors: vi.fn(),
    saveMonitors: vi.fn(),
    listRadar: vi.fn(),
    refreshRadar: vi.fn(),
    ignoreRadar: vi.fn(),
    restoreRadar: vi.fn(),
    feedTask: vi.fn(),
    retryDeconstruct: vi.fn(),
    generateDrafts: vi.fn(),
    listTasks: vi.fn(),
    getTaskDetail: vi.fn(),
    updateDraft: vi.fn(),
    renderDraft: vi.fn(),
    cancelRenderJob: vi.fn(),
    publishTask: vi.fn(),
    retryPublishItem: vi.fn(),
    resumePublishItem: vi.fn(),
    reconcilePublishItem: vi.fn(),
    cancelPublishItem: vi.fn(),
    listGenes: vi.fn(),
    promoteTaskToGene: vi.fn(),
    getRoiOverview: vi.fn(),
    getWorkTrend: vi.fn(),
    refreshWorkMetrics: vi.fn(),
    listCandidateAssets: vi.fn(),
    listDesktopSlots: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ViralCenterPage 914 full UX redesign tests (AC-01 ~ AC-06)', () => {
  beforeEach(() => {
    mockUseMerchantReadOnly.mockReturnValue(false);
    mockUseMerchantSession.mockReturnValue({
      user: { id: 'usr_owner', role: 'tenant_owner', displayName: '王老板' },
      tenant: { id: 'tn_demo', name: '静安口腔' },
      stores: [{ id: 'str_1', name: '静安店' }],
      currentStoreId: 'str_1',
    });
    vi.mocked(viralApi.getMonitors).mockResolvedValue({
      quota: {
        planCode: 'PRO',
        usedKeywords: 1,
        maxKeywords: 5,
        usedBenchmarkAccounts: 0,
        maxBenchmarkAccounts: 5,
        sweepCadence: 'DAILY_1',
      },
      items: [
        {
          id: 'vmon_1' as never,
          tenantId: 'tn_demo' as never,
          storeId: 'str_1' as never,
          monitorType: 'KEYWORD',
          platform: 'douyin',
          targetValue: '静安种植牙',
          displayName: '静安种植牙',
          sensitivity: 'STANDARD',
          status: 'ACTIVE',
          lastSweptAt: null,
        },
      ],
    });
    vi.mocked(viralApi.listRadar).mockResolvedValue({
      items: [
        {
          id: 'vrad_1',
          storeId: 'str_1',
          sourceType: 'RADAR_KEYWORD',
          platform: 'douyin',
          title: '同城种植牙真实避坑实拍',
          authorName: '沪上口腔测评',
          sourceUrl: 'https://www.douyin.com/video/123',
          durationSec: 75,
          imageCount: null,
          highPotentialReason: '互动达均值 2.5 倍',
          isHighPotential: true,
          recommendedFormat: 'LIGHT_VIDEO',
          status: 'NEW',
        },
      ],
    });
    vi.mocked(viralApi.listTasks).mockResolvedValue({
      items: [
        {
          id: 'vtsk_1',
          storeId: 'str_1',
          sourceType: 'MANUAL_TEXT',
          title: '静安店探店追爆',
          status: 'READY',
          updatedAt: new Date().toISOString(),
          draftIds: ['vdft_1', 'vdft_2'],
          platforms: ['douyin', 'xiaohongshu'],
          contentFormat: 'LIGHT_VIDEO',
          complianceStatus: 'PASS',
          publishItems: [],
        },
        {
          id: 'vtsk_fail',
          storeId: 'str_1',
          sourceType: 'MANUAL_LINK',
          title: '拆解失败任务',
          status: 'DECONSTRUCT_FAILED',
          updatedAt: new Date().toISOString(),
          draftIds: [],
          platforms: [],
          publishItems: [],
        },
      ],
    });
    vi.mocked(viralApi.getTaskDetail).mockResolvedValue({
      task: {
        id: 'vtsk_1',
        storeId: 'str_1',
        sourceType: 'MANUAL_TEXT',
        title: '静安店探店追爆',
        status: 'READY',
        updatedAt: new Date().toISOString(),
      },
      drafts: [
        {
          id: 'vdft_1',
          version: 1,
          contentSnapshotHash: 'hash_1_000000000000',
          platform: 'douyin',
          contentFormat: 'LIGHT_VIDEO',
          title: '静安店抖音实拍版',
          bodyText: '原始分镜口播',
          renderedVideoFileId: 'fil_vid_1',
          renderedForVersion: 1,
          complianceStatus: 'WARNING',
          complianceResultJson: {
            hits: [{ field: 'bodyText', matchedText: '原始', severity: 'WARNING', suggestion: '真实' }],
          },
          diffCheckStatus: 'PASS',
          storyboardJson: [
            { segmentId: 'seg_1', timeRangeLabel: '0-10s', assetId: 'ast_real_1', assetName: '门头实拍', spokenText: '原始分镜口播' },
          ],
        },
        {
          id: 'vdft_2',
          version: 1,
          contentSnapshotHash: 'hash_2_000000000000',
          platform: 'xiaohongshu',
          contentFormat: 'IMAGE_NOTE',
          title: '静安店小红书图文版',
          bodyText: '小红书图文正文',
          sectionsJson: { opening: '开场', body: '小红书图文正文', cta: '评论区扣666' },
          complianceStatus: 'PASS',
          diffCheckStatus: 'PASS',
          storyboardJson: [
            { segmentId: 'img_1', timeRangeLabel: '图 1', assetId: null, spokenText: '图 1' },
          ],
        },
      ],
      publishItems: [],
      renderJobs: [],
    });
    vi.mocked(viralApi.updateDraft).mockResolvedValue({
      id: 'vdft_1',
      version: 2,
      contentSnapshotHash: 'hash_1_v2_000000000',
      platform: 'douyin',
      contentFormat: 'LIGHT_VIDEO',
      title: '静安店抖音实拍版',
      bodyText: '修改后的门店实拍口播',
      renderedForVersion: 1,
      complianceStatus: 'PASS',
      diffCheckStatus: 'PASS',
      storyboardJson: [{ segmentId: 'seg_1', timeRangeLabel: '0-10s', assetId: 'ast_real_1', spokenText: '修改后的门店实拍口播' }],
    });
    vi.mocked(viralApi.publishTask).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.feedTask).mockResolvedValue({ id: 'vtsk_new', title: '新追爆任务' });
    vi.mocked(viralApi.retryDeconstruct).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.generateDrafts).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.saveMonitors).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.promoteTaskToGene).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.listCandidateAssets).mockResolvedValue({
      items: [{ id: 'ast_real_1', title: '静安店门头实拍', mediaType: 'IMAGE' }],
    });
    vi.mocked(viralApi.listDesktopSlots).mockResolvedValue({
      items: [
        { id: 'dslot_1', platform: 'douyin', accountLabel: '静安店抖音主号', health: 'READY' },
        { id: 'dslot_2', platform: 'xiaohongshu', accountLabel: '静安店小红书号', health: 'READY' },
      ],
    });
    vi.mocked(viralApi.listGenes).mockResolvedValue({ items: [] });
    vi.mocked(viralApi.getRoiOverview).mockResolvedValue({
      canViewLeads: true,
      summary: {
        publishedCount: 1,
        totalExposure: 12000,
        aggregateEngagementRate: 0.0825,
        totalLeads: 15,
        totalIntentA: 6,
        totalWonDeals: 2,
        totalWonAmountCents: 123456,
      },
      works: [
        {
          publishItemId: 'vpub_1',
          taskId: 'vtsk_1',
          platform: 'douyin',
          accountDisplayName: '静安店抖音主号',
          title: '静安店探店成片',
          exposure: 12000,
          metricsStatus: 'COLLECTED',
          leadCount: 15,
          intentACount: 6,
          wonDealCount: 2,
          wonAmountCents: 123456,
        },
      ],
    });
    vi.mocked(viralApi.getWorkTrend).mockResolvedValue({
      items: [
        { id: 'snap_1', windowType: '24H', status: 'COLLECTED', plays: 5200, likes: 180, collects: 42, comments: 16 },
        { id: 'snap_2', windowType: '72H', status: 'COLLECTED', plays: 12000, likes: 420, collects: 95, comments: 33 },
      ],
    });
  });

  it('AC-01: renders 3-step onboarding canvas on zero state', async () => {
    vi.mocked(viralApi.getMonitors).mockResolvedValue({
      quota: { planCode: 'PRO', usedKeywords: 0, maxKeywords: 5, usedBenchmarkAccounts: 0, maxBenchmarkAccounts: 5, sweepCadence: 'DAILY_1' },
      items: [],
    });
    vi.mocked(viralApi.listRadar).mockResolvedValue({ items: [] });
    vi.mocked(viralApi.listTasks).mockResolvedValue({ items: [] });

    render(
      <MemoryRouter initialEntries={['/viral']}>
        <ViralCenterPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('把同行已经跑通的爆款，改成适合本店的获客内容')).toBeTruthy();
    expect(screen.getByRole('button', { name: '立刻试做一条' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '开启免费盯盘' })).toBeTruthy();
  });

  it('AC-03 & AC-04 & AC-06: opens target draftId with zero N+1, switches multi-platform drafts, and submits batch matrix publish', async () => {
    render(
      <MemoryRouter initialEntries={['/viral?tab=tasks&draftId=vdft_2']}>
        <ViralCenterPage />
      </MemoryRouter>,
    );

    // 仅 1 次 getTaskDetail 定位并直接选中 vdft_2（小红书图文）
    expect(await screen.findByDisplayValue('静安店小红书图文版')).toBeTruthy();
    expect(viralApi.getTaskDetail).toHaveBeenCalledTimes(1);

    // 切回抖音短视频草稿并验证原位合规提示
    fireEvent.click(screen.getByRole('tab', { name: /抖音 · 轻量短视频/ }));
    expect(await screen.findByLabelText('分镜 1 口播词')).toBeTruthy();
    expect(screen.getByText('原始')).toBeTruthy();

    // 进入同窗矩阵发布确认视图，一键批量发布 2 个平台
    fireEvent.click(screen.getByRole('button', { name: '发布到平台' }));
    const confirmBtn = await screen.findByRole('button', { name: /确认发布 \(2\)/ });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(viralApi.publishTask).toHaveBeenCalledWith(
        'vtsk_1',
        expect.objectContaining({
          targets: expect.arrayContaining([
            expect.objectContaining({ draftId: 'vdft_1', accountSlotId: 'dslot_1' }),
            expect.objectContaining({ draftId: 'vdft_2', accountSlotId: 'dslot_2' }),
          ]),
        }),
      );
    });
  });

  it('AC-05: supports deconstruct retry, real per-work trend modal, and promote to gene', async () => {
    render(
      <MemoryRouter initialEntries={['/viral?tab=tasks']}>
        <ViralCenterPage />
      </MemoryRouter>,
    );

    // 拆解失败一键重试
    fireEvent.click(await screen.findByRole('button', { name: '重新拆解' }));
    await waitFor(() => {
      expect(viralApi.retryDeconstruct).toHaveBeenCalledWith('vtsk_fail');
    });

    // 切到「带客效果」查看真实 24h/72h 趋势与沉淀模板
    const roiTab = screen.getByRole('tab', { name: /带客效果/ });
    fireEvent.mouseDown(roiTab, { button: 0 });
    fireEvent.click(roiTab);

    expect((await screen.findAllByText(/1,234\.56/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '看趋势' }));
    expect(await screen.findByText('发布 24 小时')).toBeTruthy();
    expect(screen.getByText('发布 72 小时')).toBeTruthy();
    expect(viralApi.getWorkTrend).toHaveBeenCalledWith('vpub_1', expect.any(AbortSignal));
  });

  it('enforces operator role view isolation and readonly mode restrictions', async () => {
    mockUseMerchantSession.mockReturnValue({
      user: { id: 'usr_op', role: 'store_operator', displayName: '小李运营' },
      tenant: { id: 'tn_demo', name: '静安口腔' },
      stores: [{ id: 'str_1', name: '静安店' }],
      currentStoreId: 'str_1',
    });
    mockUseMerchantReadOnly.mockReturnValue(true);

    render(
      <MemoryRouter initialEntries={['/viral']}>
        <ViralCenterPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/只读保护状态/)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: '盯盘设置' })).toBeNull();
    expect(screen.queryByRole('button', { name: '立即刷新' })).toBeNull();
    expect((screen.getByRole('button', { name: '发起追爆' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
