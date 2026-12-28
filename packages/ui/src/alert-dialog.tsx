import { useContext, type ReactElement, type ReactNode, type RefObject } from 'react';
import * as AlertPrimitive from '@radix-ui/react-alert-dialog';
import { Button } from './button.js';
import { DialogLayerContext, dialogLayerZ } from './dialog.js';

export interface AlertDialogProps {
  readonly trigger?: ReactElement;
  /** 从临时菜单打开时，菜单项已卸载，关闭后应回到仍在页面上的菜单按钮。 */
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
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
export function AlertDialog({ trigger, returnFocusRef, open, onOpenChange, title, description, confirmLabel = '确认', cancelLabel = '取消', tone = 'default', loading, onConfirm, children }: AlertDialogProps) {
  const layer = useContext(DialogLayerContext);
  const z = dialogLayerZ(layer);
  return (
    <AlertPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <AlertPrimitive.Trigger asChild>{trigger}</AlertPrimitive.Trigger> : null}
      <AlertPrimitive.Portal>
        <AlertPrimitive.Overlay
          className={`fixed inset-0 backdrop-blur-xs ${layer > 0 ? 'bg-overlay/55' : 'bg-overlay/35'}`}
          style={{ zIndex: z.overlay }}
        />
        <AlertPrimitive.Content
          onCloseAutoFocus={event => {
            const target = returnFocusRef?.current;
            if (!target?.isConnected) return;
            event.preventDefault();
            target.focus({ preventScroll: true });
          }}
          style={{ zIndex: z.content }}
          className="fixed top-1/2 left-1/2 flex max-h-[calc(100dvh_-_2rem)] w-[min(420px,calc(100%_-_2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-hairline bg-surface p-6 text-content shadow-overlay"
        >
          <AlertPrimitive.Title className="shrink-0 text-section font-semibold">{title}</AlertPrimitive.Title>
          <div className="modal-scroll min-h-0 space-y-4 overflow-y-auto">
            <AlertPrimitive.Description className="text-body text-content-muted">{description}</AlertPrimitive.Description>
            {children}
          </div>
          <div className="flex shrink-0 justify-end gap-2">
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
