import type { A2UIV1Message, SurfaceId } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../ai/a2ui-business-cards.js';
import { A2UISurfaceRenderer } from './a2ui-renderer.js';
import { AgentConversationCanvas } from './agent-conversation-canvas.js';
import type { LiquidActionHostAdapter } from './liquid-action-button.js';
import { WorkbenchMessageStream } from './workbench-primitives.js';

afterEach(cleanup);

const STANDALONE_SURFACE_ID = 'sfc_standalone_test' as SurfaceId;

const SAMPLE_HITL_FRAMES: readonly A2UIV1Message[] = [
  {
    version: '1.0',
    createSurface: {
      surfaceId: STANDALONE_SURFACE_ID,
      catalogId: 'lingshu.business',
      catalogVersion: '1.0',
      title: '合规确认',
    },
  },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: STANDALONE_SURFACE_ID,
      rootComponentId: 'cmp_hitl',
      components: [
        {
          id: 'cmp_hitl',
          component: 'hitl_approval',
          props: {
            approvalId: 'hitl_standalone_1',
            level: 'L2_INLINE_CONFIRM',
            title: '应用合规改写文案',
            summary: '已替换广告法敏感词。',
            estimatedCreditPoints: 8,
            editableFields: [],
          },
        },
      ],
    },
  },
];

describe('AgentConversationCanvas', () => {
  it('空态仅渲染 emptyCanvas，不渲染底部 composer 避免双输入框', () => {
    render(
      <AgentConversationCanvas
        identity={{ agentCode: 'legal', name: 'AI 法务官' }}
        hasMessages={false}
        emptyCanvas={<div data-testid="empty-stage">首屏居中输入</div>}
        messageStream={<div data-testid="stream">消息流</div>}
        composer={<div data-testid="bottom-composer">底部输入</div>}
      />,
    );

    expect(screen.getByRole('heading', { name: 'AI 法务官' })).toBeTruthy();
    expect(screen.getByTestId('empty-stage')).toBeTruthy();
    expect(screen.queryByTestId('bottom-composer')).toBeNull();
    expect(screen.queryByLabelText('历史会话列表')).toBeNull();
  });

  it('壳层承接标题时由 canvasBar 展示会话名与会话选项', () => {
    render(
      <AgentConversationCanvas
        hideHeader
        identity={{ agentCode: 'orchestrator', name: 'AI 经营总管家' }}
        canvasBar={<div>周末空档 · 老客邀约</div>}
        hasMessages
        emptyCanvas={<div>空态</div>}
        messageStream={<div data-testid="stream">历史消息</div>}
        composer={<div data-testid="bottom-composer">底部输入</div>}
      />,
    );

    expect(screen.getByText('周末空档 · 老客邀约')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'AI 经营总管家' })).toBeNull();
  });

  it('支持 headerTitle 覆盖、可选 sidebar 展示与只读归档提示', () => {
    render(
      <AgentConversationCanvas
        identity={{ agentCode: 'orchestrator', name: 'AI 经营总管家' }}
        headerTitle="本周探店活动策划"
        sidebar={<div>会话轨道</div>}
        sidebarOpen
        hasMessages
        readonlyNotice="会话已归档，仅支持查阅。"
        emptyCanvas={<div>空态</div>}
        messageStream={<div data-testid="stream">历史消息</div>}
        composer={<div data-testid="bottom-composer">底部输入</div>}
      />,
    );

    expect(screen.getByRole('heading', { name: '本周探店活动策划' })).toBeTruthy();
    expect(screen.getByLabelText('历史会话列表')).toBeTruthy();
    expect(screen.getByText('会话已归档，仅支持查阅。')).toBeTruthy();
    expect(screen.getByTestId('bottom-composer')).toBeTruthy();
  });

  it('无会话栏独立 Agent 可复用真实 A2UISurfaceRenderer 完成 HITL_DECISION 分发', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({});
    const adapter: LiquidActionHostAdapter = {
      canDecide: true,
      onHitlDecide,
    };

    render(
      <AgentConversationCanvas
        identity={{ agentCode: 'legal', name: 'AI 法务官' }}
        hasMessages
        emptyCanvas={<div>空态</div>}
        messageStream={
          <WorkbenchMessageStream>
            <A2UISurfaceRenderer frames={SAMPLE_HITL_FRAMES} adapter={adapter} />
          </WorkbenchMessageStream>
        }
        composer={<div>底部输入</div>}
      />,
    );

    const confirmBtn = screen.getByRole('button', { name: '确认执行' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(onHitlDecide).toHaveBeenCalledTimes(1);
    });
    expect(onHitlDecide.mock.calls[0]?.[0]).toMatchObject({
      kind: 'HITL_DECISION',
      approvalId: 'hitl_standalone_1',
      decision: 'APPROVED',
    });
  });
});
