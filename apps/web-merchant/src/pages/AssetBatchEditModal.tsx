import { useState } from 'react';
import type { AssetShotRole, AssetView } from '@lingshu/shared';
import { Button, Modal, SelectInput, Text, TextInput, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { SHOT_ROLE_LABELS } from './AssetFilterBar';

export interface AssetBatchEditModalProps {
  readonly items: readonly AssetView[];
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly isOwner: boolean;
  readonly onClose: () => void;
  readonly onDone: () => void;
}

export function AssetBatchEditModal({ items, stores, isOwner, onClose, onDone }: AssetBatchEditModalProps) {
  const [tagsInput, setTagsInput] = useState('');
  const [shotRole, setShotRole] = useState('');
  const [storeValue, setStoreValue] = useState('');
  const [busy, setBusy] = useState(false);

  const addTags = tagsInput.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const canSubmit = addTags.length > 0 || Boolean(shotRole) || Boolean(storeValue);

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    try {
      const target = !storeValue
        ? undefined
        : storeValue === 'BRAND_SHARED'
          ? { scope: 'BRAND_SHARED' as const, storeId: null }
          : { scope: 'STORE_ONLY' as const, storeId: storeValue };
      const res = await merchantFetch<{ updatedIds: string[]; blockedIds: string[] }>('/api/v1/merchant/assets/batch/edit', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          items: items.map((i) => ({ assetId: i.id, revision: i.revision })),
          ...(addTags.length ? { addTags } : {}),
          ...(shotRole ? { shotRole: shotRole as AssetShotRole } : {}),
          ...(target ? { target } : {}),
        }),
      });
      if (res.blockedIds.length > 0) {
        toast.error(`已更新 ${res.updatedIds.length} 项，其中 ${res.blockedIds.length} 项因含敏感词被合规拦截并摘除锚点`);
      } else {
        toast.success(`已批量整理 ${res.updatedIds.length} 项素材`);
      }
      onDone();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '批量整理失败，请刷新后重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      appearance="library"
      title={`批量整理素材（已选 ${items.length} 项）`}
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={busy || !canSubmit} onClick={submit}>
            {busy ? '应用中…' : '应用到选中素材'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3.5">
        <label className="grid gap-1">
          <Text size="label" weight="medium">追加自定义标签（多个可用逗号分隔，保留原有标签）</Text>
          <TextInput
            name="batchTags"
            autoComplete="off"
            placeholder="例如：双十二主推, 门头精选"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
          />
        </label>
        <label className="grid gap-1">
          <Text size="label" weight="medium">统一设置镜头角色</Text>
          <SelectInput
            aria-label="统一设置镜头角色"
            value={shotRole}
            options={[{ value: '', label: '保持不变' }, ...Object.entries(SHOT_ROLE_LABELS).map(([value, label]) => ({ value, label }))]}
            onValueChange={setShotRole}
          />
        </label>
        {isOwner && stores.length > 1 && (
          <label className="grid gap-1">
            <Text size="label" weight="medium">统一调整归属门店</Text>
            <SelectInput
              aria-label="统一调整归属门店"
              value={storeValue}
              options={[
                { value: '', label: '保持不变' },
                { value: 'BRAND_SHARED', label: '全品牌通用' },
                ...stores.map((s) => ({ value: s.id, label: s.name })),
              ]}
              onValueChange={setStoreValue}
            />
          </label>
        )}
        {storeValue && storeValue !== 'BRAND_SHARED' && (
          <Text size="label" tone="warning" role="status">改为门店专属后，将自动从全品牌及其他门店的品牌锚点中移出。</Text>
        )}
      </div>
    </Modal>
  );
}
