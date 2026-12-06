import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useRef, type ReactElement, type ReactNode } from 'react';

type DialogSize = 'md' | 'lg' | 'xl';

type DialogProps = {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string;
  footer?: ReactNode;
  children: ReactNode;
  /** 仅 Modal 生效：md(520px 默认) / lg(760px 表单或双栏) / xl(1040px 多列对比矩阵) */
  size?: DialogSize;
};

type DrawerMode = 'browse' | 'form';
const modalSizeClass: Record<DialogSize, string> = {
  md: 'w-[min(520px,calc(100%_-_2rem))]',
  lg: 'w-[min(760px,calc(100%_-_2rem))]',
  xl: 'w-[min(1040px,calc(100%_-_2rem))]',
};
const panelLayout = {
  modal: 'top-1/2 left-1/2 max-h-[calc(100dvh_-_2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl',
  drawer: 'inset-y-0 right-0 w-full max-w-[640px] rounded-l-xl',
};

function DialogPanel({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  footer,
  children,
  size = 'md',
  layout,
  modal,
}: DialogProps & {
  layout: keyof typeof panelLayout;
  modal: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root modal={modal} open={open} onOpenChange={onOpenChange}>
      {trigger ? <Dialog.Trigger asChild ref={triggerRef}>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal>
        {modal && (
          <Dialog.Overlay
            data-slot="dialog-overlay"
            className={`fixed inset-0 z-30 transition-opacity duration-200 motion-reduce:transition-none ${layout === 'drawer' ? 'bg-overlay/35 backdrop-blur-xs' : 'bg-overlay/45 backdrop-blur-xs'}`}
          />
        )}
        <Dialog.Content
          className={`fixed z-40 flex flex-col bg-surface text-content ${layout === 'drawer' ? 'border-l border-outline shadow-drawer' : `${modalSizeClass[size]} shadow-overlay`} ${panelLayout[layout]}`}
          {...(!description && { 'aria-describedby': undefined })}
          onCloseAutoFocus={(event) => {
            if (!triggerRef.current?.isConnected) return;
            event.preventDefault();
            triggerRef.current.focus({ preventScroll: true });
          }}
        >
          <header className="flex shrink-0 items-start justify-between gap-4 border-b border-hairline px-6 py-5">
            <div className="min-w-0 space-y-1">
              <Dialog.Title className="text-section font-semibold text-content">{title}</Dialog.Title>
              {description && (
                <Dialog.Description className="text-body text-content-muted">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close
              type="button"
              aria-label="关闭"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content"
            >
              <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Dialog.Close>
          </header>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-6 py-5">{children}</div>
          {footer ? (
            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hairline px-6 py-4">
              {footer}
            </footer>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Modal(props: DialogProps) {
  return <DialogPanel {...props} layout="modal" modal />;
}

export function Drawer({ mode = 'browse', ...props }: DialogProps & { mode?: DrawerMode }) {
  // 所有抽屉均启用遮罩与点击空白关闭（保持 mode 属性向后兼容）
  void mode;
  return <DialogPanel {...props} layout="drawer" modal />;
}
