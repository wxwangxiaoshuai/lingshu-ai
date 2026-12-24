import { useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  EmptyState,
  LocalFilePicker,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import type { AssetUploadTicket, AssetView } from '@lingshu/shared';
import { merchantFetch } from '../../api-client';

const ASSETS_BASE = '/api/v1/merchant/assets';

async function compress(file: Blob, qr: boolean) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, (qr ? 640 : 1440) / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  for (const quality of [0.9, 0.75, 0.55, 0.35]) {
    const url = canvas.toDataURL('image/webp', quality);
    if (url.length <= 180000) return url;
  }
  throw Error('图片过大');
}

async function uploadToLibrary(file: File, storeId: string | null): Promise<string | null> {
  const key = crypto.randomUUID();
  const target = storeId ? { scope: 'STORE_ONLY', storeId } : { scope: 'BRAND_SHARED', storeId: null };
  const ticket = await merchantFetch<AssetUploadTicket>(ASSETS_BASE + '/presign', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: key,
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      understand: false,
      target,
    }),
  });
  const putRes = await fetch(ticket.uploadUrl, { method: 'PUT', headers: ticket.headers, body: file });
  if (!putRes.ok) throw Error('素材上传失败');
  const confirmed = await merchantFetch<{ assetId: string }>(ASSETS_BASE + '/confirm', {
    method: 'POST',
    body: JSON.stringify({ idempotencyKey: key, fileId: ticket.fileId }),
  });
  return confirmed.assetId;
}

export function AssetLibraryPicker({
  open,
  storeId,
  onPick,
}: {
  open: boolean;
  storeId: string | null;
  onPick: (asset: AssetView) => void;
}) {
  const [items, setItems] = useState<AssetView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError('');
    const qs = storeId ? '&storeId=' + encodeURIComponent(storeId) : '';
    void merchantFetch<{ items: AssetView[] }>(ASSETS_BASE + '?status=ACTIVE&mediaType=IMAGE&limit=24' + qs, {
      signal: ctrl.signal,
    })
      .then((r) => {
        if (!ctrl.signal.aborted) setItems(r.items.filter((item) => !item.storeId || item.storeId === storeId));
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError('加载素材库失败，请稍后重试');
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [open, storeId]);
  if (!open) return null;
  return (
    <div className="flex flex-col gap-4">
      {loading ? <Text tone="muted">正在加载素材库…</Text> : null}
      {error ? <Text role="alert" tone="danger">{error}</Text> : null}
      {!loading && !error && !items.length ? (
        <EmptyState
          title="素材库还没有可用图片"
          description="返回后可本地上传封面，并同步存入素材库，下次就能直接选用。"
        />
      ) : null}
      {items.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {items.map((item) => (
            <Button
              key={item.id}
              variant="secondary"
              disabled={item.light === 'BLOCKED'}
              className="grid h-auto w-full min-w-0 grid-cols-1 gap-2 p-2 text-left"
              onClick={() => onPick(item)}
            >
              <Surface tone="subtle" radius="md" className="overflow-hidden">
                <img
                  width={220}
                  height={140}
                  alt={item.title}
                  loading="lazy"
                  className="h-28 w-full object-cover"
                  src={ASSETS_BASE + '/' + item.id + '/preview'}
                />
              </Surface>
              <Text size="label" weight="semibold" truncate>{item.title}</Text>
              <Text
                size="label"
                tone={
                  item.light === 'BLOCKED'
                    ? 'danger'
                    : item.light === 'WARNING'
                      ? 'warning'
                      : item.light === 'PASS'
                        ? 'success'
                        : 'muted'
                }
              >
                {item.light === 'BLOCKED'
                  ? '违规拦截（不可选用）'
                  : item.light === 'WARNING'
                    ? '建议优化'
                    : item.light === 'PASS'
                      ? '合规通过'
                      : '未体检'}
              </Text>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function GeoAnchorMedia({
  label,
  value,
  assetId,
  storeId,
  qr,
  change,
  libraryOpen,
  onLibraryOpenChange,
}: {
  label: string;
  value: string;
  assetId?: string;
  storeId: string | null;
  qr: boolean;
  change: (url: string, nextAssetId?: string) => void;
  libraryOpen: boolean;
  onLibraryOpenChange: (open: boolean) => void;
}) {
  const [syncLib, setSyncLib] = useState(true);
  const [busy, setBusy] = useState(false);

  async function handleLocalFile(f: File) {
    setBusy(true);
    try {
      const url = await compress(f, qr);
      let savedId: string | undefined;
      if (syncLib) {
        try {
          savedId = (await uploadToLibrary(f, storeId)) ?? undefined;
        } catch {
          toast.warning('图片已用于名片，但同步存入素材库失败（请检查素材库容量或权限）');
        }
      }
      change(url, savedId);
    } catch {
      toast.error('无法处理图片，请更换尺寸较小的图片');
    } finally {
      setBusy(false);
    }
  }

  async function handlePickAsset(asset: AssetView) {
    if (asset.light === 'BLOCKED') {
      toast.error('该素材存在合规拦截风险，请先修改复检或选择其他素材');
      return;
    }
    onLibraryOpenChange(false);
    setBusy(true);
    try {
      const res = await fetch(ASSETS_BASE + '/' + asset.id + '/preview', { credentials: 'include' });
      if (!res.ok) throw Error('无法读取素材原件');
      const url = await compress(await res.blob(), qr);
      change(url, asset.id);
      toast.success('已选用素材库图片，发布名片后自动开启引用保护');
    } catch {
      toast.error('读取素材失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  if (libraryOpen) {
    return (
      <AssetLibraryPicker
        open={libraryOpen}
        storeId={storeId}
        onPick={(a) => void handlePickAsset(a)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="text" disabled={busy} onClick={() => onLibraryOpenChange(true)}>从素材库选择</Button>
        <Checkbox label="本地上传同步存入素材库" checked={syncLib} onCheckedChange={(v) => setSyncLib(Boolean(v))} />
        {assetId && <StatusBadge tone="blue">已关联素材库（发布后防误删）</StatusBadge>}
      </div>
      <LocalFilePicker
        accept={['image/png', 'image/jpeg', 'image/webp']}
        label={label}
        hint="PNG / JPG / WebP · 5 MB 内，保存后随名片发布"
        onReject={toast.error}
        onSelect={(f) => void handleLocalFile(f)}
      />
      <TextInput
        aria-label={label + '地址'}
        placeholder="或填写 HTTPS 图片地址"
        value={value.startsWith('data:') ? '' : value}
        onChange={(e) => change(e.target.value, undefined)}
      />
      {value ? (
        <>
          <img width={240} height={144} className="h-36 object-contain" src={value} referrerPolicy="no-referrer" alt={label} />
          <Button variant="text" onClick={() => change('', undefined)}>移除图片</Button>
        </>
      ) : null}
    </div>
  );
}
