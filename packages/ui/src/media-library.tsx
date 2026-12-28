import { Image, Upload, Play, Settings2, Sparkles } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ASSET_MEDIA_FORMATS, type AssetCapacity, type AssetQuota, type AssetView } from '@lingshu/shared';
import { Button } from './button.js';
import { FileInput } from './file-uploader.js';
import { Progress } from './progress.js';
import { Text } from './primitives.js';

export { LibraryPreview, type LibraryPreviewProps } from './media-library-preview.js';

const labels = { PASS: '合规通过', WARNING: '建议优化', BLOCKED: '违规拦截', UNCHECKED: '未体检' };
const tones = { PASS: 'success', WARNING: 'warning', BLOCKED: 'danger', UNCHECKED: 'muted' } as const;
const media = { IMAGE: '图片', VIDEO: '视频', AUDIO: '音频' };

export interface LibraryCapacityProps {
  quota: AssetCapacity | AssetQuota;
  onOpenTrash?: () => void;
  onUpgrade?: () => void;
}

export function LibraryCapacity({ quota, onOpenTrash, onUpgrade }: LibraryCapacityProps) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const ratio = quota.quotaBytes ? (quota.usedBytes / quota.quotaBytes) * 100 : 100;
  const hasDetail = 'trashedBytes' in quota && 'archivedBytes' in quota;
  const activeBytes = hasDetail ? Math.max(0, quota.usedBytes - quota.trashedBytes - quota.archivedBytes) : quota.usedBytes;

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const content = (
    <span className="grid w-[160px] gap-1 text-left">
      <Text size="label" tone={ratio >= 100 ? 'danger' : 'muted'}>
        {ratio >= 100 ? '超额 ⓘ ' : '已用 '}
        <Text mono weight="semibold" tone={ratio >= 100 ? 'danger' : 'default'}>
          {(quota.usedBytes / 1024 ** 3).toFixed(1)}
        </Text> / {(quota.quotaBytes / 1024 ** 3).toFixed(1)} GB
      </Text>
      <Progress
        aria-label="已用存储空间"
        className="h-1.5"
        value={Math.min(ratio, 100)}
        tone={ratio >= 100 ? 'danger' : ratio >= 85 ? 'warning' : 'brand'}
      />
    </span>
  );

  if (!hasDetail) return content;

  return (
    <div ref={boxRef} className="relative">
      <Button
        variant="ghost"
        size="sm"
        className="h-auto px-2 py-1"
        aria-expanded={open}
        aria-label="查看存储空间明细"
        onClick={() => setOpen((v) => !v)}
      >
        {content}
      </Button>
      {open && (
        <div role="dialog" aria-label="存储空间明细" className="library-popover absolute right-0 top-full z-30 mt-2 grid w-72 gap-2.5 p-3.5">
          <div className="flex items-center justify-between border-b border-hairline pb-2">
            <Text size="label" weight="semibold">存储空间明细</Text>
            <Text size="label" mono weight="semibold" tone={ratio >= 100 ? 'danger' : ratio >= 85 ? 'warning' : 'default'}>
              {(quota.usedBytes / 1024 ** 3).toFixed(2)} / {(quota.quotaBytes / 1024 ** 3).toFixed(1)} GB
            </Text>
          </div>
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">全部素材（可用）</Text>
              <Text size="label" mono>{(activeBytes / 1024 ** 3).toFixed(2)} GB</Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">归档保护（线上引用）</Text>
              <Text size="label" mono>{(quota.archivedBytes / 1024 ** 3).toFixed(2)} GB</Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">回收站（可立即释放）</Text>
              <Text size="label" mono weight="semibold" tone={quota.trashedBytes > 0 ? 'warning' : 'default'}>
                {(quota.trashedBytes / 1024 ** 3).toFixed(2)} GB
              </Text>
            </div>
          </div>
          {(onOpenTrash || onUpgrade) && (
            <div className="flex gap-2 border-t border-hairline pt-2.5">
              {onOpenTrash && (
                <Button size="sm" variant="secondary" className="flex-1" onClick={() => { setOpen(false); onOpenTrash(); }}>
                  清理回收站
                </Button>
              )}
              {onUpgrade && (
                <Button size="sm" variant="primary" className="flex-1" onClick={() => { setOpen(false); onUpgrade(); }}>
                  升级容量
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export interface LibraryCardProps {
  asset: AssetView;
  url: string;
  onOpen: () => void;
  checked?: boolean;
  anchorLabel?: string;
  storeName?: string;
  shotRoleLabel?: string;
  quickActions?: ReactNode;
}

export function LibraryCard({
  asset,
  url,
  onOpen,
  checked = false,
  anchorLabel,
  storeName,
  shotRoleLabel,
  quickActions,
}: LibraryCardProps) {
  const seconds = Math.floor((asset.durationMs ?? 0) / 1000);
  const duration = [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
  const days = asset.trashUntil ? Math.max(0, Math.ceil((Date.parse(asset.trashUntil) - Date.now()) / 86400000)) : null;
  const picture = asset.mediaType !== 'AUDIO';
  const status = asset.analysis === 'QUEUED'
    ? '排队中'
    : asset.analysis === 'PROCESSING'
      ? 'AI 理解中…'
      : asset.analysis === 'FAILED'
        ? '理解失败'
        : labels[asset.light];

  const manualTags = [...new Set(asset.tags)];
  const manualSet = new Set(manualTags);
  const aiTags = [...new Set(asset.semanticTags)].filter((t) => !manualSet.has(t));
  const combined = [...manualTags.map((t) => ({ t, ai: false })), ...aiTags.map((t) => ({ t, ai: true }))];
  const visibleCount = anchorLabel ? 2 : 3;
  const shownTags = combined.slice(0, visibleCount);
  const overflow = combined.length - shownTags.length;

  return (
    <div className="relative min-w-0">
      <Button
        variant="ghost"
        onClick={onOpen}
        aria-label={'查看' + asset.title}
        data-checked={checked}
        className="library-card group relative grid h-auto w-full min-w-0 grid-cols-1 gap-0 overflow-hidden rounded-library-card bg-surface p-0 text-left motion-safe:hover:-translate-y-[2px]"
      >
        <span className="relative grid aspect-[1.48] w-full place-items-center overflow-hidden bg-workspace">
          {picture ? (
            <img
              width={420}
              height={284}
              src={asset.mediaType === 'VIDEO' ? url + '?cover=1' : url}
              alt=""
              loading="lazy"
              className="absolute inset-0 size-full object-cover"
            />
          ) : (
            <span aria-hidden className="library-audio absolute inset-0 flex items-center justify-evenly">
              {Array.from({ length: 72 }, (_, i) => (
                <span key={i} className="w-px bg-current" style={{ height: (7 + Math.abs(Math.sin(i * 2.4) * Math.cos(i / 7)) * 46) + '%' }} />
              ))}
            </span>
          )}
          {asset.mediaType === 'VIDEO' && <Play aria-hidden className="library-badge relative size-10 rounded-full border p-2" />}
          <span className="library-badge absolute bottom-2.5 left-2.5 rounded-md px-2 py-0.5">
            <span className="text-label tabular-nums">{asset.aspectRatio ?? media[asset.mediaType]} · {seconds ? duration : media[asset.mediaType]}</span>
          </span>
          <span className="library-light absolute right-2.5 top-2.5 rounded-full bg-surface px-2 py-0.5" data-light={asset.light}>
            <Text size="label" tone={asset.analysis === 'PROCESSING' ? 'brand' : asset.analysis === 'FAILED' ? 'danger' : tones[asset.light]}>
              {asset.status === 'TRASHED' ? '回收站' : asset.status === 'ARCHIVED_REF' ? '归档保护' : status}
            </Text>
          </span>
        </span>
        <span className="grid min-w-0 gap-2 p-3.5">
          <Text size="body" weight="semibold" tone="default" truncate>{asset.title}</Text>
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            {anchorLabel && (
              <Text size="label" className="library-tag-anchor px-1.5 py-0.5" truncate>{anchorLabel}</Text>
            )}
            {shownTags.map((tag) => (
              <Text
                key={(tag.ai ? 'ai:' : 'm:') + tag.t}
                size="label"
                className={tag.ai ? 'library-tag-ai px-1.5 py-0.5' : 'rounded bg-surface-subtle px-1.5 py-0.5'}
                truncate
              >
                {tag.ai ? '✦ ' + tag.t : tag.t}
              </Text>
            ))}
            {overflow > 0 && <Text size="label" tone="muted">+{overflow}</Text>}
          </span>
          <span className="flex items-center justify-between gap-2 border-t border-hairline pt-2 tabular-nums">
            <Text size="label" tone="muted" truncate>
              {days !== null
                ? '占用 ' + (asset.sizeBytes / 1024 ** 2).toFixed(1) + ' MB · 剩余 ' + days + ' 天'
                : asset.status === 'ARCHIVED_REF'
                  ? '归档保护 · ' + (asset.sizeBytes / 1024 ** 2).toFixed(1) + ' MB'
                  : [storeName, shotRoleLabel].filter(Boolean).join(' · ') || '全品牌通用'}
            </Text>
            {asset.status === 'ACTIVE' && (
              <Text size="label" tone="muted" className="shrink-0">
                {asset.usageCount > 0 ? '已用 ' + asset.usageCount + ' 次' : '新入库'}
              </Text>
            )}
          </span>
        </span>
      </Button>
      {quickActions && (
        <div className="absolute right-2.5 top-[calc(67%-36px)] z-10 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          {quickActions}
        </div>
      )}
    </div>
  );
}

export interface LibraryAnchorProps {
  label: string;
  title?: string;
  preview?: string;
  selected: boolean;
  manage: boolean;
  compact?: boolean;
  count?: number;
  onClick: () => void;
  onManage: () => void;
}

export function LibraryAnchor({
  label,
  title,
  preview,
  selected,
  manage,
  compact = false,
  count = 0,
  onClick,
  onManage,
}: LibraryAnchorProps) {
  if (compact) {
    return (
      <div
        className="library-anchor-pill inline-flex shrink-0 items-center"
        data-empty={!title}
        data-selected={selected}
      >
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 px-2.5"
          aria-pressed={selected}
          aria-label={label + (title ? '，已配 ' + count + ' 条' : '，待补充')}
          disabled={!title && !manage}
          onClick={onClick}
        >
          {preview ? (
            <img width={18} height={18} className="size-4 rounded object-cover" alt="" src={preview} />
          ) : (
            <Sparkles aria-hidden size={13} className={title ? 'text-brand' : 'text-content-muted'} />
          )}
          <Text size="label" weight="medium">{label}</Text>
          {count > 1 && <Text size="label" mono tone="muted">{count}</Text>}
        </Button>
        {manage && title && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 border-l border-hairline px-1.5"
            aria-label={'管理' + label}
            onClick={onManage}
          >
            <Settings2 aria-hidden size={13} />
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="group relative min-w-0">
      <Button
        variant="ghost"
        className="grid h-auto w-full min-w-0 grid-cols-1 gap-1 rounded-xl border-outline bg-surface p-1.5 pb-2 text-left aria-pressed:border-brand aria-pressed:bg-surface-selected disabled:opacity-80"
        data-empty={!title}
        aria-pressed={selected}
        aria-label={label + (title ? '，' + title : '，待补充')}
        disabled={!title && !manage}
        onClick={onClick}
      >
        <span className="grid h-[clamp(56px,5vw,82px)] place-items-center overflow-hidden rounded-lg bg-workspace">
          {preview ? (
            <img width={120} height={82} className="size-full object-cover" alt="" src={preview} />
          ) : (
            <Text size="label" tone="brand">{title ? '音频' : '＋ 待补充'}</Text>
          )}
        </span>
        <Text truncate size="label" weight="semibold" tone="default">{label}</Text>
        <Text truncate size="label" tone="muted">{title ?? '点击上传或从库选'}</Text>
      </Button>
      {manage && title && (
        <Button
          className="absolute right-2 top-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
          size="sm"
          variant="secondary"
          aria-label={'管理' + label}
          onClick={onManage}
        >
          管理
        </Button>
      )}
    </div>
  );
}

export function LibraryTitle({ upload, iconOnly }: { upload: boolean; iconOnly?: boolean }) {
  const Glyph = upload ? Upload : Image;
  return (
    <span className="flex items-center gap-3">
      <span className="grid size-10 place-items-center rounded-xl bg-surface-selected text-brand"><Glyph aria-hidden size={22} /></span>
      {!iconOnly && <Text size="section" weight="semibold">{upload ? '上传创意素材' : '素材详情'}</Text>}
    </span>
  );
}

export function LibraryDrop({ choose, disabled, trial }: {
  choose: (files: File[]) => void; disabled: boolean; trial: boolean;
}) {
  const tile = useId();
  const ref = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div
      data-dragging={dragging}
      onDragOver={(e) => { e.preventDefault(); setDragging(!disabled); }}
      onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false); }}
      onDrop={(e) => {
        setDragging(false);
        e.preventDefault();
        if (!disabled) choose([...e.dataTransfer.files]);
      }}
    >
      <Button variant="ghost" className="library-drop h-auto w-full flex-col whitespace-normal [&_svg]:size-auto" onClick={() => ref.current?.click()} disabled={disabled}>
        <svg width="72" height="58" viewBox="0 0 72 58" fill="none" aria-hidden="true">
          <rect x="4" y="13" width="35" height="37" rx="7" fill="var(--library-upload-rear)" transform="rotate(-14 4 13)" />
          <rect x="36" y="4" width="35" height="39" rx="7" fill="var(--library-upload-front)" transform="rotate(14 36 4)" />
          <rect x="15" y="9" width="42" height="45" rx="11" fill={'url(#' + tile + ')'} stroke="white" strokeWidth="2" />
          <path d="M36 40V22m-8 8 8-8 8 8M26 43h20" stroke="white" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          <defs><linearGradient id={tile} x2="1" y2="1"><stop stopColor="var(--library-upload-start)" /><stop offset="1" stopColor="var(--library-upload-end)" /></linearGradient></defs>
        </svg>
        <Text tone="default" weight="semibold">拖放文件到这里，或 <Text tone="brand">选择文件</Text></Text>
        <Text size="label" tone="muted">每批最多 20 个文件 · 支持自动跳过超限项</Text>
        <span className="library-limits flex flex-wrap justify-center gap-2">
          {['图片 ≤ 20 MB', trial ? '视频 ≤ 100 MB · 3 分钟' : '视频 ≤ 200 MB · 5 分钟', '音频 ≤ 50 MB · 15 分钟'].map((label) => (
            <Text key={label} size="label" tone="muted" className="rounded-md border border-hairline bg-surface px-2">{label}</Text>
          ))}
        </span>
      </Button>
      <FileInput
        inputRef={ref}
        accept={Object.keys(ASSET_MEDIA_FORMATS)}
        multiple
        disabled={disabled}
        onPick={(list) => choose([...list])}
      />
    </div>
  );
}
