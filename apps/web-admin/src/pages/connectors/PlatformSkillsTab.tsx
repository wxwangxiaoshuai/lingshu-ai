import type { ConnectorDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DataTable,
  SelectInput,
  StatusBadge,
  Switch,
  Tag,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { adminCapabilityApi, type AdminSkillDto } from '../../api/capability-api';
import { PlatformSkillDrawer } from './PlatformSkillDrawer';

interface PlatformSkillsTabProps {
  readonly skills: readonly AdminSkillDto[];
  readonly connectors: readonly ConnectorDto[];
  readonly loading: boolean;
  readonly error?: string;
  readonly canManage: boolean;
  readonly createTriggerCount: number;
  readonly onRefresh: () => void;
}

/** 管理端「平台与行业技能」Tab（FR-10：可视化展示联动官方连接器标签与启停/删除治理） */
export function PlatformSkillsTab({
  skills,
  connectors,
  loading,
  error,
  canManage,
  createTriggerCount,
  onRefresh,
}: PlatformSkillsTabProps) {
  const [scopeFilter, setScopeFilter] = useState('ALL');
  const [keyword, setKeyword] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminSkillDto | null>(null);
  const [deleting, setDeleting] = useState<AdminSkillDto | null>(null);
  const [lastTrigger, setLastTrigger] = useState(createTriggerCount);

  if (createTriggerCount !== lastTrigger) {
    setLastTrigger(createTriggerCount);
    setEditing(null);
    setDrawerOpen(true);
  }

  const connectorNameByRef = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of connectors) {
      map.set(c.id, c.name);
      map.set(c.slug, c.name);
    }
    return map;
  }, [connectors]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return skills.filter((s) => {
      if (scopeFilter !== 'ALL' && s.scope !== scopeFilter) return false;
      if (!kw) return true;
      return (
        s.title.toLowerCase().includes(kw) ||
        s.summary.toLowerCase().includes(kw) ||
        s.skillCode.toLowerCase().includes(kw)
      );
    });
  }, [skills, scopeFilter, keyword]);

  const handleToggleEnabled = async (skill: AdminSkillDto, enabled: boolean) => {
    try {
      await adminCapabilityApi.updateSkill(skill.id, { enabled });
      toast.success(enabled ? '技能已启用' : '技能已停用');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新状态失败');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleting) return;
    try {
      await adminCapabilityApi.deleteSkill(deleting.id);
      toast.success('已删除技能');
      setDeleting(null);
      onRefresh();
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
        <div className="min-w-44 space-y-0.5">
          <Text as="p" size="body" weight="medium" className="truncate">
            {row.title}
          </Text>
          <Text as="p" size="label" tone="muted" mono>
            {row.skillCode}
          </Text>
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
                    setDrawerOpen(true);
                  }}
                >
                  编辑
                </Button>
                <Button
                  type="button"
                  variant="danger-outline"
                  size="sm"
                  onClick={() => setDeleting(row)}
                >
                  删除
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-40">
          <SelectInput
            aria-label="筛选技能层级"
            value={scopeFilter}
            onValueChange={setScopeFilter}
            options={[
              { value: 'ALL', label: '全部层级' },
              { value: 'PLATFORM', label: '平台官方' },
              { value: 'INDUSTRY', label: '行业精选' },
            ]}
          />
        </div>
        <div className="w-full sm:w-64">
          <TextInput
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索技能名称或场景…"
            prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
            aria-label="搜索平台技能"
          />
        </div>
      </div>

      <DataTable
        label="平台与行业技能列表"
        columns={columns}
        rows={filtered}
        getRowKey={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={onRefresh}
        emptyText="暂无平台或行业技能，点击右上角「新建技能」开始创建。"
      />

      <PlatformSkillDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        editingSkill={editing}
        connectors={connectors}
        onSaved={onRefresh}
      />

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="确认删除平台/行业技能"
        description={`删除「${deleting?.title ?? ''}」后，商家端技能库将同步移除该技能，此操作不可恢复。`}
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
