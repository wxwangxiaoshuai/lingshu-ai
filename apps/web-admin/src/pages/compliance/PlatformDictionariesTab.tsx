import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, Upload } from 'lucide-react';
import {
  COMPLIANCE_CHANNEL_LABELS,
  COMPLIANCE_MATCH_MODE_LABELS,
  COMPLIANCE_SEVERITIES,
  COMPLIANCE_SEVERITY_LABELS,
  PLATFORM_COMPLIANCE_DICT_LAYERS,
  PLATFORM_DICT_LAYER_LABELS,
  TENANT_INDUSTRY_LABELS,
  type ComplianceSeverity,
  type PlatformComplianceDictLayer,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DataTable,
  EmptyState,
  MasterDetailLayout,
  Pagination,
  SelectInput,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import {
  adminComplianceApi,
  type ComplianceDictionaryDto,
  type ComplianceWordEntryDto,
} from '../../api/compliance-api';
import { BatchImportModal } from './BatchImportModal';
import { PlatformDictModal } from './PlatformDictModal';
import { PlatformEntryDrawer } from './PlatformEntryDrawer';

const LAYER_FILTER_OPTIONS = [
  { value: '__all__', label: '全部层级' },
  ...PLATFORM_COMPLIANCE_DICT_LAYERS.map((v) => ({
    value: v,
    label: PLATFORM_DICT_LAYER_LABELS[v],
  })),
];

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

export function PlatformDictionariesTab() {
  const [layerFilter, setLayerFilter] = useState<string>('__all__');
  const [dicts, setDicts] = useState<readonly ComplianceDictionaryDto[]>([]);
  const [dictsLoading, setDictsLoading] = useState(true);
  const [selectedDictId, setSelectedDictId] = useState<string | null>(null);

  const [dictModalOpen, setDictModalOpen] = useState(false);
  const [editingDict, setEditingDict] = useState<ComplianceDictionaryDto | null>(null);

  const [keyword, setKeyword] = useState('');
  const [severityFilter, setSeverityFilter] = useState<string>('__all__');
  const [activeFilter, setActiveFilter] = useState<string>('__all__');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [entries, setEntries] = useState<readonly ComplianceWordEntryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [entriesError, setEntriesError] = useState<string | undefined>();

  const [entryDrawerOpen, setEntryDrawerOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<ComplianceWordEntryDto | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ComplianceWordEntryDto | null>(null);

  const selectedDict = dicts.find((d) => d.id === selectedDictId) ?? null;

  const loadDicts = useCallback(async () => {
    setDictsLoading(true);
    try {
      const res = await adminComplianceApi.listDictionaries({
        page: 1,
        pageSize: 100,
        layer: layerFilter === '__all__' ? undefined : (layerFilter as PlatformComplianceDictLayer),
      });
      setDicts(res.items);
      setSelectedDictId((prev) =>
        prev && res.items.some((d) => d.id === prev) ? prev : (res.items[0]?.id ?? null),
      );
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setDictsLoading(false);
    }
  }, [layerFilter]);

  useEffect(() => {
    void loadDicts();
  }, [loadDicts]);

  const loadEntries = useCallback(async () => {
    if (!selectedDict) {
      setEntries([]);
      setTotal(0);
      return;
    }
    setEntriesLoading(true);
    setEntriesError(undefined);
    try {
      const res = await adminComplianceApi.listEntries(selectedDict.id, {
        page,
        pageSize,
        keyword: keyword.trim() || undefined,
        severity:
          severityFilter === '__all__' ? undefined : (severityFilter as ComplianceSeverity),
        isActive: activeFilter === '__all__' ? undefined : activeFilter === 'true',
      });
      setEntries(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      setEntriesError(err instanceof Error ? err.message : '加载词条列表失败');
      handleAdminApiError(err);
    } finally {
      setEntriesLoading(false);
    }
  }, [selectedDict, page, pageSize, keyword, severityFilter, activeFilter]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const handleDeleteEntry = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await adminComplianceApi.deleteEntry(target.id);
      toast.success('词条已删除并热刷新');
      await loadEntries();
    } catch (err) {
      handleAdminApiError(err);
    }
  };

  const columns: readonly DataTableColumn<ComplianceWordEntryDto>[] = [
    {
      key: 'word',
      header: '敏感词',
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
      key: 'severity',
      header: '级别',
      cell: (r) => (
        <StatusBadge tone={r.severity === 'BLOCK' ? 'red' : 'orange'}>
          {COMPLIANCE_SEVERITY_LABELS[r.severity]}
        </StatusBadge>
      ),
    },
    {
      key: 'matchMode',
      header: '匹配模式',
      cell: (r) => <Text size="label">{COMPLIANCE_MATCH_MODE_LABELS[r.matchMode]}</Text>,
    },
    {
      key: 'whitelist',
      header: '允许加白',
      cell: (r) => (
        <Tag tone={r.allowTenantWhitelist ? 'blue' : 'gray'}>
          {r.allowTenantWhitelist ? '允许持证' : '红线禁豁免'}
        </Tag>
      ),
    },
    {
      key: 'category',
      header: '分类 / 法规依据',
      cell: (r) => (
        <div className="max-w-[220px] space-y-0.5">
          <Text as="div" size="label">
            {r.category}
          </Text>
          <Text as="div" size="label" tone="muted" className="truncate" title={r.legalBasis}>
            {r.legalBasis}
          </Text>
        </div>
      ),
    },
    {
      key: 'replacement',
      header: '建议替换词',
      cell: (r) => <Text size="label">{r.suggestedReplacement ?? '—'}</Text>,
    },
    {
      key: 'isActive',
      header: '状态',
      cell: (r) => (
        <StatusBadge tone={r.isActive ? 'green' : 'gray'}>
          {r.isActive ? '已启用' : '已停用'}
        </StatusBadge>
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
              setEditingEntry(r);
              setEntryDrawerOpen(true);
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
    <>
      <MasterDetailLayout
        masterWidth="md"
        masterAriaLabel="三层词库目录"
        detailAriaLabel="词条管理工作区"
        master={
          <Surface tone="plain" border="hairline" radius="lg" padding="md" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <SelectInput
            aria-label="按词库层级筛选"
            value={layerFilter}
            onValueChange={setLayerFilter}
            options={LAYER_FILTER_OPTIONS}
          />
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingDict(null);
              setDictModalOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            新建
          </Button>
        </div>

        <div className="space-y-2">
          {dictsLoading ? (
            <Text size="label" tone="muted">
              正在加载词库…
            </Text>
          ) : dicts.length === 0 ? (
            <Text size="label" tone="muted">
              暂无符合条件的平台词库
            </Text>
          ) : (
            dicts.map((d) => {
              const selected = d.id === selectedDictId;
              return (
                <Surface
                  key={d.id}
                  tone={selected ? 'selected' : 'subtle'}
                  border="hairline"
                  radius="md"
                  padding="sm"
                  className="space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() => {
                        setSelectedDictId(d.id);
                        setPage(1);
                      }}
                    >
                      <Text weight="medium">{d.name}</Text>
                    </Button>
                    <Button
                      variant="text"
                      size="sm"
                      aria-label={`编辑词库 ${d.name}`}
                      onClick={() => {
                        setEditingDict(d);
                        setDictModalOpen(true);
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                  <Text as="div" size="label" mono tone="muted" className="truncate">
                    {d.code}
                  </Text>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag tone="blue">
                      {PLATFORM_DICT_LAYER_LABELS[d.layer as PlatformComplianceDictLayer] ?? d.layer}
                    </Tag>
                    {d.industry ? (
                      <Tag tone="gray">{TENANT_INDUSTRY_LABELS[d.industry]}</Tag>
                    ) : null}
                    <Tag tone="gray">{COMPLIANCE_CHANNEL_LABELS[d.channel]}</Tag>
                    {!d.isActive ? <StatusBadge tone="gray">已停用</StatusBadge> : null}
                  </div>
                </Surface>
              );
            })
          )}
        </div>
      </Surface>
        }
        detail={
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-52">
              <TextInput
                aria-label="搜索敏感词"
                placeholder="搜索敏感词关键词…"
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(1);
                }}
              />
            </div>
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
            <div className="w-32">
              <SelectInput
                aria-label="按启停状态筛选"
                value={activeFilter}
                onValueChange={(v) => {
                  setActiveFilter(v);
                  setPage(1);
                }}
                options={ACTIVE_FILTER_OPTIONS}
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              disabled={!selectedDict}
              onClick={() => setImportModalOpen(true)}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              批量导入
            </Button>
            <Button
              variant="primary"
              disabled={!selectedDict}
              onClick={() => {
                setEditingEntry(null);
                setEntryDrawerOpen(true);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              新增词条
            </Button>
          </div>
        </div>

        {!selectedDict ? (
          <EmptyState title="请先选择左侧平台词库" description="选中词库后可查看、新增或批量导入词条。" />
        ) : !entriesLoading && !entriesError && entries.length === 0 ? (
          <EmptyState
            title="当前词库暂无词条"
            description="点击「新增词条」或「批量导入」快速填充违禁词。"
            action={
              <Button
                variant="primary"
                onClick={() => {
                  setEditingEntry(null);
                  setEntryDrawerOpen(true);
                }}
              >
                新增词条
              </Button>
            }
          />
        ) : (
          <>
            <DataTable
              label="平台词条列表"
              columns={columns}
              rows={entries}
              getRowKey={(r) => r.id}
              loading={entriesLoading}
              error={entriesError}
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
      </div>
        }
      />

      <PlatformDictModal
        open={dictModalOpen}
        onOpenChange={setDictModalOpen}
        editing={editingDict}
        onSaved={async (saved) => {
          await loadDicts();
          setSelectedDictId(saved.id);
        }}
      />

      <PlatformEntryDrawer
        open={entryDrawerOpen}
        onOpenChange={setEntryDrawerOpen}
        dictId={selectedDict?.id ?? null}
        editing={editingEntry}
        onSaved={loadEntries}
      />

      <BatchImportModal
        open={importModalOpen}
        onOpenChange={setImportModalOpen}
        dictId={selectedDict?.id ?? null}
        dictName={selectedDict?.name ?? ''}
        onImported={loadEntries}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`确认删除平台词条「${deleteTarget?.word ?? ''}」？`}
        description="删除后将立即触发全域词库热刷新，该词条不再参与合规拦截。"
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={handleDeleteEntry}
      />
    </>
  );
}
