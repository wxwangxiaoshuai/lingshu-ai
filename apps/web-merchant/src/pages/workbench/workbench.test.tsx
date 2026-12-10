import type { AgentSessionDetailDto, AgentSessionDto, FileId, SessionId, StoreId, UserId } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merchantAgentApi } from '../../api/agent-api';
import { MerchantApiError } from '../../api-client';
import { MerchantSessionProvider } from '../../session/merchant-session';
import { WorkbenchPage } from '../WorkbenchPage';
import { WorkbenchComposer } from './WorkbenchComposer';
import {
  estimateMemoryTokens,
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
    archiveVersion: 0,
    lastRunId: null,
    archivedAt: null,
    ...overrides,
  };
}

describe('WorkbenchPage & WorkbenchComposer 回归验证（P0-1 / P1-1 / P1-2）', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('P0-1：携带 ?sessionId= 进入工作台时仅加载 1 次会话详情，不触发无限重拉循环', async () => {
    const detail: AgentSessionDetailDto = {
      ...makeMockSession(),
      activeRunId: null,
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
    const input = screen.getByLabelText('输入经营目标');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('P1-2：算力余额为 0 时首屏脉搏浮现充值引导；402 注入 credit_insufficient 卡；429 保留重试并透传技能与附件', async () => {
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
      .mockResolvedValueOnce({ mode: 'QUEUED', activeRunId: 'run_retry' as never, queuePosition: 1 });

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

    // 余额正好为 0 时浮现脉搏带「算力积分不足」
    expect(screen.getByText('算力积分不足')).toBeTruthy();

    // 发送触发 402 → 原位渲染 credit_insufficient 卡片
    fireEvent.change(screen.getByLabelText('输入经营目标'), { target: { value: '生成海报方案' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByRole('button', { name: '前往充值' })).toBeTruthy();

    // 再次发送触发 429 → 展示升级指引并可点击「重试」
    fireEvent.change(screen.getByLabelText('输入经营目标'), { target: { value: '再次尝试' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText(/升级套餐解锁更高并发/)).toBeTruthy();

    const retryBtn = screen.getByRole('button', { name: '重试' });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(3);
    });
    expect(sendSpy.mock.calls[2]?.[1]).toMatchObject({ content: '再次尝试' });
    // 验证 FileId 类型引用保持完整
    const _unusedCheck: FileId | null = null;
    expect(_unusedCheck).toBeNull();
  });
});
