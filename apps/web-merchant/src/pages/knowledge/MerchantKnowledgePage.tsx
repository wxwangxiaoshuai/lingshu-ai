import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, BookOpen, ChartNoAxesCombined, Layers, Library, Plus, ScanSearch } from 'lucide-react';
import type { KbId } from '@lingshu/shared';
import { KB_SCOPE_LABELS, KB_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import {
  AlertDialog,
  Button,
  EmptyState,
  InlineCallout,
  KnowledgeIcon,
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
import { canMountPlatformCatalog, canWriteKb, getReadOnlyReason, type KbRoleContext } from './kb-permissions';

type TopTab = 'kbs' | 'platform' | 'sandbox' | 'analytics';
type DetailSubView = 'DOCS' | 'QA';

const ALLOWED_KB_TABS = new Set<TopTab>(['kbs', 'platform', 'sandbox', 'analytics']);
const ALLOWED_KB_SUBVIEWS = new Set<DetailSubView>(['DOCS', 'QA']);

/** 商家端 /knowledge 知识库工作台（1:1 对齐 957 knowledge.html 4 Tab 与书架/单库详情） */
export function MerchantKnowledgePage() {
  const searchParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialTabParam = searchParams.get('tab') as TopTab | null;
  const initialSubViewParam = searchParams.get('subView') as DetailSubView | null;
  const initialKbIdParam = searchParams.get('kbId') as KbId | null;

  const { user, stores, currentStoreId } = useMerchantSession();
  const [loadError, setLoadError] = useState('');
  const [testKb, setTestKb] = useState<MerchantKbDto | null>(null);
  const [activeTab, setActiveTab] = useState<TopTab>(
    initialTabParam && ALLOWED_KB_TABS.has(initialTabParam) ? initialTabParam : 'kbs',
  );
  const [subView, setSubView] = useState<DetailSubView>(
    initialSubViewParam && ALLOWED_KB_SUBVIEWS.has(initialSubViewParam) ? initialSubViewParam : 'DOCS',
  );
  const [ownKbs, setOwnKbs] = useState<readonly MerchantKbDto[]>([]);
  const [mountedPlatformKbs, setMountedPlatformKbs] = useState<readonly MerchantKbDto[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<KbId | null>(null);
  const [loading, setLoading] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  const [editingKb, setEditingKb] = useState<MerchantKbDto | null>(null);
  const [deletingKb, setDeletingKb] = useState<MerchantKbDto | null>(null);
  const [unmountingKb, setUnmountingKb] = useState<MerchantKbDto | null>(null);
  const [kbRefNames, setKbRefNames] = useState<readonly string[]>([]);
  const [busyAction, setBusyAction] = useState(false);

  const loadKbRefs = async (kbId: MerchantKbDto['id']) => {
    setKbRefNames([]);
    try {
      const refs = await merchantKbApi.getKbReferences(kbId);
      setKbRefNames(refs.affectedAgents.map((a) => a.agentName));
    } catch {
      setKbRefNames([]);
    }
  };
  const [sandboxPresetQuery, setSandboxPresetQuery] = useState<string | undefined>(undefined);

  const roleCtx: KbRoleContext = useMemo(
    () => ({ role: user?.role ?? 'store_operator', currentStoreId: currentStoreId ?? null, storeCount: stores.length }),
    [user, currentStoreId, stores.length],
  );
  const storeNameMap = useMemo(() => Object.fromEntries(stores.map((s) => [s.id, s.name])), [stores]);
  const allKbs = useMemo(() => [...ownKbs, ...mountedPlatformKbs], [ownKbs, mountedPlatformKbs]);
  const mountedIds = useMemo(() => new Set(mountedPlatformKbs.map((kb) => kb.id)), [mountedPlatformKbs]);

  const loadKbs = useCallback(async (preferredId?: KbId | null) => {
    try {
      const res = await merchantKbApi.listKbs();
      setLoadError('');
      setOwnKbs(res.ownKbs);
      setMountedPlatformKbs(res.mountedPlatformKbs);
      const merged = [...res.ownKbs, ...res.mountedPlatformKbs];
      setSelectedKbId((curr) => {
        const candidate = preferredId ?? curr;
        return candidate && merged.some((k) => k.id === candidate) ? candidate : null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载知识库列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKbs(initialKbIdParam);
  }, [loadKbs, initialKbIdParam]);

  const selectedKb = useMemo(() => allKbs.find((k) => k.id === selectedKbId) ?? null, [allKbs, selectedKbId]);
  const selectedCanWrite = selectedKb ? canWriteKb(roleCtx, selectedKb) : false;
  const readOnlyReason = selectedKb ? getReadOnlyReason(roleCtx, selectedKb) : null;
  const canCreate = roleCtx.role === 'tenant_owner' || roleCtx.role === 'store_manager';

  const openCreateModal = () => {
    setEditingKb(null);
    setFormOpen(true);
  };

  const requestDeleteKb = (kb: MerchantKbDto) => {
    setDeletingKb(kb);
    void loadKbRefs(kb.id);
  };

  const requestUnmountKb = (kb: MerchantKbDto) => {
    setUnmountingKb(kb);
    void loadKbRefs(kb.id);
  };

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

  const showTopCreateAction = activeTab === 'kbs' && !selectedKb && canCreate && allKbs.length > 0;

  return (
    <PageContainer
      width="workspace"
      title="知识库"
      actions={
        showTopCreateAction ? (
          <Button type="button" variant="primary" size="sm" onClick={openCreateModal}>
            <Plus className="size-3.5" aria-hidden="true" />
            新建知识库
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-5">
        <UnderlineTabs<TopTab>
          ariaLabel="知识库功能导航"
          value={activeTab}
          onChange={(tab) => {
            setTestKb(null);
            setActiveTab(tab);
          }}
          items={[
            { value: 'kbs', label: <span className="inline-flex items-center gap-1.5"><Library className="size-4" aria-hidden="true" />知识库</span> },
            { value: 'platform', label: <span className="inline-flex items-center gap-1.5"><Layers className="size-4" aria-hidden="true" />平台行业库</span> },
            { value: 'sandbox', label: <span className="inline-flex items-center gap-1.5"><ScanSearch className="size-4" aria-hidden="true" />召回测试</span> },
            { value: 'analytics', label: <span className="inline-flex items-center gap-1.5"><ChartNoAxesCombined className="size-4" aria-hidden="true" />效果洞察</span> },
          ]}
        />

        {loadError ? (
          <InlineCallout tone="error">
            {loadError}
            <Button variant="text" onClick={() => void loadKbs()}>重新加载</Button>
          </InlineCallout>
        ) : null}

        {activeTab === 'kbs' ? (
          loading ? (
            <PageSkeleton variant="table" />
          ) : loadError && !allKbs.length ? null : allKbs.length === 0 ? (
            <EmptyState
              icon={<BookOpen className="size-5" aria-hidden="true" />}
              title="还没有知识库"
              description="创建企业或门店知识库，上传产品手册、价目表与标准问答，或前往「平台行业库」一键挂载官方资料。"
              actionLabel={canCreate ? '新建首个知识库' : undefined}
              onAction={canCreate ? openCreateModal : undefined}
            />
          ) : selectedKb ? (
            <div className="min-w-0 space-y-4">
              <Button type="button" variant="text" size="sm" onClick={() => setSelectedKbId(null)}>
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                返回知识库列表
              </Button>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3.5">
                  <KnowledgeIcon value={selectedKb.icon} />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text as="h2" size="section" weight="semibold" className="break-words">
                        {selectedKb.name}
                      </Text>
                      <Tag tone="blue">{KB_SCOPE_LABELS[selectedKb.scope]}</Tag>
                      {roleCtx.storeCount > 1 && selectedKb.storeId && storeNameMap[selectedKb.storeId] ? (
                        <Tag tone="gray">{storeNameMap[selectedKb.storeId]}</Tag>
                      ) : null}
                      <StatusBadge tone={selectedKb.status === 'ARCHIVED' ? 'gray' : 'green'}>
                        {KB_STATUS_LABELS[selectedKb.status]}
                      </StatusBadge>
                    </div>
                    <Text as="p" size="label" tone="muted" mono>
                      {selectedKb.docCount} 份文档 · {selectedKb.chunkCount} 条切片
                      {selectedKb.description ? ` · ${selectedKb.description}` : ''}
                    </Text>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedKb.status !== 'ARCHIVED' ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setTestKb(selectedKb);
                        setActiveTab('sandbox');
                      }}
                    >
                      召回测试
                    </Button>
                  ) : null}
                  {selectedCanWrite ? (
                    <>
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
                      <Button type="button" variant="danger-outline" size="sm" onClick={() => requestDeleteKb(selectedKb)}>
                        删除知识库
                      </Button>
                    </>
                  ) : null}
                  {mountedIds.has(selectedKb.id) && canMountPlatformCatalog(roleCtx.role) ? (
                    <Button type="button" variant="danger-outline" size="sm" onClick={() => requestUnmountKb(selectedKb)}>
                      取消挂载
                    </Button>
                  ) : null}
                </div>
              </div>

              <SegmentedControl
                aria-label="切换资料文档与标准问答"
                value={subView}
                onValueChange={(v) => setSubView(v as DetailSubView)}
                options={[
                  { value: 'DOCS', label: '资料文档' },
                  { value: 'QA', label: '标准问答' },
                ]}
              />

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
                <KbDocumentsPanel kb={selectedKb} canWrite={selectedCanWrite} onStatsChanged={() => void loadKbs()} />
              ) : (
                <KbQaPanel kb={selectedKb} canWrite={selectedCanWrite} onStatsChanged={() => void loadKbs()} />
              )}
            </div>
          ) : (
            <MerchantKbLibrary
              kbs={allKbs}
              mountedIds={mountedIds}
              storeNameMap={storeNameMap}
              roleCtx={roleCtx}
              onOpen={(kb) => {
                setSelectedKbId(kb.id);
                setSubView('DOCS');
              }}
              onEdit={(kb) => {
                setEditingKb(kb);
                setFormOpen(true);
              }}
              onDelete={requestDeleteKb}
              onUnmount={requestUnmountKb}
            />
          )
        ) : activeTab === 'platform' ? (
          <KbPlatformCatalogTab roleCtx={roleCtx} onMountedChanged={() => void loadKbs()} />
        ) : activeTab === 'sandbox' ? (
          <KbSandboxTab
            roleCtx={roleCtx}
            stores={stores}
            allKbs={allKbs}
            initialKb={testKb}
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
            onVerifyInSandbox={(q, kbId) => {
              setTestKb(allKbs.find((kb) => kb.id === kbId) ?? null);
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
        onSaved={(saved) => {
          if (!editingKb) setSubView('DOCS');
          void loadKbs(saved.id);
        }}
      />

      <AlertDialog
        open={Boolean(deletingKb)}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingKb(null);
            setKbRefNames([]);
          }
        }}
        tone="danger"
        title="确认删除知识库"
        description={
          kbRefNames.length > 0
            ? `知识库《${deletingKb?.name ?? ''}》当前被 ${kbRefNames.join('、')} 精准绑定。删除后将自动解除绑定并回退默认知识库策略，全部文档与切片索引将一并移除且不可恢复。`
            : `删除《${deletingKb?.name ?? ''}》后，库内全部文档与切片索引将一并移除且不可恢复。`
        }
        confirmLabel={kbRefNames.length > 0 ? '解除绑定并删除' : '确认删除'}
        loading={busyAction}
        onConfirm={() => void handleDeleteKb()}
      />

      <AlertDialog
        open={Boolean(unmountingKb)}
        onOpenChange={(open) => {
          if (!open) {
            setUnmountingKb(null);
            setKbRefNames([]);
          }
        }}
        title="确认取消挂载平台行业库"
        description={
          kbRefNames.length > 0
            ? `官方行业库《${unmountingKb?.name ?? ''}》当前被 ${kbRefNames.join('、')} 精准绑定。取消挂载后将自动解除绑定并回退默认策略，后续可随时重新挂载。`
            : `取消挂载《${unmountingKb?.name ?? ''}》后，数字员工将不再检索该官方行业库；后续可随时重新挂载。`
        }
        confirmLabel={kbRefNames.length > 0 ? '解除绑定并取消挂载' : '取消挂载'}
        loading={busyAction}
        onConfirm={() => void handleUnmountPlatform()}
      />
    </PageContainer>
  );
}
