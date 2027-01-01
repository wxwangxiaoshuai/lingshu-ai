import type { AgentReferenceCheckDto, ConnectorDto, MerchantAgentTeamItemDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  LibraryBoard,
  type LibraryLayout,
  AssetIcon,
  LibraryEntry,
  toast,
  type LibraryStampHue,
} from '@lingshu/ui';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { canUserConnectConnector, isConnectorReady } from './connector-permissions';
import { TenantSkillModal } from './TenantSkillModal';

interface SkillsLibraryTabProps {
  readonly presets?: readonly MerchantAgentTeamItemDto[];
  readonly skills: readonly AgentSkillItemDto[];
  readonly connectors: readonly ConnectorDto[];
  readonly canManageSkills: boolean;
  readonly canManageConnectors?: boolean;
  readonly createTriggerCount: number;
  readonly layout: LibraryLayout;
  readonly onLayoutChange: (layout: LibraryLayout) => void;
  readonly onRefresh: () => void;
  readonly onJumpConnector: (connectorId: string) => void;
}

type SkillFilter = 'all' | 'official' | 'tenant';

function resolveScopeLabel(scope: AgentSkillItemDto['scope']): string {
  if (scope === 'PLATFORM') return '平台官方';
  if (scope === 'INDUSTRY') return '行业精选';
  return '门店自建';
}

function scopeHue(scope: AgentSkillItemDto['scope']): LibraryStampHue {
  if (scope === 'INDUSTRY') return 'turquoise';
  if (scope === 'TENANT') return 'orange';
  return 'blue';
}

/** 商家端「技能库」Tab（FR-02：官方/行业/门店自建技能展示、缺连接器微标与角色权限隔离） */
export function SkillsLibraryTab({
  presets = [],
  skills,
  connectors,
  canManageSkills,
  canManageConnectors = canManageSkills,
  createTriggerCount,
  layout,
  onLayoutChange,
  onRefresh,
  onJumpConnector,
}: SkillsLibraryTabProps) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<AgentSkillItemDto | null>(null);
  const [deletingSkill, setDeletingSkill] = useState<AgentSkillItemDto | null>(null);
  const [deleteRefs, setDeleteRefs] = useState<AgentReferenceCheckDto | null>(null);
  const [lastTrigger, setLastTrigger] = useState(createTriggerCount);

  if (createTriggerCount !== lastTrigger) {
    setLastTrigger(createTriggerCount);
    setEditingSkill(null);
    setSkillModalOpen(true);
  }

  const connectorByRef = useMemo(() => {
    const map = new Map<string, ConnectorDto>();
    for (const c of connectors) {
      map.set(c.id, c);
      map.set(c.slug, c);
    }
    return map;
  }, [connectors]);

  const searched = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return skills.filter((s) => {
      if (!kw) return true;
      return s.title.toLowerCase().includes(kw) || s.summary.toLowerCase().includes(kw);
    });
  }, [skills, keyword]);

  const filtered = useMemo(
    () =>
      searched.filter((s) => {
        if (filter === 'official') return s.scope !== 'TENANT';
        if (filter === 'tenant') return s.scope === 'TENANT';
        return true;
      }),
    [searched, filter],
  );

  const openDeleteConfirm = async (skill: AgentSkillItemDto) => {
    setDeleteRefs(null);
    setDeletingSkill(skill);
    try {
      const refs = await merchantAgentApi.getSkillReferences(skill.id);
      setDeleteRefs(refs);
    } catch {
      setDeleteRefs({ affectedAgents: [] });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingSkill) return;
    try {
      await merchantAgentApi.deleteSkill(deletingSkill.id);
      toast.success('已删除门店技能');
      setDeletingSkill(null);
      setDeleteRefs(null);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除技能失败');
    }
  };

  const openCreate = () => {
    setEditingSkill(null);
    setSkillModalOpen(true);
  };

  return (
    <>
    <LibraryBoard
      layout={layout}
      onLayoutChange={onLayoutChange}
      filterLabel="筛选技能来源"
      filter={filter}
      onFilter={(next) => setFilter(next)}
      filters={[
        { value: 'all', label: '全部', count: searched.length },
        { value: 'official', label: '官方与行业', count: searched.filter((s) => s.scope !== 'TENANT').length },
        { value: 'tenant', label: '门店自建', count: searched.filter((s) => s.scope === 'TENANT').length },
      ]}
      keyword={keyword}
      onKeyword={setKeyword}
      searchPlaceholder="搜索技能名称或场景…"
      searchLabel="搜索技能"
      sectionTitle="技能库"
      emptyTitle={filter === 'tenant' && !keyword.trim() ? '还没有门店自建技能' : '没有匹配的技能'}
      emptyDescription={
        filter === 'tenant' && canManageSkills
          ? '点击右上角「新建技能」，用自然语言把门店 SOP 教给数字员工。'
          : '请更换关键词或筛选范围。'
      }
      emptyAction={
        filter === 'tenant' && canManageSkills ? (
          <Button type="button" variant="primary" onClick={openCreate}>
            新建技能
          </Button>
        ) : undefined
      }
    >
      {filtered.map((skill) => {
        const reqRefs = skill.requiredConnectors ?? [];
        const named = reqRefs.map((ref) => connectorByRef.get(ref)?.name ?? '未知连接器');
        const missing = reqRefs.some((ref) => {
          const found = connectorByRef.get(ref);
          return !found || !isConnectorReady(found);
        });
        const firstConnectableMissing = reqRefs
          .map((ref) => connectorByRef.get(ref))
          .find((c): c is ConnectorDto =>
            Boolean(c && !isConnectorReady(c) && canUserConnectConnector(c, canManageConnectors)),
          );
        const isTenantSkill = skill.scope === 'TENANT';
        const memo = reqRefs.length === 0 ? '无需连接器' : `${named.join('、')} · ${missing ? '缺连接器' : '已连接'}`;
        return (
          <LibraryEntry
            key={skill.id}
            variant="skill"
            hue={scopeHue(skill.scope)}
            icon={<AssetIcon value={skill.icon} fallback="document" />}
            title={skill.title}
            origin={resolveScopeLabel(skill.scope)}
            description={skill.summary
              .replace(/SSR \+ Schema\.org\/JSON-LD \+ llms\.txt 活页锚点/g, '结构化官方品牌名片页')
              .replace(/944 线索/g, '线索')}
            memo={memo}
            memoTone={reqRefs.length === 0 ? 'neutral' : missing ? 'bad' : 'good'}
            actions={[
              ...(canManageSkills && isTenantSkill
                ? [
                    {
                      key: 'edit',
                      label: '编辑',
                      kind: 'quiet' as const,
                      onClick: () => {
                        setEditingSkill(skill);
                        setSkillModalOpen(true);
                      },
                    },
                    {
                      key: 'delete',
                      label: '删除',
                      kind: 'danger' as const,
                      onClick: () => void openDeleteConfirm(skill),
                    },
                  ]
                : []),
              ...(firstConnectableMissing
                ? [
                    {
                      key: 'connect',
                      label: '去连接',
                      kind: 'manage' as const,
                      onClick: () => onJumpConnector(firstConnectableMissing.id),
                    },
                  ]
                : []),
              {
                key: 'use',
                label: '在对话中使用',
                kind: 'use',
                onClick: () => void navigate(`/workbench?skillCode=${encodeURIComponent(skill.skillCode)}`),
              },
            ]}
          />
        );
      })}
    </LibraryBoard>
      <TenantSkillModal
        open={skillModalOpen}
        onOpenChange={setSkillModalOpen}
        editingSkill={editingSkill}
        presets={presets}
        connectors={connectors}
        canManageConnectors={canManageConnectors}
        onSaved={onRefresh}
        onJumpConnector={onJumpConnector}
      />

      <AlertDialog
        open={Boolean(deletingSkill)}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingSkill(null);
            setDeleteRefs(null);
          }
        }}
        title="确认删除门店技能"
        description={
          deleteRefs && deleteRefs.affectedAgents.length > 0
            ? `该技能当前被 ${deleteRefs.affectedAgents.map((a) => `${a.agentName}${a.isPinned ? '（已置顶）' : ''}`).join('、')} 引用。确认删除后将自动解除关联并顺位补齐常用招式，且不可恢复。`
            : `删除「${deletingSkill?.title ?? ''}」后，数字员工将不再调用该技能，此操作不可恢复。`
        }
        confirmLabel={
          deleteRefs && deleteRefs.affectedAgents.length > 0 ? '解除关联并删除' : '确认删除'
        }
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
