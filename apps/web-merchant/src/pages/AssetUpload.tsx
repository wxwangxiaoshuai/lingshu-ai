import { Film, Volume2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  ASSET_MEDIA_FORMATS,
  assetMediaLimits,
  BRAND_ANCHOR_LABELS,
  StoreIdSchema,
  type AssetAnchorView,
  type AssetId,
  type AssetTarget,
  type AssetUploadTicket,
  type BrandAnchorSlot,
} from '@lingshu/shared';
import { Button, InlineCallout, LibraryDrop, LibraryTitle, Modal, Progress, SelectInput, StatusBadge, Text, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { putWithProgress } from '../hooks/use-file-upload';
import { useMerchantSession } from '../session/merchant-session';
import { AssetEstimate, useEstimate } from './AssetEstimate';
import { beginUnderstanding } from './AssetUnderstand';

const base = '/api/v1/merchant/assets';

interface Item {
  key: string;
  file: File;
  thumbUrl?: string;
  fileId?: string;
  progress: number;
  uploaded?: boolean;
  assetId?: AssetId;
  error?: string;
}

interface RejectedFile {
  name: string;
  reason: string;
}

async function uploadOne(item: Item, target: AssetTarget, signal: AbortSignal, draw: () => void) {
  const { file, key: idempotencyKey } = item;
  const request = { method: 'POST', signal };
  if (!item.uploaded) {
    const body = JSON.stringify({ idempotencyKey, fileName: file.name, mimeType: file.type, sizeBytes: file.size, understand: false, target });
    const ticket = await merchantFetch<AssetUploadTicket>(base + '/presign', { ...request, body });
    item.fileId = ticket.fileId;
    await putWithProgress({ ...ticket, method: 'PUT' }, file, (ratio) => { item.progress = ratio * 95; draw(); }, signal);
    item.uploaded = true;
  }
  const body = JSON.stringify({ idempotencyKey, fileId: item.fileId });
  const { assetId } = await merchantFetch<{ assetId: AssetId }>(base + '/confirm', { ...request, body });
  signal.throwIfAborted();
  item.assetId = assetId;
  item.progress = 100;
}

async function bindAnchors(slot: BrandAnchorSlot, target: AssetTarget, items: Item[], signal: AbortSignal) {
  const url = base + '/anchors' + (target.storeId ? '?storeId=' + target.storeId : '');
  const slots = await merchantFetch<AssetAnchorView[]>(url, { signal });
  const current = slots.find((s) => s.slot === slot)!;
  const next = [
    ...items.map((i) => ({ assetId: i.assetId, revision: 1 })),
    ...current.items.filter((a) => !items.some((i) => i.assetId === a.id)).map((a) => ({ assetId: a.id, revision: a.revision })),
  ];
  if (next.length > 5) throw new Error('素材已入库，槽位最多绑定 5 条，请重新选择');
  const body = JSON.stringify({ target, revision: current.revision, idempotencyKey: crypto.randomUUID(), items: next });
  await merchantFetch(base + '/anchors/' + slot, { method: 'PUT', body, signal });
}

export interface AssetUploadProps {
  readonly initialStore?: string;
  readonly initialSlot?: BrandAnchorSlot;
  readonly initialFiles?: File[];
  readonly onClose: () => void;
}

export function AssetUpload({ onClose, initialSlot, initialStore, initialFiles }: AssetUploadProps) {
  const { stores, user, currentStoreId, tenant } = useMerchantSession();
  const [store, setStore] = useState<string>(
    initialStore !== undefined
      ? initialStore || 'BRAND_SHARED'
      : stores.length === 1
        ? stores[0]!.id
        : user?.role === 'tenant_owner'
          ? 'BRAND_SHARED'
          : currentStoreId ?? '',
  );
  const [slot, setSlot] = useState<string>(initialSlot ?? '');
  const [items, setItems] = useState<Item[]>([]);
  const [rejected, setRejected] = useState<RejectedFile[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const [busy, setBusy] = useState(false);
  // 保持用户的 AI 理解开关意向，追加或移除文件时不悄悄关闭。
  const [aiIntent, setAiIntent] = useState(true);
  const owner = user?.role === 'tenant_owner';
  const trial = tenant?.planCode === 'TRIAL';
  const controller = useRef(new AbortController());
  const thumbUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    const scope = new AbortController();
    controller.current = scope;
    return () => {
      scope.abort();
      for (const url of thumbUrlsRef.current) URL.revokeObjectURL(url);
      thumbUrlsRef.current.clear();
    };
  }, []);

  function choose(files: File[]) {
    const maxAllowed = slot ? 5 : 20;
    const valid: Item[] = [];
    const skipped: RejectedFile[] = [];
    for (const file of files) {
      const type = ASSET_MEDIA_FORMATS[file.type as keyof typeof ASSET_MEDIA_FORMATS];
      if (!type) {
        skipped.push({ name: file.name, reason: '不支持的文件格式' });
        continue;
      }
      const limitBytes = assetMediaLimits(type, trial).bytes;
      if (!file.size) {
        skipped.push({ name: file.name, reason: '空文件无法上传' });
        continue;
      }
      if (file.size > limitBytes) {
        skipped.push({ name: file.name, reason: `超出 ${(limitBytes / 1024 ** 2).toFixed(0)} MB 上限` });
        continue;
      }
      if (items.length + valid.length >= maxAllowed) {
        skipped.push({ name: file.name, reason: slot ? '锚点槽位最多 5 条' : '单批最多 20 个文件' });
        continue;
      }
      const thumbUrl = type === 'IMAGE' ? URL.createObjectURL(file) : undefined;
      if (thumbUrl) thumbUrlsRef.current.add(thumbUrl);
      valid.push({ key: crypto.randomUUID(), file, thumbUrl, progress: 0 });
    }
    if (valid.length) setItems((old) => [...old, ...valid]);
    if (skipped.length) setRejected(skipped);
  }

  useEffect(() => {
    if (initialFiles?.length) choose(initialFiles);
  }, []);

  function removeItem(target: Item) {
    if (target.thumbUrl) {
      URL.revokeObjectURL(target.thumbUrl);
      thumbUrlsRef.current.delete(target.thumbUrl);
    }
    setItems((old) => old.filter((i) => i.key !== target.key));
  }

  const blocked = !store || (!owner && !currentStoreId);
  const estimate = useEstimate(items, online && !blocked);
  const enabled = aiIntent && estimate?.quote?.affordable === true;
  const pendingCount = items.filter((i) => !i.assetId).length;
  const hasPartialFailure = items.some((i) => !!i.assetId) && pendingCount > 0;

  async function submit() {
    const signal = controller.current.signal;
    const target: AssetTarget = store === 'BRAND_SHARED'
      ? { scope: store, storeId: null }
      : { scope: 'STORE_ONLY', storeId: StoreIdSchema.parse(store) };
    setBusy(true);
    try {
      // 并发最多两项，防止多段视频同时解码耗尽临时空间。
      const queue = items.filter((i) => !i.assetId);
      const consume = async () => {
        for (let item = queue.shift(); item && !signal.aborted && navigator.onLine; item = queue.shift()) {
          item.error = undefined;
          try { await uploadOne(item, target, signal, () => setItems((old) => [...old])); }
          catch (error) { item.error = error instanceof Error ? error.message : '上传失败'; }
          if (!signal.aborted) setItems((old) => [...old]);
        }
      };
      await Promise.all([consume(), consume()]);
      if (signal.aborted || items.some((i) => !i.assetId)) return;
      if (slot) await bindAnchors(slot as BrandAnchorSlot, target, items, signal);
      if (enabled && estimate?.quote) {
        const list = items.map((i) => ({ assetId: i.assetId!, revision: 1 }));
        try { await beginUnderstanding(list, estimate.quote.points, crypto.randomUUID(), signal); }
        catch (error) {
          if (signal.aborted) return;
          toast.error('素材已入库，' + (error instanceof Error ? error.message : '请稍后查看理解状态'));
        }
      }
      toast.success(`已成功入库 ${items.length} 份素材`);
      onClose();
    } catch (error) {
      if (!signal.aborted) toast.error(error instanceof Error ? error.message : '上传失败');
    } finally {
      setBusy(false);
    }
  }

  const submitLabel = busy
    ? '上传中…'
    : hasPartialFailure
      ? `重试失败项（${pendingCount}）`
      : (enabled ? '上传并理解（' : '仅存储并上传（') + items.length + '）';

  return (
    <Modal
      open
      title="上传创意素材"
      appearance="library"
      identity={<LibraryTitle upload />}
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      footer={
        <>
          <Text className="mr-auto" size="label" tone="muted">
            {enabled && estimate?.quote ? '最多 ' + estimate.quote.points + ' 积分' : '0 积分'}
          </Text>
          <Button disabled={busy} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!online || blocked || busy || !items.length} onClick={submit}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <LibraryDrop disabled={busy || blocked} choose={choose} trial={trial} />

        {rejected.length > 0 && (
          <InlineCallout tone="error">
            <div className="grid gap-1">
              <Text size="label" weight="semibold">已自动跳过 {rejected.length} 个不符合要求的文件（合法文件已保留）</Text>
              {rejected.map((r, i) => (
                <Text key={r.name + i} size="label">• {r.name}：{r.reason}</Text>
              ))}
              <div>
                <Button size="sm" variant="ghost" onClick={() => setRejected([])}>知道了</Button>
              </div>
            </div>
          </InlineCallout>
        )}

        <div aria-live="polite" className="library-queue grid gap-2">
          {items.map((item) => {
            const badge = item.assetId
              ? { label: '已入库', tone: 'green' as const }
              : item.error
                ? { label: '失败', tone: 'red' as const }
                : busy && item.progress > 0
                  ? { label: '上传中', tone: 'blue' as const }
                  : { label: '待上传', tone: 'gray' as const };
            const isVideo = item.file.type.startsWith('video/');
            return (
              <div key={item.key} className="grid gap-1.5">
                <div className="flex items-center gap-2.5">
                  <div className="grid h-9 w-11 shrink-0 place-items-center overflow-hidden">
                    {item.thumbUrl ? (
                      <img width={44} height={36} className="size-full object-cover" alt="" src={item.thumbUrl} />
                    ) : isVideo ? (
                      <Film aria-hidden size={18} />
                    ) : (
                      <Volume2 aria-hidden size={18} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <Text truncate size="label" weight="medium">{item.file.name}</Text>
                    <Text size="label" mono tone="muted">{(item.file.size / 1024 ** 2).toFixed(2)} MB</Text>
                  </div>
                  <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                  {!item.assetId && (
                    <Button
                      aria-label={'移除' + item.file.name}
                      disabled={busy}
                      variant="ghost"
                      size="sm"
                      onClick={() => removeItem(item)}
                    >
                      <X aria-hidden size={14} />
                    </Button>
                  )}
                </div>
                {item.error && <Text tone="danger" size="label">{item.error}</Text>}
                {busy && !item.assetId && <Progress value={item.progress} aria-label={item.file.name + '上传进度'} />}
              </div>
            );
          })}
        </div>

        <div className="library-fields flex flex-wrap gap-4 [&>label]:flex-[1_1_205px]">
          {owner && stores.length > 1 && (
            <label className="grid gap-1">
              <Text size="label" weight="medium">归属门店</Text>
              <SelectInput
                aria-label="归属门店"
                value={store}
                disabled={busy || !!initialSlot || items.some((i) => !!i.fileId)}
                onValueChange={setStore}
                options={[{ value: 'BRAND_SHARED', label: '全品牌通用' }, ...stores.map((s) => ({ value: s.id, label: s.name }))]}
              />
            </label>
          )}
          {user?.role !== 'store_operator' && (
            <label className="grid gap-1">
              <Text size="label" weight="medium">品牌视觉锚点 · 可选</Text>
              <SelectInput
                aria-label="品牌视觉锚点"
                value={slot}
                onValueChange={setSlot}
                disabled={busy || !!initialSlot}
                options={[
                  { value: '', label: '暂不绑定（普通创意素材）' },
                  ...Object.entries(BRAND_ANCHOR_LABELS).map(([value, label]) => ({ value, label })),
                ]}
              />
            </label>
          )}
        </div>

        <AssetEstimate
          estimate={estimate}
          enabled={enabled}
          toggle={setAiIntent}
          items={items}
          blocked={blocked}
          online={online}
          busy={busy}
        />
      </div>
    </Modal>
  );
}
