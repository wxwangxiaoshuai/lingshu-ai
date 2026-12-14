import { useCallback, useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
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

interface KbPlatformCatalogTabProps {
  readonly roleCtx: KbRoleContext;
  readonly onMountedChanged: () => void;
}

/** 商家端 Tab 2：平台官方行业知识库目录（3D 书本封面 + 老板一键挂载/卸载，店长只读） */
export function KbPlatformCatalogTab(props: KbPlatformCatalogTabProps) {
  const canMount = canMountPlatformCatalog(props.roleCtx.role);
  const [query, setQuery] = useState('');
  const [loadError, setLoadError] = useState('');
  const [items, setItems] = useState<readonly PlatformCatalogKbDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [unmountingKb, setUnmountingKb] = useState<PlatformCatalogKbDto | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const data = await merchantKbApi.listPlatformCatalog();
      setLoadError('');
      setItems(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载平台行业库失败');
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
      toast.success(`已挂载《${kb.name}》，现可参与数字员工检索`);
      setItems((prev) => prev.map((it) => (it.id === kb.id ? { ...it, mounted: true } : it)));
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
      setUnmountingKb(null);
      props.onMountedChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消挂载失败，请稍后重试');
    } finally {
      setBusyId(null);
    }
  };

  const matches = items.filter((kb) =>
    [kb.name, kb.id, kb.bizScope].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())),
  );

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
        挂载后，数字员工可检索官方资料。平台维护内容，门店只读。
      </Text>

      {!canMount ? (
        <InlineCallout tone="info">
          平台官方行业库的挂载与卸载由企业老板统一配置，当前为只读浏览视图。
        </InlineCallout>
      ) : null}

      {items.length > 0 ? (
        <div className="w-full sm:w-80">
          <TextInput
            type="search"
            aria-label="搜索行业库"
            placeholder="搜索知识库名称、行业或 ID"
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
          title="暂无已发布的平台行业库"
          description="平台运营团队正在整理各行业官方合规话术与知识模板，发布后将自动展示在此。"
        />
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {matches.map((kb) => (
            <KnowledgeShelfCard key={kb.id} iconValue={kb.icon} className="justify-between">
              <div className="space-y-2.5">
                <div className="flex items-start gap-3">
                  <KnowledgeIcon value={kb.icon} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <Text as="h3" size="section" weight="semibold" className="break-words">
                      {kb.name}
                    </Text>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="label" tone="muted">平台行业库</Text>
                      {kb.bizScope ? <Tag tone="blue">{kb.bizScope}</Tag> : null}
                    </div>
                  </div>
                  <StatusBadge tone={kb.mounted ? 'green' : 'gray'}>
                    {kb.mounted ? '已挂载' : '未挂载'}
                  </StatusBadge>
                </div>
                <Text as="p" size="label" tone="muted" className="line-clamp-2">
                  {kb.description || '平台官方维护的行业通用知识资料与标准问答集合。'}
                </Text>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Text size="label" tone="muted" mono>
                  {kb.docCount} 份文档 · {kb.chunkCount} 条切片 · {formatDateTime(kb.updatedAt)}
                </Text>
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
            </KnowledgeShelfCard>
          ))}
        </div>
      )}

      <AlertDialog
        open={Boolean(unmountingKb)}
        onOpenChange={(open) => {
          if (!open) setUnmountingKb(null);
        }}
        tone="danger"
        title="确认取消挂载行业库"
        description={`取消挂载《${unmountingKb?.name ?? ''}》后，数字员工将立即停止检索该官方行业库的参考资料，可随时重新挂载。`}
        confirmLabel="确认取消挂载"
        loading={Boolean(unmountingKb && busyId === unmountingKb.id)}
        onConfirm={() => void handleConfirmUnmount()}
      />
    </div>
  );
}
