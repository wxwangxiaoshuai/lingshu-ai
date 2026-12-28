import type { ConnectorDto, ConnectorId, FileId, StoreId, TenantId, UserId } from '@lingshu/shared';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { merchantCapabilityApi } from '../../api/capability-api';
import { MerchantSessionProvider } from '../../session/merchant-session';
import { WorkbenchPage } from '../WorkbenchPage';
import { useWorkbenchDraft } from './useWorkbenchDraft';
import { readWorkbenchTools, writeWorkbenchTools } from './workbench-storage';

const scope = { tenantId: 'tn_shop', userId: 'usr_owner', storeId: 'st_lake', sessionKey: '__new__' };
const skill: AgentSkillItemDto = {
  id: 'sk_copy', skillCode: 'promotion', scope: 'PLATFORM', enabled: true,
  title: '活动文案', summary: '起草活动文案', content: '仅在目录中可见',
};
const connector: ConnectorDto = {
  id: 'conn_store' as ConnectorId, name: '门店系统', slug: 'store', description: '门店',
  status: 'ACTIVE', ownerScope: 'TENANT', ownerUserId: null, icon: null, category: 'crm_im',
  transportType: 'MCP_STREAMABLE_HTTP', endpointConfig: {}, authScope: 'NONE', authType: 'NONE',
  authConfig: {}, toolsSnapshot: [], toolCount: 1, toolsSyncedAt: null, installedEnabled: true,
  toolOverrides: {}, credentialStatus: 'NONE', credentialMaskedHint: null,
  createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('工作台重新载入', () => {
  it('刷新清除正文、附件、示例和撤销记录，只按白名单保留选择', () => {
    const legacy = 'ls.workbench.draft:tn_shop:usr_owner:st_lake:__new__';
    sessionStorage.setItem(legacy, '之前版本写入的正文');
    const mount = () => renderHook(() => useWorkbenchDraft({ ...scope, skills: [skill], connectors: [connector] }));
    const first = mount();
    expect(sessionStorage.getItem(legacy)).toBeNull();
    expect(first.result.current.draft.text).toBe('');
    act(() => first.result.current.updateDraft(prev => ({
      ...prev, text: '临时正文', starter: { id: 'profile', original: '原文' },
      attachments: [{ fileId: 'file_a' as FileId, fileName: '文件', mimeType: 'image/png', sizeBytes: 8 }],
      skills: [skill], connectorMode: 'CUSTOM', selectedConnectorIds: [connector.id],
      thinkingMode: 'DEEP', webSearchMode: 'OFF',
    })));
    first.unmount();
    expect(Object.values(sessionStorage)).toEqual([JSON.stringify({
      skillCodes: ['promotion'], connectorIds: [connector.id],
    })]);
    expect(Object.values(localStorage)).toEqual([JSON.stringify({ thinkingMode: 'DEEP', webSearchMode: 'OFF' })]);
    const next = mount();
    expect(next.result.current.draft).toMatchObject({
      text: '', attachments: [], thinkingMode: 'DEEP', webSearchMode: 'OFF',
      skills: [skill], connectorMode: 'CUSTOM', selectedConnectorIds: [connector.id],
    });
    expect(next.result.current.draft.starter).toBeUndefined();
    act(() => next.result.current.updateDraft(prev => ({ ...prev, skills: [], selectedConnectorIds: [] })));
    next.unmount();
    expect(mount().result.current.draft).toMatchObject({
      text: '', skills: [], connectorMode: 'CUSTOM', selectedConnectorIds: [],
    });
  });

  it('目录迟到时保留新输入，跳过失效技能与未授权连接器，不退回全部启用', () => {
    writeWorkbenchTools(scope, { skillCodes: ['removed', 'promotion'], connectorIds: [connector.id] });
    const page = renderHook((loaded: boolean) => useWorkbenchDraft({
      ...scope, skills: loaded ? [skill, { ...skill, skillCode: 'removed', enabled: false }] : [],
      connectors: loaded ? [{ ...connector, installedEnabled: false }] : [],
    }), { initialProps: false });
    act(() => page.result.current.updateDraft(prev => ({ ...prev, text: '新输入' })));
    page.rerender(true);
    expect(page.result.current.draft).toMatchObject({
      text: '新输入', skills: [skill], connectorMode: 'CUSTOM', selectedConnectorIds: [],
    });
    act(() => page.result.current.updateDraft(prev => ({ ...prev, connectorMode: 'AUTO', skills: [] })));
    expect(readWorkbenchTools(scope)).toEqual({ skillCodes: [], connectorIds: null });
  });

  it('手动重置后，迟到的连接器列表不能再选回原来的范围', () => {
    writeWorkbenchTools(scope, { skillCodes: [], connectorIds: [connector.id] });
    const page = renderHook((loaded: boolean) => useWorkbenchDraft({
      ...scope, skills: [], connectors: loaded ? [connector] : [],
    }), { initialProps: false });
    act(() => page.result.current.updateDraft(prev => ({ ...prev, connectorMode: 'AUTO' })));
    page.rerender(true);
    expect(page.result.current.draft).toMatchObject({ connectorMode: 'AUTO', selectedConnectorIds: [] });
  });
});

function renderHome() {
  vi.spyOn(merchantAgentApi, 'listSessions').mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
  vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({ items: [skill] });
  vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({ items: [connector] });
  return render(
    <MemoryRouter initialEntries={['/workbench']}>
      <MerchantSessionProvider initialOverride={{
        user: { id: scope.userId as UserId, name: '店主', role: 'tenant_owner' },
        tenant: {
          id: scope.tenantId as TenantId, name: '测试门店', status: 'ACTIVE', isFrozen: false,
          planCode: 'PRO', planName: '专业版', creditBalance: 0, telecomBalanceMicros: 0, entitlementKeys: [],
        },
        stores: [{ id: scope.storeId as StoreId, name: '湖滨店' }], pendingApprovalCount: 0,
      }}>
        <WorkbenchPage />
      </MerchantSessionProvider>
    </MemoryRouter>,
  );
}

it('引导和场景只预填，连续试选可撤回，手改后的内容可作为新原稿', async () => {
  const create = vi.spyOn(merchantAgentApi, 'createSession');
  renderHome();
  const btn = (name: string | RegExp) => screen.getByRole('button', { name });
  const input = screen.getByLabelText<HTMLTextAreaElement>('消息');
  expect(input.value).toBe('');
  fireEvent.change(input, { target: { value: '手写内容' } });
  fireEvent.click(btn('介绍我的店'));
  expect(input.value).toContain('门店的经营画像');
  fireEvent.click(btn('检查宣传语'));
  expect(input.value).toContain('风险词');
  expect(btn('检查宣传语').getAttribute('aria-current')).toBe('step');
  fireEvent.click(btn('恢复原稿'));
  expect(input.value).toBe('手写内容');
  fireEvent.click(btn(/^文案合规检查/));
  fireEvent.change(input, { target: { value: '请检查我修改后的文案' } });
  expect(screen.queryByRole('button', { name: '恢复原稿' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('tab', { name: '做体检' }), { key: 'ArrowRight' });
  fireEvent.click(await screen.findByRole('button', { name: /^地图找客户/ }));
  fireEvent.click(btn('恢复原稿'));
  expect(input.value).toBe('请检查我修改后的文案');
  expect(btn('检查宣传语').getAttribute('aria-current')).toBe('step');
  fireEvent.click(btn('收起新手起步条'));
  fireEvent.click(btn('恢复新手引导'));
  expect(btn('检查宣传语')).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});
