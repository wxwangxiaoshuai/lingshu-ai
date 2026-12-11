import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, BookOpen } from 'lucide-react';
import type { KbId } from '@lingshu/shared';
import { KB_SCOPE_LABELS, KB_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import {
  AlertDialog,
  Button,
  Card,
  EmptyState,
  InlineCallout,
  PageContainer,
  PageSkeleton,
  SegmentedControl,
  StatusBadge,
  Tag,
  Text,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type MerchantKbDto } from '../../api/kb-api';
import { useMerchantSession } from '../../session/merchant-session';
import { KbAnalyticsTab } from './components/KbAnalyticsTab';
import { KbDocumentsPanel } from './components/KbDocumentsPanel';
import { KbFormModal } from './components/KbFormModal';
import { KbPlatformCatalogTab } from './components/KbPlatformCatalogTab';
import { KbQaPanel } from './components/KbQaPanel';
import { KbSandboxTab } from './components/KbSandboxTab';
import { MerchantKbLibrary } from './components/MerchantKbLibrary';
import { canWriteKb, getReadOnlyReason, type KbRoleContext } from './kb-permissions';

type TopTab = 'kbs' | 'platform' | 'sandbox' | 'analytics';
type DetailSubView = 'DOCS' | 'QA';

/** 商家端 /knowledge 企业级知识库工作台（4 Tab + Master-Detail 双栏 + 角色与单/多店自适应） */
export function MerchantKnowledgePage() {
  const { user, stores, currentStoreId } = useMerchantSession();
  const [activeTab, setActiveTab] = useState<TopTab>('kbs');
  const [subView, setSubView] = useState<DetailSubView>('DOCS');
  const [ownKbs, setOwnKbs] = useState<readonly MerchantKbDto[]>([]);
  const [mountedPlatformKbs, setMountedPlatformKbs] = useState<readonly MerchantKbDto[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<KbId | null>(null);
  const [loading, setLoading] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  const [editingKb, setEditingKb] = useState<MerchantKbDto | null>(null);
  const [deletingKb, setDeletingKb] = useState<MerchantKbDto | null>(null);
  const [unmountingKb, setUnmountingKb] = useState<MerchantKbDto | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [sandboxPresetQuery, setSandboxPresetQuery] = useState<string | undefined>(undefined);

  const roleCtx: KbRoleContext = useMemo(
    () => ({
      role: user?.role ?? 'store_operator',
      currentStoreId: currentStoreId ?? null,
      storeCount: stores.length,
    }),
    [user, currentStoreId, stores.length],
  );

  const storeNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const s of stores) map[s.id] = s.name;
    return map;
  }, [stores]);

  const allKbs = useMemo(
    () => [...ownKbs, ...mountedPlatformKbs],
    [ownKbs, mountedPlatformKbs],
  );
  const mountedIds = useMemo(() => new Set(mountedPlatformKbs.map((kb) => kb.id)), [mountedPlatformKbs]);

  const loadKbs = useCallback(async (preferredId?: KbId | null) => {
    try {
      const res = await merchantKbApi.listKbs();
      setOwnKbs(res.ownKbs);
      setMountedPlatformKbs(res.mountedPlatformKbs);
      const merged = [...res.ownKbs, ...res.mountedPlatformKbs];
      setSelectedKbId((curr) => {
        const candidate = preferredId ?? curr;
        if (candidate && merged.some((k) => k.id === candidate)) return candidate;
        return null;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载知识库列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKbs();
  }, [loadKbs]);

  const selectedKb = useMemo(
    () => allKbs.find((k) => k.id === selectedKbId) ?? null,
    [allKbs, selectedKbId],
  );

  const selectedCanWrite = selectedKb ? canWriteKb(roleCtx, selectedKb) : false;
  const readOnlyReason = selectedKb ? getReadOnlyReason(roleCtx, selectedKb) : null;

  const handleDeleteKb = async () => {
    if (!deletingKb) return;
    setBusyAction(true);
    try {
      await merchantKbApi.deleteKb(deletingKb.id);
      toast.success(`已删除知识库《${deletingKb.name}》`);
      setDeletingKb(null);
      await loadKbs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除知识库失败');
    } finally {
      setBusyAction(false);
    }
  };

  const handleUnmountPlatform = async () => {
    if (!unmountingKb) return;
    setBusyAction(true);
    try {
      await merchantKbApi.unmountPlatformKb(unmountingKb.id);
      toast.success(`已取消挂载《${unmountingKb.name}》`);
      setUnmountingKb(null);
      await loadKbs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消挂载失败');
    } finally {
      setBusyAction(false);
    }
  };

  const canCreate = roleCtx.role === 'tenant_owner' || roleCtx.role === 'store_manager';

  return (
    <PageContainer
      width="workspace"
      title="知识库"
      description="维护品牌资料、门店知识、标准问答与平台行业库，为数字员工提供精准检索依据。"
    >
      <div className="space-y-5">
        <UnderlineTabs<TopTab>
          ariaLabel="知识库功能导航"
          value={activeTab}
          onChange={setActiveTab}
          items={[
            { value: 'kbs', label: '知识库' },
            { value: 'platform', label: '平台行业库' },
            { value: 'sandbox', label: '召回测试' },
            { value: 'analytics', label: '效果洞察' },
          ]}
        />

        {activeTab === 'kbs' ? (
          loading ? (
            <PageSkeleton variant="table" />
          ) : allKbs.length === 0 ? (
            <EmptyState
              icon={<BookOpen className="size-5" aria-hidden="true" />}
              title="还没有知识库"
              description="创建企业或门店知识库，上传产品手册、价目表与标准问答，或前往「平台行业库」一键挂载官方资料。"
              actionLabel={canCreate ? '新建首个知识库' : undefined}
              onAction={
                canCreate
                  ? () => {
                      setEditingKb(null);
                      setFormOpen(true);
                    }
                  : undefined
              }
            />
          ) : selectedKb ? (
            <Card className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-2">
                  <Button type="button" variant="text" size="sm" onClick={() => setSelectedKbId(null)}>
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    返回知识库列表
                  </Button>
                  <div className="flex flex-wrap items-center gap-2">
                    <Text as="h2" size="section" weight="semibold">
                      {selectedKb.name}
                    </Text>
                    <Tag tone="blue">{KB_SCOPE_LABELS[selectedKb.scope]}</Tag>
                    {selectedKb.storeId && storeNameMap[selectedKb.storeId] ? (
                      <Tag tone="gray">{storeNameMap[selectedKb.storeId]}</Tag>
                    ) : null}
                    <StatusBadge tone={selectedKb.status === 'ARCHIVED' ? 'gray' : 'green'}>
                      {KB_STATUS_LABELS[selectedKb.status]}
                    </StatusBadge>
                  </div>
                  <Text as="p" size="label" tone="muted">
                    {selectedKb.docCount} 份文档 · {selectedKb.chunkCount} 条切片
                    {selectedKb.description ? ` · ${selectedKb.description}` : ''}
                  </Text>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedCanWrite ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setEditingKb(selectedKb);
                        setFormOpen(true);
                      }}
                    >
                      编辑信息
                    </Button>
                  ) : null}
                  {selectedCanWrite ? (
                    <Button type="button" variant="danger-outline" size="sm" onClick={() => setDeletingKb(selectedKb)}>
                      删除知识库
                    </Button>
                  ) : null}
                  {mountedIds.has(selectedKb.id) ? (
                    <Button type="button" variant="danger-outline" size="sm" onClick={() => setUnmountingKb(selectedKb)}>
                      取消挂载
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="space-y-2">
                <SegmentedControl
                  aria-label="切换资料文档与标准问答"
                  value={subView}
                  onValueChange={(v) => setSubView(v as DetailSubView)}
                  options={[
                    { value: 'DOCS', label: '资料文档' },
                    { value: 'QA', label: '标准问答' },
                  ]}
                />
                <Text as="p" size="label" tone="muted">
                  {subView === 'DOCS'
                    ? '手册和长文在这里。点标题或「查看拆分」可以看到入库后的片段。'
                    : '上面是每次上传的导入记录，下面是已经拆开的标准问答。'}
                </Text>
              </div>

              {readOnlyReason === 'PLATFORM' ? (
                <InlineCallout tone="info">
                  平台官方行业库为只读资产，可查阅资料并参与数字员工检索，如需调整可取消挂载或补充自有资料。
                </InlineCallout>
              ) : readOnlyReason === 'BRAND_FOR_MANAGER' ? (
                <InlineCallout tone="info">
                  品牌通用知识库由企业老板统一维护，当前为只读视图。如需补充本店专属资料，请切换或新建门店专属知识库。
                </InlineCallout>
              ) : null}

              {subView === 'DOCS' ? (
                <KbDocumentsPanel
                  kb={selectedKb}
                  canWrite={selectedCanWrite}
                  onStatsChanged={() => void loadKbs(selectedKb.id)}
                />
              ) : (
                <KbQaPanel
                  kb={selectedKb}
                  canWrite={selectedCanWrite}
                  onStatsChanged={() => void loadKbs(selectedKb.id)}
                />
              )}
            </Card>
          ) : (
            <MerchantKbLibrary
              kbs={allKbs}
              mountedIds={mountedIds}
              storeNameMap={storeNameMap}
              roleCtx={roleCtx}
              canCreate={canCreate}
              onOpen={(kb) => {
                setSelectedKbId(kb.id);
                setSubView('DOCS');
              }}
              onCreate={() => {
                setEditingKb(null);
                setFormOpen(true);
              }}
              onEdit={(kb) => {
                setEditingKb(kb);
                setFormOpen(true);
              }}
              onDelete={setDeletingKb}
              onUnmount={setUnmountingKb}
            />
          )
        ) : activeTab === 'platform' ? (
          <KbPlatformCatalogTab roleCtx={roleCtx} onMountedChanged={() => void loadKbs()} />
        ) : activeTab === 'sandbox' ? (
          <KbSandboxTab
            roleCtx={roleCtx}
            stores={stores}
            allKbs={allKbs}
            initialQuery={sandboxPresetQuery}
            onClearInitialQuery={() => setSandboxPresetQuery(undefined)}
            onJumpToQaEdit={(kbId) => {
              setSelectedKbId(kbId);
              setSubView('QA');
              setActiveTab('kbs');
            }}
          />
        ) : (
          <KbAnalyticsTab
            roleCtx={roleCtx}
            allKbs={allKbs}
            onVerifyInSandbox={(q) => {
              setSandboxPresetQuery(q);
              setActiveTab('sandbox');
            }}
          />
        )}
      </div>

      <KbFormModal
        open={formOpen}
        onOpenChange={setFormOpen}
        editingKb={editingKb}
        roleCtx={roleCtx}
        stores={stores}
        onSaved={(saved) => void loadKbs(saved.id)}
      />

      <AlertDialog
        open={Boolean(deletingKb)}
        onOpenChange={(open) => {
          if (!open) setDeletingKb(null);
        }}
        tone="danger"
        title="确认删除知识库"
        description={`删除《${deletingKb?.name ?? ''}》后，库内全部文档与切片索引将一并移除且不可恢复。`}
        confirmLabel="确认删除"
        loading={busyAction}
        onConfirm={() => void handleDeleteKb()}
      />

      <AlertDialog
        open={Boolean(unmountingKb)}
        onOpenChange={(open) => {
          if (!open) setUnmountingKb(null);
        }}
        title="确认取消挂载平台行业库"
        description={`取消挂载《${unmountingKb?.name ?? ''}》后，数字员工将不再检索该官方行业库；后续可随时重新挂载。`}
        confirmLabel="取消挂载"
        loading={busyAction}
        onConfirm={() => void handleUnmountPlatform()}
      />
    </PageContainer>
  );
}
