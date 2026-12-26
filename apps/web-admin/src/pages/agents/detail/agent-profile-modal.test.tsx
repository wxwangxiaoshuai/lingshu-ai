import type { AgentPresetListItem, ChatRoutingProfileSummaryDto } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminCapabilityApi } from '../../../api/capability-api';
import { AgentProfileModal } from './AgentProfileModal';

const CHAT_PROFILES: readonly ChatRoutingProfileSummaryDto[] = [
  {
    profileKey: 'chat.standard',
    displayName: '默认对话路由',
    description: '标准对话',
    status: 'ACTIVE',
    capabilitiesSummary: '文本/图片',
  },
];

describe('AgentProfileModal 商家端交互配置（P0-1）', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('受保护总管家以只读展示交互模式且提交时不透传 interactionMode', async () => {
    const updateSpy = vi.spyOn(adminCapabilityApi, 'updatePreset').mockResolvedValue({
      agentCode: 'orchestrator',
      name: 'AI 经营总管家',
      icon: 'mecha:orchestrator',
      publishedVersion: 1,
      isProtected: true,
      interactionMode: 'orchestrator_hub',
      delegationPrompt: null,
      workspaceEntry: null,
    });
    const onSaved = vi.fn();

    const orchestratorPreset: AgentPresetListItem = {
      agentCode: 'orchestrator',
      name: 'AI 经营总管家',
      icon: 'mecha:orchestrator',
      category: 'ORCHESTRATION',
      description: '统筹全局',
      isProtected: true,
      status: 'ACTIVE',
      publishedVersion: 1,
      interactionMode: 'orchestrator_hub',
      delegationPrompt: null,
      workspaceEntry: null,
    };

    render(
      <AgentProfileModal
        open
        mode="edit"
        preset={orchestratorPreset}
        chatProfiles={CHAT_PROFILES}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    expect(screen.getByText('总管家主入口（系统锁定）')).toBeTruthy();
    expect(screen.queryByLabelText(/默认引导语/)).toBeNull();
    expect(screen.queryByLabelText(/专属空间路由/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '保存基础档案' }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy.mock.calls[0]?.[1]).not.toHaveProperty('interactionMode');
    expect(onSaved).toHaveBeenCalledWith('orchestrator', false);
  });

  it('编辑普通员工：支持保存默认引导语与清空 workspaceEntry', async () => {
    const updateSpy = vi.spyOn(adminCapabilityApi, 'updatePreset').mockResolvedValue({
      agentCode: 'acquisition',
      name: '获客官',
      icon: 'mecha:acquisition',
      publishedVersion: 1,
      interactionMode: 'orchestrator_delegated',
      delegationPrompt: '帮我安排获客官策划一条门店爆款笔记：',
      workspaceEntry: null,
    });

    const acqPreset: AgentPresetListItem = {
      agentCode: 'acquisition',
      name: '获客官',
      icon: 'mecha:acquisition',
      category: 'CONTENT_GROWTH',
      description: '内容获客',
      isProtected: false,
      status: 'ACTIVE',
      publishedVersion: 1,
      interactionMode: 'orchestrator_delegated',
      delegationPrompt: '旧引导语',
      workspaceEntry: null,
    };

    render(
      <AgentProfileModal
        open
        mode="edit"
        preset={acqPreset}
        chatProfiles={CHAT_PROFILES}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const promptInput = screen.getByLabelText(/默认引导语/);
    fireEvent.change(promptInput, { target: { value: '帮我安排获客官策划一条门店爆款笔记：' } });
    fireEvent.click(screen.getByRole('button', { name: '保存基础档案' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy.mock.calls[0]?.[1]).toMatchObject({
      interactionMode: 'orchestrator_delegated',
      delegationPrompt: '帮我安排获客官策划一条门店爆款笔记：',
      workspaceEntry: null,
    });
  });

  it('编辑 dedicated_workspace 员工：校验路由合法性并提交 workspaceEntry 且清空 delegationPrompt', async () => {
    const { toast } = await import('@lingshu/ui');
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => 'err' as never);
    const updateSpy = vi.spyOn(adminCapabilityApi, 'updatePreset').mockResolvedValue({
      agentCode: 'copy_studio',
      name: '内容排版工作室',
      icon: 'mecha:acquisition',
      publishedVersion: 1,
      interactionMode: 'dedicated_workspace',
      delegationPrompt: null,
      workspaceEntry: { routePath: '/agents/copy-studio', actionLabel: '打开工作室' },
    });

    const studioPreset: AgentPresetListItem = {
      agentCode: 'copy_studio',
      name: '内容排版工作室',
      icon: 'mecha:acquisition',
      category: 'SALES_CONVERSION',
      description: '专属排版空间',
      isProtected: false,
      status: 'ACTIVE',
      publishedVersion: 1,
      interactionMode: 'dedicated_workspace',
      delegationPrompt: null,
      workspaceEntry: { routePath: '/agents/old-studio', actionLabel: '旧入口' },
    };

    render(
      <AgentProfileModal
        open
        mode="edit"
        preset={studioPreset}
        chatProfiles={CHAT_PROFILES}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const routeInput = screen.getByLabelText(/专属空间路由/);
    const labelInput = screen.getByLabelText(/入口按钮文案/);

    // 非法开放重定向路由被阻断
    fireEvent.change(routeInput, { target: { value: '//evil.com' } });
    fireEvent.click(screen.getByRole('button', { name: '保存基础档案' }));
    expect(toastErrorSpy).toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();

    // 合法路由通过并提交
    fireEvent.change(routeInput, { target: { value: '/agents/copy-studio' } });
    fireEvent.change(labelInput, { target: { value: '打开工作室' } });
    fireEvent.click(screen.getByRole('button', { name: '保存基础档案' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy.mock.calls[0]?.[1]).toMatchObject({
      interactionMode: 'dedicated_workspace',
      delegationPrompt: null,
      workspaceEntry: { routePath: '/agents/copy-studio', actionLabel: '打开工作室' },
    });
  });
});
