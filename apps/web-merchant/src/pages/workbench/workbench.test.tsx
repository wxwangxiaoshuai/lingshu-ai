import type {
  ActiveTurnViewDto,
  AgentRunId,
  AgentSessionDetailDto,
  AgentSessionDto,
  AgentThreadId,
  AgentTurnId,
  FileId,
  QueuedTurnViewDto,
  SessionId,
  StoreId,
  UserId,
} from '@lingshu/shared';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useMemo, useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merchantAgentApi } from '../../api/agent-api';
import { merchantCapabilityApi } from '../../api/capability-api';
import * as runSse from '../../api/sse-stream';
import { useWorkbenchController } from './useWorkbenchController';
import { MerchantApiError, registerMerchantForbiddenHandler } from '../../api-client';
import { MerchantTopbarSlotProvider } from '../../layout/merchant-topbar-context';
import { MerchantSessionProvider } from '../../session/merchant-session';
import { WorkbenchPage } from '../WorkbenchPage';
import { WorkbenchComposer } from './WorkbenchComposer';
import {
  buildSessionListSubtitle,
  estimateMemoryTokens,
  formatSessionRelativeTime,
  getRoleIntentStarters,
  getSessionVisibilityOptions,
  resolveMemoryPermission,
  shouldResetWorkbenchOnStoreSwitch,
  validateChatAttachmentFile,
} from './workbench-rules';

describe('workbench-rules (单多店防 403 / 附件校验 / Token 估算)', () => {
  it('单店非老板「团队共享」映射 STORE_SHARED，避免 TENANT_SHARED 触发 403', () => {
    const ownerSingle = getSessionVisibilityOptions({ role: 'tenant_owner', isSingleStore: true });
    expect(ownerSingle.map((o) => o.value)).toEqual(['PRIVATE', 'TENANT_SHARED']);

    const mgrSingle = getSessionVisibilityOptions({ role: 'store_manager', isSingleStore: true });
    expect(mgrSingle.map((o) => o.value)).toEqual(['PRIVATE', 'STORE_SHARED']);

    const opSingle = getSessionVisibilityOptions({ role: 'store_operator', isSingleStore: true });
    expect(opSingle.map((o) => o.value)).toEqual(['PRIVATE', 'STORE_SHARED']);
  });

  it('多店展示三档/两档可见性且仅老板含全企共享', () => {
    expect(getSessionVisibilityOptions({ role: 'tenant_owner', isSingleStore: false }).map((o) => o.value)).toEqual([
      'PRIVATE',
      'STORE_SHARED',
      'TENANT_SHARED',
    ]);
    expect(getSessionVisibilityOptions({ role: 'store_manager', isSingleStore: false }).map((o) => o.value)).toEqual([
      'PRIVATE',
      'STORE_SHARED',
    ]);
  });

  it('偏好记忆三角色权限矩阵对齐后端 assertMemoryWriteScope', () => {
    expect(resolveMemoryPermission({ role: 'tenant_owner', isSingleStore: true })).toEqual({
      canCreate: true,
      canWriteTenantScope: true,
      canWriteStoreScope: true,
      defaultCreateScope: 'TENANT',
    });
    expect(resolveMemoryPermission({ role: 'store_manager', isSingleStore: true })).toEqual({
      canCreate: true,
      canWriteTenantScope: false,
      canWriteStoreScope: true,
      defaultCreateScope: 'STORE',
    });
    expect(resolveMemoryPermission({ role: 'store_operator', isSingleStore: false })).toEqual({
      canCreate: false,
      canWriteTenantScope: false,
      canWriteStoreScope: false,
      defaultCreateScope: 'STORE',
    });
  });

  it('切店防呆：当前会话属其他门店时返回 true', () => {
    expect(shouldResetWorkbenchOnStoreSwitch('st_1', 'st_2' as StoreId)).toBe(true);
    expect(shouldResetWorkbenchOnStoreSwitch('st_1', 'st_1' as StoreId)).toBe(false);
    expect(shouldResetWorkbenchOnStoreSwitch(null, 'st_2' as StoreId)).toBe(false);
  });

  it('附件即时校验区分图片 10MB、文档 20MB、非法格式与 10 个上限', () => {
    expect(validateChatAttachmentFile({ name: 'a.png', type: 'image/png', size: 2 * 1024 * 1024 }, 0).ok).toBe(true);
    expect(validateChatAttachmentFile({ name: 'big.png', type: 'image/png', size: 12 * 1024 * 1024 }, 0).ok).toBe(false);
    expect(validateChatAttachmentFile({ name: 'doc.pdf', type: 'application/pdf', size: 15 * 1024 * 1024 }, 0).ok).toBe(true);
    expect(validateChatAttachmentFile({ name: 'bad.exe', type: 'application/x-msdownload', size: 100 }, 0).ok).toBe(false);
    expect(validateChatAttachmentFile({ name: 'a.png', type: 'image/png', size: 100 }, 10).ok).toBe(false);
  });

  it('Token 估算与角色意图启动器返回合理结果', () => {
    expect(estimateMemoryTokens(['中文偏好'])).toBe(6);
    expect(getRoleIntentStarters('tenant_owner').length).toBeGreaterThanOrEqual(3);
    expect(getRoleIntentStarters('store_operator').length).toBeGreaterThanOrEqual(3);
  });

  it('会话列表副标题用相对时间区分相近标题，单店不重复页头员工名', () => {
    const now = Date.parse('2026-03-11T12:00:00.000Z');
    expect(formatSessionRelativeTime(new Date(now - 30_000).toISOString(), now)).toBe('刚刚');
    expect(formatSessionRelativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 分钟前');
    expect(
      buildSessionListSubtitle({
        lastActiveAt: new Date(now - 2 * 60_000).toISOString(),
        agentName: 'AI 经营总管家',
        storeName: '灵枢验收单店（总店）',
        isSingleStore: true,
        pageAgentLabel: 'AI 经营总管家',
        nowMs: now,
      }),
    ).toBe('2 分钟前');
    expect(
      buildSessionListSubtitle({
        lastActiveAt: new Date(now - 3 * 60_000).toISOString(),
        agentName: '私域转化专家',
        storeName: '静安店',
        isSingleStore: false,
        pageAgentLabel: 'AI 经营总管家',
        nowMs: now,
      }),
    ).toBe('3 分钟前 · 静安店 · 私域转化专家');
  });
});

function makeMockSession(overrides: Partial<AgentSessionDto> = {}): AgentSessionDto {
  return {
    id: 'sess_1' as SessionId,
    storeId: 'st_01' as StoreId,
    createdBy: 'usr_owner' as UserId,
    agentCode: 'orchestrator',
    agentName: 'AI 经营总管家',
    title: '周末促销策划',
    titleSource: 'TRUNCATED',
    spawnSource: 'USER_CHAT',
    status: 'ACTIVE',
    visibilityScope: 'STORE_SHARED',
    hasActiveRun: false,
    hasPendingApproval: false,
    canWrite: true,
    createdAt: new Date().toISOString(),
    lastActiveAt: new Date().toISOString(),
    eventCount: 0,
    lastEventSeq: 0,
    lastRunId: null,
    archivedAt: null,
    ...overrides,
  };
}

describe('WorkbenchPage & WorkbenchComposer 回归验证（P0-1 / P1-1 / P1-2）', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it.each(['OAuth', 'API Key'])('968：%s 完成后不接管另一个会话的输出', async (mode) => {
    const source = makeMockSession();
    const other = makeMockSession({ id: 'sess_2' as SessionId, title: '第二个会话' });
    const otherRunId = 'run_other' as AgentRunId;
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({
      items: [source, other], nextCursor: null, hasMore: false,
    });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });
    vi.spyOn(merchantAgentApi, 'getSessionDetail').mockImplementation(async (id) => ({
      ...(id === source.id ? source : other),
      primaryThreadId: null,
      snapshotSeq: 0,
      oldestSeq: null,
      hasEarlier: false,
      activeTurn: null,
      queuedTurns: [],
      messages: [],
    }));
    const consume = vi.spyOn(runSse, 'consumeAgentSessionSse').mockResolvedValue(undefined);
    const { result } = renderHook(() => useWorkbenchController({
      currentStoreId: source.storeId as StoreId, onRefreshPendingBadge: async () => {},
    }));
    await act(async () => result.current.selectSession(source.id));
    const request = { connectorId: 'conn_fixture', authRequestId: 'cauth_fixture' };
    let complete: () => void;
    let pending: Promise<unknown> | undefined;
    if (mode === 'OAuth') {
      vi.spyOn(window, 'open').mockReturnValue(null);
      vi.spyOn(merchantCapabilityApi, 'authorizeOAuth').mockResolvedValue({
        authorizeUrl: 'https://oauth.example.com/auth?state=state_a', state: 'state_a',
      });
      await act(async () => {
        await result.current.directApiHandlers['connector.oauth_start'](request);
      });
      expect(result.current.oauthFallbackUrl).toBe('https://oauth.example.com/auth?state=state_a');
      complete = () => window.dispatchEvent(new MessageEvent('message', {
        origin: window.location.origin,
        data: {
          type: 'CONNECTOR_OAUTH_RESULT', trustDomain: 'merchant',
          state: 'state_a', status: 'AUTHORIZED', turnId: 'atrn_source',
        },
      }));
    } else {
      let resolveKey!: (value: { status: 'AUTHORIZED'; turnId: string }) => void;
      const completion = new Promise<{ status: 'AUTHORIZED'; turnId: string }>((resolve) => {
        resolveKey = resolve;
      });
      vi.spyOn(merchantCapabilityApi, 'upsertCredential').mockResolvedValue({ maskedHint: null });
      vi.spyOn(merchantCapabilityApi, 'completeApiKeyAuthRequest').mockReturnValue(completion);
      pending = result.current.directApiHandlers['connector.complete_key']({
        ...request, secret: { apiKey: 'test_fixture_key' },
      });
      complete = () => resolveKey({ status: 'AUTHORIZED', turnId: 'atrn_source' });
    }

    await act(async () => result.current.selectSession(other.id));
    expect(result.current.oauthFallbackUrl).toBeUndefined();
    await act(async () => { complete(); await pending; });
    expect(consume).toHaveBeenCalledTimes(2);
    expect(consume.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(consume.mock.calls[1]?.[0].sessionId).toBe(other.id);
    expect(consume.mock.calls[1]?.[0].signal?.aborted).toBe(false);
  });

  it('P0-1：携带 ?sessionId= 进入工作台时仅加载 1 次会话详情，不触发无限重拉循环', async () => {
    const detail: AgentSessionDetailDto = {
      ...makeMockSession(),
      primaryThreadId: null,
      snapshotSeq: 0,
      oldestSeq: null,
      hasEarlier: false,
      activeTurn: null,
      queuedTurns: [],
      messages: [],
    };
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [makeMockSession()], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    const getDetailSpy = vi.spyOn(merchantAgentApi, 'getSessionDetail').mockResolvedValue(detail);

    render(
      <MemoryRouter initialEntries={['/workbench?sessionId=sess_1']}>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <WorkbenchPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(getDetailSpy).toHaveBeenCalledTimes(1);
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(getDetailSpy).toHaveBeenCalledTimes(1);
  });

  it('P1-1：中文输入法 IME 组字态按 Enter 不误触发发送', () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(
      <WorkbenchComposer
        value="nihao"
        onChange={() => {}}
        selectedSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        availableSkills={[]}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        isStreaming={false}
        sending={false}
        onSend={onSend}
        onStop={async () => {}}
      />,
    );
    const input = screen.getByLabelText('消息');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('P1-2：RUNNING 且流式吐字中仍保留发送按钮，点击后默认排队，工具行不再出现排队/插入切换', () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const onStop = vi.fn().mockResolvedValue(undefined);
    const runningTurn: ActiveTurnViewDto = {
      turnId: 'atrn_run1' as AgentTurnId,
      threadId: 'athr_run1' as AgentThreadId,
      status: 'RUNNING',
      waitKind: null,
      deadlineAt: null,
      pendingSteersCount: 0,
    };

    render(
      <WorkbenchComposer
        value="顺便加上周末满减规则"
        onChange={() => {}}
        selectedSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        availableSkills={[]}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        isStreaming
        activeTurn={runningTurn}
        sending={false}
        onSend={onSend}
        onStop={onStop}
      />,
    );

    // 运行中流式吐字时，主按钮不退化为「停止生成」，保持可发送排队消息
    expect(screen.queryByRole('button', { name: '停止生成' })).toBeNull();
    expect(screen.queryByRole('button', { name: '排队发送' })).toBeNull();
    expect(screen.queryByRole('button', { name: '插入补充' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '发送并排队' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('排队消息点编辑后回填主输入框，保存修改走编辑接口且不另开输入框', async () => {
    const onChange = vi.fn();
    const onEditQueuedTurn = vi.fn().mockResolvedValue(undefined);
    const runningTurn: ActiveTurnViewDto = {
      turnId: 'atrn_run1' as AgentTurnId,
      threadId: 'athr_run1' as AgentThreadId,
      status: 'RUNNING',
      waitKind: null,
      deadlineAt: null,
      pendingSteersCount: 0,
    };

    const { rerender } = render(
      <WorkbenchComposer
        value="正在写的草稿"
        onChange={onChange}
        selectedSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        availableSkills={[]}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        isStreaming
        activeTurn={runningTurn}
        queuedTurns={[
          {
            turnId: 'atrn_queued_1' as AgentTurnId,
            threadId: 'athr_run1' as AgentThreadId,
            queueOrder: 1,
            text: '把周六周日分开列出来',
            fileCount: 0,
            fileIds: [],
            editable: true,
            createdAt: '2026-12-27T10:00:00.000Z',
          },
        ]}
        onEditQueuedTurn={onEditQueuedTurn}
        sending={false}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(onChange).toHaveBeenCalledWith('把周六周日分开列出来');
    expect(screen.getAllByRole('textbox')).toHaveLength(1);

    rerender(
      <WorkbenchComposer
        value="把周六周日分开列出来"
        onChange={onChange}
        selectedSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        availableSkills={[]}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        isStreaming
        activeTurn={runningTurn}
        queuedTurns={[
          {
            turnId: 'atrn_queued_1' as AgentTurnId,
            threadId: 'athr_run1' as AgentThreadId,
            queueOrder: 1,
            text: '把周六周日分开列出来',
            fileCount: 0,
            fileIds: [],
            editable: true,
            createdAt: '2026-12-27T10:00:00.000Z',
          },
        ]}
        onEditQueuedTurn={onEditQueuedTurn}
        sending={false}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    expect(screen.getByLabelText('编辑排队消息')).toBeTruthy();
    expect(screen.getByText('正在编辑')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => {
      expect(onEditQueuedTurn).toHaveBeenCalledWith('atrn_queued_1', '把周六周日分开列出来');
    });
  });

  it('P2-1：disabledReason 只读态下仍渲染控制条（含断线重连提示）与排队条，并隐藏输入区', () => {
    const queuedItems: QueuedTurnViewDto[] = [
      {
        turnId: 'atrn_q1' as AgentTurnId,
        threadId: 'athr_q1' as AgentThreadId,
        queueOrder: 1,
        text: '待执行的营销复盘',
        fileCount: 0,
        fileIds: [],
        editable: true,
        createdAt: '2026-12-13T10:00:00.000Z',
      },
    ];
    const onReconnect = vi.fn();

    render(
      <WorkbenchComposer
        value=""
        onChange={() => {}}
        selectedSkills={[]}
        onAddSkill={() => {}}
        onRemoveSkill={() => {}}
        availableSkills={[]}
        attachments={[]}
        onAddAttachment={() => {}}
        onRemoveAttachment={() => {}}
        thinkingMode="AUTO"
        onToggleThinkingMode={() => {}}
        isStreaming={false}
        connectionStatus="disconnected"
        queuedTurns={queuedItems}
        onReconnect={onReconnect}
        disabledReason="当前会话已归档，仅支持查看"
        sending={false}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    expect(screen.getByText('连接已中断，已保留草稿，不会重复提交写操作。')).toBeTruthy();
    expect(screen.getByText('待执行的营销复盘')).toBeTruthy();
    expect(screen.getByText('当前会话已归档，仅支持查看')).toBeTruthy();
    expect(screen.queryByLabelText('消息')).toBeNull();
    // 只读态下排队条不渲染编辑/撤回按钮
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
    expect(screen.queryByRole('button', { name: '撤回' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '查看进度并重连' }));
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it('P1-2：算力余额为 0 时顶缘横幅提示充值；402 注入 credit_insufficient 卡；429 保留重试并透传技能与附件', async () => {
    const session = makeMockSession({ id: 'sess_err' as SessionId });
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantAgentApi, 'createSession').mockResolvedValue(session);

    const sendSpy = vi
      .spyOn(merchantAgentApi, 'sendMessage')
      .mockRejectedValueOnce(
        new MerchantApiError({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          message: '算力积分不足',
          meta: { requiredPoints: 120, availablePoints: 0 },
        }),
      )
      .mockRejectedValueOnce(
        new MerchantApiError({
          code: 'AGENT_CONCURRENCY_LIMITED',
          httpStatus: 429,
          message: '当前并发会话数已达上限',
        }),
      )
      .mockResolvedValueOnce({
        sessionId: 'sess_1' as SessionId,
        threadId: 'athr_1' as never,
        turnId: 'atrn_1' as never,
        status: 'QUEUED',
        scheduledAt: new Date().toISOString(),
        coalesced: false,
        segmentCount: 1,
      });

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            tenant: {
              id: 'tn_01' as never,
              name: '灵枢测试店',
              status: 'ACTIVE',
              isFrozen: false,
              planCode: 'PRO',
              planName: '专业版',
              creditBalance: 0,
              telecomBalanceMicros: 0,
              entitlementKeys: [],
            },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <WorkbenchPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    // 余额为 0 时顶缘横幅提示，不挤占居中首屏
    expect(screen.getByRole('alert').textContent).toContain('积分不足');
    expect(screen.getByRole('button', { name: '去充值，前往订阅与账本' })).toBeTruthy();

    // 发送触发 402 → 原位渲染 credit_insufficient 卡片
    fireEvent.change(screen.getByLabelText('消息'), { target: { value: '生成海报方案' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    expect(await screen.findByRole('button', { name: '前往充值' })).toBeTruthy();

    // 再次发送触发 429 → 展示升级指引，失败条用原型文案「继续生成」重试
    fireEvent.change(screen.getByLabelText('消息'), { target: { value: '再次尝试' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    expect(await screen.findByText(/升级套餐解锁更高并发/)).toBeTruthy();

    const retryBtn = screen.getByRole('button', { name: '重试发送' });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(3);
    });
    expect(sendSpy.mock.calls[2]?.[1]).toMatchObject({ content: '再次尝试' });
    // 验证 FileId 类型引用保持完整
    const _unusedCheck: FileId | null = null;
    expect(_unusedCheck).toBeNull();
  });

  it('968 T5：工作台左下角连接器快选默认不传 selectedConnectorIds，屏蔽后展示范围胶囊并透传剩余 IDs', async () => {
    const session = makeMockSession({ id: 'sess_conn' as SessionId });
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantAgentApi, 'createSession').mockResolvedValue(session);
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({
      items: [
        {
          id: 'conn_a' as never,
          ownerScope: 'PLATFORM',
          ownerUserId: null,
          slug: 'crm_a',
          name: '官方客户系统',
          description: '客户管理',
          icon: null,
          category: 'crm_im',
          transportType: 'MCP_STREAMABLE_HTTP',
          endpointConfig: {},
          authScope: 'NONE',
          authType: 'NONE',
          authConfig: {},
          status: 'ACTIVE',
          toolsSnapshot: [],
          toolCount: 1,
          toolsSyncedAt: null,
          installedEnabled: true,
          toolOverrides: {},
          credentialStatus: 'NONE',
          credentialMaskedHint: null,
          createdAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-12-10T00:00:00.000Z',
        },
        {
          id: 'conn_b' as never,
          ownerScope: 'TENANT',
          ownerUserId: null,
          slug: 'erp_b',
          name: '门店进销存',
          description: '库存查询',
          icon: null,
          category: 'data_bi',
          transportType: 'HTTP_BRIDGE',
          endpointConfig: {},
          authScope: 'TENANT_SHARED',
          authType: 'API_KEY',
          authConfig: {},
          status: 'ACTIVE',
          toolsSnapshot: [],
          toolCount: 1,
          toolsSyncedAt: null,
          installedEnabled: true,
          toolOverrides: {},
          credentialStatus: 'CONFIGURED',
          credentialMaskedHint: 'sk-••••99',
          createdAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    });
    const sendSpy = vi
      .spyOn(merchantAgentApi, 'sendMessage')
      .mockResolvedValue({
        sessionId: 'sess_1' as SessionId,
        threadId: 'athr_1' as never,
        turnId: 'atrn_2' as never,
        status: 'QUEUED',
        scheduledAt: new Date().toISOString(),
        coalesced: false,
        segmentCount: 1,
      });

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            tenant: {
              id: 'tn_01' as never,
              name: '灵枢测试店',
              status: 'ACTIVE',
              isFrozen: false,
              planCode: 'PRO',
              planName: '专业版',
              creditBalance: 500,
              telecomBalanceMicros: 0,
              entitlementKeys: [],
            },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <WorkbenchPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    const pickerBtn = await screen.findByRole('button', { name: '连接器' });
    expect(pickerBtn.textContent?.replace(/\s/g, '')).toMatch(/连接器/);
    expect(screen.queryByText(/限定 .* 个连接器/)).toBeNull();

    // 默认发送不传 selectedConnectorIds
    fireEvent.change(screen.getByLabelText('消息'), { target: { value: '查一下今日数据' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    expect(sendSpy.mock.calls[0]?.[1]).not.toHaveProperty('selectedConnectorIds');

    // 打开快选 Popover 屏蔽「门店进销存」
    vi.spyOn(merchantAgentApi, 'getSessionDetail').mockResolvedValue({
      ...session,
      primaryThreadId: null,
      snapshotSeq: 0,
      oldestSeq: null,
      hasEarlier: false,
      activeTurn: null,
      queuedTurns: [],
      messages: [],
    });
    fireEvent.click(screen.getByRole('button', { name: '连接器' }));
    const erpSwitch = await screen.findByRole('switch', { name: '本轮启用门店进销存' });
    fireEvent.click(erpSwitch);

    expect(await screen.findByText('限定 1 个连接器')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('消息'), { target: { value: '仅查客户系统' } });
    fireEvent.click(await screen.findByRole('button', { name: '发送消息' }));
    await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(2));
    expect(sendSpy.mock.calls[1]?.[1]).toMatchObject({ selectedConnectorIds: ['conn_a'] });
  });

  it('AC-01 & AC-03 & AC-06: 忽略 agentCode/旧 session 参数、消费一次性预填引导语且 404 重置为空态', async () => {
    const { toast } = await import('@lingshu/ui');
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => 'err' as never);
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });
    vi.spyOn(merchantAgentApi, 'getCapabilities').mockResolvedValue({
      agentCode: 'orchestrator',
      thinkingControl: 'TOGGLEABLE',
      maxAttachmentsPerMessage: 5,
      modalities: {
        image: { status: 'NATIVE', allowedMimeTypes: ['image/png'], maxSizeBytes: 10_000_000 },
        audio: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0, maxDurationSeconds: 0 },
        video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0, maxDurationSeconds: 0 },
        document: { status: 'NATIVE', allowedMimeTypes: ['application/pdf'], maxSizeBytes: 20_000_000 },
      },
    } as never);
    const detailSpy = vi
      .spyOn(merchantAgentApi, 'getSessionDetail')
      .mockRejectedValue(
        new MerchantApiError({
          message: '找不到这条对话',
          httpStatus: 404,
          code: 'AGENT_SESSION_NOT_FOUND',
        }),
      );

    // 1. 携带一次性 prefillPrompt + 旧 agentCode + 旧 session 参数进入工作台
    const { unmount } = render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/workbench',
            search: '?agentCode=acquisition&session=legacy_id',
            state: { prefillPrompt: '帮我安排获客官，准备一条本周的门店获客内容：' },
          },
        ]}
      >
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <WorkbenchPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    const input = (await screen.findByLabelText('消息')) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(input.value).toBe('帮我安排获客官，准备一条本周的门店获客内容：');
    });
    // 旧 ?session= 不被识别，不触发 getSessionDetail
    expect(detailSpy).not.toHaveBeenCalled();
    unmount();

    // 2. 访问非法或非总管家 sessionId -> 404 回到总管家空态并提示「找不到这条对话」
    render(
      <MemoryRouter initialEntries={['/workbench?sessionId=sess_non_orch']}>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <WorkbenchPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detailSpy).toHaveBeenCalledWith('sess_non_orch');
      expect(toastErrorSpy).toHaveBeenCalledWith('找不到这条对话');
    });
  });

  it('AC-04: HandoffDetailModal 展示回传结果且不渲染「前往目标会话」按钮', async () => {
    const { HandoffDetailModal } = await import('./CollabInspectModals');
    vi.spyOn(merchantAgentApi, 'getHandoffDetail').mockResolvedValue({
      handoffId: 'hnd_01',
      sourceSessionId: 'sess_orch',
      targetSessionId: 'sess_child',
      rootSessionId: 'sess_orch',
      fromAgentCode: 'orchestrator',
      fromAgentName: 'AI 经营总管家',
      toAgentCode: 'acquisition',
      toAgentName: '获客官',
      handoffType: 'DELEGATION',
      handoffTypeLabel: '协同委派',
      status: 'COMPLETED',
      statusLabel: '交接已完成',
      hopCount: 1,
      maxHops: 5,
      approvalId: null,
      canOpenTarget: false,
      packet: {
        goal: '准备本周获客文案',
        factsSummary: '门店本周主打春季上新',
        constraints: [],
        expectedDeliverable: '3 条小红书笔记草稿',
        refs: {},
      },
      outcome: {
        summary: '已生成 3 条合规小红书笔记草稿并回传总管家',
        completedAt: '2026-12-15T10:00:00.000Z',
      },
      timeline: [{ label: '发起交接', at: '2026-12-15T09:50:00.000Z' }],
      expiresAt: '2026-12-16T09:50:00.000Z',
      createdAt: '2026-12-15T09:50:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    render(<HandoffDetailModal open handoffId="hnd_01" onClose={vi.fn()} />);

    expect(await screen.findByText('已生成 3 条合规小红书笔记草稿并回传总管家')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '前往目标会话' })).toBeNull();
  });

  it('P1-1 (AC-06): getSessionDetail 403 不触发全局 /forbidden 跳转，工作台原位兜底提示「找不到这条对话」', async () => {
    const { toast } = await import('@lingshu/ui');
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => 'err' as never);
    const forbiddenSpy = vi.fn();
    registerMerchantForbiddenHandler(forbiddenSpy);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: 'AUTH_FORBIDDEN',
            message: '无权查看他人私有会话',
          },
        }),
        {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });
    vi.spyOn(merchantAgentApi, 'getCapabilities').mockResolvedValue({
      agentCode: 'orchestrator',
      thinkingControl: 'TOGGLEABLE',
      maxAttachmentsPerMessage: 5,
      modalities: {
        image: { status: 'NATIVE', allowedMimeTypes: ['image/png'], maxSizeBytes: 10_000_000 },
        audio: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0, maxDurationSeconds: 0 },
        video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0, maxDurationSeconds: 0 },
        document: { status: 'NATIVE', allowedMimeTypes: ['application/pdf'], maxSizeBytes: 20_000_000 },
      },
    } as never);

    try {
      render(
        <MemoryRouter initialEntries={['/workbench?sessionId=sess_other_private']}>
          <MerchantSessionProvider
            initialOverride={{
              user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
              stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
              pendingApprovalCount: 0,
            }}
          >
            <WorkbenchPage />
          </MerchantSessionProvider>
        </MemoryRouter>,
      );

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/v1/merchant/agent/sessions/sess_other_private',
          expect.objectContaining({ credentials: 'include' }),
        );
        expect(toastErrorSpy).toHaveBeenCalledWith('找不到这条对话');
      });
      // 关键断言：绝不触发全局 /forbidden 跳转，仍停留在工作台输入态
      expect(forbiddenSpy).not.toHaveBeenCalled();
      expect(screen.getByLabelText('消息')).toBeTruthy();
    } finally {
      registerMerchantForbiddenHandler(null);
    }
  });

  it('P1-2 (AC-04): HandoffDetailModal 失败态展示可读中文提示，不暴露后端裸 errorCode', async () => {
    const { HandoffDetailModal } = await import('./CollabInspectModals');
    vi.spyOn(merchantAgentApi, 'getHandoffDetail').mockResolvedValue({
      handoffId: 'hnd_fail_01',
      sourceSessionId: 'sess_orch',
      targetSessionId: 'sess_child',
      rootSessionId: 'sess_orch',
      fromAgentCode: 'orchestrator',
      fromAgentName: 'AI 经营总管家',
      toAgentCode: 'acquisition',
      toAgentName: '获客官',
      handoffType: 'DELEGATION',
      handoffTypeLabel: '协同委派',
      status: 'FAILED',
      statusLabel: '执行失败',
      hopCount: 1,
      maxHops: 5,
      approvalId: null,
      canOpenTarget: false,
      packet: {
        goal: '准备本周获客文案',
        factsSummary: '门店本周主打春季上新',
        constraints: [],
        expectedDeliverable: '3 条小红书笔记草稿',
        refs: {},
      },
      outcome: {
        errorCode: 'HANDOFF_EXECUTION_FAILED',
        completedAt: '2026-12-15T10:05:00.000Z',
      },
      timeline: [{ label: '发起交接', at: '2026-12-15T09:50:00.000Z' }],
      expiresAt: '2026-12-16T09:50:00.000Z',
      createdAt: '2026-12-15T09:50:00.000Z',
      updatedAt: '2026-12-15T10:05:00.000Z',
    });

    render(<HandoffDetailModal open handoffId="hnd_fail_01" onClose={vi.fn()} />);

    expect(await screen.findByText('委派执行未完成，请回到主会话让总管家重新安排')).toBeTruthy();
    expect(screen.queryByText(/HANDOFF_EXECUTION_FAILED/)).toBeNull();
  });

  it('会话栏默认收起，历史按钮可展开并再从列表收起', async () => {
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });

    function TopbarHarness(props: { readonly children: ReactNode }) {
      const [slot, setSlot] = useState<ReactNode>(null);
      const value = useMemo(() => ({ setSlot }), []);
      return (
        <MerchantTopbarSlotProvider value={value}>
          <div>{slot}</div>
          {props.children}
        </MerchantTopbarSlotProvider>
      );
    }

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <TopbarHarness>
            <WorkbenchPage />
          </TopbarHarness>
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('complementary', { name: '历史会话列表' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '展开历史会话栏' })).toBeNull();
    expect(screen.getAllByRole('button', { name: '新会话' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '收起会话列表' }));
    expect(screen.queryByRole('complementary', { name: '历史会话列表' })).toBeNull();
    expect(screen.queryByRole('button', { name: '新会话' })).toBeNull();
    expect(screen.getByRole('button', { name: '展开会话列表' }).getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '展开会话列表' }));
    expect(await screen.findByRole('complementary', { name: '历史会话列表' })).toBeTruthy();
  });

  it('从职业档案跳转 /workbench 且 listSkills 异步延迟返回时，自动补齐预填技能胶囊且不自动发送', async () => {
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });
    const createSessionSpy = vi.spyOn(merchantAgentApi, 'createSession');

    let resolveSkills!: (val: { items: Array<{ id: string; skillCode: string; scope: 'PLATFORM'; title: string; summary: string; enabled: boolean }> }) => void;
    vi.spyOn(merchantAgentApi, 'listSkills').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSkills = resolve as typeof resolveSkills;
        }) as never,
    );

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/workbench',
            state: {
              prefillPrompt: '请按小红书种草笔记招式，为本店写一篇周末焕肤活动笔记',
              prefillSkillCodes: ['xhs_note_copy'],
            },
          },
        ]}
      >
        <MerchantSessionProvider
          initialOverride={{
            user: { id: 'usr_owner' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '静安旗舰店' }],
            pendingApprovalCount: 0,
          }}
        >
          <WorkbenchPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    const input = (await screen.findByLabelText('消息')) as HTMLTextAreaElement;
    expect(input.value).toBe('请按小红书种草笔记招式，为本店写一篇周末焕肤活动笔记');

    resolveSkills({
      items: [
        {
          id: 'askl_xhs',
          skillCode: 'xhs_note_copy',
          scope: 'PLATFORM',
          title: '小红书种草笔记',
          summary: '生成爆款笔记',
          enabled: true,
        },
      ],
    });

    expect(await screen.findByText('小红书种草笔记')).toBeTruthy();
    expect(createSessionSpy).not.toHaveBeenCalled();
  });

  it('B2-P1-02：跨店历史点击「返回」保持原会话 SSE 不断流，点击「切换门店并打开」切店后成功打开目标会话', async () => {
    const store1 = 'st_01' as StoreId;
    const store2 = 'st_02' as StoreId;
    const sess1 = 'sess_s1' as SessionId;
    const sess2 = 'sess_s2' as SessionId;
    const makeDetail = (id: SessionId, storeId: StoreId): AgentSessionDetailDto => ({
      id,
      storeId,
      createdBy: 'usr_owner' as UserId,
      agentCode: 'orchestrator',
      title: id === sess1 ? '一店会话' : '二店会话',
      titleSource: 'TRUNCATED',
      spawnSource: 'USER_CHAT',
      status: 'ACTIVE',
      visibilityScope: 'PRIVATE',
      eventCount: 1,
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
    });

    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });
    vi.spyOn(merchantAgentApi, 'getSessionDetail').mockImplementation(async (id) =>
      id === sess1 ? makeDetail(sess1, store1) : makeDetail(sess2, store2),
    );
    const sseSignals: Array<{ sessionId: SessionId; signal: AbortSignal }> = [];
    vi.spyOn(runSse, 'consumeAgentSessionSse').mockImplementation(async (opts) => {
      sseSignals.push({ sessionId: opts.sessionId, signal: opts.signal });
    });

    const { result, rerender } = renderHook(
      ({ storeId }: { storeId: StoreId }) =>
        useWorkbenchController({
          tenantId: 'tn_01',
          userId: 'usr_owner',
          currentStoreId: storeId,
          onRefreshPendingBadge: vi.fn(),
        }),
      { initialProps: { storeId: store1 } },
    );

    // 1. 打开一店会话，建立 SSE
    await act(async () => {
      await result.current.selectSession(sess1);
    });
    expect(result.current.activeSession?.id).toBe(sess1);
    expect(sseSignals).toHaveLength(1);
    expect(sseSignals[0]!.signal.aborted).toBe(false);

    // 2. 尝试打开二店会话 → 弹出跨店提示，原一店 SSE 绝不断流
    await act(async () => {
      await result.current.selectSession(sess2);
    });
    expect(result.current.crossStoreNotice?.targetStoreId).toBe(store2);
    expect(result.current.activeSession?.id).toBe(sess1);
    expect(sseSignals[0]!.signal.aborted).toBe(false);

    // 3. 点击「返回」关闭提示，原一店 SSE 仍存活
    act(() => {
      result.current.dismissCrossStoreNotice();
    });
    expect(result.current.crossStoreNotice).toBeNull();
    expect(sseSignals[0]!.signal.aborted).toBe(false);

    // 4. 切换门店到 store2 后打开 sess2 → 成功打开并建立新 SSE
    rerender({ storeId: store2 });
    await act(async () => {
      await result.current.selectSession(sess2);
    });
    expect(result.current.crossStoreNotice).toBeNull();
    expect(result.current.activeSession?.id).toBe(sess2);
    expect(sseSignals.at(-1)?.sessionId).toBe(sess2);
  });

  it('B2-P1-06：retryLast 重试再次失败时保留已恢复草稿，重试成功后仅清理同版草稿', async () => {
    const sessId = 'sess_retry_b2' as SessionId;
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });
    vi.spyOn(runSse, 'consumeAgentSessionSse').mockResolvedValue(undefined);
    vi.spyOn(merchantAgentApi, 'createSession').mockResolvedValue({
      id: sessId,
      storeId: 'st_01' as StoreId,
      createdBy: 'usr_owner' as UserId,
      agentCode: 'orchestrator',
      title: '重试测试',
      titleSource: 'TRUNCATED',
      spawnSource: 'USER_CHAT',
      status: 'ACTIVE',
      visibilityScope: 'PRIVATE',
      eventCount: 0,
      lastRunId: null,
      archivedAt: null,
      lastActiveAt: '2026-12-24T10:00:00.000Z',
      createdAt: '2026-12-24T10:00:00.000Z',
    });

    const sendSpy = vi
      .spyOn(merchantAgentApi, 'sendMessage')
      .mockRejectedValueOnce(new Error('首次发送网络波动'))
      .mockRejectedValueOnce(new Error('重试仍然失败'))
      .mockResolvedValueOnce({
        turnId: 'atrn_ok_1' as AgentTurnId,
        threadId: 'athr_ok_1' as AgentThreadId,
        coalesced: false,
        segmentCount: 1,
        queueOrder: 0,
      } as never);

    const { result } = renderHook(() =>
      useWorkbenchController({
        tenantId: 'tn_retry',
        userId: 'usr_retry',
        currentStoreId: 'st_01' as StoreId,
        onRefreshPendingBadge: vi.fn(),
      }),
    );

    act(() => {
      result.current.updateDraft((prev) => ({ ...prev, text: '帮我查二店营业额' }));
    });

    // 1. 首次发送失败 → 恢复草稿
    await act(async () => {
      const ok = await result.current.sendMessage();
      expect(ok).toBe(false);
    });
    expect(result.current.draft.text).toBe('帮我查二店营业额');

    // 2. 重试再次失败 → 绝不清空草稿
    await act(async () => {
      result.current.retryLast();
    });
    await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(2));
    expect(result.current.draft.text).toBe('帮我查二店营业额');

    // 3. 第三次重试成功 → 清理与已发送内容相同的草稿
    await act(async () => {
      result.current.retryLast();
    });
    await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.draft.text).toBe(''));
  });

  it('B2-P1-01：WorkbenchPage 能力契约临时受限时仅派生受限态，不覆写 localStorage 偏好，能力恢复后自动还原', async () => {
    window.localStorage.setItem(
      'ls.workbench.prefs:tn_cap:usr_cap',
      JSON.stringify({ thinkingMode: 'DEEP', webSearchMode: 'ON' }),
    );
    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });

    const baseModality = { status: 'ON', maxSizeMb: 10, acceptedMimeTypes: [] };
    const restrictedCap = {
      agentCode: 'orchestrator',
      thinkingControl: 'HIDDEN',
      maxAttachmentsPerTurn: 5,
      modalities: { image: baseModality, document: baseModality, audio: baseModality, video: baseModality },
      webSearch: { enabled: false, unavailableReason: '暂未开通联网' },
    };
    const recoveredCap = {
      ...restrictedCap,
      thinkingControl: 'TOGGLEABLE',
      webSearch: { enabled: true },
    };
    const getCapSpy = vi
      .spyOn(merchantAgentApi, 'getCapabilities')
      .mockResolvedValueOnce(restrictedCap as never)
      .mockResolvedValueOnce(recoveredCap as never);

    const { readWorkbenchPrefs } = await import('./workbench-storage');
    render(
      <MemoryRouter>
        <MerchantSessionProvider
          initialOverride={{
            tenant: { id: 'tn_cap', name: '测试企业', isFrozen: false, creditBalance: 100 } as never,
            user: { id: 'usr_cap' as UserId, name: '王总', role: 'tenant_owner' },
            stores: [{ id: 'st_01' as StoreId, name: '一店' }],
            pendingApprovalCount: 0,
          }}
        >
          <WorkbenchPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    // 1. 能力受限态：深度思考按钮隐藏、联网搜索禁用，但 localStorage 原始偏好未被篡改
    await waitFor(() => expect(getCapSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: '深度思考' })).toBeNull());
    expect(readWorkbenchPrefs('tn_cap', 'usr_cap')).toEqual({
      thinkingMode: 'DEEP',
      webSearchMode: 'ON',
    });

    // 2. 触发窗口聚焦刷新能力契约恢复 → 自动还原 DEEP 与 ON
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(getCapSpy).toHaveBeenCalledTimes(2));
    const deepBtn = await screen.findByRole('button', { name: '深度思考' });
    expect(deepBtn.getAttribute('aria-pressed')).toBe('true');
    const webBtn = await screen.findByRole('button', { name: '联网搜索设置' });
    expect(webBtn.textContent).toContain('开启联网');
    expect(webBtn.getAttribute('aria-pressed')).toBe('true');
    expect(webBtn.getAttribute('data-active')).toBe('true');
    expect(readWorkbenchPrefs('tn_cap', 'usr_cap')).toEqual({
      thinkingMode: 'DEEP',
      webSearchMode: 'ON',
    });
  });

  it('双发裁决 steerQueuedTurn：先 steerTurn 后 withdrawQueuedTurn，steerTurn 失败时不误删排队消息', async () => {
    const activeTurnId = 'atrn_active_1' as AgentTurnId;
    const queuedTurnId = 'atrn_queued_1' as AgentTurnId;
    const sessionId = 'ses_steer_1' as SessionId;

    vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [] });
    vi.spyOn(merchantAgentApi, 'getSessionDetail').mockResolvedValue({
      id: sessionId,
      title: '测试会话',
      agentCode: 'orchestrator',
      status: 'ACTIVE',
      visibilityScope: 'PRIVATE',
      messages: [],
      hasEarlier: false,
      activeTurn: {
        turnId: activeTurnId,
        threadId: 'athr_1' as AgentThreadId,
        status: 'RUNNING',
        waitKind: null,
        deadlineAt: null,
        pendingSteersCount: 0,
      },
      queuedTurns: [
        {
          turnId: queuedTurnId,
          threadId: 'athr_1' as AgentThreadId,
          queueOrder: 1,
          text: '把周六周日分开列出来',
          fileCount: 0,
          fileIds: [],
          editable: true,
          createdAt: '2026-12-27T10:00:00.000Z',
        },
      ],
    } as never);

    const callOrder: string[] = [];
    const steerSpy = vi
      .spyOn(merchantAgentApi, 'steerTurn')
      .mockRejectedValueOnce(new Error('network error'))
      .mockImplementationOnce(async () => {
        callOrder.push('steer');
        return { accepted: true } as never;
      });
    const withdrawSpy = vi
      .spyOn(merchantAgentApi, 'withdrawQueuedTurn')
      .mockImplementation(async () => {
        callOrder.push('withdraw');
        return { ok: true } as never;
      });

    const { result } = renderHook(() =>
      useWorkbenchController({
        tenantId: 'tn_steer',
        userId: 'usr_steer',
        currentStoreId: 'st_01' as StoreId,
        initialSessionId: sessionId,
        onRefreshPendingBadge: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.activeSession?.activeTurn?.turnId).toBe(activeTurnId));

    // 1. steerTurn 失败 → 绝不误删原排队消息
    await act(async () => {
      await result.current.steerQueuedTurn(queuedTurnId, '把周六周日分开列出来');
    });
    expect(steerSpy).toHaveBeenCalledTimes(1);
    expect(withdrawSpy).not.toHaveBeenCalled();

    // 2. steerTurn 成功 → 顺序为先 steer 后 withdraw
    await act(async () => {
      await result.current.steerQueuedTurn(queuedTurnId, '把周六周日分开列出来');
    });
    expect(callOrder).toEqual(['steer', 'withdraw']);
    expect(withdrawSpy).toHaveBeenCalledWith(queuedTurnId);
  });
});
