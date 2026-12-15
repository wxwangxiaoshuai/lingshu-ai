import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  COMPLIANCE_LIMITS,
  COMPLIANCE_MATCH_MODE_LABELS,
  COMPLIANCE_SEVERITIES,
  COMPLIANCE_SEVERITY_LABELS,
  TENANT_COMPLIANCE_DICT_LAYERS,
  TENANT_DICT_LAYER_LABELS,
  type ComplianceSeverity,
  type TenantComplianceDictLayer,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  ComplianceGuide,
  DataTable,
  EmptyState,
  InlineCallout,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Switch,
  Tag,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleMerchantApiError } from '../../api-client';
import {
  merchantComplianceApi,
  type TenantWordEntryDto,
} from '../../api/compliance-api';
import { TenantEntryModal } from './TenantEntryModal';

const LAYER_OPTIONS = TENANT_COMPLIANCE_DICT_LAYERS.map((v) => ({
  value: v,
  label: TENANT_DICT_LAYER_LABELS[v],
}));

const SEVERITY_FILTER_OPTIONS = [
  { value: '__all__', label: '全部级别' },
  ...COMPLIANCE_SEVERITIES.map((v) => ({
    value: v,
    label: COMPLIANCE_SEVERITY_LABELS[v],
  })),
];

const ACTIVE_FILTER_OPTIONS = [
  { value: '__all__', label: '全部状态' },
  { value: 'true', label: '已启用' },
  { value: 'false', label: '已停用' },
];

function isExpired(expiresAt: string | null): boolean {
  return Boolean(expiresAt && Date.parse(expiresAt) <= Date.now());
}

function formatDate(iso: string | null): string {
  if (!iso) return '长期有效';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('zh-CN');
}

export function TenantEntriesTab() {
  const [layer, setLayer] = useState<TenantComplianceDictLayer>('TENANT_BLACKLIST');
  const [keyword, setKeyword] = useState('');
  const [severityFilter, setSeverityFilter] = useState<string>('__all__');
  const [activeFilter, setActiveFilter] = useState<string>('__all__');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [rows, setRows] = useState<readonly TenantWordEntryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();

  // D-04：独立维护无筛选条件下的真实配额计数，不随搜索筛选失真（BR-10）
  const [quotaUsed, setQuotaUsed] = useState<Record<TenantComplianceDictLayer, number>>({
    TENANT_BLACKLIST: 0,
    TENANT_WHITELIST: 0,
  });

  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [editing, setEditing] = useState<TenantWordEntryDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TenantWordEntryDto | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const loadQuotas = useCallback(async () => {
    try {
      const [bl, wl] = await Promise.all([
        merchantComplianceApi.listEntries({ layer: 'TENANT_BLACKLIST', page: 1, pageSize: 1 }),
        merchantComplianceApi.listEntries({ layer: 'TENANT_WHITELIST', page: 1, pageSize: 1 }),
      ]);
      setQuotaUsed({ TENANT_BLACKLIST: bl.pagination.total, TENANT_WHITELIST: wl.pagination.total });
    } catch {
      // 列表主请求已有错误兜底，此处静默降级
    }
  }, []);

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const res = await merchantComplianceApi.listEntries({
        layer,
        page,
        pageSize,
        keyword: keyword.trim() || undefined,
        severity:
          layer === 'TENANT_BLACKLIST' && severityFilter !== '__all__'
            ? (severityFilter as ComplianceSeverity)
            : undefined,
        isActive: activeFilter === '__all__' ? undefined : activeFilter === 'true',
      });
      setRows(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载企业词库失败');
      handleMerchantApiError(err);
    } finally {
      setLoading(false);
    }
  }, [layer, page, pageSize, keyword, severityFilter, activeFilter]);

  useEffect(() => {
    void loadQuotas();
  }, [loadQuotas]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const limit =
    layer === 'TENANT_BLACKLIST'
      ? COMPLIANCE_LIMITS.TENANT_BLACKLIST_MAX
      : COMPLIANCE_LIMITS.TENANT_WHITELIST_MAX;
  const used = quotaUsed[layer];
  const quotaReached = used >= limit;

  const handleToggleActive = async (row: TenantWordEntryDto, nextActive: boolean) => {
    setTogglingId(row.id);
    try {
      await merchantComplianceApi.updateEntry(row.id, { isActive: nextActive });
      toast.success(nextActive ? '已启用词条' : '已停用词条');
      await loadEntries();
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await merchantComplianceApi.deleteEntry(target.id);
      toast.success('词条已删除');
      await Promise.all([loadEntries(), loadQuotas()]);
    } catch (err) {
      handleMerchantApiError(err);
    }
  };

  const columns: readonly DataTableColumn<TenantWordEntryDto>[] = [
    {
      key: 'word',
      header: '词条',
      sticky: 'left',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text as="div" size="body" weight="medium">
            {r.word}
          </Text>
          {r.safePhrases.length > 0 ? (
            <Text as="div" size="label" tone="muted">
              安全短语 <Text mono>{r.safePhrases.length}</Text> 项
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'matchMode',
      header: '匹配模式',
      cell: (r) => <Text size="label">{COMPLIANCE_MATCH_MODE_LABELS[r.matchMode]}</Text>,
    },
    ...(layer === 'TENANT_BLACKLIST'
      ? [
          {
            key: 'severity',
            header: '风险级别',
            cell: (r: TenantWordEntryDto) => (
              <StatusBadge tone={r.severity === 'BLOCK' ? 'red' : 'orange'}>
                {COMPLIANCE_SEVERITY_LABELS[r.severity]}
              </StatusBadge>
            ),
          },
          {
            key: 'replacement',
            header: '建议替换词',
            cell: (r: TenantWordEntryDto) => (
              <Text size="label">{r.suggestedReplacement ?? '—'}</Text>
            ),
          },
        ]
      : [
          {
            key: 'qualificationNote',
            header: '资质说明',
            cell: (r: TenantWordEntryDto) => (
              <Text
                size="label"
                tone="muted"
                className="block max-w-[220px] truncate"
                title={r.qualificationNote ?? undefined}
              >
                {r.qualificationNote ?? '—'}
              </Text>
            ),
          },
          {
            key: 'expiresAt',
            header: '有效期',
            cell: (r: TenantWordEntryDto) => (
              <div className="flex items-center gap-1.5">
                <Text size="label" mono tone="muted">
                  {formatDate(r.expiresAt)}
                </Text>
                {isExpired(r.expiresAt) ? (
                  <StatusBadge tone="red">已过期，需续期</StatusBadge>
                ) : null}
              </div>
            ),
          },
        ]),
    {
      key: 'isActive',
      header: '启停',
      cell: (r) => (
        <Switch
          aria-label={`切换词条「${r.word}」启停状态`}
          checked={r.isActive}
          disabled={togglingId === r.id}
          onCheckedChange={(checked) => void handleToggleActive(r, checked)}
        />
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (r) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="text"
            size="sm"
            onClick={() => {
              setEditing(r);
              setDetailModalOpen(true);
            }}
          >
            编辑
          </Button>
          <Button variant="danger-outline" size="sm" onClick={() => setDeleteTarget(r)}>
            删除
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="选择企业词库类型"
          value={layer}
          onValueChange={(next) => {
            setLayer(next);
            setPage(1);
          }}
          options={LAYER_OPTIONS}
        />

        <div className="flex flex-wrap items-center gap-3">
          <Tag tone={quotaReached ? 'red' : 'blue'}>
            已用 <Text mono>{used}</Text> / <Text mono>{limit}</Text>
          </Tag>
          <Button
            variant="primary"
            disabled={quotaReached}
            onClick={() => {
              setEditing(null);
              setDetailModalOpen(true);
            }}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            新增词条
          </Button>
        </div>
      </div>

      {quotaReached ? (
        <InlineCallout tone="warn">
          已达当前词库上限（{used}/{limit}），请删除或停用旧词条后再新增
        </InlineCallout>
      ) : null}

      {layer === 'TENANT_WHITELIST' ? (
        <ComplianceGuide
          title="什么时候需要加白？"
          details="普通描述如「上门量房」可直接写。没有专利证明，可按实际情况改为「产品工艺」。想禁止员工使用某个词，请加入企业黑名单。白名单由全门店共享，仅豁免对应词条，其他规则仍会检查。"
        >
          例如文案要写「专利技术」，只有平台开放了这个词，且你持有对应证明，才需要在这里登记。
        </ComplianceGuide>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="w-56">
          <TextInput
            aria-label="搜索企业词条"
            placeholder="搜索词条关键词…"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
          />
        </div>
        {layer === 'TENANT_BLACKLIST' ? (
          <div className="w-32">
            <SelectInput
              aria-label="按级别筛选"
              value={severityFilter}
              onValueChange={(v) => {
                setSeverityFilter(v);
                setPage(1);
              }}
              options={SEVERITY_FILTER_OPTIONS}
            />
          </div>
        ) : null}
        <div className="w-32">
          <SelectInput
            aria-label="按启停筛选"
            value={activeFilter}
            onValueChange={(v) => {
              setActiveFilter(v);
              setPage(1);
            }}
            options={ACTIVE_FILTER_OPTIONS}
          />
        </div>
      </div>

      {!loading && !error && rows.length === 0 ? (
        <EmptyState
          title={`暂无${TENANT_DICT_LAYER_LABELS[layer]}词条`}
          description={
            layer === 'TENANT_BLACKLIST'
              ? '可添加品牌竞品词、内部敏感词，全门店数字员工实时生效。'
              : '若企业持有特妆批件、专利等资质证明，可为平台允许豁免的功效词申请加白。'
          }
          action={
            <Button
              variant="primary"
              disabled={quotaReached}
              onClick={() => {
                setEditing(null);
                setDetailModalOpen(true);
              }}
            >
              新增词条
            </Button>
          }
        />
      ) : (
        <>
          <DataTable
            label="企业词库列表"
            columns={columns}
            rows={rows}
            getRowKey={(r) => r.id}
            loading={loading}
            error={error}
            onRetry={() => void loadEntries()}
          />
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
        </>
      )}

      <TenantEntryModal
        open={detailModalOpen}
        onOpenChange={setDetailModalOpen}
        layer={layer}
        editing={editing}
        onSaved={async () => {
          await Promise.all([loadEntries(), loadQuotas()]);
        }}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`确认删除词条「${deleteTarget?.word ?? ''}」？`}
        description="删除后将立即从企业词库移除并热刷新全门店合规规则。"
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={handleDelete}
      />
    </div>
  );
}
