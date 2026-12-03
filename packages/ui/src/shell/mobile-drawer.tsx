import * as Dialog from '@radix-ui/react-dialog';
import { Menu, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface MobileDrawerProps {
  navAriaLabel: string;
  children: (close: () => void) => ReactNode;
}

/** 侧栏断点 1024px：越过后抽屉隐藏 */
const QUERY = '(min-width: 1024px)';
const HIDE = 'lg:hidden';

/** 窄屏左侧抽屉：越过断点自动收起，关闭后焦点回到触发按钮 */
export function MobileDrawer(props: MobileDrawerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      if (event.matches) setOpen(false);
    };
    if (mql.matches) setOpen(false);
    mql.addEventListener('change', handleChange);
    return () => mql.removeEventListener('change', handleChange);
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label="打开导航栏"
          className={`inline-flex h-8 w-8 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content ${HIDE}`}
        >
          <Menu className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={`fixed inset-0 z-30 bg-overlay/30 ${HIDE}`} />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (!triggerRef.current?.isConnected) return;
            event.preventDefault();
            triggerRef.current.focus({ preventScroll: true });
          }}
          className={`fixed inset-y-0 left-0 z-40 flex w-[260px] flex-col border-r border-hairline bg-canvas shadow-overlay ${HIDE}`}
        >
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-hairline px-4">
            <Dialog.Title className="text-body font-semibold text-content">{props.navAriaLabel}</Dialog.Title>
            <Dialog.Close
              type="button"
              aria-label="关闭导航栏"
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
            >
              <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1">{props.children(() => setOpen(false))}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
