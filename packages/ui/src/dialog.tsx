import * as Dialog from '@radix-ui/react-dialog';
import { useRef, type ReactElement, type ReactNode } from 'react';

type DialogProps = {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string;
  footer?: ReactNode;
  children: ReactNode;
};

type DrawerMode = 'browse' | 'form';
const panelLayout = {
  modal: 'top-1/2 left-1/2 w-[min(520px,calc(100%_-_2rem))] max-h-[calc(100dvh_-_2rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl',
  drawer: 'inset-y-0 right-0 w-full max-w-[640px] rounded-l-xl',
};

function DialogPanel({ trigger, open, onOpenChange, title, description, footer, children, layout, modal }: DialogProps & {
  layout: keyof typeof panelLayout;
  modal: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root modal={modal} open={open} onOpenChange={onOpenChange}>
      {trigger ? <Dialog.Trigger asChild ref={triggerRef}>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal>
        {modal && <Dialog.Overlay data-slot="dialog-overlay" className={`fixed inset-0 z-30 ${layout === 'drawer' ? 'bg-overlay/20' : 'bg-overlay/40'}`} />}
        <Dialog.Content
          className={`fixed z-40 flex flex-col border border-outline bg-surface text-content shadow-overlay ${panelLayout[layout]}`}
          {...(!description && { 'aria-describedby': undefined })}
          onInteractOutside={modal ? undefined : (event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            if (!triggerRef.current?.isConnected) return;
            event.preventDefault();
            triggerRef.current.focus({ preventScroll: true });
          }}
        >
          <header className="flex shrink-0 items-start justify-between gap-4 border-b border-hairline p-5">
            <div className="min-w-0 space-y-1">
              <Dialog.Title className="text-section font-semibold">{title}</Dialog.Title>
              {description && <Dialog.Description className="text-body text-content-muted">
                {description}
              </Dialog.Description>}
            </div>
            <Dialog.Close type="button" aria-label="关闭" className="shrink-0 rounded-lg px-2 text-section text-content-muted hover:bg-surface-hover">
              <span aria-hidden="true">×</span>
            </Dialog.Close>
          </header>
          <div className="min-h-0 overflow-y-auto p-5">{children}</div>
          {footer ? <footer className="shrink-0 border-t border-hairline px-5 py-3.5">{footer}</footer> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Modal(props: DialogProps) {
  return <DialogPanel {...props} layout="modal" modal />;
}

export function Drawer({ mode = 'browse', ...props }: DialogProps & { mode?: DrawerMode }) {
  return <DialogPanel {...props} layout="drawer" modal={mode === 'form'} />;
}
