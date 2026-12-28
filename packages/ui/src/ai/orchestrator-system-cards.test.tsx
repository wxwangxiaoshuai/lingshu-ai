import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);
import {
  DeepLinkNavCard,
  KbChunkEditConfirmCard,
  KbIngestSummaryCard,
  LiquidActionProvider,
  PlanBoardCard,
  type LiquidActionHostAdapter,
} from '../index.js';

function renderWithHost(ui: React.ReactElement, adapter: LiquidActionHostAdapter = {}) {
  return render(
    <LiquidActionProvider adapter={adapter} surfaceId="srf_test" catalogId="lingshu.business">
      {ui}
    </LiquidActionProvider>,
  );
}

describe('AI 总管家新增 4 张 A2UI 业务卡', () => {
  it('PlanBoardCard 支持折叠切换与失败步骤原位重试/跳过', async () => {
    const onAgentContinue = vi.fn().mockResolvedValue(undefined);
    renderWithHost(
      <PlanBoardCard
        planId="p_1"
        goal="诊断并修复退款政策切片"
        steps={[
          { stepId: 's1', title: '检索命中切片', ownerLabel: 'AI 总管家', status: 'completed', summary: '命中 1 条' },
          {
            stepId: 's2',
            title: '提交切片微调',
            ownerLabel: 'AI 总管家',
            status: 'failed',
            errorMessage: '上游服务繁忙',
          },
        ]}
      />,
      { onAgentContinue },
    );

    expect(screen.getByText('诊断并修复退款政策切片')).toBeTruthy();
    expect(screen.getByText('1/2')).toBeTruthy();
    expect(screen.queryByText('上游服务繁忙')).toBeNull();

    // FR-18：失败步骤按项展开详情后再触发重试
    fireEvent.click(screen.getByRole('button', { name: '查看失败详情与处理' }));
    expect(screen.getByText('上游服务繁忙')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '重试此步' }));
    await waitFor(() => {
      expect(onAgentContinue).toHaveBeenCalledWith(
        expect.objectContaining({
          actionName: 'plan.retry_step',
          formValues: { planId: 'p_1', stepId: 's2' },
        }),
        expect.stringContaining('提交切片微调'),
      );
    });

    const toggleBtn = screen.getByRole('button', { name: '折叠任务规划步骤' });
    fireEvent.click(toggleBtn);
    expect(screen.queryByText('检索命中切片')).toBeNull();
  });

  it('FR-18：PlanBoardCard 无权/只读态禁止重试与跳过，且全部完成折叠后仍可展开查看已交付摘要', () => {
    const { rerender } = renderWithHost(
      <PlanBoardCard
        planId="p_ro"
        goal="多步发布计划"
        canOperate={false}
        readonlyReason="当前角色仅可查看计划进度"
        steps={[
          {
            stepId: 's1',
            title: '生成图文草稿',
            ownerLabel: 'AI 总管家',
            status: 'completed',
            deliveredSummary: '已生成 3 篇图文草稿',
          },
          {
            stepId: 's2',
            title: '同步发布',
            ownerLabel: 'AI 总管家',
            status: 'failed',
            errorMessage: '渠道授权过期',
          },
        ]}
      />,
      {},
    );

    expect(screen.getByText(/已交付：已生成 3 篇图文草稿/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看失败详情与处理' }));
    expect(screen.queryByRole('button', { name: '重试此步' })).toBeNull();
    expect(screen.getByText('当前角色仅可查看计划进度')).toBeTruthy();

    rerender(
      <LiquidActionProvider adapter={{}} surfaceId="srf_test" catalogId="lingshu.business">
        <PlanBoardCard
          planId="p_done"
          goal="全部完成计划"
          collapsedByDefault
          steps={[
            { stepId: 's1', title: '步骤一', ownerLabel: 'AI 总管家', status: 'completed', deliveredSummary: '产物 A' },
            { stepId: 's2', title: '步骤二', ownerLabel: 'AI 总管家', status: 'completed', deliveredSummary: '产物 B' },
          ]}
        />
      </LiquidActionProvider>,
    );

    // 折叠收敛态保留「展开步骤」入口，点击后不丢已交付详情
    fireEvent.click(screen.getByRole('button', { name: '展开步骤' }));
    expect(screen.getByText(/已交付：产物 A/)).toBeTruthy();
    expect(screen.getByText(/已交付：产物 B/)).toBeTruthy();
  });

  it('KbIngestSummaryCard 渲染已入库与解析中双态并派发 INSPECT_NAV', async () => {
    const onSafeNavigate = vi.fn();
    renderWithHost(
      <KbIngestSummaryCard
        status="INGESTED"
        kbId="kb_1"
        kbName="静安店 FAQ"
        sourceKind="QA"
        itemCount={2}
        previewItems={[{ title: '营业时间', subtitle: '09:00-22:00' }]}
        targetRoutePath="/knowledge?kbId=kb_1&subView=QA"
      />,
      { onSafeNavigate },
    );

    expect(screen.getByText('静安店 FAQ')).toBeTruthy();
    expect(screen.getByText('已存入知识库')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '前往知识库查看' }));
    await waitFor(() => {
      expect(onSafeNavigate).toHaveBeenCalledWith('/knowledge?kbId=kb_1&subView=QA');
    });
  });

  it('KbChunkEditConfirmCard 支持原位微调提交 APPROVED_WITH_EDITS 并在收敛态隐藏按钮', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({});
    const { rerender } = renderWithHost(
      <KbChunkEditConfirmCard
        approvalId="hitl_chunk_1"
        kbId="kb_1"
        kbName="品牌规则库"
        docTitle="2026 退款政策.md"
        chunkId="chk_1"
        chunkLocation="第 2 段"
        beforeContent="7 天无理由退款"
        afterContent="15 天无理由退款"
        hitlLevel="L2_INLINE_CONFIRM"
        estimatedCredits={2}
      />,
      { onHitlDecide },
    );

    expect(screen.getByText('品牌规则库 / 2026 退款政策.md')).toBeTruthy();
    const editToggleBtn = screen.getByRole('button', { name: /微调内容/ });
    expect(editToggleBtn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(editToggleBtn);
    expect(screen.getByRole('button', { name: /收起微调/ }).getAttribute('aria-expanded')).toBe('true');
    const textarea = screen.getByLabelText('微调资料内容');
    fireEvent.change(textarea, { target: { value: '30 天无理由退款' } });

    fireEvent.click(screen.getByRole('button', { name: '保存微调并更新资料' }));
    await waitFor(() => {
      expect(onHitlDecide).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'HITL_DECISION',
          approvalId: 'hitl_chunk_1',
          decision: 'APPROVED_WITH_EDITS',
          editedArgs: { kbId: 'kb_1', chunkId: 'chk_1', content: '30 天无理由退款' },
        }),
      );
    });

    rerender(
      <LiquidActionProvider adapter={{ onHitlDecide }} surfaceId="srf_test" catalogId="lingshu.business">
        <KbChunkEditConfirmCard
          approvalId="hitl_chunk_1"
          kbId="kb_1"
          kbName="品牌规则库"
          docTitle="2026 退款政策.md"
          chunkId="chk_1"
          beforeContent="7 天无理由退款"
          afterContent="15 天无理由退款"
          hitlLevel="L2_INLINE_CONFIRM"
          resolvedState={{ status: 'APPROVED_WITH_EDITS', decidedAt: '2026-12-17T10:00:00.000Z' }}
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText(/已更新店铺资料并立即生效 · 品牌规则库 \/ 2026 退款政策\.md/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '暂不修改' })).toBeNull();
  });

  it('DeepLinkNavCard 渲染可读标题与上下文徽标并派发 INSPECT_NAV', async () => {
    const onSafeNavigate = vi.fn();
    renderWithHost(
      <DeepLinkNavCard
        pageKey="approvals_pending"
        pageTitle="待处理审批"
        contextBadge="共 8 条"
        reason="超出对话流单次展示上限"
        ctaLabel="前往审批中心"
        routePath="/approvals?tab=pending&status=PENDING"
      />,
      { onSafeNavigate },
    );

    expect(screen.getByText('待处理审批')).toBeTruthy();
    expect(screen.getByText('共 8 条')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '前往审批中心' }));
    await waitFor(() => {
      expect(onSafeNavigate).toHaveBeenCalledWith('/approvals?tab=pending&status=PENDING');
    });
  });
});
