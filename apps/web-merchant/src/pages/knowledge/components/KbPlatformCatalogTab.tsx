import { useCallback, useEffect, useState } from 'react';
import { Eye, Globe } from 'lucide-react';
import { KB_BIZ_SCOPE_CATEGORY_LABELS } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  EmptyState,
  InlineCallout,
  KnowledgeIcon,
  KnowledgeShelfCard,
  PageSkeleton,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type PlatformCatalogKbDto } from '../../../api/kb-api';
import { canMountPlatformCatalog, formatDateTime, type KbRoleContext } from '../kb-permissions';
import { KbPlatformPreviewModal } from './KbPlatformPreviewModal';

interface KbPlatformCatalogTabProps {
  readonly roleCtx: KbRoleContext;
  readonly onMountedChanged: () => void;
}

/** 商家端 Tab 2：官方行业库（支持未挂载先预览目录与问答，再一键挂载；修复 bizScope 中文展示） */
export function KbPlatformCatalogTab(props: KbPlatformCatalogTabProps) {
  const canMount = canMountPlatformCatalog(props.roleCtx.role);
  const [query, setQuery] = useState('');
  const [loadError, setLoadError] = useState('');
  const [items, setItems] = useState<readonly PlatformCatalogKbDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [previewKb, setPreviewKb] = useState<PlatformCatalogKbDto | null>(null);
  const [unmountingKb, setUnmountingKb] = useState<PlatformCatalogKbDto | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const data = await merchantKbApi.listPlatformCatalog();
      setLoadError('');
      setItems(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载官方行业库失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const handleMount = async (kb: PlatformCatalogKbDto) => {
    setBusyId(kb.id);
    try {
      await merchantKbApi.mountPlatformKb(kb.id);
      toast.success(`已挂载《${kb.name}》，数字员工现在可参考该行业库`);
      setItems((prev) => prev.map((it) => (it.id === kb.id ? { ...it, mounted: true } : it)));
      setPreviewKb((curr) => (curr && curr.id === kb.id ? { ...curr, mounted: true } : curr));
      props.onMountedChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '挂载失败，请稍后重试');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmUnmount = async () => {
    if (!unmountingKb) return;
    const target = unmountingKb;
    setBusyId(target.id);
    try {
      await merchantKbApi.unmountPlatformKb(target.id);
      toast.success(`已取消挂载《${target.name}》`);
      setItems((prev) => prev.map((it) => (it.id === target.id ? { ...it, mounted: false } : it)));
      setPreviewKb((curr) => (curr && curr.id === target.id ? { ...curr, mounted: false } : curr));
      setUnmountingKb(null);
      props.onMountedChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消挂载失败，请稍后重试');
    } finally {
      setBusyId(null);
    }
  };

  const trimmed = query.trim().toLowerCase();
  const matches = items.filter((kb) => {
    const bizLabel = kb.bizScope ? KB_BIZ_SCOPE_CATEGORY_LABELS[kb.bizScope] : '';
    return [kb.name, kb.id, bizLabel].some((value) => value?.toLowerCase().includes(trimmed));
  });

  if (loadError && !loading) {
    return (
      <InlineCallout tone="error">
        {loadError}
        <Button variant="text" onClick={() => void loadCatalog()}>重新加载</Button>
      </InlineCallout>
    );
  }
  if (loading) return <PageSkeleton variant="dashboard" />;

  return (
    <div className="space-y-4">
      <Text as="p" size="body" tone="muted">
        官方维护的行业通用资料与合规话术，点开卡片可先预览内容，合适再一键挂载给数字员工使用。
      </Text>

      {!canMount ? (
        <InlineCallout tone="info">官方行业库的挂载与卸载由企业老板统一配置，当前为只读预览视图。</InlineCallout>
      ) : null}

      {items.length > 0 ? (
        <div className="w-full sm:w-80">
          <TextInput
            type="search"
            aria-label="搜索官方行业库"
            placeholder="搜索行业库名称或分类"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : null}

      {items.length && !matches.length ? (
        <EmptyState title="没有匹配的行业库" actionLabel="清除搜索" onAction={() => setQuery('')} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Globe className="size-5" aria-hidden="true" />}
          title="暂无已发布的官方行业库"
          description="平台正在整理各行业官方合规话术与知识模板，发布后将自动展示在这里。"
        />
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {matches.map((kb) => {
            const bizLabel = kb.bizScope ? (KB_BIZ_SCOPE_CATEGORY_LABELS[kb.bizScope] ?? kb.bizScope) : null;
            return (
              <KnowledgeShelfCard key={kb.id} iconValue={kb.icon} interactive className="justify-between">
                <div className="space-y-2.5">
                  <div className="flex items-start gap-3">
                    <KnowledgeIcon value={kb.icon} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        className="kb-shelf-trigger max-w-full justify-start px-0 text-left"
                        onClick={() => setPreviewKb(kb)}
                      >
                        <span className="truncate" title={kb.name}>{kb.name}</span>
                      </Button>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Text size="label" tone="muted">官方行业库</Text>
                        {bizLabel ? <Tag tone="blue">{bizLabel}</Tag> : null}
                      </div>
                    </div>
                    <StatusBadge tone={kb.mounted ? 'green' : 'gray'}>{kb.mounted ? '已挂载' : '未挂载'}</StatusBadge>
                  </div>
                  <Text as="p" size="label" tone="muted" className="line-clamp-2">
                    {kb.description || '平台官方维护的行业通用知识资料与标准问答集合。'}
                  </Text>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Text size="label" tone="muted" mono>
                    {kb.docCount} 份资料 · {kb.chunkCount} 条内容 · {formatDateTime(kb.updatedAt)}
                  </Text>
                  <div className="kb-shelf-actions flex items-center gap-1.5">
                    <Button type="button" variant="text" size="sm" onClick={() => setPreviewKb(kb)}>
                      <Eye className="size-3.5" aria-hidden="true" />
                      预览
                    </Button>
                    {canMount ? (
                      <Button
                        type="button"
                        variant={kb.mounted ? 'secondary' : 'primary'}
                        size="sm"
                        disabled={Boolean(busyId)}
                        loading={busyId === kb.id}
                        onClick={() => (kb.mounted ? setUnmountingKb(kb) : void handleMount(kb))}
                      >
                        {kb.mounted ? '取消挂载' : '一键挂载'}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </KnowledgeShelfCard>
            );
          })}
        </div>
      )}

      <KbPlatformPreviewModal
        open={Boolean(previewKb)}
        onOpenChange={(open) => { if (!open) setPreviewKb(null); }}
        kb={previewKb}
        canMount={canMount}
        busy={Boolean(previewKb && busyId === previewKb.id)}
        onMount={(target) => void handleMount(target)}
        onRequestUnmount={(target) => setUnmountingKb(target)}
      />

      <AlertDialog
        open={Boolean(unmountingKb)}
        onOpenChange={(open) => { if (!open) setUnmountingKb(null); }}
        tone="danger"
        title="确认取消挂载官方行业库"
        description={`取消挂载《${unmountingKb?.name ?? ''}》后，数字员工将立即停止引用该行业库资料，后续可随时重新挂载。`}
        confirmLabel="确认取消挂载"
        loading={Boolean(unmountingKb && busyId === unmountingKb.id)}
        onConfirm={() => void handleConfirmUnmount()}
      />
    </div>
  );
}
