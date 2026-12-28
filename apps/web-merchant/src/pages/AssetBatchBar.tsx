import { useState } from 'react';
import type { AssetBatch, AssetView } from '@lingshu/shared';
import { Button, Modal, Surface, Text, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { AssetBatchEditModal } from './AssetBatchEditModal';
import { AssetUnderstand } from './AssetUnderstand';

export interface AssetBatchBarProps {
  readonly status: string;
  readonly items: AssetView[];
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly isOwner: boolean;
  readonly allSelected: boolean;
  readonly onToggleSelectAll: () => void;
  readonly clear: () => void;
  readonly refresh: () => void;
}

interface TrashReview {
  request: AssetBatch;
  refs: { assetId: string; name: string }[];
}

export function AssetBatchBar({
  status,
  items,
  stores,
  isOwner,
  allSelected,
  onToggleSelectAll,
  clear,
  refresh,
}: AssetBatchBarProps) {
  const [trashReview, setTrashReview] = useState<TrashReview>();
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const makePayload = (): AssetBatch => ({
    items: items.map(({ id, revision }) => ({ assetId: id, revision })),
    idempotencyKey: crypto.randomUUID(),
  });

  async function handleBatchTrash() {
    setBusy(true);
    try {
      const request = trashReview?.request ?? makePayload();
      const base = '/api/v1/merchant/assets/batch/';
      const options = { method: 'POST', body: JSON.stringify(request) };
      if (!trashReview) {
        const refs = await merchantFetch<TrashReview['refs']>(base + 'references', options);
        setTrashReview({ request, refs });
        return;
      }
      await merchantFetch(base + 'trash', options);
      toast.success(`已处理 ${items.length} 项素材`);
      setTrashReview(undefined);
      clear();
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '素材已变化，请刷新后重试');
    } finally {
      setBusy(false);
    }
  }

  async function handleBatchRestore() {
    setBusy(true);
    try {
      const res = await merchantFetch<{ restoredIds: string[] }>('/api/v1/merchant/assets/batch/restore', {
        method: 'POST',
        body: JSON.stringify(makePayload()),
      });
      toast.success(`已批量恢复 ${res.restoredIds.length} 项素材至全部素材`);
      clear();
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '批量恢复失败，请刷新后重试');
    } finally {
      setBusy(false);
    }
  }

  async function handleBatchPurge() {
    setBusy(true);
    try {
      const res = await merchantFetch<{ purgedIds: string[]; protectedIds: string[] }>('/api/v1/merchant/assets/batch/purge', {
        method: 'POST',
        body: JSON.stringify(makePayload()),
      });
      if (res.protectedIds.length > 0) {
        toast.error(`已清除 ${res.purgedIds.length} 项，另有 ${res.protectedIds.length} 项仍被线上引用受保护`);
      } else {
        toast.success(`已彻底清除 ${res.purgedIds.length} 项素材并释放空间`);
      }
      setConfirmPurge(false);
      clear();
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '批量彻底清除失败，请刷新后重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Surface className="sticky bottom-4 z-20 mx-auto flex max-w-full flex-wrap items-center gap-2.5 p-3">
      <Text size="label" weight="semibold">
        已选 <Text mono tone="brand">{items.length}</Text> / 20
      </Text>
      <Button size="sm" variant="secondary" disabled={busy} onClick={onToggleSelectAll}>
        {allSelected ? '取消全选' : '全选本页'}
      </Button>

      {status === 'ACTIVE' ? (
        <>
          <AssetUnderstand assets={items} done={() => { clear(); refresh(); }} />
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditOpen(true)}>
            批量打标 / 改归属
          </Button>
          <Button size="sm" disabled={busy} variant="danger-outline" onClick={handleBatchTrash}>
            批量移入回收站
          </Button>
        </>
      ) : (
        <>
          <Button size="sm" variant="primary" disabled={busy} onClick={handleBatchRestore}>
            批量恢复
          </Button>
          {status === 'TRASHED' && (
            <Button size="sm" variant="danger-outline" disabled={busy} onClick={() => setConfirmPurge(true)}>
              批量彻底清除
            </Button>
          )}
        </>
      )}

      <Button size="sm" disabled={busy} variant="ghost" onClick={clear}>取消选择</Button>

      {editOpen && (
        <AssetBatchEditModal
          items={items}
          stores={stores}
          isOwner={isOwner}
          onClose={() => setEditOpen(false)}
          onDone={() => { setEditOpen(false); clear(); refresh(); }}
        />
      )}

      {trashReview && (
        <Modal
          open
          appearance="library"
          title="确认移入回收站"
          onOpenChange={(open) => { if (!open && !busy) setTrashReview(undefined); }}
          footer={
            <>
              <Button disabled={busy} onClick={() => setTrashReview(undefined)}>取消</Button>
              <Button disabled={busy} variant="danger" onClick={handleBatchTrash}>确认处理 {items.length} 项</Button>
            </>
          }
        >
          <div className="grid gap-2">
            <Text>未被引用的素材将在回收站保留 7 天，期间仍占用空间。</Text>
            {!!trashReview.refs.length && <Text tone="warning">以下素材仍被线上引用，将转为归档保护并继续占用空间：</Text>}
            {trashReview.refs.map(({ assetId, name }, index) => (
              <Text key={index} size="label">• {items.find((i) => i.id === assetId)?.title} · {name}</Text>
            ))}
          </div>
        </Modal>
      )}

      {confirmPurge && (
        <Modal
          open
          appearance="library"
          title="确认批量彻底清除"
          onOpenChange={(open) => { if (!open && !busy) setConfirmPurge(false); }}
          footer={
            <>
              <Button disabled={busy} onClick={() => setConfirmPurge(false)}>取消</Button>
              <Button disabled={busy} variant="danger" onClick={handleBatchPurge}>彻底清除 {items.length} 项</Button>
            </>
          }
        >
          <Text>彻底清除后无法恢复，并将立即释放对应存储空间。</Text>
        </Modal>
      )}
    </Surface>
  );
}
