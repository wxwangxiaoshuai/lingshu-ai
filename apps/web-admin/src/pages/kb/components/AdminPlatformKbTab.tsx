import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Globe } from 'lucide-react';
import type { KbId, KbStatus } from '@lingshu/shared';
import { KB_PLATFORM_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import { AlertDialog, Button, EmptyState, InlineCallout, PageSkeleton, toast } from '@lingshu/ui';
import { adminKbApi, type AdminPlatformKbDto } from '../../../api/kb-api';
import { AdminPlatformKbDetailView } from './AdminPlatformKbDetailView';
import { AdminPlatformKbFormModal } from './AdminPlatformKbFormModal';
import { AdminPlatformKbList } from './AdminPlatformKbList';

interface AdminPlatformKbTabProps {
  readonly canManage: boolean;
}

/** 管理端 Tab 1：平台官方行业知识库维护（列表/详情切换 + 新建/编辑/删除草稿或归档库） */
export function AdminPlatformKbTab(props: AdminPlatformKbTabProps) {
  const [kbs, setKbs] = useState<readonly AdminPlatformKbDto[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<KbId | null>(null);
  const [loadingKbs, setLoadingKbs] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [subView, setSubView] = useState<'DOCS' | 'QA' | 'SANDBOX'>('DOCS');

  const [kbModalOpen, setKbModalOpen] = useState(false);
  const [editingKb, setEditingKb] = useState<AdminPlatformKbDto | null>(null);
  const [deletingKb, setDeletingKb] = useState<AdminPlatformKbDto | null>(null);
  const [deleteRefsSummary, setDeleteRefsSummary] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [archivingKb, setArchivingKb] = useState<AdminPlatformKbDto | null>(null);
  const [archiveRefsSummary, setArchiveRefsSummary] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);

  const formatPlatformKbRefs = (refs: {
    readonly affectedPresets: readonly { readonly agentName: string }[];
    readonly affectedTenantBindingCount: number;
  }): string | null => {
    const parts: string[] = [];
    if (refs.affectedPresets.length > 0) {
      parts.push(`员工预设：${refs.affectedPresets.map((p) => p.agentName).join('、')}`);
    }
    if (refs.affectedTenantBindingCount > 0) {
      parts.push(`${refs.affectedTenantBindingCount} 条商家精准绑定`);
    }
    return parts.length > 0 ? parts.join('；') : null;
  };

  const requestDeleteKb = (kb: AdminPlatformKbDto) => {
    setDeletingKb(kb);
    setDeleteRefsSummary(null);
    void adminKbApi
      .getPlatformKbReferences(kb.id)
      .then((refs) => setDeleteRefsSummary(formatPlatformKbRefs(refs)))
      .catch(() => setDeleteRefsSummary(null));
  };

  const loadKbs = useCallback(async (preferredId?: KbId | null) => {
    try {
      const list = await adminKbApi.listPlatformKbs();
      setLoadError('');
      setKbs(list);
      setSelectedKbId((curr) => {
        const next = preferredId ?? curr;
        return next && list.some((k) => k.id === next) ? next : null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载平台官方库失败');
    } finally {
      setLoadingKbs(false);
    }
  }, []);

  useEffect(() => {
    void loadKbs();
  }, [loadKbs]);

  const selectedKb = useMemo(() => kbs.find((k) => k.id === selectedKbId) ?? null, [kbs, selectedKbId]);

  const openKbModal = (kb: AdminPlatformKbDto | null) => {
    setEditingKb(kb);
    setKbModalOpen(true);
  };

  const executeQuickStatus = async (kb: AdminPlatformKbDto, nextStatus: KbStatus) => {
    try {
      await adminKbApi.updatePlatformKb(kb.id, { status: nextStatus });
      toast.success(`已切换为「${KB_PLATFORM_STATUS_LABELS[nextStatus]}」`);
      await loadKbs(kb.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '状态切换失败');
    }
  };

  const handleQuickStatus = async (kb: AdminPlatformKbDto, nextStatus: KbStatus) => {
    if (nextStatus === 'ARCHIVED' && kb.status !== 'ARCHIVED') {
      try {
        const refs = await adminKbApi.getPlatformKbReferences(kb.id);
        const summary = formatPlatformKbRefs(refs);
        if (summary) {
          setArchivingKb(kb);
          setArchiveRefsSummary(summary);
          return;
        }
      } catch {
        // 预检失败时仍降级展示归档确认弹窗，避免无确认直接归档
        setArchivingKb(kb);
        setArchiveRefsSummary(null);
        return;
      }
    }
    await executeQuickStatus(kb, nextStatus);
  };

  const handleConfirmArchive = async () => {
    if (!archivingKb) return;
    setArchiving(true);
    try {
      await executeQuickStatus(archivingKb, 'ARCHIVED');
      setArchivingKb(null);
      setArchiveRefsSummary(null);
    } finally {
      setArchiving(false);
    }
  };

  const handleDeleteKb = async () => {
    if (!deletingKb) return;
    setDeleting(true);
    try {
      await adminKbApi.deletePlatformKb(deletingKb.id);
      toast.success(`已删除行业库《${deletingKb.name}》`);
      const wasSelected = selectedKbId === deletingKb.id;
      setDeletingKb(null);
      await loadKbs(wasSelected ? null : selectedKbId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除行业库失败');
    } finally {
      setDeleting(false);
    }
  };

  if (loadingKbs) return <PageSkeleton variant="table" />;

  return (
    <div className="space-y-4">
      {loadError ? (
        <InlineCallout tone="error">
          {loadError}
          <Button variant="text" onClick={() => void loadKbs()}>重新加载</Button>
        </InlineCallout>
      ) : null}

      {!kbs.length && !loadError ? (
        <EmptyState
          icon={<Globe className="size-5" aria-hidden="true" />}
          title="尚未创建平台官方行业库"
          description="创建行业官方知识库并发布后，商家可在「平台行业库」一键挂载供数字员工检索。"
          actionLabel={props.canManage ? '新建官方行业库' : undefined}
          onAction={props.canManage ? () => openKbModal(null) : undefined}
        />
      ) : selectedKb ? (
        <div className="space-y-3">
          <Button type="button" variant="text" size="sm" onClick={() => setSelectedKbId(null)}>
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            返回行业库列表
          </Button>
          <AdminPlatformKbDetailView
            kb={selectedKb}
            canManage={props.canManage}
            subView={subView}
            onSubViewChange={setSubView}
            onEditKb={openKbModal}
            onDeleteKb={requestDeleteKb}
            onQuickStatus={(kb, next) => void handleQuickStatus(kb, next)}
            onStatsChanged={() => void loadKbs(selectedKb.id)}
          />
        </div>
      ) : kbs.length ? (
        <AdminPlatformKbList
          kbs={kbs}
          canManage={props.canManage}
          onOpen={(kb) => {
            setSelectedKbId(kb.id);
            setSubView('DOCS');
          }}
          onCreate={() => openKbModal(null)}
          onTest={(kb) => {
            setSelectedKbId(kb.id);
            setSubView('SANDBOX');
          }}
          onEdit={openKbModal}
          onDelete={requestDeleteKb}
        />
      ) : null}

      <AdminPlatformKbFormModal
        open={kbModalOpen}
        onOpenChange={setKbModalOpen}
        editingKb={editingKb}
        onSaved={(saved, isEdit) => {
          if (!isEdit) setSubView('DOCS');
          void loadKbs(isEdit ? selectedKbId : saved.id);
        }}
      />

      <AlertDialog
        open={Boolean(deletingKb)}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingKb(null);
            setDeleteRefsSummary(null);
          }
        }}
        tone="danger"
        title="确认删除平台官方行业库"
        description={
          deleteRefsSummary
            ? `行业库《${deletingKb?.name ?? ''}》当前存在引用（${deleteRefsSummary}）。删除后将自动解除所有关联引用并移除文档与切片，且不可恢复。`
            : `删除《${deletingKb?.name ?? ''}》后，库内全部官方文档、切片与挂载记录将被移除且不可恢复。`
        }
        confirmLabel={deleteRefsSummary ? '解除引用并删除' : '确认删除'}
        loading={deleting}
        onConfirm={() => void handleDeleteKb()}
      />

      <AlertDialog
        open={Boolean(archivingKb)}
        onOpenChange={(open) => {
          if (!open) {
            setArchivingKb(null);
            setArchiveRefsSummary(null);
          }
        }}
        tone="danger"
        title="确认归档平台官方行业库"
        description={
          archiveRefsSummary
            ? `行业库《${archivingKb?.name ?? ''}》当前存在引用（${archiveRefsSummary}）。归档后将自动解除所有关联引用并停止商家端检索。`
            : `归档《${archivingKb?.name ?? ''}》后，该行业库将停止商家端检索并解除相关推荐引用。`
        }
        confirmLabel={archiveRefsSummary ? '解除引用并归档' : '确认归档'}
        loading={archiving}
        onConfirm={() => void handleConfirmArchive()}
      />
    </div>
  );
}
