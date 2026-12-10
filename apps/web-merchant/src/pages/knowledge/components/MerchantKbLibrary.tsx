import { Plus } from 'lucide-react';
import { KB_SCOPE_LABELS, KB_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import { Button, DataTable, StatusBadge, Tag, Text, type DataTableColumn } from '@lingshu/ui';
import type { MerchantKbDto } from '../../../api/kb-api';
import { canWriteKb, type KbRoleContext } from '../kb-permissions';

interface MerchantKbLibraryProps {
  readonly kbs: readonly MerchantKbDto[];
  readonly mountedIds: ReadonlySet<string>;
  readonly storeNameMap: Readonly<Record<string, string>>;
  readonly roleCtx: KbRoleContext;
  readonly canCreate: boolean;
  readonly onOpen: (kb: MerchantKbDto) => void;
  readonly onCreate: () => void;
  readonly onEdit: (kb: MerchantKbDto) => void;
  readonly onDelete: (kb: MerchantKbDto) => void;
  readonly onUnmount: (kb: MerchantKbDto) => void;
}

/** 商家端知识库目录：整页列表进入详情，不再和侧栏挤在一起 */
export function MerchantKbLibrary(props: MerchantKbLibraryProps) {
  const columns: readonly DataTableColumn<MerchantKbDto>[] = [
    {
      key: 'name',
      header: '知识库',
      sticky: 'left',
      cell: (kb) => (
        <div className="min-w-[200px] max-w-md space-y-0.5">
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
      key: 'scope',
      header: '范围',
      cell: (kb) => <Tag tone="blue">{KB_SCOPE_LABELS[kb.scope]}</Tag>,
    },
    {
      key: 'store',
      header: '门店',
      cell: (kb) => (
        <Text size="body" tone="muted">
          {kb.storeId ? props.storeNameMap[kb.storeId] ?? '本店' : '全品牌'}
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
      key: 'status',
      header: '状态',
      cell: (kb) => (
        <StatusBadge tone={kb.status === 'ARCHIVED' ? 'gray' : 'green'}>{KB_STATUS_LABELS[kb.status]}</StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (kb) => {
        const writable = canWriteKb(props.roleCtx, kb);
        const mounted = props.mountedIds.has(kb.id);
        return (
          <div className="flex items-center gap-1">
            <Button type="button" variant="text" size="sm" onClick={() => props.onOpen(kb)}>
              进入
            </Button>
            {writable ? (
              <Button type="button" variant="text" size="sm" onClick={() => props.onEdit(kb)}>
                编辑
              </Button>
            ) : null}
            {writable ? (
              <Button type="button" variant="text" size="sm" onClick={() => props.onDelete(kb)}>
                删除
              </Button>
            ) : null}
            {mounted ? (
              <Button type="button" variant="text" size="sm" onClick={() => props.onUnmount(kb)}>
                取消挂载
              </Button>
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <Text as="p" size="label" tone="muted">
          点知识库名称进入后再管理资料和问答。
        </Text>
        {props.canCreate ? (
          <Button type="button" variant="primary" size="sm" onClick={props.onCreate}>
            <Plus className="size-3.5" aria-hidden="true" />
            新建
          </Button>
        ) : null}
      </div>
      <DataTable label="知识库列表" columns={columns} rows={props.kbs} getRowKey={(kb) => kb.id} />
    </div>
  );
}
