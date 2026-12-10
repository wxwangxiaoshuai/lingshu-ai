import { Plus } from 'lucide-react';
import { KB_PLATFORM_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import { Button, DataTable, StatusBadge, Text, type DataTableColumn } from '@lingshu/ui';
import type { AdminPlatformKbDto } from '../../../api/kb-api';
import { formatBytes, formatDateTime } from '../kb-admin-helpers';

interface AdminPlatformKbListProps {
  readonly kbs: readonly AdminPlatformKbDto[];
  readonly canManage: boolean;
  readonly onOpen: (kb: AdminPlatformKbDto) => void;
  readonly onCreate: () => void;
}

/** 平台官方行业库目录：先看列表，再进入单库操作 */
export function AdminPlatformKbList(props: AdminPlatformKbListProps) {
  const columns: readonly DataTableColumn<AdminPlatformKbDto>[] = [
    {
      key: 'name',
      header: '知识库',
      sticky: 'left',
      cell: (kb) => (
        <div className="min-w-[220px] max-w-md space-y-0.5">
          <Button type="button" variant="text" size="sm" onClick={() => props.onOpen(kb)}>
            {kb.name}
          </Button>
          {kb.description ? (
            <Text as="p" size="label" tone="muted" truncate>
              {kb.description}
            </Text>
          ) : null}
        </div>
      ),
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
      key: 'bizScope',
      header: '行业',
      cell: (kb) => (
        <Text size="body" tone="muted">
          {kb.bizScope || '未填写'}
        </Text>
      ),
    },
    {
      key: 'docs',
      header: '文档',
      numeric: true,
      cell: (kb) => (
        <Text size="label" tone="muted" mono>
          {kb.docCount}
        </Text>
      ),
    },
    {
      key: 'chunks',
      header: '切片',
      numeric: true,
      cell: (kb) => (
        <Text size="label" tone="muted" mono>
          {kb.chunkCount}
        </Text>
      ),
    },
    {
      key: 'size',
      header: '容量',
      numeric: true,
      cell: (kb) => (
        <Text size="label" tone="muted" mono>
          {formatBytes(kb.storageBytes)}
        </Text>
      ),
    },
    {
      key: 'updatedAt',
      header: '更新时间',
      cell: (kb) => (
        <Text size="label" tone="muted" mono>
          {formatDateTime(kb.updatedAt)}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (kb) => (
        <Button type="button" variant="text" size="sm" onClick={() => props.onOpen(kb)}>
          进入
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <Text as="p" size="label" tone="muted">
          选择一个行业库后，再管理资料、问答和召回试跑。
        </Text>
        {props.canManage ? (
          <Button type="button" variant="primary" size="sm" onClick={props.onCreate}>
            <Plus className="size-3.5" aria-hidden="true" />
            新建
          </Button>
        ) : null}
      </div>
      <DataTable label="平台官方行业库" columns={columns} rows={props.kbs} getRowKey={(kb) => kb.id} />
    </div>
  );
}
