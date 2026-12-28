// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IdFactory, type ActiveTurnViewDto, type QueuedTurnViewDto } from '@lingshu/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { A2UISurfaceRenderer } from './a2ui-renderer.js';
import './a2ui-business-cards.js';
import { WorkbenchQueueStrip } from './workbench-queue-strip.js';
import { WorkbenchTaskControls } from './workbench-task-controls.js';
import { WorkbenchTurnControlBar } from './workbench-turn-control-bar.js';

afterEach(() => {
  cleanup();
});

describe('961 工作台三组件状态矩阵与防漂移护栏', () => {
  it('ManualReconcileCard 经 A2UISurfaceRenderer 触发 DIRECT_API 并透传 idempotencyKey，放弃任务弹 AlertDialog', async () => {
    const entryId = IdFactory.agentLedgerEntry();
    const turnId = IdFactory.agentTurn();
    const surfaceId = IdFactory.surface();
    const reconcileHandler = vi.fn().mockResolvedValue({ ok: true });

    render(
      <A2UISurfaceRenderer
        frames={[
          {
            version: '1.0',
            createSurface: { surfaceId, catalogId: 'lingshu.business', catalogVersion: '1.0' },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId,
              components: [
                {
                  id: `reconcile_${entryId}`,
                  component: 'manual_reconcile',
                  props: {
                    entryId,
                    turnId,
                    toolDisplayName: '发布小红书笔记',
                    summary: '外部执行回执超时，请核实是否已发布',
                    heldCreditPoints: 25,
                    deadlineAt: '2026-12-16T12:00:00.000Z',
                    personalOnly: false,
                    canDecide: true,
                  },
                },
              ],
            },
          },
        ]}
        adapter={{
          directApiHandlers: {
            'turn.reconcile_decide': reconcileHandler,
          },
        }}
      />,
    );

    expect(screen.getByText('需核实结果')).toBeInTheDocument();
    expect(screen.getByText('暂扣 25 积分')).toBeInTheDocument();

    // 点击放弃任务弹出 AlertDialog 二次确认，取消前不调用接口
    fireEvent.click(screen.getByRole('button', { name: '放弃任务' }));
    expect(screen.getByText('确认放弃本次任务？')).toBeInTheDocument();
    expect(reconcileHandler).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '确认放弃任务' }));
    await waitFor(() => {
      expect(reconcileHandler).toHaveBeenCalledTimes(1);
    });
    expect(reconcileHandler).toHaveBeenCalledWith(
      expect.objectContaining({ turnId, entryId, decision: 'ABORT' }),
      { idempotencyKey: `reconcile_${entryId}_ABORT` },
    );
    expect(await screen.findByText(/已放弃任务/)).toBeInTheDocument();
  });

  it('ManualReconcileCard 在 personalOnly=true 且单卡 canDecide=false 时禁用操作并提示仅发起人可核实', () => {
    const entryId = IdFactory.agentLedgerEntry();
    const turnId = IdFactory.agentTurn();
    const surfaceId = IdFactory.surface();
    render(
      <A2UISurfaceRenderer
        frames={[
          {
            version: '1.0',
            createSurface: { surfaceId, catalogId: 'lingshu.business', catalogVersion: '1.0' },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId,
              components: [
                {
                  id: `reconcile_${entryId}`,
                  component: 'manual_reconcile',
                  props: {
                    entryId,
                    turnId,
                    toolDisplayName: '个人授权发布',
                    summary: '请核实个人账号发布状态',
                    deadlineAt: '2026-12-16T12:00:00.000Z',
                    personalOnly: true,
                    canDecide: false,
                  },
                },
              ],
            },
          },
        ]}
        adapter={{ canDecide: true }}
      />,
    );

    expect(screen.getByText('仅发起人本人可核实')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认已生效' })).not.toBeInTheDocument();
  });

  it('P1-3：ManualReconcileCard 在 personalOnly=false 且 canDecide=false 时锁定并提示同门店店长/老板可核实', () => {
    const entryId = IdFactory.agentLedgerEntry();
    const turnId = IdFactory.agentTurn();
    const surfaceId = IdFactory.surface();
    render(
      <A2UISurfaceRenderer
        frames={[
          {
            version: '1.0',
            createSurface: { surfaceId, catalogId: 'lingshu.business', catalogVersion: '1.0' },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId,
              components: [
                {
                  id: `reconcile_${entryId}`,
                  component: 'manual_reconcile',
                  props: {
                    entryId,
                    turnId,
                    toolDisplayName: '发布门店活动',
                    summary: '请核实门店活动是否已上线',
                    deadlineAt: '2026-12-16T12:00:00.000Z',
                    personalOnly: false,
                    canDecide: false,
                  },
                },
              ],
            },
          },
        ]}
        adapter={{ canDecide: true }}
      />,
    );

    expect(screen.getByText('仅发起人或同门店店长/老板可核实')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认已生效' })).not.toBeInTheDocument();
  });

  it('P1-3：ManualReconcileCard 在 readonlyMode=true 时锁定并提示当前会话只读', () => {
    const entryId = IdFactory.agentLedgerEntry();
    const turnId = IdFactory.agentTurn();
    const surfaceId = IdFactory.surface();
    render(
      <A2UISurfaceRenderer
        frames={[
          {
            version: '1.0',
            createSurface: { surfaceId, catalogId: 'lingshu.business', catalogVersion: '1.0' },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId,
              components: [
                {
                  id: `reconcile_${entryId}`,
                  component: 'manual_reconcile',
                  props: {
                    entryId,
                    turnId,
                    toolDisplayName: '发布门店活动',
                    summary: '请核实门店活动是否已上线',
                    deadlineAt: '2026-12-16T12:00:00.000Z',
                    personalOnly: false,
                    canDecide: true,
                  },
                },
              ],
            },
          },
        ]}
        adapter={{ readonlyMode: true, canDecide: true }}
      />,
    );

    expect(screen.getByText('当前会话只读')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认已生效' })).not.toBeInTheDocument();
  });

  it('WorkbenchTurnControlBar 覆盖空闲隐藏、运行中、等待、暂停、取消中与断线重连态', () => {
    const baseTurn: ActiveTurnViewDto = {
      turnId: IdFactory.agentTurn(),
      threadId: IdFactory.agentThread(),
      status: 'RUNNING',
      waitKind: null,
      deadlineAt: null,
      pendingSteersCount: 1,
    };

    const { rerender, container } = render(<WorkbenchTurnControlBar activeTurn={null} />);
    expect(container.firstChild).toBeNull();

    const onPause = vi.fn();
    const onCancel = vi.fn();
    rerender(
      <WorkbenchTurnControlBar
        activeTurn={baseTurn}
        agentName="获客总管家"
        onPause={onPause}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText('获客总管家正在处理')).toBeInTheDocument();
    expect(screen.getByText('已补充 1 条')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    expect(onPause).toHaveBeenCalledTimes(1);

    // 929 D11：WAITING(HITL) 隐藏“暂停”，展示「查看待确认」与「取消本轮」
    const onJump = vi.fn();
    rerender(
      <WorkbenchTurnControlBar
        activeTurn={{ ...baseTurn, status: 'WAITING', waitKind: 'HITL_APPROVAL' }}
        onPause={onPause}
        onCancel={onCancel}
        onJumpToPendingApproval={onJump}
      />,
    );
    expect(screen.getByText('等待您确认操作后继续')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '暂停' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看待确认' }));
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '取消本轮' })).toBeInTheDocument();

    // WAITING(ASYNC_TOOL_HANDS) 展示离页继续提示，不展示暂停按钮
    rerender(
      <WorkbenchTurnControlBar
        activeTurn={{ ...baseTurn, status: 'WAITING', waitKind: 'ASYNC_TOOL_HANDS' }}
        onPause={onPause}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText('外部执行中 · 离开页面也会继续')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '暂停' })).not.toBeInTheDocument();

    // PAUSED 态展示「继续执行」与待生效补充条数
    const onResume = vi.fn();
    rerender(
      <WorkbenchTurnControlBar
        activeTurn={{ ...baseTurn, status: 'PAUSED', pendingSteersCount: 2 }}
        onResume={onResume}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText('已暂停 · 已记录 2 条补充，继续后生效')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '继续执行' }));
    expect(onResume).toHaveBeenCalledTimes(1);

    rerender(
      <WorkbenchTurnControlBar
        activeTurn={{ ...baseTurn, status: 'CANCELLING' }}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText('正在停止本轮任务…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '停止' })).toBeDisabled();

    const onReconnect = vi.fn();
    rerender(
      <WorkbenchTurnControlBar
        activeTurn={null}
        connectionStatus="disconnected"
        onReconnect={onReconnect}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '查看进度并重连' }));
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it('WorkbenchTaskControls 在输入坞内展示暂停停止与待确认取消本轮', () => {
    const running: ActiveTurnViewDto = {
      turnId: IdFactory.agentTurn(),
      threadId: IdFactory.agentThread(),
      status: 'RUNNING',
      waitKind: null,
      deadlineAt: null,
      pendingSteersCount: 0,
    };
    const onPause = vi.fn();
    const onCancel = vi.fn();
    const onJump = vi.fn();
    const { rerender } = render(
      <WorkbenchTaskControls activeTurn={running} onPause={onPause} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <WorkbenchTaskControls
        activeTurn={{ ...running, status: 'WAITING', waitKind: 'HITL_APPROVAL' }}
        onCancel={onCancel}
        onJumpToPendingApproval={onJump}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '待确认' }));
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '取消本轮' })).toBeInTheDocument();
  });

  it('WorkbenchQueueStrip 支持折叠展开、点编辑回填主输入框、撤回，且不另开输入框', async () => {
    const t1 = IdFactory.agentTurn();
    const t2 = IdFactory.agentTurn();
    const t3 = IdFactory.agentTurn();
    const threadId = IdFactory.agentThread();
    const items: QueuedTurnViewDto[] = [
      { turnId: t1, threadId, queueOrder: 1, text: '第一条排队消息', fileCount: 1, fileIds: [IdFactory.file()], editable: true, createdAt: '2026-12-13T10:00:00.000Z' },
      { turnId: t2, threadId, queueOrder: 2, text: '第二条排队消息', fileCount: 0, fileIds: [], editable: true, createdAt: '2026-12-13T10:01:00.000Z' },
      { turnId: t3, threadId, queueOrder: 3, text: '第三条排队消息', fileCount: 0, fileIds: [], editable: true, createdAt: '2026-12-13T10:02:00.000Z' },
    ];
    const onEdit = vi.fn();
    const onWithdraw = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(<WorkbenchQueueStrip items={items} onEdit={onEdit} onWithdraw={onWithdraw} />);
    expect(screen.getByText('第一条排队消息')).toBeInTheDocument();
    expect(screen.queryByText('第三条排队消息')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开全部' }));
    expect(screen.getByText('第三条排队消息')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: '撤回' })[0]!);
    await waitFor(() => {
      expect(onWithdraw).toHaveBeenCalledWith(t1);
    });

    fireEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!);
    expect(onEdit).toHaveBeenCalledWith(t1);
    expect(screen.queryByLabelText('编辑排队消息')).not.toBeInTheDocument();

    rerender(
      <WorkbenchQueueStrip items={items} editingTurnId={t1} onEdit={onEdit} onCancelEdit={() => {}} onWithdraw={onWithdraw} />,
    );
    expect(screen.getByText('正在编辑')).toBeInTheDocument();
    expect(screen.getByText('编辑第 1 条排队消息')).toBeInTheDocument();
  });

  it('WorkbenchQueueStrip 在有活跃任务时支持纯文字一键补充到当前任务，含附件项禁用', async () => {
    const tWithFile = IdFactory.agentTurn();
    const tTextOnly = IdFactory.agentTurn();
    const threadId = IdFactory.agentThread();
    const items: QueuedTurnViewDto[] = [
      { turnId: tWithFile, threadId, queueOrder: 1, text: '带附件的排队消息', fileCount: 1, fileIds: [IdFactory.file()], editable: true, createdAt: '2026-12-13T10:00:00.000Z' },
      { turnId: tTextOnly, threadId, queueOrder: 2, text: '把周六周日分开列出来', fileCount: 0, fileIds: [], editable: true, createdAt: '2026-12-13T10:01:00.000Z' },
    ];
    const onSteer = vi.fn().mockResolvedValue(undefined);
    const onWithdraw = vi.fn().mockResolvedValue(undefined);

    render(
      <WorkbenchQueueStrip
        items={items}
        hasActiveRun
        onWithdraw={onWithdraw}
        onSteer={onSteer}
      />,
    );

    const steerButtons = screen.getAllByRole('button', { name: '补充到当前任务' });
    expect(steerButtons).toHaveLength(2);
    expect(steerButtons[0]).toBeDisabled();
    expect(steerButtons[0]).toHaveAttribute('title', '仅文字可补充，含附件的消息将保留在队列中');
    expect(steerButtons[1]).toBeEnabled();

    fireEvent.click(steerButtons[1]!);
    await waitFor(() => {
      expect(onSteer).toHaveBeenCalledWith(tTextOnly, '把周六周日分开列出来');
    });
  });
});
