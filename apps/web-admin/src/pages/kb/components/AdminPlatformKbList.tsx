import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { KB_PLATFORM_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  DataTable,
  EmptyState,
  KnowledgeIcon,
  KnowledgeShelfCard,
  KnowledgeViewToggle,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  Tooltip,
  type DataTableColumn,
  type KnowledgeViewMode,
} from '@lingshu/ui';
import type { AdminPlatformKbDto } from '../../../api/kb-api';
import { formatBytes, formatDateTime } from '../kb-admin-helpers';

const VIEW_STORAGE_KEY = 'ls.admin.kb.view';

function readStoredView(): KnowledgeViewMode {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
}

interface AdminPlatformKbListProps {
  readonly kbs: readonly AdminPlatformKbDto[];
  readonly canManage: boolean;
  readonly onOpen: (kb: AdminPlatformKbDto) => void;
  readonly onTest: (kb: AdminPlatformKbDto) => void;
  readonly onEdit: (kb: AdminPlatformKbDto) => void;
  readonly onDelete: (kb: AdminPlatformKbDto) => void;
  readonly onCreate: () => void;
}

const STATUS_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'PUBLISHED', label: KB_PLATFORM_STATUS_LABELS.PUBLISHED },
  { value: 'ACTIVE', label: KB_PLATFORM_STATUS_LABELS.ACTIVE },
  { value: 'ARCHIVED', label: KB_PLATFORM_STATUS_LABELS.ARCHIVED },
] as const;

/** 平台官方行业库目录：3D 书本封面 + 行业/状态筛选 + 卡片/列表双视图切换 + 删除草稿/归档入口 */
export function AdminPlatformKbList(props: AdminPlatformKbListProps) {
  const [query, setQuery] = useState('');
  const [industryFilter, setIndustryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [viewMode, setViewMode] = useState<KnowledgeViewMode>(readStoredView);

  const handleViewChange = (next: KnowledgeViewMode) => {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略持久化失败
    }
  };

  const industryOptions = useMemo(() => {
    const scopes = Array.from(new Set(props.kbs.map((k) => k.bizScope?.trim()).filter(Boolean) as string[]));
    return [{ value: 'ALL', label: '全部行业' }, ...scopes.map((s) => ({ value: s, label: s }))];
  }, [props.kbs]);

  const rows = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return props.kbs.filter((kb) => {
      if (statusFilter !== 'ALL' && kb.status !== statusFilter) return false;
      if (industryFilter !== 'ALL' && (kb.bizScope?.trim() ?? '') !== industryFilter) return false;
      if (!kw) return true;
      return [kb.name, kb.id, kb.bizScope].some((v) => v?.toLowerCase().includes(kw));
    });
  }, [props.kbs, query, statusFilter, industryFilter]);

  const hasFilter = Boolean(query.trim()) || statusFilter !== 'ALL' || industryFilter !== 'ALL';

  const renderActions = (kb: AdminPlatformKbDto) => (
    <div className="flex flex-wrap items-center gap-1">
      <Button type="button" variant="secondary" size="sm" onClick={() => props.onOpen(kb)}>
        管理资料
      </Button>
      {kb.status !== 'ARCHIVED' ? (
        <Button type="button" variant="text" size="sm" onClick={() => props.onTest(kb)}>
          召回测试
        </Button>
      ) : null}
      {props.canManage ? (
        <>
          <Button type="button" variant="text" size="sm" onClick={() => props.onEdit(kb)}>
            编辑
          </Button>
          {kb.status === 'PUBLISHED' ? (
            <Tooltip content="已发布的行业库请先进入管理并归档下线后再删除">
              <span>
                <Button type="button" variant="text" size="sm" disabled>
                  删除
                </Button>
              </span>
            </Tooltip>
          ) : (
            <Button type="button" variant="text" size="sm" onClick={() => props.onDelete(kb)}>
              删除
            </Button>
          )}
        </>
      ) : null}
    </div>
  );

  const columns: readonly DataTableColumn<AdminPlatformKbDto>[] = [
    {
      key: 'name',
      header: '知识库名称',
      sticky: 'left',
      cell: (kb) => (
        <div className="flex min-w-[230px] max-w-sm items-center gap-3">
          <KnowledgeIcon value={kb.icon} size="sm" />
          <div className="min-w-0">
            <Button type="button" variant="text" className="max-w-full" size="sm" onClick={() => props.onOpen(kb)}>
              <span className="truncate" title={kb.name}>{kb.name}</span>
            </Button>
            {kb.description ? (
              <Text as="p" size="label" tone="muted" truncate>{kb.description}</Text>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      key: 'bizScope',
      header: '行业',
      cell: (kb) => (kb.bizScope ? <Tag tone="blue">{kb.bizScope}</Tag> : <Text size="label" tone="muted">通用</Text>),
    },
    {
      key: 'docs',
      header: '文档数',
      numeric: true,
      cell: (kb) => <Text size="label" tone="muted" mono>{kb.docCount}</Text>,
    },
    {
      key: 'chunks',
      header: '分片数',
      numeric: true,
      cell: (kb) => <Text size="label" tone="muted" mono>{kb.chunkCount}</Text>,
    },
    {
      key: 'size',
      header: '容量',
      numeric: true,
      cell: (kb) => <Text size="label" tone="muted" mono>{formatBytes(kb.storageBytes)}</Text>,
    },
    {
      key: 'status',
      header: '状态',
      cell: (kb) => (
        <StatusBadge tone={kb.status === 'PUBLISHED' ? 'green' : kb.status === 'ARCHIVED' ? 'gray' : 'blue'}>
          {KB_PLATFORM_STATUS_LABELS[kb.status]}
        </StatusBadge>
      ),
    },
    {
      key: 'updatedAt',
      header: '更新时间',
      cell: (kb) => <Text size="label" tone="muted" mono>{formatDateTime(kb.updatedAt)}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: renderActions,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-64">
            <TextInput
              type="search"
              aria-label="搜索行业库"
              placeholder="搜索知识库名称、行业或 ID"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {industryOptions.length > 1 ? (
            <div className="w-36">
              <SelectInput
                aria-label="按行业筛选"
                value={industryFilter}
                options={industryOptions}
                onValueChange={setIndustryFilter}
              />
            </div>
          ) : null}
          <div className="w-32">
            <SelectInput
              aria-label="按状态筛选"
              value={statusFilter}
              options={[...STATUS_OPTIONS]}
              onValueChange={setStatusFilter}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <KnowledgeViewToggle value={viewMode} onChange={handleViewChange} ariaLabel="切换行业库展示视图" />
          {props.canManage ? (
            <Button type="button" variant="primary" size="sm" onClick={props.onCreate}>
              <Plus className="size-3.5" aria-hidden="true" />
              新建行业库
            </Button>
          ) : null}
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          title="未找到匹配的行业库"
          description="请更换关键词或清除筛选条件后重试。"
          actionLabel={hasFilter ? '清除筛选' : undefined}
          onAction={
            hasFilter
              ? () => {
                  setQuery('');
                  setIndustryFilter('ALL');
                  setStatusFilter('ALL');
                }
              : undefined
          }
        />
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((kb) => (
            <KnowledgeShelfCard key={kb.id} iconValue={kb.icon} className="justify-between">
              <div className="space-y-2.5">
                <div className="flex items-start gap-3">
                  <KnowledgeIcon value={kb.icon} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <Button type="button" variant="text" size="sm" className="max-w-full" onClick={() => props.onOpen(kb)}>
                      <span className="truncate" title={kb.name}>{kb.name}</span>
                    </Button>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Tag tone="blue">{kb.bizScope || '通用'}</Tag>
                      <Text size="label" tone="muted" mono>{formatBytes(kb.storageBytes)}</Text>
                    </div>
                  </div>
                  <StatusBadge tone={kb.status === 'PUBLISHED' ? 'green' : kb.status === 'ARCHIVED' ? 'gray' : 'blue'}>
                    {KB_PLATFORM_STATUS_LABELS[kb.status]}
                  </StatusBadge>
                </div>
                {kb.description ? (
                  <Text as="p" size="label" tone="muted" className="line-clamp-2 break-words">{kb.description}</Text>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Text size="label" tone="muted" mono>{kb.docCount} 份文档 · {kb.chunkCount} 条切片</Text>
                {renderActions(kb)}
              </div>
            </KnowledgeShelfCard>
          ))}
        </div>
      ) : (
        <DataTable label="平台官方行业库" columns={columns} rows={rows} getRowKey={(kb) => kb.id} />
      )}
    </div>
  );
}
