import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Plus, RefreshCw, Upload } from 'lucide-react';
import type { KbId, KbStatus } from '@lingshu/shared';
import {
  KB_DOCUMENT_STATUS_LABELS,
  KB_PLATFORM_STATUS_LABELS,
  KB_SOURCE_TYPE_LABELS,
} from '@lingshu/shared/kb-labels';
import {
  AlertDialog,
  Button,
  Card,
  DataTable,
  Divider,
  EmptyState,
  FormField,
  Modal,
  PageSkeleton,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Tag,
  Text,
  Textarea,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import {
  adminKbApi,
  type AdminPlatformDocDto,
  type AdminPlatformKbDto,
  type AdminPlatformQaDto,
} from '../../../api/kb-api';
import {
  canRetryAdminDoc,
  formatBytes,
  formatDateTime,
  getAdminDocStatusTone,
  isAdminDocProcessing,
  useAdminSilentPolling,
} from '../kb-admin-helpers';
import { AdminPlatformUploadDrawer } from './AdminPlatformUploadDrawer';
import { AdminReindexDrawer } from './AdminReindexDrawer';

interface AdminPlatformKbTabProps {
  readonly canManage: boolean;
}

const PAGE_SIZE = 10;

/** 管理端 Tab 1：平台官方行业知识库维护（草稿/已发布/已归档 + 文档/Q&A 列表与上传微调） */
export function AdminPlatformKbTab(props: AdminPlatformKbTabProps) {
  const [kbs, setKbs] = useState<readonly AdminPlatformKbDto[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<KbId | null>(null);
  const [loadingKbs, setLoadingKbs] = useState(true);
  const [subView, setSubView] = useState<'DOCS' | 'QA'>('DOCS');

  const [docs, setDocs] = useState<readonly AdminPlatformDocDto[]>([]);
  const [docsTotal, setDocsTotal] = useState(0);
  const [docPage, setDocPage] = useState(1);
  const [qaList, setQaList] = useState<readonly AdminPlatformQaDto[]>([]);
  const [qaTotal, setQaTotal] = useState(0);
  const [qaPage, setQaPage] = useState(1);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [kbModalOpen, setKbModalOpen] = useState(false);
  const [editingKb, setEditingKb] = useState<AdminPlatformKbDto | null>(null);
  const [kbName, setKbName] = useState('');
  const [kbBizScope, setKbBizScope] = useState('');
  const [kbDesc, setKbDesc] = useState('');
  const [kbStatus, setKbStatus] = useState<KbStatus>('ACTIVE');
  const [savingKb, setSavingKb] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadMode, setUploadMode] = useState<'DOC' | 'QA'>('DOC');
  const [editingQa, setEditingQa] = useState<AdminPlatformQaDto | null>(null);
  const [reindexOpen, setReindexOpen] = useState(false);
  const [deletingDoc, setDeletingDoc] = useState<AdminPlatformDocDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const seqRef = useRef(0);

  const loadKbs = useCallback(async (preferredId?: KbId | null) => {
    try {
      const list = await adminKbApi.listPlatformKbs();
      setKbs(list);
      setSelectedKbId((curr) => {
        const next = preferredId ?? curr;
        if (next && list.some((k) => k.id === next)) return next;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载平台官方库失败');
    } finally {
      setLoadingKbs(false);
    }
  }, []);

  useEffect(() => {
    void loadKbs();
  }, [loadKbs]);

  const selectedKb = useMemo(() => kbs.find((k) => k.id === selectedKbId) ?? null, [kbs, selectedKbId]);

  const loadDetail = useCallback(
    async (opts: { kbId: KbId; view: 'DOCS' | 'QA'; page: number; silent?: boolean }) => {
      const seq = ++seqRef.current;
      if (!opts.silent) setLoadingDetail(true);
      try {
        if (opts.view === 'DOCS') {
          const res = await adminKbApi.listPlatformDocuments(opts.kbId, { page: opts.page, pageSize: PAGE_SIZE });
          if (seq !== seqRef.current) return;
          setDocs(res.items);
          setDocsTotal(res.pagination.total);
        } else {
          const res = await adminKbApi.listPlatformQa(opts.kbId, opts.page, PAGE_SIZE);
          if (seq !== seqRef.current) return;
          setQaList(res.items);
          setQaTotal(res.pagination.total);
        }
      } catch (err) {
        if (!opts.silent && seq === seqRef.current) {
          toast.error(err instanceof Error ? err.message : '加载官方库内容失败');
        }
      } finally {
        if (!opts.silent && seq === seqRef.current) setLoadingDetail(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!selectedKbId) return;
    const p = subView === 'DOCS' ? docPage : qaPage;
    void loadDetail({ kbId: selectedKbId, view: subView, page: p });
  }, [selectedKbId, subView, docPage, qaPage, loadDetail]);

  const hasProcessing = useMemo(
    () => subView === 'DOCS' && docs.some((d) => isAdminDocProcessing(d.status)),
    [subView, docs],
  );

  useAdminSilentPolling(Boolean(selectedKbId) && hasProcessing, async () => {
    if (!selectedKbId) return;
    await loadDetail({ kbId: selectedKbId, view: 'DOCS', page: docPage, silent: true });
  });

  const openKbModal = (kb: AdminPlatformKbDto | null) => {
    setEditingKb(kb);
    setKbName(kb?.name ?? '');
    setKbBizScope(kb?.bizScope ?? '');
    setKbDesc(kb?.description ?? '');
    setKbStatus(kb?.status ?? 'ACTIVE');
    setKbModalOpen(true);
  };

  const handleSaveKb = async () => {
    if (!kbName.trim()) {
      toast.error('请输入知识库名称');
      return;
    }
    setSavingKb(true);
    try {
      const saved = editingKb
        ? await adminKbApi.updatePlatformKb(editingKb.id, {
            name: kbName.trim(),
            bizScope: kbBizScope.trim() || null,
            description: kbDesc.trim() || null,
            status: kbStatus,
          })
        : await adminKbApi.createPlatformKb({
            name: kbName.trim(),
            bizScope: kbBizScope.trim() || undefined,
            description: kbDesc.trim() || undefined,
          });
      toast.success(editingKb ? '平台官方库已更新' : '平台官方库已创建（草稿态）');
      setKbModalOpen(false);
      await loadKbs(saved.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingKb(false);
    }
  };

  const handleQuickStatus = async (kb: AdminPlatformKbDto, nextStatus: KbStatus) => {
    try {
      await adminKbApi.updatePlatformKb(kb.id, { status: nextStatus });
      toast.success(`已切换为「${KB_PLATFORM_STATUS_LABELS[nextStatus]}」`);
      await loadKbs(kb.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '状态切换失败');
    }
  };

  const handleDeleteDoc = async () => {
    if (!selectedKbId || !deletingDoc) return;
    setDeleting(true);
    try {
      await adminKbApi.deletePlatformDocument(selectedKbId, deletingDoc.id);
      toast.success('官方文档已删除');
      setDeletingDoc(null);
      await loadKbs(selectedKbId);
      await loadDetail({ kbId: selectedKbId, view: 'DOCS', page: docPage });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const docColumns: readonly DataTableColumn<AdminPlatformDocDto>[] = [
    { key: 'title', header: '文档标题', sticky: 'left', cell: (r) => <Text size="body" weight="medium">{r.title}</Text> },
    { key: 'sourceType', header: '来源', cell: (r) => <Tag tone="gray">{KB_SOURCE_TYPE_LABELS[r.sourceType]}</Tag> },
    {
      key: 'status',
      header: '状态',
      cell: (r) => <StatusBadge tone={getAdminDocStatusTone(r.status)}>{KB_DOCUMENT_STATUS_LABELS[r.status]}</StatusBadge>,
    },
    { key: 'size', header: '大小', numeric: true, cell: (r) => <Text size="label" tone="muted" mono>{formatBytes(r.fileSizeBytes)}</Text> },
    { key: 'updatedAt', header: '更新时间', cell: (r) => <Text size="label" tone="muted" mono>{formatDateTime(r.updatedAt)}</Text> },
    ...(props.canManage
      ? [
          {
            key: 'actions',
            header: '操作',
            sticky: 'right' as const,
            cell: (r: AdminPlatformDocDto) => (
              <div className="flex items-center gap-1">
                {canRetryAdminDoc(r) ? (
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    onClick={() =>
                      void adminKbApi
                        .retryPlatformDocument(selectedKbId!, r.id)
                        .then(() => {
                          toast.success('已重新提交解析');
                          void loadDetail({ kbId: selectedKbId!, view: 'DOCS', page: docPage, silent: true });
                        })
                        .catch((err: unknown) => {
                          toast.error(err instanceof Error ? err.message : '重试失败');
                        })
                    }
                  >
                    重试
                  </Button>
                ) : null}
                <Button type="button" variant="text" size="sm" onClick={() => setDeletingDoc(r)}>
                  删除
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const qaColumns: readonly DataTableColumn<AdminPlatformQaDto>[] = [
    { key: 'q', header: '标准问', sticky: 'left', cell: (r) => <Text size="body" weight="medium">{r.qaQuestion ?? '—'}</Text> },
    { key: 'a', header: '标准答复', cell: (r) => <Text size="body" tone="muted" className="line-clamp-2">{r.qaAnswer ?? r.content}</Text> },
    {
      key: 'enabled',
      header: '参与检索',
      cell: (r) =>
        props.canManage ? (
          <Switch
            checked={r.isEnabled}
            aria-label={`启用官方问答 ${r.qaQuestion ?? r.id}`}
            onCheckedChange={(checked) =>
              void adminKbApi
                .updatePlatformChunk(selectedKbId!, r.id, { isEnabled: checked })
                .then(() => {
                  setQaList((prev) => prev.map((it) => (it.id === r.id ? { ...it, isEnabled: checked } : it)));
                  toast.success(checked ? '已启用' : '已停用');
                })
                .catch((err: unknown) => {
                  toast.error(err instanceof Error ? err.message : '切换失败');
                })
            }
          />
        ) : (
          <Tag tone={r.isEnabled ? 'green' : 'gray'}>{r.isEnabled ? '已启用' : '已停用'}</Tag>
        ),
    },
    ...(props.canManage
      ? [
          {
            key: 'actions',
            header: '操作',
            sticky: 'right' as const,
            cell: (r: AdminPlatformQaDto) => (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => {
                  setEditingQa(r);
                  setUploadMode('QA');
                  setUploadOpen(true);
                }}
              >
                编辑
              </Button>
            ),
          },
        ]
      : []),
  ];

  if (loadingKbs) return <PageSkeleton variant="table" />;

  if (kbs.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Globe className="size-5" aria-hidden="true" />}
          title="尚未创建平台官方行业库"
          description="创建行业官方知识库并发布后，商家可在「平台行业库」一键挂载供数字员工检索。"
          actionLabel={props.canManage ? '新建官方行业库' : undefined}
          onAction={props.canManage ? () => openKbModal(null) : undefined}
        />
        <Modal
          open={kbModalOpen}
          onOpenChange={setKbModalOpen}
          title="新建平台官方行业库"
          footer={
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setKbModalOpen(false)}>取消</Button>
              <Button type="button" variant="primary" loading={savingKb} onClick={() => void handleSaveKb()}>创建</Button>
            </div>
          }
        >
          <div className="space-y-4">
            <FormField label="知识库名称">{(c) => <TextInput {...c} value={kbName} onChange={(e) => setKbName(e.target.value)} />}</FormField>
            <FormField label="行业标签">{(c) => <TextInput {...c} value={kbBizScope} placeholder="例如：医美合规、餐饮连锁" onChange={(e) => setKbBizScope(e.target.value)} />}</FormField>
            <FormField label="简介">{(c) => <Textarea {...c} value={kbDesc} rows={3} onChange={(e) => setKbDesc(e.target.value)} />}</FormField>
          </div>
        </Modal>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
      <Surface tone="plain" radius="lg" border="hairline" padding="sm" className="flex w-full shrink-0 flex-col gap-3 lg:w-[260px]">
        <div className="flex items-center justify-between gap-2 px-1">
          <Text size="body" weight="semibold">官方行业库</Text>
          {props.canManage ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => openKbModal(null)}>
              <Plus className="size-3.5" aria-hidden="true" />
              新建
            </Button>
          ) : null}
        </div>
        <Divider />
        <div className="space-y-1">
          {kbs.map((kb) => {
            const active = kb.id === selectedKbId;
            return (
              <Surface key={kb.id} tone={active ? 'selected' : 'plain'} radius="md" border={active ? 'hairline' : 'none'} padding="none" className="px-2 py-1.5">
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  className="h-auto w-full justify-start px-1 py-0.5 text-left"
                  onClick={() => {
                    setSelectedKbId(kb.id);
                    setDocPage(1);
                    setQaPage(1);
                  }}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-1.5">
                      <Text size="body" weight={active ? 'semibold' : 'medium'} truncate>{kb.name}</Text>
                      <Tag tone={kb.status === 'PUBLISHED' ? 'green' : kb.status === 'ARCHIVED' ? 'gray' : 'blue'}>
                        {KB_PLATFORM_STATUS_LABELS[kb.status]}
                      </Tag>
                    </div>
                    <Text size="label" tone="muted" mono>{kb.docCount} 篇 · {kb.id}</Text>
                  </div>
                </Button>
              </Surface>
            );
          })}
        </div>
      </Surface>

      {selectedKb ? (
        <Card className="min-w-0 flex-1 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Text as="h2" size="section" weight="semibold">{selectedKb.name}</Text>
                <StatusBadge tone={selectedKb.status === 'PUBLISHED' ? 'green' : selectedKb.status === 'ARCHIVED' ? 'gray' : 'blue'}>
                  {KB_PLATFORM_STATUS_LABELS[selectedKb.status]}
                </StatusBadge>
                {selectedKb.bizScope ? <Tag tone="blue">{selectedKb.bizScope}</Tag> : null}
              </div>
              {selectedKb.description ? <Text as="p" size="label" tone="muted">{selectedKb.description}</Text> : null}
            </div>
            {props.canManage ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setReindexOpen(true)}>重建索引</Button>
                <Button type="button" variant="secondary" size="sm" onClick={() => openKbModal(selectedKb)}>编辑信息</Button>
                {selectedKb.status !== 'PUBLISHED' ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => void handleQuickStatus(selectedKb, 'PUBLISHED')}>发布上线</Button>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => void handleQuickStatus(selectedKb, 'ARCHIVED')}>归档下线</Button>
                )}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SegmentedControl
                aria-label="切换文档与官方 Q&A"
                value={subView}
                onValueChange={(v) => setSubView(v as 'DOCS' | 'QA')}
                options={[
                  { value: 'DOCS', label: '官方文档' },
                  { value: 'QA', label: '标准 Q&A' },
                ]}
              />
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => void loadDetail({ kbId: selectedKb.id, view: subView, page: subView === 'DOCS' ? docPage : qaPage })}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                刷新
              </Button>
            </div>

            {props.canManage ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setEditingQa(null);
                  setUploadMode(subView === 'QA' ? 'QA' : 'DOC');
                  setUploadOpen(true);
                }}
              >
                <Upload className="size-4" aria-hidden="true" />
                {subView === 'QA' ? '录入官方 Q&A' : '上传官方资料'}
              </Button>
            ) : null}
          </div>

          {subView === 'DOCS' ? (
            <>
              <DataTable label="平台官方文档列表" columns={docColumns} rows={docs} getRowKey={(r) => r.id} loading={loadingDetail} emptyText="暂无官方文档" />
              {docsTotal > PAGE_SIZE ? <Pagination page={docPage} pageSize={PAGE_SIZE} total={docsTotal} onPageChange={setDocPage} /> : null}
            </>
          ) : (
            <>
              <DataTable label="平台官方 Q&A 列表" columns={qaColumns} rows={qaList} getRowKey={(r) => r.id} loading={loadingDetail} emptyText="暂无官方标准 Q&A" />
              {qaTotal > PAGE_SIZE ? <Pagination page={qaPage} pageSize={PAGE_SIZE} total={qaTotal} onPageChange={setQaPage} /> : null}
            </>
          )}
        </Card>
      ) : null}

      <Modal
        open={kbModalOpen}
        onOpenChange={setKbModalOpen}
        title={editingKb ? '编辑平台官方库' : '新建平台官方行业库'}
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setKbModalOpen(false)}>取消</Button>
            <Button type="button" variant="primary" loading={savingKb} onClick={() => void handleSaveKb()}>保存</Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="知识库名称">{(c) => <TextInput {...c} value={kbName} onChange={(e) => setKbName(e.target.value)} />}</FormField>
          <FormField label="行业标签">{(c) => <TextInput {...c} value={kbBizScope} placeholder="例如：医美合规、餐饮连锁" onChange={(e) => setKbBizScope(e.target.value)} />}</FormField>
          <FormField label="简介">{(c) => <Textarea {...c} value={kbDesc} rows={3} onChange={(e) => setKbDesc(e.target.value)} />}</FormField>
          {editingKb ? (
            <FormField label="发布状态">
              {(c) => (
                <SelectInput
                  id={c.id}
                  value={kbStatus}
                  options={[
                    { value: 'ACTIVE', label: KB_PLATFORM_STATUS_LABELS.ACTIVE },
                    { value: 'PUBLISHED', label: KB_PLATFORM_STATUS_LABELS.PUBLISHED },
                    { value: 'ARCHIVED', label: KB_PLATFORM_STATUS_LABELS.ARCHIVED },
                  ]}
                  onValueChange={(v) => setKbStatus(v as KbStatus)}
                />
              )}
            </FormField>
          ) : null}
        </div>
      </Modal>

      {selectedKb ? (
        <>
          <AdminPlatformUploadDrawer
            open={uploadOpen}
            onOpenChange={setUploadOpen}
            kbId={selectedKb.id}
            initialMode={uploadMode}
            editingQa={editingQa}
            onSubmitted={() => {
              void loadKbs(selectedKb.id);
              void loadDetail({ kbId: selectedKb.id, view: subView, page: 1 });
            }}
          />
          <AdminReindexDrawer
            open={reindexOpen}
            onOpenChange={setReindexOpen}
            kbId={selectedKb.id}
            kbName={selectedKb.name}
            canManage={props.canManage}
          />
        </>
      ) : null}

      <AlertDialog
        open={Boolean(deletingDoc)}
        onOpenChange={(open) => {
          if (!open) setDeletingDoc(null);
        }}
        tone="danger"
        title="确认删除官方文档"
        description={`删除《${deletingDoc?.title ?? ''}》后，已挂载租户将不再检索到该文档内容。`}
        confirmLabel="确认删除"
        loading={deleting}
        onConfirm={() => void handleDeleteDoc()}
      />
    </div>
  );
}
