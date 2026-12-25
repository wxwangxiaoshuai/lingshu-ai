import type { ComponentProps, ReactNode } from 'react';
import { StatusBadge } from '../tag.js';
import { Text } from '../primitives.js';

type BadgeTone = NonNullable<ComponentProps<typeof StatusBadge>['tone']>;

export interface SidebarShellFrameProps {
  readonly header?: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly className?: string;
}

/** 企微聊天侧边栏 H5 专用极简白底壳层（320px–420px 窄屏原生适配，顶栏/滚动区/底栏三段结构） */
export function SidebarShellFrame({
  header,
  children,
  footer,
  className = '',
}: SidebarShellFrameProps) {
  return (
    <div className={`flex h-full min-h-screen w-full flex-col bg-canvas text-ink ${className}`}>
      {header && (
        <header className="sticky top-0 z-10 border-b border-hairline bg-canvas px-3 py-2.5">
          {header}
        </header>
      )}
      <main className="flex-1 overflow-y-auto overscroll-contain px-3 py-3">{children}</main>
      {footer && (
        <footer className="sticky bottom-0 z-10 border-t border-hairline bg-canvas px-3 py-2">
          {footer}
        </footer>
      )}
    </div>
  );
}

export interface SidebarBriefBannerProps {
  readonly title: string;
  readonly subtitle?: string | null;
  readonly badgeLabel?: string;
  readonly badgeTone?: BadgeTone;
  readonly rightSlot?: ReactNode;
  readonly children?: ReactNode;
}

/** 侧边栏紧凑客户/客户群档案简报头卡（白底细线、人名优先、零厚重阴影） */
export function SidebarBriefBanner({
  title,
  subtitle,
  badgeLabel,
  badgeTone = 'blue',
  rightSlot,
  children,
}: SidebarBriefBannerProps) {
  return (
    <section className="rounded-card border border-hairline bg-canvas p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Text size="body" weight="semibold" tone="default" truncate>
              {title}
            </Text>
            {badgeLabel && <StatusBadge tone={badgeTone}>{badgeLabel}</StatusBadge>}
          </div>
          {subtitle && (
            <Text as="p" size="label" tone="muted" truncate className="mt-0.5">
              {subtitle}
            </Text>
          )}
        </div>
        {rightSlot && <div className="shrink-0">{rightSlot}</div>}
      </div>
      {children && <div className="mt-2.5 border-t border-hairline pt-2.5">{children}</div>}
    </section>
  );
}

export interface SidebarActionDockProps {
  readonly leftSlot?: ReactNode;
  readonly rightSlot?: ReactNode;
  readonly className?: string;
}

/** 侧边栏底部固定快捷操作栏（单手可触达，左次右主） */
export function SidebarActionDock({ leftSlot, rightSlot, className = '' }: SidebarActionDockProps) {
  return (
    <div className={`flex items-center justify-between gap-2 ${className}`}>
      <div className="flex min-w-0 items-center gap-1.5">{leftSlot}</div>
      <div className="flex shrink-0 items-center gap-1.5">{rightSlot}</div>
    </div>
  );
}

export interface SidebarCapsuleItem {
  readonly id: string;
  readonly label: string;
  readonly tone?: BadgeTone;
}

export interface SidebarCapsuleRowProps {
  readonly items: readonly SidebarCapsuleItem[];
  readonly emptyText?: string;
}

/** 侧边栏横向胶囊标签条（用于客户标签、群画像摘要与快捷状态标识） */
export function SidebarCapsuleRow({ items, emptyText }: SidebarCapsuleRowProps) {
  if (items.length === 0) {
    if (!emptyText) return null;
    return (
      <Text size="label" tone="muted">
        {emptyText}
      </Text>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {items.map((item) => (
        <StatusBadge key={item.id} tone={item.tone ?? 'gray'}>
          {item.label}
        </StatusBadge>
      ))}
    </div>
  );
}

export interface SidebarPreviewDeviceFrameProps {
  readonly title?: string;
  readonly badgeLabel?: string;
  readonly children: ReactNode;
}

/** 商家端 PC /scrm 专用 340px 企微聊天侧边栏模拟预览框（支持体验版沙箱与已接入实时演示） */
export function SidebarPreviewDeviceFrame({
  title = '企微聊天侧边栏预览（340px）',
  badgeLabel = '实时演练',
  children,
}: SidebarPreviewDeviceFrameProps) {
  return (
    <div className="mx-auto flex w-full max-w-[348px] flex-col overflow-hidden rounded-panel border border-hairline bg-canvas">
      <div className="flex items-center justify-between border-b border-hairline bg-subtle px-3 py-2">
        <Text size="label" weight="semibold" tone="default">
          {title}
        </Text>
        <StatusBadge tone="blue">{badgeLabel}</StatusBadge>
      </div>
      <div className="h-[580px] overflow-y-auto overscroll-contain bg-canvas">{children}</div>
    </div>
  );
}
