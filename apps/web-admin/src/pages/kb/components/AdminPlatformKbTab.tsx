import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Globe, RefreshCw, Search, Upload } from 'lucide-react';
import type { KbDocumentStatus, KbId, KbStatus } from '@lingshu/shared';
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
  EmptyState,
  FormField,
  Modal,
  PageSkeleton,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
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
import { AdminDocChunksDrawer } from './AdminDocChunksDrawer';
import { AdminKbSandboxPanel } from './AdminKbSandboxPanel';
import { AdminPlatformKbList } from './AdminPlatformKbList';
import { AdminPlatformUploadDrawer } from './AdminPlatformUploadDrawer';
import { AdminReindexDrawer } from './AdminReindexDrawer';

interface AdminPlatformKbTabProps {
  readonly canManage: boolean;
}

const PAGE_SIZE = 10;

const DOC_STATUS_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'READY', label: KB_DOCUMENT_STATUS_LABELS.READY },
  { value: 'QUEUED', label: KB_DOCUMENT_STATUS_LABELS.QUEUED },
  { value: 'PARSING', label: KB_DOCUMENT_STATUS_LABELS.PARSING },
  { value: 'MODERATION', label: KB_DOCUMENT_STATUS_LABELS.MODERATION },
  { value: 'EMBEDDING', label: KB_DOCUMENT_STATUS_LABELS.EMBEDDING },
  { value: 'FAILED', label: KB_DOCUMENT_STATUS_LABELS.FAILED },
  { value: 'REJECTED_UNSAFE', label: KB_DOCUMENT_STATUS_LABELS.REJECTED_UNSAFE },
] as const;

function failureHint(status: string, errorMessage: string | null): string | null {
  if (status !== 'FAILED' && status !== 'REJECTED_UNSAFE') return null;
  return errorMessage?.trim() || '解析没有完成，请重试。';
}

/** 标准答复默认两行，点蓝色文字才展开全文 */
function QaAnswerText(props: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const long = props.text.length > 42;
  return (
    <div className="max-w-xl space-y-1">
      <Text as="p" size="body" tone="muted" className={open ? undefined : 'line-clamp-2'}>
        {props.text}
      </Text>
      {long ? (
        <Button type="button" variant="text" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? '收起原文' : '查看原文'}
        </Button>
      ) : null}
    </div>
  );
}

/** 管理端 Tab 1：平台官方行业知识库维护（草稿/已发布/已归档 + 文档/Q&A 列表与上传微调） */
export function AdminPlatformKbTab(props: AdminPlatformKbTabProps) {
  const [kbs, setKbs] = useState<readonly AdminPlatformKbDto[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<KbId | null>(null);
  const [loadingKbs, setLoadingKbs] = useState(true);
  const [subView, setSubView] = useState<'DOCS' | 'QA' | 'SANDBOX'>('DOCS');
  const [inspectDoc, setInspectDoc] = useState<AdminPlatformDocDto | null>(null);

  const [docs, setDocs] = useState<readonly AdminPlatformDocDto[]>([]);
  const [docsTotal, setDocsTotal] = useState(0);
  const [docPage, setDocPage] = useState(1);
  const [docKeywordInput, setDocKeywordInput] = useState('');
  const [docKeyword, setDocKeyword] = useState('');
  const [docStatusFilter, setDocStatusFilter] = useState('ALL');
  const [qaList, setQaList] = useState<readonly AdminPlatformQaDto[]>([]);
  const [qaTotal, setQaTotal] = useState(0);
  const [qaPage, setQaPage] = useState(1);
  const [qaBatches, setQaBatches] = useState<readonly AdminPlatformDocDto[]>([]);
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
        return null;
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
    async (opts: {
      kbId: KbId;
      view: 'DOCS' | 'QA';
      page: number;
      silent?: boolean;
      keyword?: string;
      status?: string;
    }) => {
      const seq = ++seqRef.current;
      if (!opts.silent) setLoadingDetail(true);
      try {
        if (opts.view === 'DOCS') {
          const status = opts.status && opts.status !== 'ALL' ? (opts.status as KbDocumentStatus) : undefined;
          const res = await adminKbApi.listPlatformDocuments(opts.kbId, {
            page: opts.page,
            pageSize: PAGE_SIZE,
            contentKind: 'material',
            keyword: opts.keyword,
            status,
          });
          if (seq !== seqRef.current) return;
          setDocs(res.items);
          setDocsTotal(res.pagination.total);
        } else {
          const [res, batches] = await Promise.all([
            adminKbApi.listPlatformQa(opts.kbId, opts.page, PAGE_SIZE),
            adminKbApi.listPlatformDocuments(opts.kbId, { page: 1, pageSize: 50, contentKind: 'qa_batch' }),
          ]);
          if (seq !== seqRef.current) return;
          setQaList(res.items);
          setQaTotal(res.pagination.total);
          setQaBatches(batches.items);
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
    if (!selectedKbId || subView === 'SANDBOX') return;
    const p = subView === 'DOCS' ? docPage : qaPage;
    void loadDetail({
      kbId: selectedKbId,
      view: subView,
      page: p,
      keyword: subView === 'DOCS' ? docKeyword : undefined,
      status: subView === 'DOCS' ? docStatusFilter : undefined,
    });
  }, [selectedKbId, subView, docPage, qaPage, docKeyword, docStatusFilter, loadDetail]);

  const hasProcessing = useMemo(() => {
    if (subView === 'DOCS') return docs.some((d) => isAdminDocProcessing(d.status));
    return qaBatches.some((d) => isAdminDocProcessing(d.status));
  }, [subView, docs, qaBatches]);

  useAdminSilentPolling(Boolean(selectedKbId) && subView !== 'SANDBOX' && hasProcessing, async () => {
    if (!selectedKbId || subView === 'SANDBOX') return;
    await loadDetail({
      kbId: selectedKbId,
      view: subView,
      page: subView === 'DOCS' ? docPage : qaPage,
      silent: true,
      keyword: subView === 'DOCS' ? docKeyword : undefined,
      status: subView === 'DOCS' ? docStatusFilter : undefined,
    });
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
      const view = subView === 'SANDBOX' ? 'QA' : subView;
      await loadDetail({
        kbId: selectedKbId,
        view,
        page: view === 'DOCS' ? docPage : qaPage,
        keyword: view === 'DOCS' ? docKeyword : undefined,
        status: view === 'DOCS' ? docStatusFilter : undefined,
      });
      if (inspectDoc?.id === deletingDoc.id) setInspectDoc(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const openOriginal = (doc: AdminPlatformDocDto) => {
    if (!selectedKbId) return;
    void adminKbApi
      .getPlatformDocumentDownloadUrl(selectedKbId, doc.id)
      .then((res) => window.open(res.downloadUrl, '_blank', 'noopener,noreferrer'))
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : '原件预览失败'));
  };

  const docColumns: readonly DataTableColumn<AdminPlatformDocDto>[] = [
    {
      key: 'title',
      header: '文档标题',
      sticky: 'left',
      cell: (r) => (
        <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>
          {r.title}
        </Button>
      ),
    },
    { key: 'sourceType', header: '来源', cell: (r) => <Tag tone="gray">{KB_SOURCE_TYPE_LABELS[r.sourceType]}</Tag> },
    {
      key: 'status',
      header: '状态',
      cell: (r) => (
        <StatusBadge
          tone={getAdminDocStatusTone(r.status)}
          hint={failureHint(r.status, r.errorMessage)}
        >
          {KB_DOCUMENT_STATUS_LABELS[r.status]}
        </StatusBadge>
      ),
    },
    { key: 'size', header: '大小', numeric: true, cell: (r) => <Text size="label" tone="muted" mono>{formatBytes(r.fileSizeBytes)}</Text> },
    { key: 'updatedAt', header: '更新时间', cell: (r) => <Text size="label" tone="muted" mono>{formatDateTime(r.updatedAt)}</Text> },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right' as const,
      cell: (r: AdminPlatformDocDto) => (
        <div className="flex items-center gap-1">
          <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>
            查看拆分
          </Button>
          {r.sourceType === 'FILE' || r.sourceType === 'IMAGE' ? (
            <Button type="button" variant="text" size="sm" onClick={() => openOriginal(r)}>
              预览原件
            </Button>
          ) : null}
          {props.canManage && canRetryAdminDoc(r) ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() =>
                void adminKbApi
                  .retryPlatformDocument(selectedKbId!, r.id)
                  .then(() => {
                    toast.success('已重新提交解析');
                    void loadDetail({
                      kbId: selectedKbId!,
                      view: 'DOCS',
                      page: docPage,
                      silent: true,
                      keyword: docKeyword,
                      status: docStatusFilter,
                    });
                  })
                  .catch((err: unknown) => {
                    toast.error(err instanceof Error ? err.message : '重试失败');
                  })
              }
            >
              重试
            </Button>
          ) : null}
          {props.canManage ? (
            <Button type="button" variant="text" size="sm" onClick={() => setDeletingDoc(r)}>
              删除
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  const batchColumns: readonly DataTableColumn<AdminPlatformDocDto>[] = [
    {
      key: 'title',
      header: '名称',
      sticky: 'left',
      cell: (r) => (
        <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>
          {r.title}
        </Button>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => (
        <StatusBadge tone={getAdminDocStatusTone(r.status)} hint={failureHint(r.status, r.errorMessage)}>
          {KB_DOCUMENT_STATUS_LABELS[r.status]}
        </StatusBadge>
      ),
    },
    {
      key: 'updatedAt',
      header: '更新时间',
      cell: (r) => (
        <Text size="label" tone="muted" mono>
          {formatDateTime(r.updatedAt)}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1">
          <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>
            查看拆分
          </Button>
          {props.canManage ? (
            <Button type="button" variant="text" size="sm" onClick={() => setDeletingDoc(r)}>
              删除
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  const qaColumns: readonly DataTableColumn<AdminPlatformQaDto>[] = [
    { key: 'q', header: '标准问', sticky: 'left', cell: (r) => <Text size="body" weight="medium">{r.qaQuestion ?? '—'}</Text> },
    {
      key: 'a',
      header: '标准答复',
      cell: (r) => <QaAnswerText text={r.qaAnswer ?? r.content} />,
    },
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
    <div className="space-y-4">
      {selectedKb ? (
        <Button type="button" variant="text" size="sm" onClick={() => setSelectedKbId(null)}>
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          返回行业库列表
        </Button>
      ) : (
        <AdminPlatformKbList
          kbs={kbs}
          canManage={props.canManage}
          onOpen={(kb) => {
            setSelectedKbId(kb.id);
            setDocPage(1);
            setQaPage(1);
            setSubView('DOCS');
          }}
          onCreate={() => openKbModal(null)}
        />
      )}

      {selectedKb ? (
        <Card className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Text as="h2" size="section" weight="semibold">{selectedKb.name}</Text>
                <StatusBadge tone={selectedKb.status === 'PUBLISHED' ? 'green' : selectedKb.status === 'ARCHIVED' ? 'gray' : 'blue'}>
                  {KB_PLATFORM_STATUS_LABELS[selectedKb.status]}
                </StatusBadge>
                {selectedKb.bizScope ? <Tag tone="blue">{selectedKb.bizScope}</Tag> : null}
              </div>
              <Text as="p" size="label" tone="muted">
                {selectedKb.docCount} 份文档 · {selectedKb.chunkCount} 条切片
                {selectedKb.description ? ` · ${selectedKb.description}` : ''}
              </Text>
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
                aria-label="切换资料、问答和试跑"
                value={subView}
                onValueChange={(v) => setSubView(v as 'DOCS' | 'QA' | 'SANDBOX')}
                options={[
                  { value: 'DOCS', label: '资料文档' },
                  { value: 'QA', label: '标准问答' },
                  { value: 'SANDBOX', label: '召回试跑' },
                ]}
              />
              {subView !== 'SANDBOX' ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    const view = subView === 'QA' ? 'QA' : 'DOCS';
                    void loadDetail({
                      kbId: selectedKb.id,
                      view,
                      page: view === 'DOCS' ? docPage : qaPage,
                      keyword: view === 'DOCS' ? docKeyword : undefined,
                      status: view === 'DOCS' ? docStatusFilter : undefined,
                    });
                  }}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  刷新
                </Button>
              ) : null}
            </div>

            {props.canManage && subView !== 'SANDBOX' ? (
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
                {subView === 'QA' ? '录入标准问答' : '上传资料文档'}
              </Button>
            ) : null}
          </div>

          {subView !== 'SANDBOX' ? (
            <Text as="p" size="label" tone="muted">
              {subView === 'DOCS'
                ? '手册和长文在这里。点标题可以查看拆分后的片段。'
                : '上面是每次上传的导入记录，下面是已经拆开、可以检索的标准问答。'}
            </Text>
          ) : null}

          {subView === 'DOCS' ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-56">
                  <TextInput
                    value={docKeywordInput}
                    aria-label="按文档标题搜索"
                    placeholder="搜索文档标题…"
                    onChange={(e) => setDocKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        setDocPage(1);
                        setDocKeyword(docKeywordInput.trim());
                      }
                    }}
                  />
                </div>
                <div className="w-36">
                  <SelectInput
                    aria-label="按状态筛选"
                    value={docStatusFilter}
                    options={[...DOC_STATUS_OPTIONS]}
                    onValueChange={(value) => {
                      setDocPage(1);
                      setDocStatusFilter(value);
                    }}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setDocPage(1);
                    setDocKeyword(docKeywordInput.trim());
                  }}
                >
                  <Search className="size-3.5" aria-hidden="true" />
                  搜索
                </Button>
              </div>
              <DataTable label="资料文档列表" columns={docColumns} rows={docs} getRowKey={(r) => r.id} loading={loadingDetail} emptyText="暂无资料文档" />
              {docsTotal > PAGE_SIZE ? <Pagination page={docPage} pageSize={PAGE_SIZE} total={docsTotal} onPageChange={setDocPage} /> : null}
            </>
          ) : subView === 'QA' ? (
            <>
              <DataTable label="导入记录" columns={batchColumns} rows={qaBatches} getRowKey={(r) => r.id} loading={loadingDetail} emptyText="还没有导入记录" />
              <DataTable label="标准问答列表" columns={qaColumns} rows={qaList} getRowKey={(r) => r.id} loading={loadingDetail} emptyText="暂无标准问答" />
              {qaTotal > PAGE_SIZE ? <Pagination page={qaPage} pageSize={PAGE_SIZE} total={qaTotal} onPageChange={setQaPage} /> : null}
            </>
          ) : (
            <AdminKbSandboxPanel kbId={selectedKb.id} kbName={selectedKb.name} />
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
              const view = subView === 'QA' ? 'QA' : 'DOCS';
              void loadDetail({
                kbId: selectedKb.id,
                view,
                page: 1,
                keyword: view === 'DOCS' ? docKeyword : undefined,
                status: view === 'DOCS' ? docStatusFilter : undefined,
              });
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

      <AdminDocChunksDrawer
        open={Boolean(inspectDoc)}
        onOpenChange={(open) => {
          if (!open) setInspectDoc(null);
        }}
        kbId={selectedKbId}
        doc={inspectDoc}
      />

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
