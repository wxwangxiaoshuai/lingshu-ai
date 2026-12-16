import { AssetIcon } from '@lingshu/ui';
import type { AgentSkillScope, ConnectorDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DataTable,
  Pagination,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Tag,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminCapabilityApi, type AdminSkillDto } from '../../api/capability-api';
import { PlatformSkillModal } from './PlatformSkillModal';

interface PlatformSkillsTabProps {
  readonly canManage: boolean;
  readonly createTriggerCount: number;
}

/** 管理端「平台与行业技能」Tab：后端真分页查询 + 关联连接器标签与启停/删除治理 */
export function PlatformSkillsTab({
  canManage,
  createTriggerCount,
}: PlatformSkillsTabProps) {
  const [skills, setSkills] = useState<readonly AdminSkillDto[]>([]);
  const [connectors, setConnectors] = useState<readonly ConnectorDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);

  const [scopeFilter, setScopeFilter] = useState('ALL');
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminSkillDto | null>(null);
  const [deleting, setDeleting] = useState<AdminSkillDto | null>(null);
  const [deleteRefNames, setDeleteRefNames] = useState<readonly string[]>([]);
  const [disabling, setDisabling] = useState<AdminSkillDto | null>(null);
  const [disableRefsSummary, setDisableRefsSummary] = useState<string | null>(null);
  const [disablingBusy, setDisablingBusy] = useState(false);

  const formatSkillRefs = (res: {
    readonly affectedPresets: readonly { readonly agentName: string; readonly inFeatured?: boolean }[];
    readonly affectedTenantBindingCount?: number;
  }): string | null => {
    const parts: string[] = [];
    if (res.affectedPresets.length > 0) {
      parts.push(
        res.affectedPresets
          .map((p) => `${p.agentName}${p.inFeatured ? '（精选招式）' : ''}`)
          .join('、'),
      );
    }
    if ((res.affectedTenantBindingCount ?? 0) > 0) {
      parts.push(`${res.affectedTenantBindingCount} 条商家精准绑定`);
    }
    return parts.length > 0 ? parts.join('；') : null;
  };

  const requestDelete = (skill: AdminSkillDto) => {
    setDeleting(skill);
    setDeleteRefNames([]);
    void adminCapabilityApi
      .getSkillReferences(skill.id)
      .then((res) =>
        setDeleteRefNames(
          res.affectedPresets.map((p) => `${p.agentName}${p.inFeatured ? '（精选招式）' : ''}`),
        ),
      )
      .catch(() => setDeleteRefNames([]));
  };
  const [lastTrigger, setLastTrigger] = useState(createTriggerCount);

  if (createTriggerCount !== lastTrigger) {
    setLastTrigger(createTriggerCount);
    setEditing(null);
    setSkillModalOpen(true);
  }

  const loadPage = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const res = await adminCapabilityApi.listSkills({
        page,
        pageSize,
        scope: scopeFilter === 'ALL' ? undefined : (scopeFilter as AgentSkillScope),
        keyword: keyword || undefined,
      });
      setSkills(res.items);
      setTotal(res.pagination?.total ?? res.items.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载平台与行业技能列表失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, scopeFilter, keyword]);

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  useEffect(() => {
    void adminCapabilityApi
      .listConnectors({ page: 1, pageSize: 100 })
      .then((res) => setConnectors(res.items))
      .catch(() => setConnectors([]));
  }, []);

  const connectorNameByRef = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of connectors) {
      map.set(c.id, c.name);
      map.set(c.slug, c.name);
    }
    return map;
  }, [connectors]);

  const executeToggleEnabled = async (skill: AdminSkillDto, enabled: boolean) => {
    try {
      await adminCapabilityApi.updateSkill(skill.id, { enabled });
      toast.success(enabled ? '技能已启用' : '技能已停用');
      void loadPage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新状态失败');
    }
  };

  const handleToggleEnabled = async (skill: AdminSkillDto, enabled: boolean) => {
    if (!enabled && skill.enabled) {
      try {
        const refs = await adminCapabilityApi.getSkillReferences(skill.id);
        const summary = formatSkillRefs(refs);
        if (summary) {
          setDisabling(skill);
          setDisableRefsSummary(summary);
          return;
        }
      } catch {
        setDisabling(skill);
        setDisableRefsSummary(null);
        return;
      }
    }
    await executeToggleEnabled(skill, enabled);
  };

  const handleConfirmDisable = async () => {
    if (!disabling) return;
    setDisablingBusy(true);
    try {
      await executeToggleEnabled(disabling, false);
      setDisabling(null);
      setDisableRefsSummary(null);
    } finally {
      setDisablingBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleting) return;
    try {
      await adminCapabilityApi.deleteSkill(deleting.id);
      toast.success('已删除技能');
      setDeleting(null);
      void loadPage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除技能失败');
    }
  };

  const columns: readonly DataTableColumn<AdminSkillDto>[] = [
    {
      key: 'title',
      header: '技能名称',
      sticky: 'left',
      cell: (row) => (
        <div className="flex min-w-52 items-center gap-2.5">
          <Surface
            tone="plain" border="hairline"
            radius="md"
            className="inline-flex size-8 shrink-0 items-center justify-center p-1.5"
          >
            <AssetIcon value={row.icon} fallback="document" />
          </Surface>
          <div className="min-w-0 space-y-0.5">
            <Text as="p" size="body" weight="medium" className="truncate">
              {row.title}
            </Text>
            <Text as="p" size="label" tone="muted" mono className="truncate">
              {row.skillCode}
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'scope',
      header: '层级',
      cell: (row) => (
        <Tag tone={row.scope === 'INDUSTRY' ? 'blue' : 'gray'}>
          {row.scope === 'INDUSTRY' ? '行业精选' : '平台官方'}
        </Tag>
      ),
    },
    {
      key: 'connectors',
      header: '关联官方连接器',
      cell: (row) => {
        const refs = row.requiredConnectors ?? [];
        if (refs.length === 0) {
          return <Text size="label" tone="muted">纯对话技能</Text>;
        }
        return (
          <div className="flex flex-wrap gap-1">
            {refs.map((ref) => (
              <Tag key={ref} tone="gray">
                {connectorNameByRef.get(ref) ?? ref}
              </Tag>
            ))}
          </div>
        );
      },
    },
    {
      key: 'enabled',
      header: '状态',
      cell: (row) =>
        canManage ? (
          <Switch
            checked={row.enabled}
            aria-label={`启用${row.title}`}
            onCheckedChange={(checked) => void handleToggleEnabled(row, checked)}
          />
        ) : (
          <StatusBadge tone={row.enabled ? 'green' : 'gray'}>
            {row.enabled ? '已启用' : '已停用'}
          </StatusBadge>
        ),
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '操作',
            sticky: 'right' as const,
            align: 'right' as const,
            cell: (row: AdminSkillDto) => (
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setEditing(row);
                    setSkillModalOpen(true);
                  }}
                >
                  编辑
                </Button>
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => requestDelete(row)}
                >
                  <Text as="span" size="label" tone="danger">删除</Text>
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="w-full sm:w-64">
          <TextInput
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                setKeyword(keywordInput.trim());
                setPage(1);
              }
            }}
            placeholder="搜索技能名称或场景…"
            prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
            aria-label="搜索平台技能"
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="筛选技能层级"
            value={scopeFilter}
            onValueChange={(next) => {
              setScopeFilter(next);
              setPage(1);
            }}
            options={[
              { value: 'ALL', label: '全部层级' },
              { value: 'PLATFORM', label: '平台官方' },
              { value: 'INDUSTRY', label: '行业精选' },
            ]}
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            setKeyword(keywordInput.trim());
            setPage(1);
          }}
        >
          查询
        </Button>
        {keyword || scopeFilter !== 'ALL' ? (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setKeywordInput('');
              setKeyword('');
              setScopeFilter('ALL');
              setPage(1);
            }}
          >
            重置
          </Button>
        ) : null}
        <Text size="label" tone="muted" className="ml-auto">
          共 {total} 个技能
        </Text>
      </div>

      <DataTable
        label="平台与行业技能列表"
        columns={columns}
        rows={skills}
        getRowKey={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={() => void loadPage()}
        emptyText="暂无平台或行业技能，点击右上角「新建技能」开始创建。"
      />

      {total > 0 ? (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
      ) : null}

      <PlatformSkillModal
        open={skillModalOpen}
        onOpenChange={setSkillModalOpen}
        editingSkill={editing}
        connectors={connectors}
        onSaved={() => void loadPage()}
      />

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
            setDeleteRefNames([]);
          }
        }}
        title="确认删除平台/行业技能"
        description={
          deleteRefNames.length > 0
            ? `技能「${deleting?.title ?? ''}」当前被 ${deleteRefNames.join('、')} 引用。删除后将自动解除版本引用并从商家端移除，此操作不可恢复。`
            : `删除「${deleting?.title ?? ''}」后，商家端技能库将同步移除该技能，此操作不可恢复。`
        }
        confirmLabel={deleteRefNames.length > 0 ? '解除引用并删除' : '确认删除'}
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />

      <AlertDialog
        open={Boolean(disabling)}
        onOpenChange={(open) => {
          if (!open) {
            setDisabling(null);
            setDisableRefsSummary(null);
          }
        }}
        title="确认停用平台/行业技能"
        description={
          disableRefsSummary
            ? `技能「${disabling?.title ?? ''}」当前被 ${disableRefsSummary} 引用。停用后将自动解除数字员工关联与置顶配置，且商家端不可再调用。`
            : `停用「${disabling?.title ?? ''}」后，将自动解除相关数字员工引用且商家端不可再调用。`
        }
        confirmLabel={disableRefsSummary ? '解除引用并停用' : '确认停用'}
        tone="danger"
        loading={disablingBusy}
        onConfirm={() => void handleConfirmDisable()}
      />
    </div>
  );
}
