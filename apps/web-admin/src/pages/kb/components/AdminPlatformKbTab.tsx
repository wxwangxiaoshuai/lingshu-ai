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
  const [deleting, setDeleting] = useState(false);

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

  const handleQuickStatus = async (kb: AdminPlatformKbDto, nextStatus: KbStatus) => {
    try {
      await adminKbApi.updatePlatformKb(kb.id, { status: nextStatus });
      toast.success(`已切换为「${KB_PLATFORM_STATUS_LABELS[nextStatus]}」`);
      await loadKbs(kb.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '状态切换失败');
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
            onDeleteKb={setDeletingKb}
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
          onDelete={setDeletingKb}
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
        onOpenChange={(open) => { if (!open) setDeletingKb(null); }}
        tone="danger"
        title="确认删除平台官方行业库"
        description={`删除《${deletingKb?.name ?? ''}》后，库内全部官方文档、切片与挂载记录将被移除且不可恢复。`}
        confirmLabel="确认删除"
        loading={deleting}
        onConfirm={() => void handleDeleteKb()}
      />
    </div>
  );
}
