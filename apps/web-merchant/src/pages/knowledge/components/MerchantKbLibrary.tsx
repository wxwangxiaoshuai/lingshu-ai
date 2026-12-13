import { BookOpen, Globe2, Plus } from 'lucide-react';
import { KB_SCOPE_LABELS, KB_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import { AppIcon, Button, Card, Heading, StatusBadge, Tag, Text } from '@lingshu/ui';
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

/** 商家端紧凑知识库书架：按「自有知识库」与「已挂载行业库」分组，保留完整读写与挂载操作 */
export function MerchantKbLibrary(props: MerchantKbLibraryProps) {
  const ownKbs = props.kbs.filter((kb) => !props.mountedIds.has(kb.id));
  const mountedKbs = props.kbs.filter((kb) => props.mountedIds.has(kb.id));
  const showStoreTag = props.roleCtx.storeCount > 1;

  const renderCard = (kb: MerchantKbDto, mounted: boolean) => {
    const writable = canWriteKb(props.roleCtx, kb);
    const storeLabel = kb.storeId ? props.storeNameMap[kb.storeId] ?? '门店专属' : '全品牌';

    return (
      <Card key={kb.id} padding="sm" className="flex flex-col justify-between gap-3">
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <AppIcon hue={mounted ? 'turquoise' : 'blue'} size="sm">
                {mounted ? <Globe2 className="h-4 w-4" aria-hidden="true" /> : <BookOpen className="h-4 w-4" aria-hidden="true" />}
              </AppIcon>
              <div className="min-w-0">
                <Button type="button" variant="text" size="sm" onClick={() => props.onOpen(kb)}>
                  <span className="truncate">{kb.name}</span>
                </Button>
              </div>
            </div>
            <StatusBadge tone={kb.status === 'ARCHIVED' ? 'gray' : 'green'}>
              {KB_STATUS_LABELS[kb.status]}
            </StatusBadge>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Tag tone={mounted ? 'green' : 'blue'}>{KB_SCOPE_LABELS[kb.scope]}</Tag>
            {showStoreTag && !mounted ? <Tag tone="gray">{storeLabel}</Tag> : null}
          </div>

          {kb.description ? (
            <Text as="p" size="label" tone="muted" className="line-clamp-2">
              {kb.description}
            </Text>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Text size="label" tone="muted" mono>
            {kb.docCount} 文档 · {kb.chunkCount} 切片
          </Text>
          <div className="flex items-center gap-1">
            <Button type="button" variant="secondary" size="sm" onClick={() => props.onOpen(kb)}>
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
        </div>
      </Card>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Text as="p" size="label" tone="muted">
          自有资料与已挂载平台行业库分开展示，点击知识库名称进入文档与标准问答管理。
        </Text>
        {props.canCreate ? (
          <Button type="button" variant="primary" size="sm" onClick={props.onCreate}>
            <Plus className="size-3.5" aria-hidden="true" />
            新建知识库
          </Button>
        ) : null}
      </div>

      {ownKbs.length > 0 ? (
        <section aria-label="自有知识库" className="space-y-3">
          <div className="flex items-center gap-2">
            <Heading level={2} size="section">
              自有知识库
            </Heading>
            <Tag tone="gray">{ownKbs.length}</Tag>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {ownKbs.map((kb) => renderCard(kb, false))}
          </div>
        </section>
      ) : null}

      {mountedKbs.length > 0 ? (
        <section aria-label="已挂载行业库" className="space-y-3">
          <div className="flex items-center gap-2">
            <Heading level={2} size="section">
              已挂载行业库
            </Heading>
            <Tag tone="green">{mountedKbs.length}</Tag>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {mountedKbs.map((kb) => renderCard(kb, true))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
