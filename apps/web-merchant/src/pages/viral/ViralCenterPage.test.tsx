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
  previewUploadedFile: vi.fn().mockResolvedValue(''),
  fileApi: { downloadUrl: vi.fn() },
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
    generateDrafts: vi.fn(),
    listTasks: vi.fn(),
    getTaskDetail: vi.fn(),
    updateDraft: vi.fn(),
    renderDraft: vi.fn(),
    publishTask: vi.fn(),
    resumePublishItem: vi.fn(),
    reconcilePublishItem: vi.fn(),
    listGenes: vi.fn(),
    getRoiOverview: vi.fn(),
    refreshWorkMetrics: vi.fn(),
    listCandidateAssets: vi.fn(),
    listDesktopSlots: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ViralCenterPage interactive UI & role tests (P0-7 / P1-1 / P1-8)', () => {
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
        usedKeywords: 2,
        maxKeywords: 5,
        usedBenchmarkAccounts: 1,
        maxBenchmarkAccounts: 5,
        sweepCadence: 'DAILY',
      },
      items: [],
    });
    vi.mocked(viralApi.listRadar).mockResolvedValue({
      items: [
        {
          id: 'vrad_1',
          storeId: 'str_1',
          sourceType: 'KEYWORD_SWEEP',
          platform: 'douyin',
          title: '同城种植牙真实避坑实拍',
          authorName: '沪上口腔测评',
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
          contentSnapshotHash: 'hash_1',
          platform: 'douyin',
          contentFormat: 'LIGHT_VIDEO',
          title: '静安店实拍版',
          bodyText: '真实口播文案',
          complianceStatus: 'PASS',
          diffCheckStatus: 'PASS',
          storyboardJson: [
            { segmentId: 'seg_1', timeRangeLabel: '0-10s', assetId: null, spokenText: '原始分镜口播' },
          ],
        },
      ],
      publishItems: [],
    });
    vi.mocked(viralApi.updateDraft).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.publishTask).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.feedTask).mockResolvedValue({ id: 'vtsk_new', title: '新追爆任务' });
    vi.mocked(viralApi.generateDrafts).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.saveMonitors).mockResolvedValue({ ok: true });
    vi.mocked(viralApi.listCandidateAssets).mockResolvedValue({
      items: [{ id: 'ast_real_1', title: '静安店门头实拍' }],
    });
    vi.mocked(viralApi.listDesktopSlots).mockResolvedValue({
      items: [{ id: 'dslot_1', platform: 'douyin', accountLabel: '静安店抖音主号', health: 'READY' }],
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
  });

  it('formats >=60s duration correctly, formats currency safely, and persists real draft edits via viralApi.updateDraft', async () => {
    render(
      <MemoryRouter initialEntries={['/viral']}>
        <ViralCenterPage />
      </MemoryRouter>,
    );

    // 75 秒应格式化为 01:15 而非 00:75
    await waitFor(() => {
      expect(screen.getByText('01:15')).toBeTruthy();
    });

    // 切到「效果与 ROI」验证整数分金额格式化（Radix Tabs 监听 mouseDown）
    const roiTab = screen.getByRole('tab', { name: /效果与 ROI/ });
    fireEvent.mouseDown(roiTab, { button: 0 });
    fireEvent.click(roiTab);
    await waitFor(() => {
      expect(screen.getAllByText(/1,234\.56/).length).toBeGreaterThan(0);
    });

    // 切到「追爆任务」打开分镜微调弹窗，验证真实加载草稿并调用 updateDraft
    const tasksTab = screen.getByRole('tab', { name: /追爆任务/ });
    fireEvent.mouseDown(tasksTab, { button: 0 });
    fireEvent.click(tasksTab);
    fireEvent.click(await screen.findByRole('button', { name: '微调并发布' }));

    const textarea = await screen.findByLabelText('分镜 1 口播词');
    expect((textarea as HTMLTextAreaElement).value).toBe('原始分镜口播');

    fireEvent.change(textarea, { target: { value: '修改后的门店实拍口播' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(viralApi.updateDraft).toHaveBeenCalledWith(
        'vdft_1',
        expect.objectContaining({
          expectedVersion: 1,
          bodyText: '修改后的门店实拍口播',
        }),
      );
    });
  });

  it('enforces operator role view isolation and readonly mode restrictions (R2-P1-8)', async () => {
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
    // 运营无发布权，不展示「监控配置」与「刷新雷达」
    expect(screen.queryByRole('button', { name: '监控配置' })).toBeNull();
    expect(screen.queryByRole('button', { name: '刷新雷达' })).toBeNull();
    // 只读态「发起追爆」禁用
    expect((screen.getByRole('button', { name: '发起追爆' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('supports monitor config modal with existing items and radar chase passing radarItemId (R2-P1-8)', async () => {
    vi.mocked(viralApi.getMonitors).mockResolvedValue({
      quota: {
        planCode: 'PRO',
        usedKeywords: 1,
        maxKeywords: 5,
        usedBenchmarkAccounts: 0,
        maxBenchmarkAccounts: 5,
        sweepCadence: 'DAILY',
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

    render(
      <MemoryRouter initialEntries={['/viral']}>
        <ViralCenterPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('同城种植牙真实避坑实拍')).toBeTruthy();
    });

    // 打开监控配置弹窗，验证展示既有监控项并保存新词
    fireEvent.click(screen.getByRole('button', { name: '监控配置' }));
    expect(await screen.findByText(/静安种植牙/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('新增行业关键词'), { target: { value: '同城矫正' } });
    fireEvent.click(screen.getByRole('button', { name: '添加' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      expect(viralApi.saveMonitors).toHaveBeenCalledWith(
        expect.objectContaining({
          keywords: expect.arrayContaining([
            expect.objectContaining({ value: '静安种植牙' }),
            expect.objectContaining({ value: '同城矫正', status: 'ACTIVE' }),
          ]),
        }),
      );
    });

    // 点击雷达追爆按钮，提交时应透传 radarItemId
    fireEvent.click(screen.getByRole('button', { name: '一键追爆' }));
    await waitFor(() => {
      expect(viralApi.feedTask).toHaveBeenCalledWith(
        expect.objectContaining({
          radarItemId: 'vrad_1',
        }),
      );
    });
  });

  it('consumes draftId deep-link, picks real 932 asset, and submits publish from storyboard modal (R2-P1-7 / R2-P1-8)', async () => {
    render(
      <MemoryRouter initialEntries={['/viral?draftId=vdft_1']}>
        <ViralCenterPage />
      </MemoryRouter>,
    );

    // 深链自动打开分镜微调弹窗
    expect(await screen.findByLabelText('分镜 1 口播词')).toBeTruthy();

    // 点击换素材拉取真实 932 门店素材并选中
    fireEvent.click(screen.getByRole('button', { name: '换素材' }));
    const assetBtn = await screen.findByRole('button', { name: '静安店门头实拍' });
    fireEvent.click(assetBtn);
    expect(screen.getByText('静安店门头实拍')).toBeTruthy();

    // 弹窗内确认发布调用 publishTask
    fireEvent.click(screen.getByRole('button', { name: '确认矩阵发布' }));
    await waitFor(() => {
      expect(viralApi.publishTask).toHaveBeenCalledWith(
        'vtsk_1',
        expect.objectContaining({
          targets: [
            expect.objectContaining({
              draftId: 'vdft_1',
              accountSlotId: 'dslot_1',
            }),
          ],
        }),
      );
    });
  });
});
