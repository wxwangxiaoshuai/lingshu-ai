import { useCallback, useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import {
  AlertDialog,
  Button,
  Card,
  EmptyState,
  InlineCallout,
  PageSkeleton,
  StatusBadge,
  Tag,
  Text,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type PlatformCatalogKbDto } from '../../../api/kb-api';
import { canMountPlatformCatalog, formatDateTime, type KbRoleContext } from '../kb-permissions';

interface KbPlatformCatalogTabProps {
  readonly roleCtx: KbRoleContext;
  readonly onMountedChanged: () => void;
}

/** 商家端 Tab 2：平台官方行业知识库目录（老板可一键挂载/卸载，店长只读） */
export function KbPlatformCatalogTab(props: KbPlatformCatalogTabProps) {
  const canMount = canMountPlatformCatalog(props.roleCtx.role);
  const [items, setItems] = useState<readonly PlatformCatalogKbDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [unmountingKb, setUnmountingKb] = useState<PlatformCatalogKbDto | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const data = await merchantKbApi.listPlatformCatalog();
      setItems(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载平台行业库失败');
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

  if (loading) return <PageSkeleton variant="dashboard" />;

  return (
    <div className="space-y-4">
      {!canMount ? (
        <InlineCallout tone="info">
          平台官方行业库的挂载与卸载由企业老板统一配置，当前为只读浏览视图。
        </InlineCallout>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          icon={<Globe className="size-5" aria-hidden="true" />}
          title="暂无已发布的平台行业库"
          description="平台运营团队正在整理各行业官方合规话术与知识模板，发布后将自动展示在此。"
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {items.map((kb) => (
            <Card key={kb.id} className="flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <Text as="h3" size="section" weight="semibold">
                    {kb.name}
                  </Text>
                  <StatusBadge tone={kb.mounted ? 'green' : 'gray'}>
                    {kb.mounted ? '已挂载' : '未挂载'}
                  </StatusBadge>
                </div>
                {kb.bizScope ? <Tag tone="blue">{kb.bizScope}</Tag> : null}
                <Text as="p" size="body" tone="muted">
                  {kb.description || '平台官方维护的行业通用知识资料与标准问答集合。'}
                </Text>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2">
                <Text size="label" tone="muted" mono>
                  {kb.docCount} 篇资料 · 更新于 {formatDateTime(kb.updatedAt)}
                </Text>
                {canMount ? (
                  <Button
                    type="button"
                    variant={kb.mounted ? 'secondary' : 'primary'}
                    size="sm"
                    loading={busyId === kb.id}
                    onClick={() => (kb.mounted ? setUnmountingKb(kb) : void handleMount(kb))}
                  >
                    {kb.mounted ? '取消挂载' : '一键挂载'}
                  </Button>
                ) : null}
              </div>
            </Card>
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
