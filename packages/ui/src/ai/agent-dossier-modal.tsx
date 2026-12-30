import type {
  AgentDossierDto,
  DossierProgressiveTrustItemDto,
  DossierRecommendedTemplateDto,
  FeaturedSkillCardDto,
} from '@lingshu/shared';
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../button.js';
import { Modal } from '../dialog.js';
import { UnderlineTabs } from '../form-field.js';
import { Heading, Text } from '../primitives.js';
import { Skeleton } from '../skeleton.js';
import { Tag } from '../tag.js';
import { AgentAvatar } from './agent-avatar.js';
import {
  DossierCapabilitiesTab,
  DossierCollaborationTab,
  DossierPermissionsTab,
  DossierSkillsAndDataTab,
} from './agent-dossier-tabs.js';

export type AgentDossierTabKey = 'capabilities' | 'skillsAndData' | 'collaboration' | 'permissions';

export interface AgentDossierModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly dossier: AgentDossierDto | null;
  readonly loading?: boolean;
  readonly errorMessage?: string | null;
  readonly onRetry?: () => void;
  readonly onTrySkill?: (skill: FeaturedSkillCardDto, dossier: AgentDossierDto) => void;
  readonly onPrimaryAction?: (dossier: AgentDossierDto) => void;
  readonly onUpgrade?: (dossier: AgentDossierDto) => void;
  readonly onSaveKbBinding?: (agentCode: string, boundKbIds: readonly string[]) => Promise<void> | void;
  readonly onSaveConnectorBinding?: (
    agentCode: string,
    boundConnectorIds: readonly string[] | null,
  ) => Promise<void> | void;
  readonly onConnectTemplate?: (
    template: DossierRecommendedTemplateDto,
    dossier: AgentDossierDto,
  ) => void;
  readonly onRevokeTrust?: (item: DossierProgressiveTrustItemDto, dossier: AgentDossierDto) => Promise<void> | void;
  readonly revokingTrustId?: string | null;
}

const ACCESS_TAG_META = {
  INCLUDED: { tone: 'green' as const, label: '随时待命' },
  TEMP_HIRE_ALLOWED: { tone: 'blue' as const, label: '按次雇佣' },
  DENIED: { tone: 'gray' as const, label: '未包含' },
};

/** 三态绑定严格相等比较：明确区分 null（默认推荐）与 []（明确禁用） */
function areTriStateBindingsEqual(
  a: readonly string[] | null,
  b: readonly string[] | null,
): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

function toggleConnectorTriState(input: {
  readonly draft: readonly string[] | null;
  readonly defaultRecommendedIds: readonly string[];
  readonly connectorId: string;
  readonly checked: boolean;
}): string[] {
  const base = input.draft === null ? [...input.defaultRecommendedIds] : [...input.draft];
  if (input.checked) {
    return base.includes(input.connectorId) ? base : [...base, input.connectorId];
  }
  return base.filter((id) => id !== input.connectorId);
}

/** 4 Tab 固定视口数字员工职业档案弹窗（951 stable viewport + 自然唤醒眨眼 + 动态 Footer 主按钮） */
export function AgentDossierModal({
  open,
  onOpenChange,
  dossier,
  loading = false,
  errorMessage = null,
  onRetry,
  onTrySkill,
  onPrimaryAction,
  onUpgrade,
  onSaveKbBinding,
  onSaveConnectorBinding,
  onConnectTemplate,
  onRevokeTrust,
  revokingTrustId,
}: AgentDossierModalProps) {
  const [activeTab, setActiveTab] = useState<AgentDossierTabKey>('capabilities');
  const [selectedSkillIdx, setSelectedSkillIdx] = useState(0);
  const [wakeToken, setWakeToken] = useState(0);
  const [draftBoundKbIds, setDraftBoundKbIds] = useState<string[]>([]);
  const [kbSaving, setKbSaving] = useState(false);
  const [draftBoundConnectorIds, setDraftBoundConnectorIds] = useState<string[] | null>(null);
  const [connectorSaving, setConnectorSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setActiveTab('capabilities');
      setSelectedSkillIdx(0);
      setWakeToken((t) => t + 1);
    }
  }, [open, dossier?.header.agentCode]);

  useEffect(() => {
    setDraftBoundKbIds([...(dossier?.tab2_skillsAndData.boundKbIds ?? [])]);
  }, [dossier?.header.agentCode, dossier?.tab2_skillsAndData.boundKbIds]);

  useEffect(() => {
    const raw = dossier?.tab2_skillsAndData.boundConnectorIds;
    setDraftBoundConnectorIds(raw === undefined || raw === null ? null : [...raw]);
  }, [dossier?.header.agentCode, dossier?.tab2_skillsAndData.boundConnectorIds]);

  const kbDirty = useMemo(() => {
    const orig = dossier?.tab2_skillsAndData.boundKbIds ?? [];
    if (orig.length !== draftBoundKbIds.length) return true;
    const origSet = new Set(orig);
    return draftBoundKbIds.some((id) => !origSet.has(id));
  }, [dossier?.tab2_skillsAndData.boundKbIds, draftBoundKbIds]);

  const connectorDirty = useMemo(() => {
    const orig = dossier?.tab2_skillsAndData.boundConnectorIds ?? null;
    return !areTriStateBindingsEqual(orig, draftBoundConnectorIds);
  }, [dossier?.tab2_skillsAndData.boundConnectorIds, draftBoundConnectorIds]);

  const defaultRecommendedConnectorIds = useMemo(
    () =>
      (dossier?.tab2_skillsAndData.tenantConnectors ?? [])
        .filter((c) => c.isRecommendedByDefault)
        .map((c) => c.id),
    [dossier?.tab2_skillsAndData.tenantConnectors],
  );

  const skills = dossier?.tab1_capabilities.featuredSkills ?? [];
  const activeIndex = Math.max(0, Math.min(selectedSkillIdx, skills.length - 1));
  const selectedSkill = skills[activeIndex] ?? null;

  const handleSaveKb = async () => {
    if (!dossier || !onSaveKbBinding) return;
    setKbSaving(true);
    try {
      await onSaveKbBinding(dossier.header.agentCode, draftBoundKbIds);
    } finally {
      setKbSaving(false);
    }
  };

  const handleSaveConnectorBinding = async () => {
    if (!dossier || !onSaveConnectorBinding) return;
    setConnectorSaving(true);
    try {
      await onSaveConnectorBinding(dossier.header.agentCode, draftBoundConnectorIds);
    } finally {
      setConnectorSaving(false);
    }
  };

  const renderFooter = () => {
    if (loading || errorMessage || !dossier) {
      return (
        <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      );
    }
    const { header } = dossier;
    const canTrySelected =
      activeTab === 'capabilities' &&
      header.accessDecision !== 'DENIED' &&
      selectedSkill &&
      !header.isOrchestrator &&
      Boolean(onTrySkill);

    let primaryLabel = header.isOrchestrator
      ? '进入工作台对话'
      : header.interactionMode === 'dedicated_workspace' && header.workspaceEntry
        ? header.workspaceEntry.actionLabel
        : '让总管家安排';

    if (header.accessDecision === 'DENIED') {
      primaryLabel = '升级套餐解锁';
    } else if (canTrySelected && selectedSkill) {
      primaryLabel = `试用「${selectedSkill.title}」示例`;
    }

    const handlePrimary = () => {
      if (header.accessDecision === 'DENIED') {
        onUpgrade?.(dossier);
      } else if (canTrySelected && selectedSkill) {
        onTrySkill?.(selectedSkill, dossier);
      } else {
        onPrimaryAction?.(dossier);
      }
    };

    const isDeniedWithoutUpgrade = header.accessDecision === 'DENIED' && !onUpgrade;

    return (
      <div className="flex w-full flex-wrap items-center justify-between gap-3">
        <Text size="label" tone="muted">
          {header.isOrchestrator
            ? '由 AI 经营总管家统一承接并调度全团队'
            : '所有任务在工作台统一留痕并受审批红线保护'}
        </Text>
        <div className="flex items-center gap-2 shrink-0">
          {isDeniedWithoutUpgrade ? (
            <Text size="label" tone="muted">联系管理员升级</Text>
          ) : null}
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {!isDeniedWithoutUpgrade ? (
            <Button type="button" variant="primary" onClick={handlePrimary}>
              <span>{primaryLabel}</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  const accessTag = dossier ? ACCESS_TAG_META[dossier.header.accessDecision] : null;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      identity={dossier ? (
          <div className="flex items-center gap-3.5">
            <AgentAvatar
              roleCode={dossier.header.agentCode}
              icon={dossier.header.icon}
              size="lg"
              animated
              wakeToken={wakeToken}
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Heading level={3} size="heading">{dossier.header.name}</Heading>
                <Tag tone="gray">{dossier.header.roleCategoryLabel}</Tag>
                {accessTag ? <Tag tone={accessTag.tone}>{accessTag.label}</Tag> : null}
              </div>
              <Text as="p" size="body" tone="muted">{dossier.header.description}</Text>
            </div>
          </div>
      ) : null}
      viewport="stable"
      scroll="pane"
      title={dossier ? `${dossier.header.name} · 职业档案` : '数字员工职业档案'}
      footer={renderFooter()}
    >
      {loading ? (
        <div className="space-y-4 py-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : errorMessage ? (
        <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
          <div role="alert"><Text size="body" tone="muted">{errorMessage}</Text></div>
          {onRetry ? (
            <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
              重新加载
            </Button>
          ) : null}
        </div>
      ) : dossier ? (
        <div className="flex h-full min-h-0 flex-col gap-3.5">


          <UnderlineTabs
            ariaLabel="数字员工职业档案分区"
            className="flex min-h-0 flex-1 flex-col"
            contentClassName="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-4 pr-1"
            items={[
              {
                value: 'capabilities',
                label: '能做什么',
                content: (
                  <DossierCapabilitiesTab
                    dossier={dossier}
                    selectedIndex={activeIndex}
                    onSelectIndex={setSelectedSkillIdx}
                  />
                ),
              },
              {
                value: 'skillsAndData',
                label: '本领与工具',
                content: (
                  <DossierSkillsAndDataTab
                    dossier={dossier}
                    draftBoundKbIds={draftBoundKbIds}
                    kbDirty={kbDirty}
                    kbSaving={kbSaving}
                    onToggleKb={(kbId, checked) => {
                      setDraftBoundKbIds((prev) =>
                        checked ? (prev.includes(kbId) ? prev : [...prev, kbId]) : prev.filter((id) => id !== kbId),
                      );
                    }}
                    onResetKbDefault={() => setDraftBoundKbIds([])}
                    onSaveKbBinding={handleSaveKb}
                    draftBoundConnectorIds={draftBoundConnectorIds}
                    connectorDirty={connectorDirty}
                    connectorSaving={connectorSaving}
                    onToggleConnector={(connectorId, checked) => {
                      setDraftBoundConnectorIds((prev) =>
                        toggleConnectorTriState({
                          draft: prev,
                          defaultRecommendedIds: defaultRecommendedConnectorIds,
                          connectorId,
                          checked,
                        }),
                      );
                    }}
                    onResetConnectorDefault={() => setDraftBoundConnectorIds(null)}
                    onSaveConnectorBinding={handleSaveConnectorBinding}
                    onConnectTemplate={
                      onConnectTemplate ? (tpl) => onConnectTemplate(tpl, dossier) : undefined
                    }
                  />
                ),
              },
              {
                value: 'collaboration',
                label: '协作方式',
                content: <DossierCollaborationTab dossier={dossier} />,
              },
              {
                value: 'permissions',
                label: '权限与计费',
                content: (
                  <DossierPermissionsTab
                    dossier={dossier}
                    onRevokeTrust={onRevokeTrust ? (item) => onRevokeTrust(item, dossier) : undefined}
                    revokingTrustId={revokingTrustId}
                  />
                ),
              },
            ]}
            value={activeTab}
            onChange={setActiveTab}
          />
        </div>
      ) : null}
    </Modal>
  );
}
