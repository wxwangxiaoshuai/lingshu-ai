import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useRef, type ReactElement, type ReactNode } from 'react';

export type ModalSize = 'md' | 'lg' | 'xl';

type BaseDialogProps = {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string;
  /** 标题与关闭按钮之间的操作，例如上一条 / 下一条 */
  headerActions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

type ModalProps = BaseDialogProps & {
  /** md(520px 默认) / lg(760px 表单或双栏) / xl(1040px 多列对比矩阵) */
  size?: ModalSize;
  /**
   * shop：订阅选购居中大窗；
   * checkout：双栏收银台；
   * gateway：模型网关 flowbox（渐变 dock + 固定高度，对齐 gateway.html dialog.flowbox）
   */
  appearance?: 'default' | 'shop' | 'checkout' | 'gateway';
};

const modalSizeClass: Record<ModalSize, string> = {
  md: 'w-[min(520px,calc(100%_-_2rem))]',
  lg: 'w-[min(760px,calc(100%_-_2rem))]',
  xl: 'w-[min(1040px,calc(100%_-_2rem))]',
};

function DialogPanel({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  headerActions,
  footer,
  children,
  sizeClass,
  appearance = 'default',
}: BaseDialogProps & {
  sizeClass: string;
  appearance?: 'default' | 'shop' | 'checkout' | 'gateway';
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const isShop = appearance === 'shop';
  const isCheckout = appearance === 'checkout';
  const isGateway = appearance === 'gateway';
  const hideChrome = isShop || isCheckout;
  return (
    <Dialog.Root modal open={open} onOpenChange={onOpenChange}>
      {trigger ? <Dialog.Trigger asChild ref={triggerRef}>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal>
        <Dialog.Overlay
          data-slot="dialog-overlay"
          className="fixed inset-0 z-30 bg-overlay/45 backdrop-blur-xs transition-opacity duration-200 motion-reduce:transition-none"
        />
        <Dialog.Content
          className={`fixed top-1/2 left-1/2 z-40 flex max-h-[calc(100dvh_-_2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl text-content ${sizeClass} ${isShop ? 'billing-shop-shell billing-shop-dialog shadow-overlay' : 'bg-surface shadow-overlay'} ${isCheckout ? 'overflow-hidden' : ''} ${isGateway ? 'gw-flowbox' : ''}`}
          {...(!description && { 'aria-describedby': undefined })}
          onOpenAutoFocus={() => {
            // 受控浮层可以由面板外的按钮打开，关闭后仍需归还键盘焦点。
            const active = document.activeElement;
            openerRef.current = active instanceof HTMLElement ? active : null;
          }}
          onCloseAutoFocus={(event) => {
            const opener = triggerRef.current ?? openerRef.current;
            openerRef.current = null;
            if (!opener?.isConnected || opener === document.body) return;
            event.preventDefault();
            opener.focus({ preventScroll: true });
          }}
        >
          <header
            className={`flex shrink-0 items-center justify-between gap-3 ${
              isCheckout
                ? 'absolute right-3 top-3 z-10 border-0 p-0'
                : isGateway
                  ? 'gw-dock border-b border-hairline px-5 py-3.5'
                  : `px-6 py-4 ${hideChrome ? 'border-0 pb-0' : 'border-b border-hairline'}`
            }`}
          >
            <div className={`min-w-0 space-y-1 ${isCheckout ? 'sr-only' : ''}`}>
              <Dialog.Title
                className={`${isGateway ? 'text-section font-semibold leading-snug text-content' : 'text-section font-semibold text-content'} ${hideChrome ? 'sr-only' : ''}`}
              >
                {title}
              </Dialog.Title>
              {description && !hideChrome ? (
                <Dialog.Description className={isGateway ? 'text-label text-content-muted' : 'text-body text-content-muted'}>
                  {description}
                </Dialog.Description>
              ) : null}
              {description && hideChrome ? (
                <Dialog.Description className="sr-only">{description}</Dialog.Description>
              ) : null}
            </div>
            {headerActions ? <div className="flex shrink-0 items-center gap-2">{headerActions}</div> : null}
            <Dialog.Close
              type="button"
              aria-label="关闭"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content"
            >
              <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Dialog.Close>
          </header>
          <div
            className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${
              isCheckout ? 'p-0' : isGateway ? 'gw-inside px-5 py-4' : `px-6 py-5 ${isShop ? 'billing-shop-body' : ''}`
            }`}
          >
            {children}
          </div>
          {footer ? (
            <footer
              className={`flex shrink-0 flex-wrap items-center justify-end gap-2.5 ${
                hideChrome
                  ? 'border-0 bg-transparent px-6 py-4'
                  : isGateway
                    ? 'gw-bottom border-t border-hairline px-5 py-3.5'
                    : 'border-t border-hairline px-6 py-4'
              }`}
            >
              {footer}
            </footer>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Modal({ size = 'md', appearance = 'default', ...props }: ModalProps) {
  return (
    <DialogPanel
      {...props}
      appearance={appearance}
      sizeClass={
        appearance === 'shop'
          ? 'w-[min(970px,96vw)]'
          : appearance === 'checkout'
            ? 'w-[min(736px,95vw)]'
            : appearance === 'gateway'
              ? 'w-[min(1000px,96vw)] h-[min(755px,91dvh)]'
              : modalSizeClass[size]
      }
    />
  );
}
