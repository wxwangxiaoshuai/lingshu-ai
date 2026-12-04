import type { ReactElement, ReactNode } from 'react';
import * as AlertPrimitive from '@radix-ui/react-alert-dialog';
import { Button } from './button.js';

export interface AlertDialogProps {
  readonly trigger?: ReactElement;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  /** danger：不可逆操作，确认钮用实心红；焦点默认落在「取消」 */
  readonly tone?: 'default' | 'danger';
  readonly loading?: boolean;
  readonly onConfirm: () => void;
  readonly children?: ReactNode;
}

/** 危险 / 不可逆操作确认弹窗（role=alertdialog，不可点遮罩关闭） */
export function AlertDialog({ trigger, open, onOpenChange, title, description, confirmLabel = '确认', cancelLabel = '取消', tone = 'default', loading, onConfirm, children }: AlertDialogProps) {
  return (
    <AlertPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <AlertPrimitive.Trigger asChild>{trigger}</AlertPrimitive.Trigger> : null}
      <AlertPrimitive.Portal>
        <AlertPrimitive.Overlay className="fixed inset-0 z-30 bg-overlay/40" />
        <AlertPrimitive.Content className="fixed top-1/2 left-1/2 z-40 w-[min(420px,calc(100%_-_2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl bg-surface p-6 text-content shadow-overlay">
          <div className="space-y-2">
            <AlertPrimitive.Title className="text-section font-semibold">{title}</AlertPrimitive.Title>
            <AlertPrimitive.Description className="text-body text-content-muted">{description}</AlertPrimitive.Description>
          </div>
          {children}
          <div className="flex justify-end gap-2">
            <AlertPrimitive.Cancel asChild>
              <Button variant="secondary">{cancelLabel}</Button>
            </AlertPrimitive.Cancel>
            <Button variant={tone === 'danger' ? 'danger' : 'primary'} loading={loading} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          </div>
        </AlertPrimitive.Content>
      </AlertPrimitive.Portal>
    </AlertPrimitive.Root>
  );
}
