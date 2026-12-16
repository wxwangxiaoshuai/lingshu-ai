import type {
  AgentPresetDto,
  AgentPresetListItem,
  AgentPresetVersionDto,
  ChatRoutingProfileSummaryDto,
  HitlActionCatalogDto,
} from '@lingshu/shared';
import {
  AgentAvatar,
  Breadcrumb,
  Button,
  EmptyState,
  Heading,
  PageContainer,
  StatusBadge,
  Surface,
  Tabs,
  Tag,
  Text,
  toast,
} from '@lingshu/ui';
import { Edit3 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { adminCapabilityApi, type AdminSkillDto } from '../../../api/capability-api';
import { useAdminSession } from '../../../session/admin-session';
import { AGENT_CATEGORY_LABELS } from './agent-category';
import { AgentProfileModal } from './AgentProfileModal';
import { AgentTestRunTab } from './AgentTestRunTab';
import { AgentVersionCompareTab } from './AgentVersionCompareTab';
import { CanaryConfigModal, PublishConfirmDialog } from './PublishAndCanaryModals';
import {
  useDraftAutoSave,
  versionToFormState,
  type EditableVersionFormState,
} from './useDraftAutoSave';
import { VersionOrchestrationTab } from './VersionOrchestrationTab';

type DetailTabKey = 'orchestration' | 'test-run' | 'compare';

/** 管理端数字员工独立详情页 `/agents/:agentCode`（页头档案摘要 + 固定 3 Tab 闭环） */
export function AdminAgentDetailPage() {
  const { agentCode = '' } = useParams<{ agentCode: string }>();
  const navigate = useNavigate();
  const { permissions } = useAdminSession();
  const canManage = permissions.includes('admin.agent.manage');

  const [preset, setPreset] = useState<AgentPresetDto | null>(null);
  const [versions, setVersions] = useState<readonly AgentPresetVersionDto[]>([]);
  const [chatProfiles, setChatProfiles] = useState<readonly ChatRoutingProfileSummaryDto[]>([]);
  const [hitlCatalog, setHitlCatalog] = useState<HitlActionCatalogDto | null>(null);
  const [skills, setSkills] = useState<readonly AdminSkillDto[]>([]);
  const [allPresets, setAllPresets] = useState<readonly AgentPresetListItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<DetailTabKey>('orchestration');
  const [selectedVersionNum, setSelectedVersionNum] = useState<number | null>(null);
  const [form, setForm] = useState<EditableVersionFormState | null>(null);
  const [testTargetVersion, setTestTargetVersion] = useState<number | null>(null);
  const [compareTargetVersion, setCompareTargetVersion] = useState<number | null>(null);

  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [publishTarget, setPublishTarget] = useState<AgentPresetVersionDto | null>(null);
  const [canaryTarget, setCanaryTarget] = useState<AgentPresetVersionDto | null>(null);

  const loadData = useCallback(async () => {
    if (!agentCode) return;
    setLoading(true);
    try {
      const [detailRes, versionsRes, profilesRes, catalogRes, skillsRes, presetsRes] =
        await Promise.all([
          adminCapabilityApi.getPresetDetail(agentCode),
          adminCapabilityApi.listPresetVersions(agentCode),
          adminCapabilityApi.listChatRoutingProfiles().catch(() => ({ items: [] })),
          adminCapabilityApi.getHitlActionCatalog().catch(() => null),
          adminCapabilityApi.listSkills({ page: 1, pageSize: 100 }).catch(() => ({ items: [] })),
          adminCapabilityApi.listPresets({ page: 1, pageSize: 100 }).catch(() => ({ items: [] })),
        ]);
      setPreset(detailRes);
      setVersions(versionsRes.items);
      setChatProfiles(profilesRes.items);
      setHitlCatalog(catalogRes);
      setSkills(skillsRes.items);
      setAllPresets(presetsRes.items);

      // 默认选中：优先草稿，其次正式版，再次最新版本
      setSelectedVersionNum((prev) => {
        if (prev !== null && versionsRes.items.some((v) => v.version === prev)) return prev;
        const draft = versionsRes.items.find((v) => v.status === 'DRAFT');
        if (draft) return draft.version;
        const pub = versionsRes.items.find((v) => v.status === 'PUBLISHED');
        return pub?.version ?? versionsRes.items[0]?.version ?? null;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载数字员工详情失败');
    } finally {
      setLoading(false);
    }
  }, [agentCode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedVersion = useMemo(
    () => versions.find((v) => v.version === selectedVersionNum) ?? versions[0] ?? null,
    [versions, selectedVersionNum],
  );
  const existingDraft = useMemo(
    () => versions.find((v) => v.status === 'DRAFT') ?? null,
    [versions],
  );
  const publishedVersionObj = useMemo(
    () => versions.find((v) => v.version === preset?.publishedVersion) ?? null,
    [versions, preset?.publishedVersion],
  );
  /** 记录由当前表单静默自动派生切入的草稿版本号，切换时不重置本地表单以防丢字（AC-09 / AC-14） */
  const autoDerivedVersionRef = useRef<number | null>(null);

  // 切换版本时同步表单草稿快照（跳过刚由自动派生切入的版本，保留飞行期用户输入）
  useEffect(() => {
    if (!selectedVersion) {
      setForm(null);
      return;
    }
    if (autoDerivedVersionRef.current === selectedVersion.version) {
      autoDerivedVersionRef.current = null;
      return;
    }
    setForm(versionToFormState(selectedVersion));
  }, [selectedVersion?.id, selectedVersion?.version]);

  const autoSave = useDraftAutoSave({
    agentCode,
    activeVersion: selectedVersion,
    existingDraft,
    canManage,
    onVersionSaved: (saved, createdNewDraft) => {
      setVersions((prev) => {
        const exists = prev.some((v) => v.version === saved.version);
        return exists
          ? prev.map((v) => (v.version === saved.version ? saved : v))
          : [saved, ...prev];
      });
      if (createdNewDraft) {
        autoDerivedVersionRef.current = saved.version;
        setSelectedVersionNum(saved.version);
      }
    },
  });

  // 未保存变更或保存错误/冲突时注册浏览器离开确认（AC-09）
  useEffect(() => {
    const shouldWarn =
      autoSave.hasUnsavedChanges ||
      autoSave.state === 'SAVING' ||
      autoSave.state === 'ERROR' ||
      autoSave.state === 'CONFLICT';
    if (!shouldWarn) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [autoSave.hasUnsavedChanges, autoSave.state]);

  const handleCreateDraft = async (cloneFromVersion?: number) => {
    try {
      const source = cloneFromVersion
        ? versions.find((v) => v.version === cloneFromVersion)
        : undefined;
      const defaultProfile =
        source?.modelProfileKey ??
        chatProfiles.find((p) => p.status === 'ACTIVE')?.profileKey ??
        chatProfiles[0]?.profileKey ??
        'chat_standard';
      const created = await adminCapabilityApi.createPresetVersion(agentCode, {
        systemPrompt: source?.systemPrompt ?? `你是「${preset?.name ?? agentCode}」，请结合业务目标提供专业协助。`,
        modelProfileKey: defaultProfile,
        allowedTools: (source?.allowedTools ?? ['kb_search', 'skill_load']) as never,
        featuredSkillCodes: source?.featuredSkillCodes ?? null,
        connectorPolicy: source?.connectorPolicy ?? { mode: 'ALL', allowedCategories: [], allowedConnectorIds: [] },
        kbPolicy: source?.kbPolicy ?? { mode: 'ALL', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
        profileGuide: source?.profileGuide ?? null,
        delegateTargetCodes: source?.delegateTargetCodes ?? null,
        handoffTargetCodes: source?.handoffTargetCodes ?? null,
        boundSkillCodes: source?.boundSkillCodes ?? null,
        harnessPolicy: source?.harnessPolicy ?? {},
        hitlActionOverrides: source?.hitlActionOverrides ?? {},
        cloneFromVersion,
        createIdempotencyKey: `manual_draft_${agentCode}_${cloneFromVersion ?? 'init'}_${Date.now()}`,
        changeNote: cloneFromVersion ? `基于 v${cloneFromVersion} 克隆草稿` : '创建首版草稿',
      });
      toast.success(`已创建草稿 v${created.version}`);
      setVersions((prev) => [created, ...prev.filter((v) => v.version !== created.version)]);
      setSelectedVersionNum(created.version);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建草稿失败');
    }
  };

  const handleFormChange = (next: EditableVersionFormState, mode: 'DEBOUNCED' | 'IMMEDIATE') => {
    setForm(next);
    autoSave.scheduleSave(next, mode);
  };

  const guardFlush = async (nextAction: () => void) => {
    const ok = await autoSave.flushPendingSave();
    if (!ok) {
      toast.error('当前草稿存在未保存变更或冲突，请先处理后再切换');
      return;
    }
    nextAction();
  };

  const handleDeleteDraft = async (ver: AgentPresetVersionDto) => {
    try {
      await adminCapabilityApi.deleteDraftPresetVersion(agentCode, ver.version, ver.configRevision);
      toast.success(`已删除草稿 v${ver.version}`);
      autoSave.clearConflict();
      setSelectedVersionNum(null);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除草稿失败');
    }
  };

  if (loading && !preset) {
    return (
      <PageContainer>
        <Text as="p" size="body" tone="muted">
          正在加载数字员工工作台…
        </Text>
      </PageContainer>
    );
  }

  if (!preset) {
    return (
      <PageContainer>
        <EmptyState
          title="未找到该数字员工"
          description={`数字员工编码「${agentCode}」不存在或已被删除。`}
          action={
            <Button type="button" variant="primary" onClick={() => navigate('/agent-templates')}>
              返回数字员工列表
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <div className="space-y-5">
        <Breadcrumb
          items={[
            { label: '数字员工', path: '/agent-templates' },
            { label: preset.name },
          ]}
          renderLink={(item, children) =>
            item.path ? <Link to={item.path}>{children}</Link> : children
          }
        />

        {/* 页头档案摘要 */}
        <Surface
          tone="plain"
          border="hairline"
          radius="lg"
          padding="lg"
          className="flex flex-wrap items-start justify-between gap-4"
        >
          <div className="flex items-start gap-4">
            <AgentAvatar roleCode={preset.agentCode} icon={preset.icon} size="lg" />
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Heading level={2}>{preset.name}</Heading>
                <Tag tone="gray">
                  {AGENT_CATEGORY_LABELS[preset.category ?? 'GENERAL'] ?? preset.category ?? '通用协同'}
                </Tag>
                <StatusBadge tone={(preset.status ?? 'ACTIVE') === 'ACTIVE' ? 'green' : 'gray'}>
                  {(preset.status ?? 'ACTIVE') === 'ACTIVE' ? '已启用' : '已停用'}
                </StatusBadge>
                {preset.publishedVersion ? (
                  <StatusBadge tone="green">正式版 v{preset.publishedVersion}</StatusBadge>
                ) : (
                  <StatusBadge tone="yellow">尚未正式发布</StatusBadge>
                )}
                {preset.canaryVersion ? (
                  <StatusBadge tone="blue">
                    灰度 v{preset.canaryVersion} · {preset.canaryPercent ?? 0}%
                  </StatusBadge>
                ) : null}
              </div>
              <Text as="p" size="label" mono tone="muted">
                {preset.agentCode}
              </Text>
              {preset.description ? (
                <Text as="p" size="body" tone="muted">
                  {preset.description}
                </Text>
              ) : null}
              {preset.planSummaries && preset.planSummaries.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <Text as="span" size="label" tone="muted">
                    已挂载套餐：
                  </Text>
                  {preset.planSummaries.map((plan) => (
                    <Tag key={plan.planCode} tone="gray">
                      {plan.planName}
                    </Tag>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canManage ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => setProfileModalOpen(true)}>
                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                编辑基础档案
              </Button>
            ) : null}
          </div>
        </Surface>

        {/* 固定 3 Tab：版本与能力编排 -> 对话试跑 -> 版本对比 */}
        <Tabs
          ariaLabel="数字员工工作台分区"
          value={activeTab}
          onChange={(next) => {
            void guardFlush(() => setActiveTab(next as DetailTabKey));
          }}
        items={[
          {
            value: 'orchestration',
            label: '版本与能力编排',
            content: (
              <div className="pt-4">
                <VersionOrchestrationTab
                  preset={preset}
                  versions={versions}
                  selectedVersion={selectedVersion}
                  existingDraft={existingDraft}
                  form={form}
                  autoSave={autoSave}
                  chatProfiles={chatProfiles}
                  hitlCatalog={hitlCatalog}
                  skills={skills}
                  allPresets={allPresets}
                  canManage={canManage}
                  onSelectVersion={(ver) => {
                    void guardFlush(() => setSelectedVersionNum(ver.version));
                  }}
                  onFormChange={handleFormChange}
                  onOpenTestRun={(ver) => {
                    void guardFlush(() => {
                      setTestTargetVersion(ver);
                      setActiveTab('test-run');
                    });
                  }}
                  onOpenCompare={(ver) => {
                    void guardFlush(() => {
                      setCompareTargetVersion(ver);
                      setActiveTab('compare');
                    });
                  }}
                  onOpenPublish={(ver) => {
                    void guardFlush(() => setPublishTarget(ver));
                  }}
                  onOpenCanary={(ver) => {
                    void guardFlush(() => setCanaryTarget(ver));
                  }}
                  onCreateDraft={handleCreateDraft}
                  onDeleteDraft={handleDeleteDraft}
                  onReloadFromServer={async () => {
                    autoSave.clearConflict();
                    await loadData();
                  }}
                />
              </div>
            ),
          },
          {
            value: 'test-run',
            label: '对话试跑',
            content: (
              <div className="pt-4">
                <AgentTestRunTab
                  agentCode={agentCode}
                  versions={versions}
                  initialVersion={testTargetVersion ?? selectedVersion?.version ?? null}
                  canManage={canManage}
                  onTestRunActivity={() => void loadData()}
                />
              </div>
            ),
          },
          {
            value: 'compare',
            label: '版本对比',
            content: (
              <div className="pt-4">
                <AgentVersionCompareTab
                  versions={versions}
                  chatProfiles={chatProfiles}
                  allPresets={allPresets}
                  skills={skills}
                  initialRightVersion={compareTargetVersion ?? selectedVersion?.version ?? null}
                />
              </div>
            ),
          },
        ]}
      />

      <AgentProfileModal
        open={profileModalOpen}
        mode="edit"
        preset={preset}
        chatProfiles={chatProfiles}
        onClose={() => setProfileModalOpen(false)}
        onSaved={() => {
          setProfileModalOpen(false);
          void loadData();
        }}
      />

      <PublishConfirmDialog
        open={publishTarget !== null}
        preset={preset}
        targetVersion={publishTarget}
        publishedVersionObj={publishedVersionObj}
        chatProfiles={chatProfiles}
        onClose={() => setPublishTarget(null)}
        onPublished={() => void loadData()}
      />

      <CanaryConfigModal
        open={canaryTarget !== null}
        preset={preset}
        targetVersion={canaryTarget}
        chatProfiles={chatProfiles}
        hasExistingDraft={existingDraft !== null}
        onClose={() => setCanaryTarget(null)}
        onUpdated={(cloned) => {
          if (cloned) setSelectedVersionNum(cloned.version);
          void loadData();
        }}
      />
      </div>
    </PageContainer>
  );
}
