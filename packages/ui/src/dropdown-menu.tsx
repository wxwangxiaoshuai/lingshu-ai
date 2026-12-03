import type { ComponentPropsWithRef } from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { cn } from './utils/cn.js';

export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;

/** 灵枢风轻量下拉菜单面板（基于 Radix DropdownMenu） */
export function DropdownMenuContent({
  className,
  sideOffset = 6,
  align = 'end',
  ref,
  ...props
}: ComponentPropsWithRef<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        align={align}
        className={cn(
          'z-50 min-w-32 overflow-hidden rounded-md border border-hairline bg-surface p-1 text-label text-content shadow-overlay',
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

export interface DropdownMenuItemProps
  extends ComponentPropsWithRef<typeof DropdownMenuPrimitive.Item> {
  readonly tone?: 'default' | 'danger';
}

/** 灵枢下拉菜单项（支持 default / danger 两种语义色调） */
export function DropdownMenuItem({
  className,
  tone = 'default',
  ref,
  ...props
}: DropdownMenuItemProps) {
  return (
    <DropdownMenuPrimitive.Item
      ref={ref}
      className={cn(
        'flex h-8 w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2.5 text-left text-label font-medium outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        tone === 'danger'
          ? 'text-danger focus:bg-danger-subtle'
          : 'text-content focus:bg-surface-hover',
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({
  className,
  ref,
  ...props
}: ComponentPropsWithRef<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      ref={ref}
      className={cn('my-1 h-px bg-hairline', className)}
      {...props}
    />
  );
}
