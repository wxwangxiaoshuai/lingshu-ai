import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopSlotId, GeoKeywordId, GeoSyndicateContentId } from '@lingshu/shared';
import { LiquidActionProvider, type LiquidActionHostAdapter } from './liquid-action-button.js';
import { GeoDiagnosisCard } from './geo-diagnosis-card.js';
import { GeoAnchorSyncCard } from './geo-anchor-sync-card.js';
import { GeoPublishApprovalCard } from './geo-publish-approval-card.js';
import { GeoMultiSyndicateCard, GeoVariantUpdates } from './geo-multi-syndicate-card.js';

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

describe('GEO A2UI 业务卡片组件与键盘交互测试 (AC-07)', () => {
  it('GeoDiagnosisCard 透传 previewAnchorPageId、支持看 AI 原话、写文章抢推荐与打开主页', async () => {
    const host = createMockHost();
    render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoDiagnosisCard
          diagnosisId="gprun_1"
          mentionRatePct={25}
          probeMode="CLOUD_LIGHT"
          previewAnchorPageId="ganch_99"
          previewAnchorUrl="https://p.cyjhub.com/demo-clinic"
          upgradeHint="名片页已就绪但未开放收录，升级即可一键开启"
          lostKeywords={[
            { keyword: '成都种植牙哪家靠谱', topCompetitor: '某连锁口腔', probeResultId: 'gpres_1' },
          ]}
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('25%')).toBeTruthy();
    expect(screen.getByText('成都种植牙哪家靠谱')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看官方名片' }));
    await waitFor(() => {
      expect(host.onInspectModal).toHaveBeenCalledWith({
        modalKind: 'geo_anchor_preview',
        refId: 'ganch_99',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: '看 AI 原话' }));
    await waitFor(() => {
      expect(host.onInspectModal).toHaveBeenCalledWith({
        modalKind: 'geo_probe_evidence',
        refId: 'gpres_1',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: '打开 AI 搜店主页' }));
    await waitFor(() => {
      expect(host.onSafeNavigate).toHaveBeenCalledWith('/geo');
    });

    fireEvent.click(screen.getByRole('button', { name: '升级开启全网推荐' }));
    await waitFor(() => {
      expect(host.onSafeNavigate).toHaveBeenCalledWith('/settings/billing');
    });

    fireEvent.click(screen.getByRole('button', { name: '帮我写文章抢推荐' }));
    await waitFor(() => {
      expect(host.onAgentContinue).toHaveBeenCalledOnce();
    });

    const evidenceBtn = screen.getByRole('button', { name: '看 AI 原话' });
    evidenceBtn.focus();
    expect(document.activeElement).toBe(evidenceBtn);
  });

  it('GeoAnchorSyncCard 内容安全未通过禁用公开按钮，无决策权隐藏审批按钮，已处理收敛', () => {
    const host = createMockHost();
    const { rerender } = render(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoAnchorSyncCard
          anchorPageId="ganch_1"
          storeName="春熙路旗舰店"
          publicUrl="https://p.cyjhub.com/chunxi"
          diffFields={[{ fieldLabel: '营业时间', before: '09:00', after: '08:30' }]}
          compliancePassed={false}
          approvalId="apv_1"
          canDecide
          resolvedState="PENDING"
        />
      </LiquidActionProvider>,
    );

    const approveBtn = screen.getByRole('button', { name: '确认公开同步' }) as HTMLButtonElement;
    expect(approveBtn.disabled).toBe(true);

    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoAnchorSyncCard
          anchorPageId="ganch_1"
          storeName="春熙路旗舰店"
          publicUrl="https://p.cyjhub.com/chunxi"
          diffFields={[]}
          compliancePassed
          approvalId="apv_1"
          canDecide={false}
          resolvedState="PENDING"
        />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: '确认公开同步' })).toBeNull();
    expect(screen.getByText(/仅支持起草与预览/)).toBeTruthy();

    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoAnchorSyncCard
          anchorPageId="ganch_1"
          storeName="春熙路旗舰店"
          publicUrl="https://p.cyjhub.com/chunxi"
          diffFields={[]}
          compliancePassed
          approvalId="apv_1"
          canDecide
          resolvedState="APPROVED"
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText(/已确认公开并同步最新门店资料/)).toBeTruthy();
  });

  it('GeoPublishApprovalCard 支持打开看全文和配图、消费 GeoVariantUpdates 刷新、扫码恢复及外链回填', async () => {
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

    expect(screen.queryByText(/gsyn_secret_id_123/)).toBeNull();
    expect(screen.queryByText(/软归因/)).toBeNull();
    expect(screen.getByText(/已绑定进店暗号：种牙礼/)).toBeTruthy();
    expect(screen.queryByLabelText('文章标题')).toBeNull();

    // 点击「打开看全文和配图」通过 INSPECT_NAV 唤起 geo_variant_editor
    fireEvent.click(screen.getByRole('button', { name: '打开看全文和配图' }));
    await waitFor(() => {
      expect(host.onInspectModal).toHaveBeenCalledWith({
        modalKind: 'geo_variant_editor',
        refId: 'gsyn_secret_id_123',
      });
    });

    // 消费 GeoVariantUpdates Context 实时刷新标题、正文、安全态与 expectedUpdatedAt
    rerender(
      <LiquidActionProvider adapter={host} surfaceId="srf_test" catalogId="lingshu.business">
        <GeoVariantUpdates.Provider
          value={{
            gsyn_1: {
              title: '修订后的新版种植指南',
              summary: '修订摘要',
              bodyMarkdown: '修订后的安全正文',
              complianceState: 'PASS',
              updatedAt: '2026-12-28T10:00:00.000Z',
            },
          }}
        >
          <GeoPublishApprovalCard
            contentId="gsyn_1"
            channel="WECHAT_MP"
            title="口腔种植选型指南"
            summaryPreview="旧摘要"
            expectedUpdatedAt="2026-12-28T09:00:00.000Z"
            compliancePassed={false}
            remainingMassSendQuota={1}
            approvalId="apv_pub_1"
            canDecide
            resolvedState="PENDING"
          />
        </GeoVariantUpdates.Provider>
      </LiquidActionProvider>,
    );
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: '微调内容' }));
    expect((screen.getByLabelText('文章标题') as HTMLInputElement).value).toBe('修订后的新版种植指南');
      expect((screen.getByLabelText('文章正文') as HTMLTextAreaElement).value).toBe('修订后的安全正文');
    });
    expect((screen.getByRole('button', { name: '确认正式群发' }) as HTMLButtonElement).disabled).toBe(false);

    // NEED_HUMAN 态支持刷新二维码与取消发布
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

    // MANUAL_PACK 支持复制全文与回填外链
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

  it('GeoMultiSyndicateCard 自动取消勾选未通过安全检查平台，统一走 HITL_DECISION 派发与存草稿', async () => {
    const host = createMockHost();
    render(
      <LiquidActionProvider adapter={host} surfaceId="srf_multi" catalogId="lingshu.business">
        <GeoMultiSyndicateCard
          approvalId="apv_multi_1"
          batchGroupId="gbatch_1"
          storeName="春熙路旗舰店"
          recommendationReason="按同行经验推荐：优先小红书与今日头条"
          effectiveWeightTier="SUB_REALTIME"
          totalChargedPoints={15}
          canPublishFormal
          canDecide
          failedChannels={[{ keywordId: 'gkw_1' as GeoKeywordId, channel: 'XIAOHONGSHU', reason: '模型超时' }]}
          variants={[
            {
              contentId: 'gsyn_xhs_1' as GeoSyndicateContentId,
              keywordId: 'gkw_1' as GeoKeywordId,
              keywordText: '成都种植牙',
              channel: 'XIAOHONGSHU',
              channelLabel: '小红书',
              title: '成都种植牙避坑清单',
              summaryPreview: '4 张精美配图卡拆解种植体材质与质保对比',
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
              summaryPreview: '命中防限流保护规则',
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

    expect(screen.getByText('按细分同行最新数据推荐')).toBeTruthy();
    expect(screen.getByText('预计消耗 15 积分')).toBeTruthy();
    expect(screen.getByText(/部分文章未通过内容安全检查或防限流保护/)).toBeTruthy();
    expect(screen.getByText(/小红书\(模型超时\)/)).toBeTruthy();
    expect(screen.queryByText(/XIAOHONGSHU/)).toBeNull();

    expect(screen.getByRole('checkbox', { name: '小红书' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '电脑离线时自动排队' }));
    const approveBtn = screen.getByRole('button', { name: '一键全部发布 (1)' });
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
