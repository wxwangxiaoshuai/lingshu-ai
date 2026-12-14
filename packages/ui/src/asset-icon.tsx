import { ASSET_ICONS, AssetIconSchema, ICON_PREFIX, ICON_SIDE, type AssetIconKey } from '@lingshu/shared';
import {
  Package, Tags, MessageCircleQuestion, Headset, ShieldCheck, GraduationCap, ListChecks, BriefcaseBusiness,
  BookOpen, Bot, Calendar, ChartColumn, Database, FileText, Globe, Image as Picture,
  Mail, Megaphone, MessageCircle, PenLine, Plug, ShoppingCart, Store, Users,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AppIconHue } from './app-icon.js';
import { LocalFilePicker } from './local-file-picker.js';

const symbols = {
  product: Package, price: Tags, faq: MessageCircleQuestion, service: Headset,
  policy: ShieldCheck, training: GraduationCap, procedure: ListChecks, cases: BriefcaseBusiness,
  document: FileText, plug: Plug, robot: Bot, book: BookOpen, chart: ChartColumn,
  store: Store, cart: ShoppingCart, users: Users, message: MessageCircle,
  calendar: Calendar, pen: PenLine, image: Picture, globe: Globe, database: Database,
  mail: Mail, campaign: Megaphone,
} satisfies Record<AssetIconKey, typeof Bot>;

export function isPixelIcon(value?: string | null): value is string {
  return Boolean(value?.startsWith(ICON_PREFIX) && AssetIconSchema.safeParse(value).success);
}

export function AssetIcon({ value, fallback }: {
  value?: string | null;
  fallback: AssetIconKey;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pixels = isPixelIcon(value) ? value : null;
  useEffect(() => {
    if (!pixels || !ref.current) return;
    const bytes = Uint8ClampedArray.from(atob(pixels.slice(ICON_PREFIX.length)), (c) => c.charCodeAt(0));
    ref.current.getContext('2d')?.putImageData(new ImageData(bytes, ICON_SIDE, ICON_SIDE), 0, 0);
  }, [pixels]);
  if (pixels) {
    return <canvas aria-hidden="true" ref={ref} width={ICON_SIDE} height={ICON_SIDE} className="size-full rounded-sm" />;
  }
  const Icon = symbols[value && Object.hasOwn(symbols, value) ? value as AssetIconKey : fallback];
  return <Icon aria-hidden="true" className="size-full" />;
}

export async function readAssetIconFile(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width !== bitmap.height || bitmap.width < ICON_SIDE || bitmap.width > 2048) {
      throw new Error('请选择边长 48 至 2048 像素的正方形图片。');
    }
    // 仅保存重采样后的像素，去除原文件元数据与外部引用。
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = ICON_SIDE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器无法处理图片，请选择内置图标。');
    ctx.drawImage(bitmap, 0, 0, ICON_SIDE, ICON_SIDE);
    const bytes = ctx.getImageData(0, 0, ICON_SIDE, ICON_SIDE).data;
    return ICON_PREFIX + btoa(String.fromCharCode(...bytes));
  } finally {
    bitmap.close();
  }
}

const knowledgeKeys: readonly AssetIconKey[] = [
  'book', 'product', 'price', 'faq', 'service', 'policy', 'training', 'procedure',
  'cases', 'store', 'calendar', 'users', 'cart', 'document', 'campaign', 'image',
];
const knowledgeHues: Partial<Record<AssetIconKey, AppIconHue>> = {
  product: 'turquoise', service: 'turquoise', price: 'orange', faq: 'wathet',
  policy: 'green', training: 'wathet', procedure: 'green', cases: 'orange', store: 'turquoise',
};
const standardKeys = (Object.keys(ASSET_ICONS) as AssetIconKey[]).filter((key) =>
  !['product', 'price', 'faq', 'service', 'policy', 'training', 'procedure', 'cases'].includes(key));

export function resolveKnowledgeHue(value?: string | null): AppIconHue {
  const key = knowledgeKeys.find((k) => k === value) ?? 'book';
  return knowledgeHues[key] ?? 'blue';
}

/** 3D 立体书本封面（商家端/管理端双端共用，兼容 16 种场景图标与自定义上传图片） */
export function KnowledgeIcon({ value, size = 'md' }: { value?: string | null; size?: 'sm' | 'md' }) {
  const hue = resolveKnowledgeHue(value);
  const customPixel = isPixelIcon(value);
  return (
    <span className="kb-book" data-hue={hue} data-size={size} aria-hidden="true">
      {customPixel ? (
        <span className="kb-book-custom">
          <AssetIcon value={value} fallback="book" />
        </span>
      ) : (
        <span className="kb-book-glyph">
          <AssetIcon value={value} fallback="book" />
        </span>
      )}
    </span>
  );
}

export function AssetIconPicker({ value, onChange, fallback, onBusy, knowledgeName }: {
  knowledgeName?: string;
  value: string;
  fallback: AssetIconKey;
  onChange: (icon: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const knowledge = knowledgeName !== undefined;
  const keys = knowledge ? knowledgeKeys : standardKeys;
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  async function upload(file: File) {
    const id = ++revision.current;
    onBusy(true);
    setError('');
    try {
      const next = await readAssetIconFile(file);
      if (id === revision.current) onChange(next);
    } catch (err) {
      if (id === revision.current) setError(err instanceof DOMException ? '图片无法读取，请重新选择。' : String(err).replace(/^Error: /, ''));
    } finally {
      if (id === revision.current) onBusy(false);
    }
  }
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-label font-medium text-content">{knowledge ? '知识库图标' : '资产图标'}</legend>
      {knowledge && (
        <div className="flex min-w-0 items-center gap-3 rounded-md bg-surface-subtle p-2.5">
          <KnowledgeIcon value={value} />
          <span className="min-w-0 truncate text-body font-medium text-content">
            {knowledgeName.trim() || '知识库预览'}
          </span>
        </div>
      )}
      <div className="flex items-start gap-3">
        {!knowledge && <span className="inline-flex size-12 shrink-0 rounded-lg bg-brand-subtle p-1.5 text-brand">
          <AssetIcon value={value} fallback={fallback} />
        </span>}
        <div className={knowledge
          ? 'grid min-w-0 flex-1 grid-cols-4 gap-1 sm:grid-cols-8'
          : 'grid flex-1 grid-cols-[repeat(auto-fit,minmax(44px,1fr))] gap-1'}>
          {keys.map((key) => (
            <button key={key} type="button" title={ASSET_ICONS[key]} aria-label={ASSET_ICONS[key]}
              aria-pressed={key === value}
              className="grid min-h-11 gap-1 py-1 place-items-center rounded-md text-content-muted hover:bg-surface-hover focus-visible:outline-focus aria-pressed:bg-brand-subtle aria-pressed:text-brand aria-pressed:ring-1 aria-pressed:ring-brand"
              onClick={() => { revision.current++; onBusy(false); setError(''); onChange(key); }}>
              <span className="size-5"><AssetIcon value={key} fallback={fallback} /></span>
              {knowledge && <span className="text-caption">{ASSET_ICONS[key]}</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-label text-content-muted">
        <LocalFilePicker variant="toolbar" className={knowledge ? 'rounded-md border border-outline' : undefined}
          label={knowledge && value.startsWith(ICON_PREFIX) ? '更换图标' : '上传图标'} accept={['image/png', 'image/jpeg', 'image/webp']}
          maxSizeBytes={2 * 1024 ** 2} onSelect={(file) => void upload(file)}
          onReject={(reason) => { revision.current++; onBusy(false); setError(reason); }} />
        <span>正方形 PNG、JPEG 或 WebP，边长 48–2048 像素，最多 2 MB</span>
      </div>
      {error && <p className="text-label text-danger" role="alert">{error}</p>}
    </fieldset>
  );
}
