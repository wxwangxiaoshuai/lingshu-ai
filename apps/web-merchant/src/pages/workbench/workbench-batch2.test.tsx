import {
  formatAgentToolStepLabel,
  type A2UIV1Message,
  type AgentSessionDetailDto,
  type AgentThreadId,
  type AgentTurnId,
  type ProjectedSessionMessage,
  type SessionId,
  type StoreId,
  type SurfaceId,
  type UserId,
} from '@lingshu/shared';
import { A2UISurfaceRenderer, AiReasoningBlock, type LiquidActionHostAdapter } from '@lingshu/ui';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchMessageFeed } from './WorkbenchMessageFeed';
import { applyA2uiSurfaceEvent, applyTurnStateEvent } from './workbench-sse-reducer';
import {
  readWorkbenchDraftText,
  readWorkbenchPrefs,
  writeWorkbenchDraftText,
  writeWorkbenchPrefs,
} from './workbench-storage';
import {
  persistWorkbenchSubmitSnapshot,
  readWorkbenchSubmitSnapshot,
  type WorkbenchSubmitSnapshot,
} from './workbench-submit-snapshot';
import { groupMessagesIntoTurns, resolveTurnCreditSummaryText } from './workbench-turn-grouping';

function makeBaseSession(): AgentSessionDetailDto {
  return {
    id: 'sess_b2' as SessionId,
    storeId: 'st_01' as StoreId,
    createdBy: 'usr_owner' as UserId,
    agentCode: 'orchestrator',
    title: '测试会话',
    titleSource: 'TRUNCATED',
    spawnSource: 'USER_CHAT',
    status: 'ACTIVE',
    visibilityScope: 'PRIVATE',
    eventCount: 0,
    lastRunId: null,
    archivedAt: null,
    lastActiveAt: '2026-12-24T10:00:00.000Z',
    createdAt: '2026-12-24T10:00:00.000Z',
    primaryThreadId: null,
    snapshotSeq: 1,
    oldestSeq: 1,
    hasEarlier: false,
    messages: [],
    activeTurn: null,
    queuedTurns: [],
  };
}

describe('929 Batch 2（FR-06 ~ FR-10）核心契约与行为验证', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('AC-06：同一 turnId 的多条助手消息聚合为一轮，无 turnId 的历史旧消息不跨轮合并，步骤终态真实反映 FAILED/CANCELLED', () => {
    const t1 = 'atrn_turn_1' as AgentTurnId;
    const messages: ProjectedSessionMessage[] = [
      { seq: 1, role: 'user', turnId: t1, content: '帮我发二店运营邀请', createdAt: '2026-12-24T10:00:00Z' },
      {
        seq: 2,
        role: 'assistant',
        turnId: t1,
        turnStatus: 'COMPLETED',
        turnConsumedCredits: 18,
        content: '',
        toolCalls: [{ toolCallId: 'tc_1', toolName: 'sys_team_create_invite', args: {} }],
        createdAt: '2026-12-24T10:00:01Z',
      },
      { seq: 3, role: 'tool', turnId: t1, content: '{"ok":true}', toolCallId: 'tc_1', toolName: 'sys_team_create_invite', createdAt: '2026-12-24T10:00:02Z' },
      {
        seq: 4,
        role: 'assistant',
        turnId: t1,
        turnStatus: 'COMPLETED',
        turnConsumedCredits: 18,
        content: '已为您生成二店运营邀请链接。',
        usagePoints: 9,
        createdAt: '2026-12-24T10:00:03Z',
      },
      // 无 turnId 的历史旧消息不跨轮合并
      { seq: 5, role: 'assistant', content: '旧消息 A', createdAt: '2026-12-24T10:01:00Z' },
      { seq: 6, role: 'assistant', content: '旧消息 B', createdAt: '2026-12-24T10:02:00Z' },
      // 失败轮次的步骤终态应为 blocked 而非 complete
      {
        seq: 7,
        role: 'assistant',
        turnId: 'atrn_turn_fail' as AgentTurnId,
        turnStatus: 'FAILED',
        content: '',
        toolCalls: [{ toolCallId: 'tc_2', toolName: 'geo_trigger_probe', args: {} }],
        createdAt: '2026-12-24T10:03:00Z',
      },
    ];

    const grouped = groupMessagesIntoTurns(messages);
    expect(grouped).toHaveLength(5); // user + turn_1(merged) + legacy A + legacy B + turn_fail
    const turn1 = grouped[1]!;
    expect(turn1.kind).toBe('assistant_turn');
    if (turn1.kind === 'assistant_turn') {
      expect(turn1.turnId).toBe(t1);
      expect(turn1.toolSteps).toHaveLength(1);
      expect(turn1.toolSteps[0]?.label).toBe('准备生成邀请链接');
      expect(turn1.toolSteps[0]?.status).toBe('complete');
      expect(turn1.creditSummaryText).toBe('本轮消耗 18 积分');
      expect(turn1.copyText).toBe('已为您生成二店运营邀请链接。');
    }

    const failTurn = grouped[4]!;
    expect(failTurn.kind).toBe('assistant_turn');
    if (failTurn.kind === 'assistant_turn') {
      expect(failTurn.toolSteps[0]?.label).toBe('发起 GEO 搜索可见度探测');
      expect(failTurn.toolSteps[0]?.status).toBe('blocked');
    }
  });

  it('AC-06：AiReasoningBlock 不再渲染思考字数节点，且全量新增工具标签有中文映射', () => {
    render(<AiReasoningBlock content="这是思考内容" streaming={false} defaultOpen={false} />);
    expect(screen.getByText('深度思考过程')).toBeTruthy();
    expect(screen.queryByText(/字$/)).toBeNull();
    expect(formatAgentToolStepLabel('plan_write')).toBe('制定任务执行计划');
    expect(formatAgentToolStepLabel('viral_generate_drafts')).toBe('生成爆款仿写草稿');
    expect(formatAgentToolStepLabel('sys_wecom_prepare_handback')).toBe('准备交回企微自动托管');
    expect(formatAgentToolStepLabel('desktop_zhihu_article')).toBe('准备通过桌面端发布知乎文章');
  });

  it('AC-07：费用汇总区分暂停/待审批/停止待核算（COPY-09），402 卡 requiredPoints=0 不显示「还差 0」', () => {
    expect(resolveTurnCreditSummaryText({ turnStatus: 'PAUSED', turnConsumedCredits: 10 })).toBeNull();
    expect(resolveTurnCreditSummaryText({ turnStatus: 'WAITING', turnConsumedCredits: 10 })).toBeNull();
    expect(resolveTurnCreditSummaryText({ turnStatus: 'CANCELLED', turnConsumedCredits: 0 })).toBe('已停止，未扣费');
    expect(resolveTurnCreditSummaryText({ turnStatus: 'COMPLETED', turnConsumedCredits: 24 })).toBe('本轮消耗 24 积分');

    const adapter: LiquidActionHostAdapter = {
      onInspectModal: vi.fn(),
    };
    const zeroRequiredFrame: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_credit_zero' as SurfaceId,
        rootComponentId: 'root',
        components: [{ id: 'root', component: 'credit_insufficient', props: { requiredPoints: 0, availablePoints: 0 } }],
      },
    };
    render(<A2UISurfaceRenderer frames={[zeroRequiredFrame]} adapter={adapter} />);
    expect(screen.getByText('可用积分不足')).toBeTruthy();
    expect(screen.queryByText(/还差 0/)).toBeNull();
  });

  it('AC-06/AC-10：applyA2uiSurfaceEvent 解包 { message, turnId } 信封，同 turnId 挂载且 kb_citations 原位去重', () => {
    const t2 = 'atrn_turn_2' as AgentTurnId;
    const kbc1: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_kbc_turn2' as SurfaceId,
        rootComponentId: 'kb_citations_root',
        components: [{ id: 'kb_citations_root', component: 'kb_citations', props: { status: 'ZERO_HIT', items: [] } }],
      },
    };
    const kbc2: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_kbc_turn2' as SurfaceId,
        rootComponentId: 'kb_citations_root',
        components: [
          {
            id: 'kb_citations_root',
            component: 'kb_citations',
            props: { status: 'CITED', items: [{ citationKey: 'c1', documentTitle: '新话术手册', snippet: '内容' }] },
          },
        ],
      },
    };
    let state = makeBaseSession();
    state = applyA2uiSurfaceEvent(state, 10, { message: kbc1, turnId: t2 });
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]?.turnId).toBe(t2);
    state = applyA2uiSurfaceEvent(state, 11, { message: kbc2, turnId: t2 });
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]?.a2uiSurfaces).toHaveLength(1);
    const updatedProps = (state.messages[0]!.a2uiSurfaces![0] as Extract<A2UIV1Message, { updateComponents: unknown }>).updateComponents.components[0]!.props;
    expect(updatedProps['status']).toBe('CITED');
  });

  it('AC-09：偏好按 tenantId:userId 隔离持久化，草稿按 tenantId:userId:storeId:sessionId 严格隔离', () => {
    writeWorkbenchPrefs('tn_a', 'usr_1', { thinkingMode: 'DEEP', webSearchMode: 'ON' });
    writeWorkbenchPrefs('tn_b', 'usr_1', { thinkingMode: 'AUTO', webSearchMode: 'OFF' });
    expect(readWorkbenchPrefs('tn_a', 'usr_1')).toEqual({ thinkingMode: 'DEEP', webSearchMode: 'ON' });
    expect(readWorkbenchPrefs('tn_b', 'usr_1')).toEqual({ thinkingMode: 'AUTO', webSearchMode: 'OFF' });
    expect(readWorkbenchPrefs('tn_a', 'usr_2')).toEqual({ thinkingMode: 'AUTO', webSearchMode: 'AUTO' });

    writeWorkbenchDraftText({ tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_1', sessionId: '__new__' }, '一店草稿');
    writeWorkbenchDraftText({ tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_2', sessionId: '__new__' }, '二店草稿');
    expect(readWorkbenchDraftText({ tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_1', sessionId: '__new__' })).toBe('一店草稿');
    expect(readWorkbenchDraftText({ tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_2', sessionId: '__new__' })).toBe('二店草稿');
    expect(readWorkbenchDraftText({ tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_1', sessionId: 'sess_99' })).toBe('');
  });

  it('B2-P1-04：同轮多次 kb_search 累积合并去重，后续 ZERO_HIT 绝不覆盖前次有效命中', () => {
    const t3 = 'atrn_turn_3' as AgentTurnId;
    const hitCard: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_kbc_e1' as SurfaceId,
        rootComponentId: 'kb_citations_root',
        components: [
          {
            id: 'kb_citations_root',
            component: 'kb_citations',
            props: {
              status: 'CITED',
              querySummary: '会员价',
              items: [{ citationKey: 'c1', documentTitle: '价目表', snippet: '会员八折' }],
            },
          },
        ],
      },
    };
    const zeroCard: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_kbc_e2' as SurfaceId,
        rootComponentId: 'kb_citations_root',
        components: [
          {
            id: 'kb_citations_root',
            component: 'kb_citations',
            props: { status: 'ZERO_HIT', querySummary: '无关词', statusMessage: '未找到可引用的企业资料', items: [] },
          },
        ],
      },
    };
    let state = makeBaseSession();
    state = applyA2uiSurfaceEvent(state, 20, { message: hitCard, turnId: t3 });
    state = applyA2uiSurfaceEvent(state, 21, { message: zeroCard, turnId: t3 });
    expect(state.messages[0]?.a2uiSurfaces).toHaveLength(1);
    const mergedProps = (
      state.messages[0]!.a2uiSurfaces![0] as Extract<A2UIV1Message, { updateComponents: unknown }>
    ).updateComponents.components[0]!.props as { status: string; items: Array<{ documentTitle: string }> };
    expect(mergedProps.status).toBe('CITED');
    expect(mergedProps.items).toHaveLength(1);
    expect(mergedProps.items[0]?.documentTitle).toBe('价目表');
  });

  it('B2-P1-05：费用状态机支持「费用结算中…」、权威 0 不被 fallback 覆盖、0 助手消息 CANCELLED 渲染 COPY-09 且实时 turn.state 同步权威费用', () => {
    expect(
      resolveTurnCreditSummaryText({ turnStatus: 'COMPLETED', turnConsumedCredits: 5, turnCreditSettling: true }),
    ).toBe('费用结算中…');
    expect(
      resolveTurnCreditSummaryText({ turnStatus: 'COMPLETED', turnConsumedCredits: 0, fallbackUsagePoints: 12 }),
    ).toBeNull();

    const tCancel = 'atrn_cancelled_0msg' as AgentTurnId;
    const grouped = groupMessagesIntoTurns([
      {
        seq: 1,
        role: 'user',
        turnId: tCancel,
        turnStatus: 'CANCELLED',
        content: '帮我查一下全部门店',
        createdAt: '2026-12-24T10:00:00Z',
      },
    ]);
    expect(grouped).toHaveLength(2);
    const cancelledTurn = grouped[1]!;
    expect(cancelledTurn.kind).toBe('assistant_turn');
    if (cancelledTurn.kind === 'assistant_turn') {
      expect(cancelledTurn.turnStatus).toBe('CANCELLED');
      expect(cancelledTurn.creditSummaryText).toBe('已停止，费用待核算');
    }

    let state = makeBaseSession();
    state = {
      ...state,
      messages: [
        { seq: 1, role: 'assistant', turnId: tCancel, content: '已生成', createdAt: '2026-12-24T10:00:00Z' },
      ],
    };
    state = applyTurnStateEvent(state, {
      turnId: tCancel,
      threadId: 'athr_1' as AgentThreadId,
      status: 'COMPLETED',
      consumedCredits: 33,
      creditSettling: false,
    });
    expect(state.messages[0]?.turnConsumedCredits).toBe(33);
    expect(state.messages[0]?.turnCreditSettling).toBe(false);
  });

  it('B2-P1-06：workbench-submit-snapshot 按 tenantId:userId:storeId 隔离，不跨主体串读', () => {
    const snap: WorkbenchSubmitSnapshot = {
      clientRequestId: 'req_1',
      content: '一店老板草稿',
      fileIds: [],
      skillCodes: [],
      connectorMode: 'AUTO',
      connectorIds: [],
      thinkingMode: 'DEEP',
      webSearchMode: 'ON',
      attachmentMetas: [],
      attachments: [],
    };
    persistWorkbenchSubmitSnapshot(undefined, snap, { tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_1' });
    expect(readWorkbenchSubmitSnapshot(undefined, { tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_1' })?.content).toBe('一店老板草稿');
    expect(readWorkbenchSubmitSnapshot(undefined, { tenantId: 'tn_a', userId: 'usr_2', storeId: 'st_1' })).toBeNull();
    expect(readWorkbenchSubmitSnapshot(undefined, { tenantId: 'tn_a', userId: 'usr_1', storeId: 'st_2' })).toBeNull();
  });

  it('B2-P1-03 / B2-P1-07：A2UI 先到 + 同轮流式仅 1 头像、过程展开不露原始推理、待审批锚点带 tabIndex=-1、TempHireConfirmCard 驳回非绿勾', () => {
    const tStream = 'atrn_stream_merge' as AgentTurnId;
    const pendingCard: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_pending_1' as SurfaceId,
        rootComponentId: 'root',
        components: [
          {
            id: 'root',
            component: 'system_op_confirm',
            props: {
              mode: 'CONFIRM',
              approvalId: 'hitl_pending_1',
              operationTitle: '待确认操作',
              canDecide: true,
            },
          },
        ],
      },
    };
    const rejectedTempHire: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_hire_rej' as SurfaceId,
        rootComponentId: 'root',
        components: [
          {
            id: 'root',
            component: 'temp_hire_confirm',
            props: {
              approvalId: 'hitl_hire_1',
              agentCode: 'legal',
              agentName: '合规顾问',
              estimatedCreditPoints: 50,
              resolvedState: { status: 'REJECTED', decidedAt: '2026-12-24T10:00:00Z' },
            },
          },
        ],
      },
    };
    const adapter: LiquidActionHostAdapter = { onInspectModal: vi.fn() };
    const { container } = render(
      <WorkbenchMessageFeed
        agentLabel="AI 经营总管家"
        messages={[
          {
            seq: 1,
            role: 'assistant',
            turnId: tStream,
            turnStatus: 'RUNNING',
            content: '',
            thinking: '内部原始思考绝不能暴露给商家',
            toolCalls: [{ toolCallId: 'tc_1', toolName: 'kb_search', args: {} }],
            a2uiSurfaces: [pendingCard, rejectedTempHire],
            createdAt: '2026-12-24T10:00:00Z',
          },
        ]}
        streaming={{
          turnId: tStream,
          thinking: '实时内部原始思考绝不能暴露',
          content: '继续为您输出回答。',
          steps: [],
          a2uiSurfaces: [],
          annotations: [],
          reconnectingAttempt: 0,
          errorMessage: null,
        }}
        adapter={adapter}
        onPreviewAttachment={vi.fn()}
        onRefillPrompt={vi.fn()}
      />,
    );

    // 同轮仅渲染 1 个思考进度入口
    expect(screen.getByRole('button', { name: /正在思考与规划/ })).toBeTruthy();
    // 展开单行思考摘要胶囊仅展示步骤轨，不暴露原始推理
    fireEvent.click(screen.getByRole('button', { name: /正在思考与规划/ }));
    expect(screen.queryByText(/内部原始思考/)).toBeNull();
    expect(screen.getAllByText('检索企业知识库').length).toBeGreaterThanOrEqual(1);
    // 待审批锚点支持编程聚焦
    const pendingAnchor = container.querySelector('[data-pending-approval="true"]');
    expect(pendingAnchor?.getAttribute('tabindex')).toBe('-1');
    expect(pendingAnchor?.querySelector('button')).toBeTruthy();
    // TempHireConfirmCard 驳回态展示已驳回，且无绿勾（text-success）
    expect(screen.getByText(/临时雇佣「合规顾问」/)).toBeTruthy();
    const convergedBanner = screen.getByText(/临时雇佣「合规顾问」/).closest('[data-surface-state="converged"]') ?? screen.getByText(/临时雇佣「合规顾问」/).parentElement;
    expect(convergedBanner?.querySelector('.text-success')).toBeNull();
  });
});

describe('工作台按事件顺序显示正文与审批', () => {
  afterEach(cleanup);
  const turnId = 'atrn_inline' as AgentTurnId;
  function message(seq: number, content: string, ...a2uiSurfaces: A2UIV1Message[]): ProjectedSessionMessage {
    return { seq, content, role: 'assistant', turnId, a2uiSurfaces, createdAt: new Date().toISOString() };
  }
  function card(id: string, props: Record<string, unknown>): A2UIV1Message {
    return { version: '1.0', updateComponents: {
      surfaceId: ('sfc_' + id) as SurfaceId,
      components: [{ id, component: 'system_op_confirm', props }],
    } };
  }
  const confirm = card('confirm', {
    approvalId: 'hitl_one', mode: 'CONFIRM', operationTitle: '生成团队邀请链接',
    targetDisplayName: '二店 · 运营',
  });
  const receipt = card('receipt', {
    approvalId: 'hitl_one', mode: 'RECEIPT', operationTitle: '团队邀请链接', inviteId: 'inv_demo',
  });

  it('回执替换原审批，迟到的更新不重开审批，最终正文单独复制', () => {
    const [turn] = groupMessagesIntoTurns([
      message(1, '已核对门店', confirm), message(2, '请发给同事'),
      message(3, '', receipt), message(4, '', confirm),
    ]);
    if (turn?.kind !== 'assistant_turn') throw new Error('缺少任务轮');
    expect(turn.timeline.map(b => b.kind)).toEqual(['text', 'card', 'text']);
    expect(turn.timeline[1]).toMatchObject({ frames: [receipt], pending: false });
    expect(turn.hasPendingApprovalCard).toBe(false);
    expect(turn.copyText).toBe('请发给同事');
  });

  it('聊天内容原位替换，回执位于后续说明上方且复制入口唯一', () => {
    const view = (messages: ProjectedSessionMessage[]) => (
      <WorkbenchMessageFeed agentLabel="AI 经营总管家" messages={messages} streaming={null}
        adapter={{ onInspectModal: vi.fn() }} onPreviewAttachment={vi.fn()} onRefillPrompt={vi.fn()} />
    );
    const before = message(1, '开始办理', confirm);
    const { rerender } = render(view([before]));
    expect(screen.getByText('待确认')).toBeTruthy();
    rerender(view([before, message(2, '', receipt), message(3, '打开后申请加入')]));
    const copy = screen.getByRole('button', { name: '复制邀请链接' });
    expect(screen.queryByText('待确认')).toBeNull();
    expect(screen.getByText('开始办理').compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(copy.compareDocumentPosition(screen.getByText('打开后申请加入')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('邀请专属布局沿用业务字段，回执保留门店全名与到期时间且不再允许生成', () => {
    const feed = (props: Record<string, unknown>) => (
      <WorkbenchMessageFeed agentLabel="AI 经营总管家"
        messages={[message(1, '', card('team', props))]} streaming={null}
        adapter={{ onInspectModal: vi.fn() }} onPreviewAttachment={vi.fn()} onRefillPrompt={vi.fn()} />
    );
    const props = {
      mode: 'CONFIRM', operationTitle: '生成团队邀请链接', approvalId: 'hitl_team',
      confirmLabel: '确认生成链接', targetDisplayName: '东区 · 三店 · 店长',
      diffRows: [{ label: '目标门店', after: '东区 · 三店' },
        { label: '预设角色', after: '店长' }, { label: '有效期', after: '12 天' }],
    };
    const { container, rerender } = render(feed(props));
    expect(container.querySelector('svg.rv-mail[aria-hidden="true"]')).toBeTruthy();
    expect(screen.getByText('链接 12 天内有效')).toBeTruthy();
    expect(screen.getByRole('button', { name: '生成邀请链接' })).toBeTruthy();
    rerender(feed({ ...props, canDecide: false }));
    expect(screen.queryByRole('button', { name: '生成邀请链接' })).toBeNull();
    rerender(feed({ mode: 'RECEIPT', operationTitle: '团队邀请链接', inviteId: 'inv_demo',
      targetDisplayName: props.targetDisplayName, receiptSummary: '有效期至明天' }));
    expect(screen.getByText('东区 · 三店')).toBeTruthy();
    expect(screen.getByText('店长')).toBeTruthy();
    expect(screen.getByText('有效期至明天')).toBeTruthy();
    expect(screen.getByRole('button', { name: '复制邀请链接' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '生成邀请链接' })).toBeNull();
  });

  it('旧回执只替换匹配门店和角色的已批卡', () => {
    const old = card('old', { mode: 'CONFIRM', approvalId: 'hitl_legacy', operationTitle: '生成团队邀请链接',
      targetDisplayName: '二店 · 运营', resolvedState: { status: 'APPROVED', decidedAt: new Date().toISOString() } });
    const result = card('result', { mode: 'RECEIPT', operationTitle: '已生成「二店 · 运营」邀请链接' });
    const [turn] = groupMessagesIntoTurns([message(1, '', old), message(2, '', result), message(3, '下一步')]);
    if (turn?.kind !== 'assistant_turn') throw new Error('缺少任务轮');
    expect(turn.timeline.map(b => b.kind)).toEqual(['card', 'text']);
    expect(turn.timeline[0]).toMatchObject({ frames: [result] });
  });

  it('多笔审批不误合并，历史坏帧不影响正文', () => {
    const other = card('other', { approvalId: 'hitl_two', mode: 'CONFIRM', operationTitle: '新建门店' });
    const [turn] = groupMessagesIntoTurns([
      message(1, '', confirm, other), message(2, '', receipt), message(3, '正文', {} as A2UIV1Message),
    ]);
    if (turn?.kind !== 'assistant_turn') throw new Error('缺少任务轮');
    expect(turn.timeline.map(b => b.kind)).toEqual(['card', 'card', 'text', 'card']);
    expect(turn.hasPendingApprovalCard).toBe(true);
  });

  it('首条回复之前失败，刷新可恢复原轮次', () => {
    expect(groupMessagesIntoTurns([{ ...message(1, '重试'), role: 'user', turnStatus: 'FAILED' }])[1])
      .toMatchObject({ kind: 'assistant_turn', turnId, turnStatus: 'FAILED' });
  });
});
