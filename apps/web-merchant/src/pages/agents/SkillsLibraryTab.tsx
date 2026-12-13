import type { ConnectorDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Card,
  EmptyState,
  Heading,
  Icon,
  SegmentedControl,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { BookOpen, Layers, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { TenantSkillDrawer } from './TenantSkillDrawer';

interface SkillsLibraryTabProps {
  readonly skills: readonly AgentSkillItemDto[];
  readonly connectors: readonly ConnectorDto[];
  readonly canManageSkills: boolean;
  readonly createTriggerCount: number;
  readonly onRefresh: () => void;
  readonly onJumpConnector: (connectorId: string) => void;
}

type SkillFilter = 'all' | 'official' | 'tenant';

function resolveScopeLabel(scope: AgentSkillItemDto['scope']): string {
  if (scope === 'PLATFORM') return '平台官方';
  if (scope === 'INDUSTRY') return '行业精选';
  return '门店自建';
}

function isConnectorReady(c: ConnectorDto): boolean {
  return (
    c.status === 'ACTIVE' &&
    c.installedEnabled &&
    (c.authScope === 'NONE' || c.credentialStatus === 'CONFIGURED')
  );
}

/** 商家端「技能库」Tab（FR-02：官方/行业/门店自建技能展示、缺连接器微标与角色权限隔离） */
export function SkillsLibraryTab({
  skills,
  connectors,
  canManageSkills,
  createTriggerCount,
  onRefresh,
  onJumpConnector,
}: SkillsLibraryTabProps) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<AgentSkillItemDto | null>(null);
  const [deletingSkill, setDeletingSkill] = useState<AgentSkillItemDto | null>(null);
  const [lastTrigger, setLastTrigger] = useState(createTriggerCount);

  if (createTriggerCount !== lastTrigger) {
    setLastTrigger(createTriggerCount);
    setEditingSkill(null);
    setDrawerOpen(true);
  }

  const connectorByRef = useMemo(() => {
    const map = new Map<string, ConnectorDto>();
    for (const c of connectors) {
      map.set(c.id, c);
      map.set(c.slug, c);
    }
    return map;
  }, [connectors]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return skills.filter((s) => {
      if (filter === 'official' && s.scope === 'TENANT') return false;
      if (filter === 'tenant' && s.scope !== 'TENANT') return false;
      if (!kw) return true;
      return s.title.toLowerCase().includes(kw) || s.summary.toLowerCase().includes(kw);
    });
  }, [skills, filter, keyword]);

  const handleConfirmDelete = async () => {
    if (!deletingSkill) return;
    try {
      await merchantAgentApi.deleteSkill(deletingSkill.id);
      toast.success('已删除门店技能');
      setDeletingSkill(null);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除技能失败');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="筛选技能来源"
          value={filter}
          onValueChange={(v) => setFilter(v as SkillFilter)}
          options={[
            { value: 'all', label: '全部' },
            { value: 'official', label: '官方与行业' },
            { value: 'tenant', label: '门店自建' },
          ]}
        />
        <div className="w-full sm:w-64">
          <TextInput
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索技能名称或场景…"
            prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
            aria-label="搜索技能"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<BookOpen className="h-6 w-6" aria-hidden="true" />}
          title={filter === 'tenant' ? '还没有门店自建技能' : '没有匹配的技能'}
          description={
            filter === 'tenant' && canManageSkills
              ? '点击右上角「新建技能」，用自然语言把门店 SOP 教给数字员工。'
              : '尝试更换关键词或切换来源筛选。'
          }
          action={
            filter === 'tenant' && canManageSkills ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setEditingSkill(null);
                  setDrawerOpen(true);
                }}
              >
                新建技能
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((skill) => {
            const reqRefs = skill.requiredConnectors ?? [];
            const missingConnectors = reqRefs.filter((ref) => {
              const found = connectorByRef.get(ref);
              return !found || !isConnectorReady(found);
            });
            const isTenantSkill = skill.scope === 'TENANT';

            return (
              <Card key={skill.id} padding="sm" className="flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Icon tone={isTenantSkill ? 'brand' : 'muted'}>
                        <Layers className="h-4 w-4" aria-hidden="true" />
                      </Icon>
                      <Heading level={3} size="section" className="min-w-0 truncate">
                        {skill.title}
                      </Heading>
                    </div>
                    <Tag tone={isTenantSkill ? 'blue' : 'gray'}>{resolveScopeLabel(skill.scope)}</Tag>
                  </div>

                  <Text as="p" size="label" tone="muted">
                    {skill.summary}
                  </Text>

                  {reqRefs.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {reqRefs.map((ref) => {
                        const conn = connectorByRef.get(ref);
                        const ready = conn ? isConnectorReady(conn) : false;
                        return (
                          <StatusBadge key={ref} tone={ready ? 'green' : 'orange'}>
                            <span title={ref}>
                              {conn ? conn.name : '未知连接器'}
                              {ready ? '' : ' · 缺连接器'}
                            </span>
                          </StatusBadge>
                        );
                      })}
                    </div>
                  ) : null}

                  {missingConnectors.length > 0 ? (
                    <Text as="p" size="label" tone="warning">
                      需先完成依赖连接器授权，才可在对话中直接调用
                    </Text>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1.5">
                    {canManageSkills && isTenantSkill ? (
                      <>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() => {
                            setEditingSkill(skill);
                            setDrawerOpen(true);
                          }}
                        >
                          编辑
                        </Button>
                        <Button
                          type="button"
                          variant="danger-outline"
                          size="sm"
                          onClick={() => setDeletingSkill(skill)}
                        >
                          删除
                        </Button>
                      </>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      void navigate(`/workbench?skillCode=${encodeURIComponent(skill.skillCode)}`)
                    }
                  >
                    在对话中使用
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <TenantSkillDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        editingSkill={editingSkill}
        connectors={connectors}
        onSaved={onRefresh}
        onJumpConnector={onJumpConnector}
      />

      <AlertDialog
        open={Boolean(deletingSkill)}
        onOpenChange={(open) => {
          if (!open) setDeletingSkill(null);
        }}
        title="确认删除门店技能"
        description={`删除「${deletingSkill?.title ?? ''}」后，数字员工将不再调用该技能，此操作不可恢复。`}
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
