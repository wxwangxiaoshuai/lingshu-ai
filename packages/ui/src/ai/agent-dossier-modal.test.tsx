// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import type { AgentDossierDto } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentDossierModal } from './agent-dossier-modal.js';
import { computeMechaEyelidProgress } from './agent-mecha-avatar.js';

afterEach(() => {
  cleanup();
});

const SAMPLE_DOSSIER: AgentDossierDto = {
  header: {
    agentCode: 'acquisition',
    name: 'AI 获客官',
    icon: 'mecha:acquisition',
    description: '负责门店获客内容创作与投放素材准备',
    roleCategory: 'CONTENT_GROWTH',
    roleCategoryLabel: '内容获客',
    interactionMode: 'orchestrator_delegated',
    accessDecision: 'INCLUDED',
    isOrchestrator: false,
    delegationPrompt: '帮我安排获客官准备内容：',
    workspaceEntry: null,
  },
  tab1_capabilities: {
    featuredSkills: [
      {
        skillCode: 'xhs_note_copy',
        guide: {
          userProvides: '门店核心卖点与活动价格',
          dataScopeSummary: '参考品牌与营销素材知识库',
          boundarySummary: '对外发布前需您确认',
        },

        title: '小红书种草笔记',
        summary: '结合门店卖点生成爆款图文笔记',
        sampleOutputTitle: '周末焕肤卡种草笔记示例',
        sampleOutputContent: '标题：周末闺蜜打卡！\n正文：高转化结构化内容。',
        starterPrompt: '请按小红书种草笔记招式，为本店写一篇周末焕肤活动笔记',
        isTenantPrivate: false,
        isPinned: false,
      },
      {
        skillCode: 'short_video_hook',
        title: '短视频前3秒脚本',
        summary: '打造高完播率门店短视频口播脚本',
        sampleOutputTitle: '短视频口播脚本示例',
        sampleOutputContent: '0-3秒：别再花冤枉钱了！',
        starterPrompt: '请按短视频前3秒脚本招式写一条口播脚本',
        isTenantPrivate: true,
        isPinned: true,
      },
    ],
  },
  tab2_skillsAndData: {
    nativeAbilities: [
      {
        code: 'sys_viral',
        title: '爆款拆解与脚本创作',
        summary: '拆解同行爆款结构并生成多平台图文与短视频脚本',
      },
      {
        code: 'sys_compliance',
        title: '广告法与违禁词把关',
        summary: '自动排查营销文案与话术中的合规风险词',
      },
    ],
    skills: [
      {
        id: 'askl_1',
        skillCode: 'xhs_note_copy',
        title: '小红书种草笔记',
        summary: '生成爆款笔记',
        scope: 'PLATFORM',
        category: 'content_growth',
        categoryLabel: '内容获客',
        isPinned: false,
        hasSampleOutput: true,
        requiredConnectors: [],
      },
    ],
    kbPolicyMode: 'SCOPED',
    kbPolicySummary: '默认优先检索「品牌与产品服务、活动与营销素材」相关资料',
    isUsingExplicitKbBinding: false,
    canAdjustKbBinding: true,
    boundKbIds: [],
    availableKbs: [
      {
        id: 'kb_1',
        name: '门店产品价目表',
        scope: 'TENANT_GLOBAL',
        storeId: null,
        storeName: null,
        bizScope: 'brand_product',
        bizScopeLabel: '品牌与产品服务',
        docCount: 12,
        isBound: false,
        isRecommendedByPolicy: true,
      },
    ],
    canAdjustConnectorBinding: true,
    boundConnectorIds: null,
    tenantConnectors: [
      {
        id: 'conn_1',
        slug: 'wh_card_1',
        name: '销售高意向线索群',
        templateCode: 'webhook_group_card',
        templateName: '群卡片机器人',
        category: 'office_general',
        status: 'READY',
        degradedHint: null,
        isRecommendedByDefault: true,
        isEquipped: true,
      },
    ],
    personalConnectors: [],
    recommendedTemplates: [
      {
        templateCode: 'webhook_group_internal',
        name: '企微内部群机器人',
        description: '向企业微信内部工作群实时播报高意向线索',
        icon: 'message-square',
        tierLabel: '通用协同',
        minPlanCode: 'TRIAL',
        isIndustryRecommended: false,
        requiresUpgrade: false,
      },
    ],
  },
  tab3_collaboration: {
    summary: '由 AI 经营总管家统筹派单并回收成果。',
    steps: [
      {
        stepOrder: 1,
        roleLabel: '统筹派单',
        agentCode: 'orchestrator',
        agentName: 'AI 经营总管家',
        description: '识别需求并委派获客官',
      },
      {
        stepOrder: 2,
        roleLabel: '专项执行',
        agentCode: 'acquisition',
        agentName: 'AI 获客官',
        description: '产出小红书与短视频草稿',
      },
    ],
  },
  tab4_permissionsAndBilling: {
    accessDecision: 'INCLUDED',
    billingNote: '当前套餐已包含该数字员工编制，正常使用仅按实际调用消耗积分。',
    hitlBoundaries: [
      {
        actionType: 'social.publish',
        actionLabel: '对外发布内容',
        level: 'L2_INLINE_CONFIRM',
        levelLabel: '执行前需您点击确认',
      },
    ],
    progressiveTrustItems: [
      {
        id: 'tam_1',
        scope: 'STORE',
        storeId: 'sto_1',
        storeName: '朝阳旗舰店',
        actionType: 'social.draft',
        actionLabel: '保存草稿',
        consecutiveApprovedCount: 5,
        upgradedAt: '2026-12-01T00:00:00.000Z',
        canRevoke: true,
      },
    ],
  },
};

describe('AgentDossierModal 与机甲自然眨眼曲线', () => {
  it('眼睑闭合曲线严格对齐 560ms（180ms 闭合 / 100ms 保持 / 280ms 睁开）', () => {
    expect(computeMechaEyelidProgress(0)).toBe(0);
    expect(computeMechaEyelidProgress(90)).toBeCloseTo(0.5, 4);
    expect(computeMechaEyelidProgress(180)).toBe(1);
    expect(computeMechaEyelidProgress(280)).toBe(1);
    expect(computeMechaEyelidProgress(420)).toBeCloseTo(0.5, 4);
    expect(computeMechaEyelidProgress(560)).toBe(0);
  });

  it('支持 Tab 1 方向键切换招式、联动动态主按钮并触发 onTrySkill', () => {
    const onTrySkill = vi.fn();
    render(
      <AgentDossierModal
        open
        onOpenChange={() => {}}
        dossier={SAMPLE_DOSSIER}
        onTrySkill={onTrySkill}
      />,
    );

    expect(screen.getByText('周末焕肤卡种草笔记示例')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /试用「小红书种草笔记」示例/ })).toBeInTheDocument();

    const tablist = screen.getByRole('tablist', { name: '精选招式列表' });
    expect(screen.getByText('门店核心卖点与活动价格')).toBeInTheDocument();
    fireEvent.keyDown(tablist, { key: 'ArrowDown' });

    const tabs = screen.getAllByRole('tab');
    const secondSkillTab = tabs.find((el) => el.textContent?.includes('短视频前3秒脚本'));
    expect(secondSkillTab).toBeTruthy();
    expect(document.activeElement).toBe(secondSkillTab);
    const skillPanel = document.getElementById(secondSkillTab?.getAttribute('aria-controls') ?? '');
    expect(skillPanel).toHaveAttribute('role', 'tabpanel');
    expect(skillPanel).toHaveAttribute('aria-labelledby', secondSkillTab?.id);

    expect(screen.queryByText('开始前需要什么')).toBeNull();
    expect(screen.getByText('短视频口播脚本示例')).toBeInTheDocument();
    const tryBtn = screen.getByRole('button', { name: /试用「短视频前3秒脚本」示例/ });
    fireEvent.click(tryBtn);
    expect(onTrySkill).toHaveBeenCalledTimes(1);
    expect(onTrySkill.mock.calls[0]?.[0]?.skillCode).toBe('short_video_hook');
  });

  it('DENIED 态未传 onUpgrade 时隐藏升级按钮并展示「联系管理员升级」静态提示', () => {
    const deniedDossier: AgentDossierDto = {
      ...SAMPLE_DOSSIER,
      header: { ...SAMPLE_DOSSIER.header, accessDecision: 'DENIED' },
      tab4_permissionsAndBilling: {
        ...SAMPLE_DOSSIER.tab4_permissionsAndBilling,
        accessDecision: 'DENIED',
      },
    };
    const { rerender } = render(
      <AgentDossierModal open onOpenChange={() => {}} dossier={deniedDossier} />,
    );
    expect(screen.getByText('联系管理员升级')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /升级套餐解锁/ })).not.toBeInTheDocument();

    const onUpgrade = vi.fn();
    rerender(
      <AgentDossierModal open onOpenChange={() => {}} dossier={deniedDossier} onUpgrade={onUpgrade} />,
    );
    const upgradeBtn = screen.getByRole('button', { name: /升级套餐解锁/ });
    fireEvent.click(upgradeBtn);
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });

  it('支持切换至 Tab 2 本领与工具（开箱本领/知识库/外部工具三态保存与去连接）与 Tab 4 收回渐进授权', () => {
    const onSaveKbBinding = vi.fn();
    const onSaveConnectorBinding = vi.fn();
    const onConnectTemplate = vi.fn();
    const onRevokeTrust = vi.fn();
    render(
      <AgentDossierModal
        open
        onOpenChange={() => {}}
        dossier={SAMPLE_DOSSIER}
        onSaveKbBinding={onSaveKbBinding}
        onSaveConnectorBinding={onSaveConnectorBinding}
        onConnectTemplate={onConnectTemplate}
        onRevokeTrust={onRevokeTrust}
      />,
    );

    const tab2 = screen.getByRole('tab', { name: '本领与工具' });
    fireEvent.mouseDown(tab2);
    fireEvent.click(tab2);
    expect(screen.getByText('开箱即用本领')).toBeTruthy();
    expect(screen.getByText('爆款拆解与脚本创作')).toBeTruthy();

    const checkbox = screen.getByRole('checkbox', { name: '绑定知识库 门店产品价目表' });
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: '保存绑定' }));
    expect(onSaveKbBinding).toHaveBeenCalledWith('acquisition', ['kb_1']);

    // 取消勾选默认推荐的团队共享外部工具，保存为明确禁用 []
    const connCheckbox = screen.getByRole('checkbox', { name: '为该员工装备外部工具 销售高意向线索群' });
    fireEvent.click(connCheckbox);
    fireEvent.click(screen.getByRole('button', { name: '保存装备' }));
    expect(onSaveConnectorBinding).toHaveBeenCalledWith('acquisition', []);

    // 点击推荐扩展「去连接」
    fireEvent.click(screen.getByRole('button', { name: '去连接' }));
    expect(onConnectTemplate).toHaveBeenCalledTimes(1);

    const tab4 = screen.getByRole('tab', { name: '权限与计费' });
    fireEvent.mouseDown(tab4);
    fireEvent.click(tab4);
    fireEvent.click(screen.getByRole('button', { name: '收回自动信任' }));
    expect(onRevokeTrust).toHaveBeenCalledTimes(1);
  });

  it('刷新中和刷新失败时不能继续操作旧档案', () => {
    const props = { open: true, dossier: SAMPLE_DOSSIER, onOpenChange: vi.fn(), onRetry: vi.fn() };
    const { rerender } = render(<AgentDossierModal {...props} loading />);
    expect(screen.queryByRole('tab')).toBeNull();
    rerender(<AgentDossierModal {...props} errorMessage="刷新失败" />);
    expect(screen.getByRole('alert').textContent).toBe('刷新失败');
    expect(screen.getAllByRole('button').every(b => /关闭|重新加载|Close/.test(b.textContent || b.getAttribute('aria-label') || ''))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(props.onRetry).toHaveBeenCalledOnce();
  });
});
