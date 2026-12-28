import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, BookOpen, Bot, ChartNoAxesCombined, Layers, Library, Plus, Sparkles } from 'lucide-react';
import type { KbId } from '@lingshu/shared';
import { KB_BIZ_SCOPE_CATEGORY_LABELS } from '@lingshu/shared';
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
import { KbFormModal, KB_QUICK_TEMPLATES, type KbQuickTemplate } from './components/KbFormModal';
import { KbPlatformCatalogTab } from './components/KbPlatformCatalogTab';
import { KbQaPanel } from './components/KbQaPanel';
import { KbSandboxTab } from './components/KbSandboxTab';
import { MerchantKbLibrary } from './components/MerchantKbLibrary';
import { canMountPlatformCatalog, canWriteKb, getReadOnlyReason, type KbRoleContext } from './kb-permissions';

type TopTab = 'kbs' | 'platform' | 'sandbox' | 'analytics';
type DetailSubView = 'DOCS' | 'QA';

const ALLOWED_KB_TABS = new Set<TopTab>(['kbs', 'platform', 'sandbox', 'analytics']);
const ALLOWED_KB_SUBVIEWS = new Set<DetailSubView>(['DOCS', 'QA']);

function syncKnowledgeUrl(tab: TopTab, kbId: KbId | null, subView: DetailSubView) {
  const url = new URL(window.location.href);
  url.searchParams.set('tab', tab);
  if (tab === 'kbs' && kbId) {
    url.searchParams.set('kbId', kbId);
    url.searchParams.set('subView', subView);
  } else {
    url.searchParams.delete('kbId');
    url.searchParams.delete('subView');
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

/** 商家端 /knowledge 知识库工作台（4 Tab 去术语化 + URL 状态同步 + 关联员工透出） */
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
  const [initialTemplate, setInitialTemplate] = useState<KbQuickTemplate | null>(null);
  const [deletingKb, setDeletingKb] = useState<MerchantKbDto | null>(null);
  const [unmountingKb, setUnmountingKb] = useState<MerchantKbDto | null>(null);
  const [kbRefNames, setKbRefNames] = useState<readonly string[]>([]);
  const [busyAction, setBusyAction] = useState(false);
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
        const candidate = preferredId !== undefined ? preferredId : curr;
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

  useEffect(() => {
    if (!loading && !loadError) syncKnowledgeUrl(activeTab, selectedKbId, subView);
  }, [activeTab, selectedKbId, subView, loading, loadError]);

  const selectedKb = useMemo(() => allKbs.find((k) => k.id === selectedKbId) ?? null, [allKbs, selectedKbId]);
  const selectedCanWrite = selectedKb ? canWriteKb(roleCtx, selectedKb) : false;
  const readOnlyReason = selectedKb ? getReadOnlyReason(roleCtx, selectedKb) : null;
  const canCreate = roleCtx.role === 'tenant_owner' || roleCtx.role === 'store_manager';

  const loadKbRefs = async (kbId: MerchantKbDto['id']) => {
    setKbRefNames([]);
    try {
      const refs = await merchantKbApi.getKbReferences(kbId);
      setKbRefNames(refs.affectedAgents.map((a) => a.agentName));
    } catch {
      setKbRefNames([]);
    }
  };

  const openCreateModal = (tpl: KbQuickTemplate | null = null) => {
    setEditingKb(null);
    setInitialTemplate(tpl);
    setFormOpen(true);
  };

  const handleDeleteKb = async () => {
    if (!deletingKb) return;
    setBusyAction(true);
    try {
      await merchantKbApi.deleteKb(deletingKb.id);
      toast.success(`已删除知识库《${deletingKb.name}》`);
      setDeletingKb(null);
      await loadKbs(null);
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
      await loadKbs(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消挂载失败');
    } finally {
      setBusyAction(false);
    }
  };

  const showTopCreateAction = activeTab === 'kbs' && !selectedKb && canCreate && allKbs.length > 0;
  const boundAgents = selectedKb?.boundAgentNames ?? [];

  return (
    <PageContainer
      width="workspace"
      title="知识库"
      actions={
        showTopCreateAction ? (
          <Button type="button" variant="primary" size="sm" onClick={() => openCreateModal()}>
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
            { value: 'kbs', label: <span className="inline-flex items-center gap-1.5"><Library className="size-4" aria-hidden="true" />我的知识库</span> },
            { value: 'platform', label: <span className="inline-flex items-center gap-1.5"><Layers className="size-4" aria-hidden="true" />官方行业库</span> },
            { value: 'sandbox', label: <span className="inline-flex items-center gap-1.5"><Sparkles className="size-4" aria-hidden="true" />提问测试</span> },
            { value: 'analytics', label: <span className="inline-flex items-center gap-1.5"><ChartNoAxesCombined className="size-4" aria-hidden="true" />使用效果</span> },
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
            <div className="space-y-4">
              <EmptyState
                icon={<BookOpen className="size-5" aria-hidden="true" />}
                title="把门店资料放进来，AI 马上就能照着回答客户"
                description="你可以上传价目表、服务手册或海报，也可以直接选用下方的常见场景模板一键建库，或去「官方行业库」挑选现成资料。"
                actionLabel={canCreate ? '新建首个知识库' : undefined}
                onAction={canCreate ? () => openCreateModal() : undefined}
              />
              {canCreate ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {KB_QUICK_TEMPLATES.map((tpl) => (
                    <Button key={tpl.key} type="button" variant="secondary" size="sm" onClick={() => openCreateModal(tpl)}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      {tpl.name}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : selectedKb ? (
            <div className="min-w-0 space-y-4">
              <Button type="button" variant="text" size="sm" onClick={() => setSelectedKbId(null)}>
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                返回我的知识库
              </Button>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3.5">
                  <KnowledgeIcon value={selectedKb.icon} />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text as="h2" size="section" weight="semibold" className="break-words">{selectedKb.name}</Text>
                      <Tag tone="blue">{KB_SCOPE_LABELS[selectedKb.scope]}</Tag>
                      {selectedKb.bizScope ? <Tag tone="wathet">{KB_BIZ_SCOPE_CATEGORY_LABELS[selectedKb.bizScope] ?? selectedKb.bizScope}</Tag> : null}
                      {roleCtx.storeCount > 1 && selectedKb.storeId && storeNameMap[selectedKb.storeId] ? (
                        <Tag tone="gray">{storeNameMap[selectedKb.storeId]}</Tag>
                      ) : null}
                      <StatusBadge tone={selectedKb.status === 'ARCHIVED' ? 'gray' : 'green'}>
                        {KB_STATUS_LABELS[selectedKb.status]}
                      </StatusBadge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Text size="label" tone="muted" mono>
                        {selectedKb.docCount} 份资料 · {selectedKb.chunkCount} 条内容
                      </Text>
                      <Text size="label" tone="muted" className="inline-flex items-center gap-1">
                        <Bot className="size-3.5" aria-hidden="true" />
                        {boundAgents.length > 0
                          ? `已关联：${boundAgents.slice(0, 3).join('、')}${boundAgents.length > 3 ? ` 等 ${boundAgents.length} 位数字员工` : ''}`
                          : '供全部数字员工按需检索'}
                      </Text>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedKb.status !== 'ARCHIVED' && roleCtx.role !== 'store_operator' ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        setTestKb(selectedKb);
                        setActiveTab('sandbox');
                      }}
                    >
                      <Sparkles className="size-3.5" aria-hidden="true" />
                      试问 AI
                    </Button>
                  ) : null}
                  {selectedCanWrite ? (
                    <>
                      <Button type="button" variant="secondary" size="sm" onClick={() => { setEditingKb(selectedKb); setInitialTemplate(null); setFormOpen(true); }}>
                        编辑信息
                      </Button>
                      <Button type="button" variant="danger-outline" size="sm" onClick={() => { setDeletingKb(selectedKb); void loadKbRefs(selectedKb.id); }}>
                        删除
                      </Button>
                    </>
                  ) : null}
                  {mountedIds.has(selectedKb.id) && canMountPlatformCatalog(roleCtx.role) ? (
                    <Button type="button" variant="danger-outline" size="sm" onClick={() => { setUnmountingKb(selectedKb); void loadKbRefs(selectedKb.id); }}>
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
                  官方行业库由平台统一维护，当前为只读视图；如需补充本店专属内容，可在「我的知识库」中新建自有知识库。
                </InlineCallout>
              ) : readOnlyReason === 'BRAND_FOR_MANAGER' ? (
                <InlineCallout tone="info">
                  品牌通用知识库由企业老板统一维护，当前为只读视图；如需补充本店专属资料，请切换或新建门店专属知识库。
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
              onOpen={(kb) => { setSelectedKbId(kb.id); setSubView('DOCS'); }}
              onEdit={(kb) => { setEditingKb(kb); setInitialTemplate(null); setFormOpen(true); }}
              onDelete={(kb) => { setDeletingKb(kb); void loadKbRefs(kb.id); }}
              onUnmount={(kb) => { setUnmountingKb(kb); void loadKbRefs(kb.id); }}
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
            onJumpToQaEdit={(kbId) => { setSelectedKbId(kbId); setSubView('QA'); setActiveTab('kbs'); }}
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
            onOpenKb={(kbId) => {
              setSelectedKbId(kbId);
              setSubView('DOCS');
              setActiveTab('kbs');
            }}
          />
        )}
      </div>

      <KbFormModal
        open={formOpen}
        onOpenChange={setFormOpen}
        editingKb={editingKb}
        initialTemplate={initialTemplate}
        roleCtx={roleCtx}
        stores={stores}
        onSaved={(saved) => { if (!editingKb) setSubView('DOCS'); void loadKbs(saved.id); }}
      />

      <AlertDialog
        open={Boolean(deletingKb)}
        onOpenChange={(open) => { if (!open) { setDeletingKb(null); setKbRefNames([]); } }}
        tone="danger"
        title="确认删除知识库"
        description={
          kbRefNames.length > 0
            ? `知识库《${deletingKb?.name ?? ''}》当前已关联数字员工：${kbRefNames.join('、')}。删除后将自动解除关联，库内全部资料与问答将一并移除且不可恢复。`
            : `删除《${deletingKb?.name ?? ''}》后，库内全部资料与问答将一并移除且不可恢复。`
        }
        confirmLabel={kbRefNames.length > 0 ? '解除关联并删除' : '确认删除'}
        loading={busyAction}
        onConfirm={() => void handleDeleteKb()}
      />

      <AlertDialog
        open={Boolean(unmountingKb)}
        onOpenChange={(open) => { if (!open) { setUnmountingKb(null); setKbRefNames([]); } }}
        title="确认取消挂载官方行业库"
        description={
          kbRefNames.length > 0
            ? `官方行业库《${unmountingKb?.name ?? ''}》当前已关联数字员工：${kbRefNames.join('、')}。取消挂载后将自动解除关联，后续可随时重新挂载。`
            : `取消挂载《${unmountingKb?.name ?? ''}》后，数字员工将不再引用该行业库资料；后续可随时重新挂载。`
        }
        confirmLabel={kbRefNames.length > 0 ? '解除关联并取消挂载' : '取消挂载'}
        loading={busyAction}
        onConfirm={() => void handleUnmountPlatform()}
      />
    </PageContainer>
  );
}
