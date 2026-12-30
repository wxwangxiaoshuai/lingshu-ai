import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  findOfficialConnectorTemplate,
  OFFICIAL_CONNECTOR_TEMPLATES,
  type AgentDossierDto,
  type ConnectorTemplateCatalogResponseDto,
} from '@lingshu/shared';
import { AgentDossierModal } from '@lingshu/ui';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merchantCapabilityApi } from '../../api/capability-api';
import { ConnectorsTab } from './ConnectorsTab';
import { ConnectorTemplateConfigModal } from './ConnectorTemplateConfigModal';

const SAMPLE_CATALOG: ConnectorTemplateCatalogResponseDto = {
  tenantIndustry: 'retail',
  tenantIndustryLabel: '零售商超',
  planCode: 'LITE',
  items: OFFICIAL_CONNECTOR_TEMPLATES.map((tpl) => ({
    ...tpl,
    isIndustryRecommended: tpl.targetIndustries.includes('retail'),
    requiresUpgrade: tpl.minPlanCode === 'PRO',
    installedCount: tpl.templateCode === 'webhook_group_card' ? 1 : 0,
  })),
};

const SAMPLE_DOSSIER: AgentDossierDto = {
  header: {
    agentCode: 'radar',
    name: '全域拓客雷达',
    icon: null,
    description: '自动挖掘高意向商机并推进线索池',
    roleCategory: 'CUSTOMER_FOLLOWUP',
    roleCategoryLabel: '获客拓客',
    interactionMode: 'orchestrator_delegated',
    accessDecision: 'INCLUDED',
    isOrchestrator: false,
    delegationPrompt: null,
    workspaceEntry: null,
  },
  tab1_capabilities: { featuredSkills: [] },
  tab2_skillsAndData: {
    nativeAbilities: [
      { code: 'sys_map', title: '地图找客与周边竞品雷达', summary: '按区域扫描潜在客户' },
    ],
    skills: [],
    kbPolicyMode: 'SCOPED',
    kbPolicySummary: '默认优先检索门店资料',
    isUsingExplicitKbBinding: false,
    canAdjustKbBinding: true,
    boundKbIds: [],
    availableKbs: [],
    canAdjustConnectorBinding: true,
    boundConnectorIds: null,
    tenantConnectors: [],
    personalConnectors: [],
    recommendedTemplates: [
      {
        templateCode: 'webhook_group_card',
        name: findOfficialConnectorTemplate('webhook_group_card')!.name,
        description: '把高意向线索实时推送到团队群',
        icon: 'bell',
        tierLabel: '通用协同',
        minPlanCode: 'TRIAL',
        isIndustryRecommended: false,
        requiresUpgrade: false,
      },
    ],
  },
  tab3_collaboration: { summary: '由总管家派单', steps: [] },
  tab4_permissionsAndBilling: {
    accessDecision: 'INCLUDED',
    billingNote: '已包含',
    hitlBoundaries: [],
    progressiveTrustItems: [],
  },
};

describe('904 ConnectorsTab & ConnectorTemplateConfigModal', () => {
  afterEach(() => {
    cleanup();
  });
  it('展示双区视图（轻量空态 + 行业置顶模板库），LITE 点击 L3 弹出升级引导', () => {
    render(
      <MemoryRouter>
        <ConnectorsTab
          connectors={[]}
          templateCatalog={SAMPLE_CATALOG}
          canManageTeam
          canViewBilling
          wizardTriggerCount={0}
          layout="cards"
          onLayoutChange={() => {}}
          onRefresh={() => {}}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('还没有接入外部工具，可从下方官方模板快速开始。')).toBeTruthy();
    expect(screen.getByText('已按「零售商超」智能置顶')).toBeTruthy();
    expect(screen.getAllByText('本行业推荐').length).toBeGreaterThan(0);

    // 点击 L3 范本「查看升级」
    const upgradeButtons = screen.getAllByRole('button', { name: '查看升级' });
    fireEvent.click(upgradeButtons[0]!);
    expect(screen.getByRole('button', { name: '前往套餐升级' })).toBeTruthy();
  });

  it('测试连通失败内联展示可读错误且保留表单，运营角色禁用团队共享单选项', async () => {
    const testSpy = vi
      .spyOn(merchantCapabilityApi, 'testTemplateConnection')
      .mockResolvedValueOnce({
        ok: false,
        mode: 'SAFE_WEBHOOK_PING',
        durationMs: 120,
        message: '连接测试未通过：签名校验失败。请检查地址或密钥后重试。',
      });

    render(
      <ConnectorTemplateConfigModal
        open
        onOpenChange={() => {}}
        template={findOfficialConnectorTemplate('webhook_group_card')}
        canManageTeam={false}
      />,
    );

    expect(screen.getByText(/团队共享连接器需由老板或店长配置/)).toBeTruthy();
    const urlInput = screen.getByLabelText(/群机器人 Webhook 地址/);
    fireEvent.change(urlInput, {
      target: { value: 'https://open.example.com/open-apis/bot/v2/hook/test-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '测试连通性' }));

    await waitFor(() => {
      expect(screen.getByText(/签名校验失败/)).toBeTruthy();
    });
    expect((urlInput as HTMLInputElement).value).toContain('test-123');
    testSpy.mockRestore();
  });

  it('双层 Modal 叠开（员工档案 -> 模板配置）按 Esc 仅关闭顶层弹窗，底层档案保持打开', async () => {
    function StackedHarness() {
      const [dossierOpen, setDossierOpen] = useState(true);
      const [tplOpen, setTplOpen] = useState(false);
      return (
        <>
          <AgentDossierModal
            open={dossierOpen}
            onOpenChange={setDossierOpen}
            dossier={SAMPLE_DOSSIER}
            onConnectTemplate={() => setTplOpen(true)}
          />
          <ConnectorTemplateConfigModal
            open={tplOpen}
            onOpenChange={setTplOpen}
            template={findOfficialConnectorTemplate('webhook_group_card')}
            canManageTeam
            bindAgentCode="radar"
            bindAgentName="全域拓客雷达"
          />
        </>
      );
    }

    render(<StackedHarness />);
    const tab2 = screen.getByRole('tab', { name: '本领与工具' });
    fireEvent.mouseDown(tab2);
    fireEvent.click(tab2);

    const cardTemplateName = findOfficialConnectorTemplate('webhook_group_card')!.name;
    const connectBtn = screen.getByRole('button', { name: '去连接' });
    fireEvent.click(connectBtn);
    expect(screen.getByText(`配置「${cardTemplateName}」`)).toBeTruthy();

    // 按 Esc 仅关闭顶层模板配置弹窗，底层员工档案弹窗保持打开
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByText(`配置「${cardTemplateName}」`)).toBeNull();
    });
    expect(screen.getByRole('tab', { name: '本领与工具' })).toBeTruthy();
  });
});
