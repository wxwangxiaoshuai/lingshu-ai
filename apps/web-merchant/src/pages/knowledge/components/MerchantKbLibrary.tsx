import { useState } from 'react';
import { KB_SCOPE_LABELS, KB_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  Heading,
  KnowledgeIcon,
  KnowledgeShelfCard,
  KnowledgeShelfList,
  KnowledgeShelfRow,
  KnowledgeViewToggle,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  type KnowledgeViewMode,
} from '@lingshu/ui';
import type { MerchantKbDto } from '../../../api/kb-api';
import { canMountPlatformCatalog, canWriteKb, type KbRoleContext } from '../kb-permissions';

const VIEW_STORAGE_KEY = 'ls.merchant.kb.view';

function readStoredView(): KnowledgeViewMode {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

interface MerchantKbLibraryProps {
  readonly kbs: readonly MerchantKbDto[];
  readonly mountedIds: ReadonlySet<string>;
  readonly storeNameMap: Readonly<Record<string, string>>;
  readonly roleCtx: KbRoleContext;
  readonly onOpen: (kb: MerchantKbDto) => void;
  readonly onEdit: (kb: MerchantKbDto) => void;
  readonly onDelete: (kb: MerchantKbDto) => void;
  readonly onUnmount: (kb: MerchantKbDto) => void;
}

/** 商家端知识库书架：1:1 复刻 3D 书本封面 + 径向光晕 + 卡片/列表双视图切换 */
export function MerchantKbLibrary(props: MerchantKbLibraryProps) {
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<KnowledgeViewMode>(readStoredView);

  const handleViewChange = (next: KnowledgeViewMode) => {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略持久化失败
    }
  };

  const trimmed = query.trim().toLowerCase();
  const matches = props.kbs.filter((kb) =>
    [kb.name, kb.id, kb.bizScope, kb.storeId && props.storeNameMap[kb.storeId]].some((v) =>
      v?.toLowerCase().includes(trimmed),
    ),
  );
  const ownKbs = matches.filter((kb) => !props.mountedIds.has(kb.id));
  const mountedKbs = matches.filter((kb) => props.mountedIds.has(kb.id));
  const showStoreTag = props.roleCtx.storeCount > 1;

  const resolveScopeCaption = (kb: MerchantKbDto, mounted: boolean) => {
    if (mounted) return '平台行业库';
    if (!showStoreTag) return KB_SCOPE_LABELS[kb.scope];
    return kb.storeId ? `门店专属 · ${props.storeNameMap[kb.storeId] ?? '门店'}` : KB_SCOPE_LABELS[kb.scope];
  };

  const renderActions = (kb: MerchantKbDto, mounted: boolean) => {
    const writable = canWriteKb(props.roleCtx, kb);
    return (
      <div className="flex flex-wrap items-center gap-1">
        <Button type="button" variant="secondary" size="sm" onClick={() => props.onOpen(kb)}>
          {writable && !kb.docCount ? '添加资料' : '查看资料'}
        </Button>
        {writable ? (
          <>
            <Button type="button" variant="text" size="sm" onClick={() => props.onEdit(kb)}>
              编辑
            </Button>
            <Button type="button" variant="text" size="sm" onClick={() => props.onDelete(kb)}>
              删除
            </Button>
          </>
        ) : null}
        {mounted && canMountPlatformCatalog(props.roleCtx.role) ? (
          <Button type="button" variant="text" size="sm" onClick={() => props.onUnmount(kb)}>
            取消挂载
          </Button>
        ) : null}
      </div>
    );
  };

  const renderCard = (kb: MerchantKbDto, mounted: boolean) => (
    <KnowledgeShelfCard key={kb.id} iconValue={kb.icon} className="justify-between">
      <div className="space-y-2.5">
        <div className="flex items-start gap-3">
          <KnowledgeIcon value={kb.icon} />
          <div className="min-w-0 flex-1 space-y-1">
            <Button type="button" variant="text" size="sm" className="max-w-full" onClick={() => props.onOpen(kb)}>
              <span className="truncate" title={kb.name}>{kb.name}</span>
            </Button>
            <div className="flex flex-wrap items-center gap-1.5">
              <Text size="label" tone="muted">{resolveScopeCaption(kb, mounted)}</Text>
              {kb.bizScope ? <Tag tone="wathet">{kb.bizScope}</Tag> : null}
            </div>
          </div>
          <StatusBadge tone={kb.status === 'ARCHIVED' ? 'gray' : 'green'}>
            {mounted ? '已挂载' : KB_STATUS_LABELS[kb.status]}
          </StatusBadge>
        </div>

        {kb.description ? (
          <Text as="p" size="label" tone="muted" className="line-clamp-2 break-words">
            {kb.description}
          </Text>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Text size="label" tone="muted" mono>
          {kb.docCount} 份文档 · {kb.chunkCount} 条切片
        </Text>
        {renderActions(kb, mounted)}
      </div>
    </KnowledgeShelfCard>
  );

  const renderRow = (kb: MerchantKbDto, mounted: boolean) => (
    <KnowledgeShelfRow key={kb.id} className="flex-wrap sm:flex-nowrap">
      <KnowledgeIcon value={kb.icon} size="sm" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="text" size="sm" className="max-w-full" onClick={() => props.onOpen(kb)}>
            <span className="truncate" title={kb.name}>{kb.name}</span>
          </Button>
          {kb.bizScope ? <Tag tone="wathet">{kb.bizScope}</Tag> : null}
        </div>
        <Text as="p" size="label" tone="muted" mono>
          {resolveScopeCaption(kb, mounted)} · {kb.docCount} 份文档 · {kb.chunkCount} 条切片
        </Text>
      </div>
      <StatusBadge tone={kb.status === 'ARCHIVED' ? 'gray' : 'green'}>
        {mounted ? '已挂载' : KB_STATUS_LABELS[kb.status]}
      </StatusBadge>
      {renderActions(kb, mounted)}
    </KnowledgeShelfRow>
  );

  const renderSection = (title: string, items: readonly MerchantKbDto[], mounted: boolean) => {
    if (items.length === 0) return null;
    return (
      <section aria-label={title} className="space-y-3">
        <div className="flex items-center gap-2">
          <Heading level={2} size="section">{title}</Heading>
          <Text size="label" tone="muted" mono>{items.length}</Text>
        </div>
        {viewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {items.map((kb) => renderCard(kb, mounted))}
          </div>
        ) : (
          <KnowledgeShelfList>
            {items.map((kb) => renderRow(kb, mounted))}
          </KnowledgeShelfList>
        )}
      </section>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-full sm:w-80">
          <TextInput
            type="search"
            aria-label="搜索知识库"
            placeholder={showStoreTag ? '搜索名称、标签、门店或 ID' : '搜索名称、标签或 ID'}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <KnowledgeViewToggle value={viewMode} onChange={handleViewChange} ariaLabel="切换知识库展示视图" />
      </div>

      {!matches.length ? (
        <div className="flex items-center justify-center gap-2 py-8" role="status">
          <Text tone="muted">没有匹配的知识库</Text>
          <Button variant="text" onClick={() => setQuery('')}>清除搜索</Button>
        </div>
      ) : null}

      {renderSection('自有知识库', ownKbs, false)}
      {renderSection('已挂载行业库', mountedKbs, true)}
    </div>
  );
}
