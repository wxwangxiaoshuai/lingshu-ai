import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProactiveBroadcastItemId, ProactiveRoutineId } from '@lingshu/shared';
import {
  LiquidActionButton,
  LiquidActionProvider,
} from './liquid-action-button.js';
import { ProactiveBriefCard } from './proactive-brief-card.js';
import { RoutineConfigConfirmCard } from './routine-config-confirm-card.js';

describe('Feature 946 A2UI 主动托管卡片与 draft_chat 轨道守卫（T7）', () => {
  it('RoutineConfigConfirmCard：交互态点击确认后调用 HITL_DECISION 并原地收敛为 COPY-04', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({});
    render(
      <LiquidActionProvider
        surfaceId="sfc_1"
        catalogId="lingshu.business"
        adapter={{ onHitlDecide }}
      >
        <RoutineConfigConfirmCard
          mode="CREATE"
          approvalId="hitl_abc123"
          routineType="BUSINESS_BRIEF"
          routineName="每周经营周报"
          ruleSummaryZh="每周一 09:00"
          nextRunAtLabel="12/21 09:00"
          recipientLabel="仅发送给我"
          costAndSafetyHint="单次最低准入 50 能量点 · 仅只读汇总与草稿"
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText(/启用主动托管 · 每周经营周报/)).toBeTruthy();
    expect(screen.getByText('L2 需确认')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认并启用' }));
    await waitFor(() => {
      expect(onHitlDecide).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/已启用「每周经营周报」/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确认并启用' })).toBeNull();
  });

  it('RoutineConfigConfirmCard：支持 skeleton 与 streaming 态渲染', () => {
    const { rerender } = render(
      <LiquidActionProvider surfaceId="sfc_s" catalogId="lingshu.business" adapter={{}}>
        <RoutineConfigConfirmCard
          surfaceState="skeleton"
          mode="CREATE"
          approvalId="hitl_s1"
          routineType="BUSINESS_BRIEF"
          routineName="日报"
          ruleSummaryZh="每天 09:00"
          costAndSafetyHint="只读"
        />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: '确认并启用' })).toBeNull();

    rerender(
      <LiquidActionProvider surfaceId="sfc_s" catalogId="lingshu.business" adapter={{}}>
        <RoutineConfigConfirmCard
          surfaceState="streaming"
          mode="CREATE"
          approvalId="hitl_s1"
          routineType="BUSINESS_BRIEF"
          routineName="日报"
          ruleSummaryZh="每天 09:00"
          costAndSafetyHint="只读"
        />
      </LiquidActionProvider>,
    );
    expect(screen.queryByRole('button', { name: '确认并启用' })).toBeNull();
  });

  it('ProactiveBriefCard：支持在 lingshu.business 轨道触发 LOCAL_UI draft_chat 与 DIRECT_API routine.pause', async () => {
    const onDraftChat = vi.fn();
    const onPause = vi.fn().mockResolvedValue({});
    render(
      <LiquidActionProvider
        surfaceId="sfc_b1"
        catalogId="lingshu.business"
        adapter={{
          onDraftChat,
          directApiHandlers: { 'routine.pause': onPause },
        }}
      >
        <ProactiveBriefCard
          broadcastId={'pbc_001' as ProactiveBroadcastItemId}
          broadcastKind="BRIEF"
          routineId={'prtn_001' as ProactiveRoutineId}
          routineName="每周经营周报"
          title="每周经营周报 · 上周"
          timestampLabel="12/21 09:00"
          tone="brand"
          summaryText="上周消耗 320 点，待审批 1 项。"
          metrics={[{ label: '可用能量点', value: '1,200' }]}
          bullets={['建议优先处理待办审批']}
          allowDraftChat
          allowPauseRoutine
        />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '围绕简报深聊' }));
    await waitFor(() => {
      expect(onDraftChat).toHaveBeenCalledWith(
        expect.objectContaining({
          broadcastId: 'pbc_001',
          briefTitle: '每周经营周报 · 上周',
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: '暂停此任务' }));
    await waitFor(() => {
      expect(onPause).toHaveBeenCalledWith({ routineId: 'prtn_001' });
    });
  });

  it('D5 安全守卫：lingshu.basic 轨道严禁触发 LOCAL_UI draft_chat', async () => {
    const onDraftChat = vi.fn();
    const onError = vi.fn();
    render(
      <LiquidActionProvider
        surfaceId="sfc_basic"
        catalogId="lingshu.basic"
        adapter={{ onDraftChat }}
      >
        <LiquidActionButton
          label="非法草稿"
          action={{
            kind: 'LOCAL_UI',
            op: 'draft_chat',
            payload: {
              broadcastId: 'pbc_x',
              briefTitle: '标题',
              briefSummary: '摘要',
            },
          }}
          onError={onError}
        />
      </LiquidActionProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '非法草稿' }));
    await waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(1);
    });
    expect(onDraftChat).not.toHaveBeenCalled();
  });
});
