import type { WebSearchMode } from '@lingshu/shared';
import {
  Brain,
  Check,
  ChevronDown,
  FileUp,
  Globe,
  Images,
  Link2,
  Lock,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Switch } from '../switch.js';
import { Tooltip } from '../overlays.js';
import { cn } from '../utils/cn.js';

/* ============================================================================
 * 1. 三态「联网搜索」卡片式 Popover（像素级复刻 workbench-liquid.html .web-pop）
 * ============================================================================ */

export interface WorkbenchWebSearchPopoverProps {
  readonly mode: WebSearchMode;
  readonly home?: boolean;
  readonly enabled: boolean;
  readonly unavailableReason?: string | null;
  readonly onSelectMode: (mode: WebSearchMode) => void;
}

const WEB_SEARCH_MODES: readonly {
  readonly key: WebSearchMode;
  readonly title: string;
  readonly desc: string;
  readonly pillLabel: string;
  readonly iconKind: 'auto' | 'on' | 'off';
}[] = [
  { key: 'AUTO', title: '自动判断', desc: '需要最新信息时搜索', pillLabel: '自动判断', iconKind: 'auto' },
  { key: 'ON', title: '开启联网', desc: '本轮可检索公开资料', pillLabel: '开启联网', iconKind: 'on' },
  { key: 'OFF', title: '关闭联网', desc: '仅使用当前可用资料', pillLabel: '关闭联网', iconKind: 'off' },
];

function WebModeIcon({ kind, className }: { readonly kind: 'auto' | 'on' | 'off'; readonly className?: string }) {
  if (kind === 'auto') return <Sparkles className={className} aria-hidden="true" />;
  if (kind === 'on') return <Globe className={className} aria-hidden="true" />;
  return <Lock className={className} aria-hidden="true" />;
}

/** 底部工具栏「联网搜索」胶囊 + 三态卡片式 Popover（支持柔和语义色圆角图标块与浅蓝选中态） */
export function WorkbenchWebSearchPopover({
  home,
  mode,
  enabled,
  unavailableReason,
  onSelectMode,
}: WorkbenchWebSearchPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!enabled) {
    return (
      <Tooltip content={unavailableReason || '当前暂不可用联网搜索'}>
        <span>
          <button type="button" disabled className="workbench-bar-pill" aria-label="联网搜索不可用">
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span>联网搜索</span>
          </button>
        </span>
      </Tooltip>
    );
  }

  const current = WEB_SEARCH_MODES.find((m) => m.key === mode) ?? WEB_SEARCH_MODES[0]!;
  // 仅「自动判断」与「开启联网」为蓝色选中态；「关闭联网」保持非选中常态
  const isHighlighted = mode === 'AUTO' || mode === 'ON';

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-label="联网搜索设置"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-pressed={isHighlighted}
        data-active={isHighlighted ? 'true' : undefined}
        onClick={() => setOpen((v) => !v)}
        className="workbench-bar-pill focus-visible:outline-2 focus-visible:outline-focus"
      >
        {home ? <Globe size={17} aria-hidden="true" /> : <WebModeIcon kind={current.iconKind} className="h-3.5 w-3.5 shrink-0" />}
        <span>{home && mode === 'OFF' ? '联网已关' : current.pillLabel}</span>
        {home && <ChevronDown size={13} aria-hidden="true" />}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="联网搜索设置"
          className="workbench-float-panel absolute workbench-popover-up left-0 z-40 w-[296px] p-3 pb-3.5"
        >
          <div className="flex items-center justify-between px-1 pb-2.5 pt-0.5">
            <span className="text-body font-semibold text-content">联网搜索</span>
            <button
              type="button"
              aria-label="关闭联网搜索菜单"
              onClick={() => setOpen(false)}
              className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-content-muted transition-colors duration-fast hover:bg-surface-subtle hover:text-content focus-visible:outline-2 focus-visible:outline-focus"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <div role="radiogroup" aria-label="联网搜索模式" className="space-y-1">
            {WEB_SEARCH_MODES.map((opt) => {
              const checked = mode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  onClick={() => {
                    onSelectMode(opt.key);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-focus',
                    checked ? 'bg-surface-selected' : 'hover:bg-surface-subtle',
                  )}
                >
                  <span
                    className={cn(
                      'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
                      opt.iconKind === 'auto' && 'bg-brand/10 text-brand',
                      opt.iconKind === 'on' && 'bg-success-subtle text-success',
                      opt.iconKind === 'off' && 'bg-warning-subtle text-warning',
                    )}
                    aria-hidden="true"
                  >
                    <WebModeIcon kind={opt.iconKind} className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        'block text-body font-semibold leading-snug',
                        checked ? 'text-brand-action' : 'text-content',
                      )}
                    >
                      {opt.title}
                    </span>
                    <span className="mt-0.5 block text-label leading-snug text-content-muted">
                      {opt.desc}
                    </span>
                  </span>
                  <Check
                    className={cn(
                      'h-4 w-4 shrink-0 text-brand transition-opacity duration-fast',
                      checked ? 'opacity-100' : 'opacity-0',
                    )}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ============================================================================
 * 2. 深度思考药丸按钮（对齐原型 .bar-pill）
 * ============================================================================ */

export interface WorkbenchThinkingPillProps {
  readonly control: 'LOCKED_ON' | 'TOGGLEABLE' | 'HIDDEN';
  readonly active: boolean;
  readonly onToggle: () => void;
}

export function WorkbenchThinkingPill({ control, active, onToggle }: WorkbenchThinkingPillProps) {
  if (control === 'HIDDEN') return null;
  if (control === 'LOCKED_ON') {
    return (
      <Tooltip content="当前模式默认开启深度思考">
        <span>
          <button
            type="button"
            disabled
            aria-label="深度思考"
            aria-pressed={true}
            data-active="true"
            className="workbench-bar-pill"
          >
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>深度思考</span>
          </button>
        </span>
      </Tooltip>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label="深度思考"
      onClick={onToggle}
      className="workbench-bar-pill focus-visible:outline-2 focus-visible:outline-focus"
    >
      <Brain className="h-3.5 w-3.5" aria-hidden="true" />
      <span>深度思考</span>
    </button>
  );
}

/* ============================================================================
 * 3. MCP 连接器列表面板与独立触发胶囊（与 + 级联菜单共用同一面板）
 * ============================================================================ */

export interface WorkbenchConnectorOption {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly connected: boolean;
  readonly enabled: boolean;
  readonly expired?: boolean;
  readonly canConnect?: boolean;
}

export interface WorkbenchConnectorPanelProps {
  readonly items: readonly WorkbenchConnectorOption[];
  readonly blockedAll: boolean;
  readonly isCustomMode: boolean;
  readonly canManage?: boolean;
  readonly onToggle: (id: string, nextEnabled: boolean) => void;
  readonly onQuickConnect: (id: string) => void;
  readonly onBlockAll: () => void;
  readonly onRestoreAuto: () => void;
  readonly onManageAll?: () => void;
}

const CONNECTOR_BADGE_TONES = [
  'bg-brand-subtle text-brand-action',
  'bg-success-subtle text-success',
  'bg-warning-subtle text-warning',
  'bg-hue-turquoise-bg text-hue-turquoise-fg',
] as const;

export function WorkbenchConnectorPanel({
  items,
  blockedAll,
  isCustomMode,
  canManage = false,
  onToggle,
  onQuickConnect,
  onBlockAll,
  onRestoreAuto,
  onManageAll,
}: WorkbenchConnectorPanelProps) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const filtered = items.filter(
    (c) => !q || c.name.toLowerCase().includes(q) || (c.description ?? '').toLowerCase().includes(q),
  );
  const hasConnected = items.some((c) => c.connected);

  return (
    <div className="flex flex-col overflow-hidden">
      <div className="px-3 pb-1 pt-2.5">
        <p className="text-body font-semibold text-content">本轮连接器</p>
        <p className="mt-0.5 text-label text-content-muted">开启后，管家可按需使用。关闭不会解除授权。</p>
      </div>
      <div className="px-2.5 pb-1.5 pt-1.5">
        <label className="flex h-8.5 items-center gap-2 rounded-md border border-transparent bg-surface-subtle px-2.5 text-content-muted transition-colors focus-within:border-brand focus-within:bg-surface">
          <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <input
            type="search"
            value={query}
            autoComplete="off"
            spellCheck={false}
            aria-label="搜索连接器"
            placeholder="搜索连接器…"
            onChange={(e) => setQuery(e.target.value)}
            className="w-full bg-transparent text-auth-note text-content placeholder:text-content-subtle focus:outline-none"
          />
        </label>
      </div>

      <div className="max-h-64 space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
        {filtered.length > 0 ? (
          filtered.map((c, idx) => {
            const tone = CONNECTOR_BADGE_TONES[idx % CONNECTOR_BADGE_TONES.length]!;
            const tag = c.name.trim().slice(0, 1) || 'M';
            return (
              <div
                key={c.id}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-surface-subtle',
                  blockedAll && c.connected && 'opacity-55',
                )}
              >
                <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-md text-label font-bold', tone)}>
                  {tag}
                </span>
                <span className="min-w-0 flex-1 truncate text-body font-medium text-content">{c.name}</span>
                {c.expired ? (
                  <span className="shrink-0 text-label text-danger">授权已过期</span>
                ) : null}
                {c.connected ? (
                  <Switch
                    checked={!blockedAll && c.enabled}
                    aria-label={`本轮启用${c.name}`}
                    onCheckedChange={(checked) => onToggle(c.id, checked)}
                  />
                ) : c.canConnect ? (
                  <button
                    type="button"
                    onClick={() => onQuickConnect(c.id)}
                    className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-md px-2 text-label font-medium text-content-muted transition-colors hover:bg-surface-hover hover:text-brand focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <Link2 className="h-3 w-3" aria-hidden="true" />
                    <span>{c.expired ? '重新连接' : '连接'}</span>
                  </button>
                ) : null}
              </div>
            );
          })
        ) : (
          <p className="py-4 text-center text-label text-content-subtle">
            {items.length > 0 ? '没有匹配的连接器' : '暂未连接外部系统'}
          </p>
        )}
      </div>

      <div className="space-y-0.5 border-t border-hairline p-1.5">
        {hasConnected && !blockedAll ? (
          <button
            type="button"
            onClick={onBlockAll}
            className="flex h-8.5 w-full items-center gap-2 rounded-md px-2.5 text-auth-note font-medium text-content-muted transition-colors hover:bg-surface-subtle hover:text-content focus-visible:outline-2 focus-visible:outline-focus"
          >
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>本轮全关</span>
          </button>
        ) : null}
        {isCustomMode ? (
          <button
            type="button"
            onClick={onRestoreAuto}
            className="flex h-8.5 w-full items-center gap-2 rounded-md px-2.5 text-auth-note font-medium text-brand-action transition-colors hover:bg-surface-selected focus-visible:outline-2 focus-visible:outline-focus"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>恢复自动选择</span>
          </button>
        ) : null}
        {canManage && onManageAll ? (
          <button
            type="button"
            onClick={onManageAll}
            className="flex h-8.5 w-full items-center gap-2 rounded-md px-2.5 text-auth-note font-medium text-content-muted transition-colors hover:bg-surface-subtle hover:text-content focus-visible:outline-2 focus-visible:outline-focus"
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>管理连接器</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface WorkbenchConnectorPopoverProps extends WorkbenchConnectorPanelProps {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/** 工具栏独立 MCP 连接器触发胶囊（含叠放首字头像簇 + 数量 + 复用面板） */
export function WorkbenchConnectorPopover({
  open: controlledOpen,
  onOpenChange,
  ...panelProps
}: WorkbenchConnectorPopoverProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const open = controlledOpen ?? internalOpen;

  const setOpen = (next: boolean) => {
    if (onOpenChange) onOpenChange(next);
    else setInternalOpen(next);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-label="连接器"
        aria-expanded={open}
        aria-pressed={panelProps.isCustomMode}
        data-active={panelProps.isCustomMode || panelProps.blockedAll ? 'true' : undefined}
        onClick={() => setOpen(!open)}
        className="workbench-bar-pill focus-visible:outline-2 focus-visible:outline-focus"
      >
        <Plug className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{panelProps.blockedAll ? '本轮已屏蔽' : '连接器'}</span>
      </button>

      {open ? (
        <div className="workbench-float-panel absolute workbench-popover-up left-0 z-40 w-[316px]">
          <WorkbenchConnectorPanel
            {...panelProps}
            onManageAll={
              panelProps.onManageAll
                ? () => {
                    setOpen(false);
                    panelProps.onManageAll?.();
                  }
                : undefined
            }
          />
        </div>
      ) : null}
    </div>
  );
}

/* ============================================================================
 * 4. `+` 按钮：仅「上传本地文件」，可选扩展名由能力快照注入
 * ============================================================================ */

export interface WorkbenchSkillMenuOption {
  readonly skillCode: string;
  readonly title: string;
  readonly description?: string;
}

export interface WorkbenchPlusCascadeMenuProps {
  /** 系统文件选择器 accept，由能力快照映射出的扩展名列表 */
  readonly accept: string;
  /** 当前可上传类型说明，如「图片、文档」 */
  readonly uploadHint: string;
  readonly uploadDisabledReason?: string | null;
  readonly onSelectUploadFiles: (files: readonly File[]) => void;
  /** Feature 920：从企业素材库挑选已存实拍图与海报 */
  readonly onOpenAssetLibrary?: () => void;
  readonly assetLibraryHint?: string;
  readonly assetLibraryDisabledReason?: string | null;
}

/** 左侧 `+` 圆形按钮：提供「上传本地文件」与「从素材库挑选」两项高频入口 */
export function WorkbenchPlusCascadeMenu({
  accept,
  uploadHint,
  uploadDisabledReason,
  onSelectUploadFiles,
  onOpenAssetLibrary,
  assetLibraryHint = '选用门店实拍图与海报',
  assetLibraryDisabledReason = null,
}: WorkbenchPlusCascadeMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadDisabled = Boolean(uploadDisabledReason) || !accept;
  const assetDisabled = !onOpenAssetLibrary || Boolean(assetLibraryDisabledReason);
  const triggerDisabled = uploadDisabled && assetDisabled;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const triggerNativeFile = () => {
    const inp = fileInputRef.current;
    if (!inp || uploadDisabled) return;
    inp.accept = accept;
    inp.value = '';
    inp.click();
  };

  return (
    <div ref={wrapRef} className="relative">
      <input
        ref={fileInputRef}
        type="file"
        name="files"
        multiple
        hidden
        accept={accept}
        aria-label="添加附件"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) {
            onSelectUploadFiles(files);
            setOpen(false);
          }
          e.target.value = '';
        }}
      />

      <Tooltip content={triggerDisabled ? (uploadDisabledReason || assetLibraryDisabledReason || '添加附件') : '添加附件'}>
        <span>
          <button
            type="button"
            aria-label="添加附件"
            aria-expanded={open}
            aria-haspopup="dialog"
            disabled={triggerDisabled}
            title={triggerDisabled ? (uploadDisabledReason || assetLibraryDisabledReason || '添加附件') : '添加附件'}
            onClick={() => setOpen((prev) => !prev)}
            className="workbench-plus-btn focus-visible:outline-2 focus-visible:outline-focus"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
        </span>
      </Tooltip>

      {open ? (
        <div
          role="dialog"
          aria-label="添加附件"
          className="workbench-float-panel workbench-attach-menu absolute workbench-popover-up left-0 z-40"
        >
          <button
            type="button"
            disabled={uploadDisabled}
            onClick={triggerNativeFile}
            className="workbench-attach-entry focus-visible:outline-2 focus-visible:outline-focus"
          >
            <span className="workbench-attach-tile" aria-hidden="true">
              <FileUp className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-body font-medium leading-snug">上传本地文件</span>
              <span className="mt-0.5 block text-label leading-snug text-content-muted">
                {uploadDisabledReason || uploadHint}
              </span>
            </span>
          </button>
          {onOpenAssetLibrary ? (
            <button
              type="button"
              disabled={Boolean(assetLibraryDisabledReason)}
              title={assetLibraryDisabledReason || undefined}
              onClick={() => {
                setOpen(false);
                onOpenAssetLibrary();
              }}
              className="workbench-attach-entry focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className="workbench-attach-tile" aria-hidden="true">
                <Images className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body font-medium leading-snug">从素材库挑选</span>
                <span className="mt-0.5 block text-label leading-snug text-content-muted">
                  {assetLibraryDisabledReason || assetLibraryHint}
                </span>
              </span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
