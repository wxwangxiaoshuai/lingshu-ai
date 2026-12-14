import type { AgentPresetListItem, AgentPresetStatus, CatalogSkuEntity } from '@lingshu/shared';
import {
  AgentAvatar,
  AlertDialog,
  Button,
  DataTable,
  EmptyState,
  PageContainer,
  Pagination,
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
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminBillingApi } from '../../api/billing-api';
import { adminCapabilityApi, type AdminSkillDto } from '../../api/capability-api';
import { adminModelGatewayApi } from '../../api/model-gateway-api';
import { useAdminSession } from '../../session/admin-session';
import {
  AGENT_CATEGORY_LABELS,
  AGENT_CATEGORY_OPTIONS,
  AgentPresetFormDrawer,
} from './AgentPresetFormDrawer';
import { AgentVersionsDrawer } from './AgentVersionsDrawer';

function resolveBoundPlanNames(agentCode: string, planSkus: readonly CatalogSkuEntity[]): string[] {
  const names: string[] = [];
  for (const sku of planSkus) {
    const payload = sku.payload as Record<string, unknown> | undefined;
    const enabled = Array.isArray(payload?.enabledAgents) ? payload.enabledAgents : [];
    const tempHire = Array.isArray(payload?.tempHireableAgents) ? payload.tempHireableAgents : [];
    if (enabled.includes(agentCode)) {
      names.push(sku.displayName);
    } else if (tempHire.includes(agentCode)) {
      names.push(`${sku.displayName}（按次）`);
    }
  }
  return names;
}

/** 管理端独立「数字员工」一级模块（完整生命周期：形象/档案/版本/能力编排/发布/灰度/套餐联动） */
export function AdminDigitalEmployeesPage() {
  const { permissions } = useAdminSession();
  const canManage = permissions.includes('admin.agent.manage');

  const [presets, setPresets] = useState<readonly AgentPresetListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [skills, setSkills] = useState<readonly AdminSkillDto[]>([]);
  const [profileKeys, setProfileKeys] = useState<readonly string[]>([]);
  const [planSkus, setPlanSkus] = useState<readonly CatalogSkuEntity[]>([]);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | undefined>(undefined);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [formOpen, setFormOpen] = useState(false);
  const [editingPreset, setEditingPreset] = useState<AgentPresetListItem | null>(null);
  const [versionsCode, setVersionsCode] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentPresetListItem | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(undefined);
    try {
      const presetRes = await adminCapabilityApi.listPresets({
        page,
        pageSize,
        status: statusFilter === 'ALL' ? undefined : (statusFilter as AgentPresetStatus),
        category: categoryFilter === 'ALL' ? undefined : categoryFilter,
        keyword: keyword || undefined,
      });
      setPresets(presetRes.items);
      setTotal(presetRes.pagination?.total ?? presetRes.items.length);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载数字员工列表失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, categoryFilter, keyword]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    // 技能目录、路由策略与套餐权益为增强联动信息，无对应权限时静默降级不阻断主流程
    void adminCapabilityApi
      .listSkills({ page: 1, pageSize: 100 })
      .then((res) => setSkills(res.items))
      .catch(() => setSkills([]));
    void adminModelGatewayApi
      .listProfiles()
      .then((list) => setProfileKeys(list.map((p) => p.profileKey)))
      .catch(() => setProfileKeys([]));
    void adminBillingApi
      .listSkus({ skuType: 'PLAN', status: 'ACTIVE', page: 1, pageSize: 50 })
      .then((res) => setPlanSkus(res.items))
      .catch(() => setPlanSkus([]));
  }, []);

  const liveVersionsPreset = useMemo(
    () => (versionsCode ? (presets.find((p) => p.agentCode === versionsCode) ?? null) : null),
    [presets, versionsCode],
  );

  const handleToggleStatus = async (item: AgentPresetListItem, active: boolean) => {
    try {
      await adminCapabilityApi.updatePreset(item.agentCode, {
        status: active ? 'ACTIVE' : 'DISABLED',
      });
      toast.success(active ? `已启用「${item.name}」` : `已停用「${item.name}」`);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新运行状态失败');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await adminCapabilityApi.deletePreset(deleteTarget.agentCode);
      toast.success(`已删除数字员工「${deleteTarget.name}」`);
      setDeleteTarget(null);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除数字员工失败');
    }
  };

  const columns: readonly DataTableColumn<AgentPresetListItem>[] = [
    {
      key: 'name',
      header: '数字员工',
      sticky: 'left',
      cell: (item) => (
        <div className="flex min-w-52 items-center gap-2.5">
          <AgentAvatar roleCode={item.agentCode} icon={item.icon} size="sm" />
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <Text as="span" size="body" weight="medium" className="truncate">
                {item.name}
              </Text>
              {item.isProtected ? <Tag tone="blue">核心</Tag> : null}
            </div>
            <Text as="p" size="label" mono tone="muted" className="truncate">
              {item.agentCode}
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'category',
      header: '所属领域',
      cell: (item) => (
        <Tag tone="gray">
          {AGENT_CATEGORY_LABELS[item.category ?? 'GENERAL'] ?? item.category ?? '通用协同'}
        </Tag>
      ),
    },
    {
      key: 'version',
      header: '版本与灰度',
      cell: (item) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={item.publishedVersion ? 'green' : 'gray'}>
            {item.publishedVersion ? `正式版 v${item.publishedVersion}` : '草稿未发布'}
          </StatusBadge>
          {item.canaryVersion ? (
            <StatusBadge tone="blue">
              灰度 v{item.canaryVersion} · {item.canaryPercent ?? 0}%
            </StatusBadge>
          ) : null}
        </div>
      ),
    },
    {
      key: 'plans',
      header: '套餐可见范围',
      cell: (item) => {
        if (planSkus.length === 0) return <Text size="label" tone="muted">—</Text>;
        const bound = resolveBoundPlanNames(item.agentCode, planSkus);
        if (bound.length === 0) {
          return <Text size="label" tone="muted">未挂载套餐</Text>;
        }
        return (
          <div className="flex flex-wrap gap-1">
            {bound.slice(0, 2).map((name) => (
              <Tag key={name} tone="gray">{name}</Tag>
            ))}
            {bound.length > 2 ? <Tag tone="gray">+{bound.length - 2}</Tag> : null}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: '运行状态',
      cell: (item) => {
        const active = (item.status ?? 'ACTIVE') === 'ACTIVE';
        if (canManage && !item.isProtected) {
          return (
            <Switch
              checked={active}
              aria-label={`启用${item.name}`}
              onCheckedChange={(checked) => void handleToggleStatus(item, checked)}
            />
          );
        }
        return (
          <StatusBadge tone={active ? 'green' : 'gray'}>
            {active ? '已启用' : '已停用'}
          </StatusBadge>
        );
      },
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (item) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => setVersionsCode(item.agentCode)}
          >
            版本与发布
          </Button>
          {canManage ? (
            <>
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => {
                  setEditingPreset(item);
                  setFormOpen(true);
                }}
              >
                编辑
              </Button>
              {!item.isProtected ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => setDeleteTarget(item)}
                >
                  <Text as="span" size="label" tone="danger">删除</Text>
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <PageContainer
      title="数字员工"
      description="统一管理平台数字员工的 3D 机甲形象、工作指令版本、技能与路由绑定、灰度发布及启停治理。"
      actions={
        canManage ? (
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setEditingPreset(null);
              setFormOpen(true);
            }}
          >
            新建数字员工
          </Button>
        ) : undefined
      }
    >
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
              placeholder="搜索员工名称、编码或简介…"
              prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              aria-label="搜索数字员工"
            />
          </div>
          <div className="w-36">
            <SelectInput
              aria-label="筛选运行状态"
              value={statusFilter}
              onValueChange={(next) => {
                setStatusFilter(next);
                setPage(1);
              }}
              options={[
                { value: 'ALL', label: '全部状态' },
                { value: 'ACTIVE', label: '已启用' },
                { value: 'DISABLED', label: '已停用' },
              ]}
            />
          </div>
          <div className="w-36">
            <SelectInput
              aria-label="筛选所属领域"
              value={categoryFilter}
              onValueChange={(next) => {
                setCategoryFilter(next);
                setPage(1);
              }}
              options={[
                { value: 'ALL', label: '全部领域' },
                ...AGENT_CATEGORY_OPTIONS,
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
          {keyword || statusFilter !== 'ALL' || categoryFilter !== 'ALL' ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setKeywordInput('');
                setKeyword('');
                setStatusFilter('ALL');
                setCategoryFilter('ALL');
                setPage(1);
              }}
            >
              重置
            </Button>
          ) : null}
          <Text size="label" tone="muted" className="ml-auto">
            共 {total} 位数字员工
          </Text>
        </div>

        {!loading && !errorMsg && presets.length === 0 && !keyword && statusFilter === 'ALL' && categoryFilter === 'ALL' ? (
          <EmptyState
            title="暂无数字员工"
            description="点击右上角「新建数字员工」，配置机甲形象、工作指令与能力版本。"
            action={
              canManage ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setEditingPreset(null);
                    setFormOpen(true);
                  }}
                >
                  新建数字员工
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <DataTable
              label="平台数字员工列表"
              columns={columns}
              rows={presets}
              getRowKey={(item) => item.agentCode}
              loading={loading}
              error={errorMsg}
              onRetry={() => void loadAll()}
              emptyText="没有匹配的数字员工，请调整筛选条件。"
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
          </>
        )}
      </div>

      <AgentPresetFormDrawer
        open={formOpen}
        onOpenChange={setFormOpen}
        editingPreset={editingPreset}
        skills={skills}
        profileKeys={profileKeys}
        onSaved={() => void loadAll()}
      />

      <AgentVersionsDrawer
        preset={liveVersionsPreset}
        open={Boolean(liveVersionsPreset)}
        onOpenChange={(open) => {
          if (!open) setVersionsCode(null);
        }}
        canManage={canManage}
        skills={skills}
        profileKeys={profileKeys}
        boundPlanNames={
          liveVersionsPreset ? resolveBoundPlanNames(liveVersionsPreset.agentCode, planSkus) : []
        }
        onChanged={() => void loadAll()}
      />

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="确认删除数字员工"
        description={`删除「${deleteTarget?.name ?? ''}」后，商家端将不再可见且无法发起新会话，已有历史会话保留只读记录。`}
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />
    </PageContainer>
  );
}
