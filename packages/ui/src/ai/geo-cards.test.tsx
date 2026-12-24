import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopSlotId, GeoKeywordId, GeoSyndicateContentId } from '@lingshu/shared';
import { LiquidActionProvider, type LiquidActionHostAdapter } from './liquid-action-button.js';
import { GeoDiagnosisCard } from './geo-diagnosis-card.js';
import { GeoAnchorSyncCard } from './geo-anchor-sync-card.js';
import { GeoPublishApprovalCard } from './geo-publish-approval-card.js';
import { GeoMultiSyndicateCard } from './geo-multi-syndicate-card.js';

function createMockHost(overrides: Partial<LiquidActionHostAdapter> = {}): LiquidActionHostAdapter {
  return {
    canDecide: true,
    onSafeNavigate: vi.fn(),
    onInspectModal: vi.fn(),
    onAgentContinue: vi.fn().mockResolvedValue(undefined),
    directApiHandlers: {
      'desktop.refresh_verify_media': vi.fn().mockResolvedValue({ requested: true }),
      'geo.submit_backlink': vi.fn().mockResolvedValue({ ok: true }),
    },
    onHitlDecide: vi.fn().mockResolvedValue({ ok: true }),
    ...overrides,
  };
}

describe('GEO A2UI 业务卡片组件与键盘交互测试 (AC-09)', () => {
  it('GeoDiagnosisCard 透传 previewAnchorPageId、支持查看存证与失分词生成纠偏稿', async () => {
    const host = createMockHost();
    render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoDiagnosisCard
          diagnosisId="gprun_1"
          mentionRatePct={25}
          probeMode="CLOUD_LIGHT"
          previewAnchorPageId="ganch_99"
          previewAnchorUrl="https://p.lingshu.ai/demo-clinic"
          upgradeHint="名片页已就绪但未开放收录，升级即可一键开启"
          lostKeywords={[
            { keyword: '成都种植牙哪家靠谱', topCompetitor: '某连锁口腔', probeResultId: 'gpres_1' },
          ]}
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('25%')).toBeTruthy();
    expect(screen.getByText('成都种植牙哪家靠谱')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '预览托管名片页' }));
    await waitFor(() => {
      expect(host.onInspectModal).toHaveBeenCalledWith({
        modalKind: 'geo_anchor_preview',
        refId: 'ganch_99',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: '查看存证' }));
    await waitFor(() => {
      expect(host.onInspectModal).toHaveBeenCalledWith({
        modalKind: 'geo_probe_evidence',
        refId: 'gpres_1',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: '升级开启全网收录' }));
    await waitFor(() => {
      expect(host.onSafeNavigate).toHaveBeenCalledWith('/settings/billing');
    });

    fireEvent.click(screen.getByRole('button', { name: '为失分词生成纠偏稿' }));
    await waitFor(() => {
      expect(host.onAgentContinue).toHaveBeenCalledOnce();
    });

    // 键盘可达性：按钮可聚焦且支持键盘触发
    const evidenceBtn = screen.getByRole('button', { name: '查看存证' });
    evidenceBtn.focus();
    expect(document.activeElement).toBe(evidenceBtn);
  });

  it('GeoAnchorSyncCard 合规未通过禁用上线按钮，无决策权角色隐藏审批按钮，已处理收敛', () => {
    const host = createMockHost();
    const { rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoAnchorSyncCard
          anchorPageId="ganch_1"
          storeName="春熙路旗舰店"
          publicUrl="https://p.lingshu.ai/chunxi"
          diffFields={[{ fieldLabel: '营业时间', before: '09:00', after: '08:30' }]}
          compliancePassed={false}
          approvalId="apv_1"
          canDecide
          resolvedState="PENDING"
        />
      </LiquidActionProvider>,
    );

    const approveBtn = screen.getByRole('button', { name: '确认上线同步' }) as HTMLButtonElement;
    expect(approveBtn.disabled).toBe(true);

    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoAnchorSyncCard
          anchorPageId="ganch_1"
          storeName="春熙路旗舰店"
          publicUrl="https://p.lingshu.ai/chunxi"
          diffFields={[]}
          compliancePassed
          approvalId="apv_1"
          canDecide={false}
          resolvedState="PENDING"
        />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: '确认上线同步' })).toBeNull();
    expect(screen.getByText(/仅支持起草与预览/)).toBeTruthy();

    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoAnchorSyncCard
          anchorPageId="ganch_1"
          storeName="春熙路旗舰店"
          publicUrl="https://p.lingshu.ai/chunxi"
          diffFields={[]}
          compliancePassed
          approvalId="apv_1"
          canDecide
          resolvedState="APPROVED"
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText(/已确认上线并刷新全网收录/)).toBeTruthy();
  });

  it('GeoPublishApprovalCard 覆盖公众号一键群发、无权隐藏微调、NEED_HUMAN 刷新/取消及人工发布包回填链接', async () => {
    const host = createMockHost();
    const { rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoPublishApprovalCard
          contentId="gsyn_secret_id_123"
          channel="WECHAT_MP"
          title="口腔种植选型指南"
          summaryPreview="透明价格与质保说明"
          softAttributionCode="种牙礼"
          compliancePassed
          remainingMassSendQuota={1}
          approvalId="apv_pub_1"
          canDecide={false}
          resolvedState="PENDING"
        />
      </LiquidActionProvider>,
    );

    // 1. 严禁暴露裸内部 ID 与「软归因」黑话，无决策权不得显示「行内微调」
    expect(screen.queryByText(/gsyn_secret_id_123/)).toBeNull();
    expect(screen.queryByText(/软归因/)).toBeNull();
    expect(screen.getByText(/已绑定咨询暗号：种牙礼/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '行内微调' })).toBeNull();

    // 2. 有决策权时可展开带可见 label 的微调表单
    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoPublishApprovalCard
          contentId="gsyn_1"
          channel="WECHAT_MP"
          title="口腔种植选型指南"
          summaryPreview="透明价格与质保说明"
          compliancePassed
          remainingMassSendQuota={1}
          approvalId="apv_pub_1"
          canDecide
          resolvedState="PENDING"
        />
      </LiquidActionProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '行内微调' }));
    await waitFor(() => {
      expect(screen.getByLabelText('稿件标题')).toBeTruthy();
      expect(screen.getByLabelText('稿件摘要')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: '仅存草稿' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认正式群发' })).toBeTruthy();

    // 3. NEED_HUMAN 态支持刷新二维码与取消发布
    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoPublishApprovalCard
          contentId="gsyn_1"
          channel="WECHAT_MP"
          title="口腔种植选型指南"
          summaryPreview="透明价格与质保说明"
          compliancePassed
          approvalId="apv_pub_1"
          executionId="dexec_99"
          canDecide
          resolvedState="NEED_HUMAN"
        />
      </LiquidActionProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '刷新二维码' }));
    await waitFor(() => {
      expect(host.directApiHandlers?.['desktop.refresh_verify_media']).toHaveBeenCalledWith(
        { executionId: 'dexec_99' },
        expect.objectContaining({ idempotencyKey: 'refresh_qr_dexec_99_0' }),
      );
    });
    expect(screen.getByRole('button', { name: '取消发布' })).toBeTruthy();

    // 4. MANUAL_PACK 支持复制全文与回填外链
    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoPublishApprovalCard
          contentId="gsyn_manual_1"
          channel="MANUAL_PACK"
          title="知乎问答包"
          summaryPreview="内容正文"
          compliancePassed
          approvalId="apv_pub_2"
          canDecide
          resolvedState="PENDING"
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByRole('button', { name: '复制全文' })).toBeTruthy();
    const urlInput = screen.getByLabelText('回填外部发布链接');
    fireEvent.change(urlInput, { target: { value: 'https://zhuanlan.zhihu.com/p/12345' } });
    fireEvent.click(screen.getByRole('button', { name: '提交已发布链接' }));
    await waitFor(() => {
      expect(host.directApiHandlers?.['geo.submit_backlink']).toHaveBeenCalledWith(
        { contentId: 'gsyn_manual_1', publishedUrl: 'https://zhuanlan.zhihu.com/p/12345' },
        expect.objectContaining({ idempotencyKey: 'geo_backlink_gsyn_manual_1' }),
      );
    });
  });

  it('GeoMultiSyndicateCard 自动取消勾选合规拦截渠道，统一走 HITL_DECISION 派发与存草稿 (933 TC-12)', async () => {
    const host = createMockHost();
    render(
      <LiquidActionProvider adapter={host} surfaceId="srf_multi" catalogId="lingshu.business">
        <GeoMultiSyndicateCard
          approvalId="apv_multi_1"
          batchGroupId="gbatch_1"
          storeName="春熙路旗舰店"
          recommendationReason="根据口腔种植细分赛道实时信源推荐：优先小红书与今日头条"
          effectiveWeightTier="SUB_REALTIME"
          totalChargedPoints={15}
          canPublishFormal
          canDecide
          failedChannels={[]}
          variants={[
            {
              contentId: 'gsyn_xhs_1' as GeoSyndicateContentId,
              keywordId: 'gkw_1' as GeoKeywordId,
              keywordText: '成都种植牙',
              channel: 'XIAOHONGSHU',
              channelLabel: '小红书',
              title: '成都种植牙避坑清单',
              summaryPreview: '4 张干货信息卡拆解种植体材质与质保对比',
              complianceState: 'PASS',
              complianceReasons: [],
              mediaSource: 'INFOCARD_AUTO',
              mediaCount: 4,
              publishMode: 'AUTO_PUBLISH',
              expectedUpdatedAt: '2026-12-21T10:00:00.000Z',
              slotId: 'dslot_1' as DesktopSlotId,
              slotLabel: '小红书主号',
              slotOnline: true,
              todayPublishedCount: 2,
              dailySoftLimit: 3,
              overDailyLimit: false,
            },
            {
              contentId: 'gsyn_dy_1' as GeoSyndicateContentId,
              keywordId: 'gkw_1' as GeoKeywordId,
              keywordText: '成都种植牙',
              channel: 'DOUYIN_IMAGETEXT',
              channelLabel: '抖音图文',
              title: '加薇看种牙价目表',
              summaryPreview: '命中反导流规则',
              complianceState: 'REJECTED',
              complianceReasons: ['小红书/抖音图文禁止包含联系方式或站外导流'],
              mediaSource: 'NONE',
              mediaCount: 0,
              publishMode: 'AUTO_DRAFT',
              expectedUpdatedAt: '2026-12-21T10:00:00.000Z',
              slotId: null,
              slotLabel: null,
              slotOnline: false,
              todayPublishedCount: 0,
              dailySoftLimit: 3,
              overDailyLimit: false,
            },
          ]}
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('细分赛道实时信源推荐')).toBeTruthy();
    expect(screen.getByText('本次消耗 15 能量点')).toBeTruthy();
    expect(screen.getByText(/部分渠道变体触发行业合规或反导流拦截/)).toBeTruthy();

    expect(screen.getByRole('button', { name: '小红书' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '离线时排队' }));
    // 仅 1 个合规通过渠道被勾选
    const approveBtn = screen.getByRole('button', { name: '确认派发 (1)' });
    fireEvent.click(approveBtn);
    await waitFor(() => {
      expect(host.onHitlDecide).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'HITL_DECISION',
          approvalId: 'apv_multi_1',
          decision: 'APPROVED_WITH_EDITS',
          editedArgs: expect.objectContaining({
            batchGroupId: 'gbatch_1',
            items: [expect.objectContaining({ contentId: 'gsyn_xhs_1', publishMode: 'AUTO_PUBLISH', allowOfflineQueue: true })],
          }),
        }),
      );
    });
  });
});
