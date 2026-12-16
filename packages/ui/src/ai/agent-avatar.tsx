import { MECHA_ICON_PREFIX, MECHA_ICON_ROLES } from '@lingshu/shared';
import { useEffect, useRef, useState } from 'react';
import { AssetIcon, isPixelIcon, readAssetIconFile } from '../asset-icon.js';
import { LocalFilePicker } from '../local-file-picker.js';
import { cn } from '../utils/cn.js';
import { AgentMechaAvatar, type AgentMechaRole } from './agent-mecha-avatar.js';
import { isKnownMechaRole, MECHA_ROLE_PALETTES } from './mecha-parts.js';

export interface AgentAvatarProps {
  /** 数字员工编码（官方 11 位角色在未单独配置 icon 时自动匹配对应 3D 机甲） */
  readonly roleCode: string;
  /** 资产图标值：支持 `mecha:<role>`、自定义 `rgba48:` 像素图或兼容旧内置图标键 */
  readonly icon?: string | null;
  readonly size?: 'sm' | 'md' | 'lg' | 'card' | 'chat';
  readonly animated?: boolean;
  readonly staggerIndex?: number;
  readonly lifted?: boolean;
  readonly wakeToken?: number;
  readonly paused?: boolean;
  readonly decorative?: boolean;
  readonly className?: string;
}

const CUSTOM_BOX_SIZE = {
  sm: 'size-8 rounded-lg p-1',
  md: 'size-12 rounded-xl p-1.5',
  lg: 'size-16 rounded-xl p-1.5',
  card: 'size-16 rounded-xl p-1.5',
  chat: 'size-8 rounded-lg p-1',
} as const;

/** 解析数字员工应展示的 3D 机甲角色编码；自定义像素图返回 null */
export function resolveMechaRoleFromIcon(
  icon?: string | null,
  fallbackRoleCode?: string,
): AgentMechaRole | null {
  if (icon && icon.startsWith(MECHA_ICON_PREFIX)) {
    const role = icon.slice(MECHA_ICON_PREFIX.length);
    return isKnownMechaRole(role) ? role : null;
  }
  if (isPixelIcon(icon)) return null;
  if ((!icon || icon === 'robot') && fallbackRoleCode && isKnownMechaRole(fallbackRoleCode)) {
    return fallbackRoleCode;
  }
  return null;
}

/** 商家端与管理端统一的数字员工头像：优先 3D 机甲底模 / 自定义上传头像，兼容旧内置图标 */
export function AgentAvatar({
  roleCode,
  icon,
  size = 'md',
  animated = false,
  staggerIndex,
  lifted,
  wakeToken,
  paused,
  decorative = true,
  className,
}: AgentAvatarProps) {
  const mechaRole = resolveMechaRoleFromIcon(icon, roleCode);
  if (mechaRole) {
    return (
      <AgentMechaAvatar
        roleCode={mechaRole}
        size={size}
        animated={animated}
        staggerIndex={staggerIndex}
        lifted={lifted}
        wakeToken={wakeToken}
        paused={paused}
        decorative={decorative}
        className={className}
      />
    );
  }
  if (icon && (isPixelIcon(icon) || icon !== 'robot')) {
    return (
      <span
        aria-hidden={decorative ? true : undefined}
        className={cn(
          'inline-flex shrink-0 items-center justify-center overflow-hidden bg-brand-subtle text-brand',
          CUSTOM_BOX_SIZE[size],
          className,
        )}
      >
        <AssetIcon value={icon} fallback="robot" />
      </span>
    );
  }
  return (
    <AgentMechaAvatar
      roleCode={roleCode}
      size={size}
      animated={animated}
      staggerIndex={staggerIndex}
      lifted={lifted}
      wakeToken={wakeToken}
      paused={paused}
      decorative={decorative}
      className={className}
    />
  );
}

export interface AgentMechaIconPickerProps {
  readonly value: string;
  readonly onChange: (nextIcon: string) => void;
  readonly onBusy?: (busy: boolean) => void;
  readonly previewName?: string;
  readonly roleCode?: string;
}

/** 数字员工形象选择器（方案 A：11 套 3D 机甲底模 + 自定义正方形图片上传） */
export function AgentMechaIconPicker({
  value,
  onChange,
  onBusy,
  previewName,
  roleCode = 'orchestrator',
}: AgentMechaIconPickerProps) {
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);

  const isCustomPixel = isPixelIcon(value);

  async function handleUpload(file: File) {
    const id = ++revision.current;
    onBusy?.(true);
    setError('');
    try {
      const next = await readAssetIconFile(file);
      if (id === revision.current) onChange(next);
    } catch (err) {
      if (id === revision.current) {
        setError(err instanceof DOMException ? '图片无法读取，请重新选择。' : String(err).replace(/^Error: /, ''));
      }
    } finally {
      if (id === revision.current) onBusy?.(false);
    }
  }

  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="text-label font-medium text-content">数字员工形象</legend>

      <div className="flex min-w-0 items-center gap-3 rounded-lg bg-surface-subtle p-3">
        <AgentAvatar roleCode={roleCode} icon={value} size="lg" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="truncate text-body font-medium text-content">
            {previewName?.trim() || '数字员工形象预览'}
          </p>
          <p className="text-label text-content-muted">
            {isCustomPixel ? '已使用自定义上传头像' : '3D 珠光机甲形象（双端同步展示）'}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
        {MECHA_ICON_ROLES.map((role) => {
          const token = `${MECHA_ICON_PREFIX}${role}`;
          const palette = MECHA_ROLE_PALETTES[role];
          const selected = value === token || (!value && roleCode === role);
          return (
            <button
              key={role}
              type="button"
              aria-pressed={selected}
              title={palette.label}
              className="flex flex-col items-center gap-1 rounded-lg border border-transparent px-1.5 py-2 text-content-muted transition-colors hover:bg-surface-hover focus-visible:outline-focus aria-pressed:border-brand aria-pressed:bg-brand-subtle aria-pressed:text-brand"
              onClick={() => {
                revision.current++;
                onBusy?.(false);
                setError('');
                onChange(token);
              }}
            >
              <AgentMechaAvatar roleCode={role} size="md" animated={false} />
              <span className="max-w-full truncate text-caption">{palette.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-label text-content-muted">
        <LocalFilePicker
          variant="toolbar"
          className="rounded-md border border-outline"
          label={isCustomPixel ? '更换自定义头像' : '上传自定义头像'}
          accept={['image/png', 'image/jpeg', 'image/webp']}
          maxSizeBytes={2 * 1024 ** 2}
          onSelect={(file) => void handleUpload(file)}
          onReject={(reason) => {
            revision.current++;
            onBusy?.(false);
            setError(reason);
          }}
        />
        <span>正方形 PNG、JPEG 或 WebP，边长 48–2048 像素，最多 2 MB</span>
      </div>

      {error ? (
        <p className="text-label text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
