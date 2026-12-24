import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { createContext, useContext, useRef, type ReactElement, type ReactNode } from 'react';

/** 嵌套弹窗按层抬高遮罩和内容，避免后一层被前一层挡住或透出底表单 */
export const DialogLayerContext = createContext(0);

export function dialogLayerZ(layer: number) {
  return { overlay: 30 + layer * 20, content: 40 + layer * 20 };
}

export type ModalSize = 'md' | 'lg' | 'xl';
/** hug：外壳贴内容；stable：按 size 锁外壳高度，切换主内容时不再跳动 */
export type ModalViewport = 'hug' | 'stable';
/** body：内容区滚动；pane：内容区不滚，由内部唯一一层滚动 */
export type ModalScroll = 'body' | 'pane';

type BaseDialogProps = {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string;
  /** 标题与关闭按钮之间的操作，例如上一条 / 下一条 */
  headerActions?: ReactNode;
  identity?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

export type ModalAppearance = 'library' | 'default' | 'shop' | 'checkout' | 'gateway' | 'feed' | 'viral';

type ModalProps = BaseDialogProps & {
  /** md(520px 默认) / lg(760px 表单或双栏) / xl(1040px 多列对比矩阵) */
  size?: ModalSize;
  /**
   * shop：订阅选购居中大窗；
   * checkout：双栏收银台；
   * gateway：模型网关 flowbox（渐变 dock + 固定高度，对齐 gateway.html dialog.flowbox）；
   * feed：发起追爆固定 860×490 工作台弹窗；
   * viral：追爆监控/拆解 660px 居中弹窗
   */
  appearance?: ModalAppearance;
  /** 仅 default 外观生效。默认 hug，现有短表单不用改调用 */
  viewport?: ModalViewport;
  /** pane 需要有界外壳；default + hug 时回退为内容区滚动 */
  scroll?: ModalScroll;
};

const modalSizeClass: Record<ModalSize, string> = {
  md: 'w-[min(520px,calc(100%_-_2rem))]',
  lg: 'w-[min(760px,calc(100%_-_2rem))]',
  xl: 'w-[min(1040px,calc(100%_-_2rem))]',
};

/** 锁定高度与视口上限取较小值，矮窗口里页脚仍留在壳内 */
const stableHeightClass: Record<ModalSize, string> = {
  md: 'h-[min(36rem,calc(100dvh_-_2rem))]',
  lg: 'h-[min(44rem,calc(100dvh_-_2rem))]',
  xl: 'h-[min(48rem,calc(100dvh_-_2rem))]',
};

function resolveSizeClass(size: ModalSize, appearance: ModalAppearance, viewport: ModalViewport) {
  if (appearance === 'library') return size === 'xl' ? 'library-dialog library-detail' : 'library-dialog';
  if (appearance === 'shop') return 'w-[min(970px,96vw)]';
  if (appearance === 'checkout') return 'w-[min(736px,95vw)] h-[min(44rem,calc(100dvh_-_2rem))]';
  if (appearance === 'gateway') return 'w-[min(1000px,96vw)] h-[min(755px,91dvh)]';
  if (appearance === 'feed') return 'w-[min(860px,94vw)] h-[min(490px,90dvh)] overflow-hidden';
  if (appearance === 'viral') return 'w-[min(660px,94vw)]';
  const lock = viewport === 'stable' ? stableHeightClass[size] : '';
  return `${modalSizeClass[size]} ${lock}`.trim();
}

/** pane 只在外壳高度已经有界时生效，避免贴内容弹窗把内部滚动层撑开后永不滚动 */
function bodyLocksScroll(appearance: ModalAppearance, viewport: ModalViewport, scroll: ModalScroll) {
  if (appearance === 'feed') return true;
  if (scroll !== 'pane') return false;
  if (appearance === 'library') return false;
  if (appearance !== 'default') return true;
  return viewport === 'stable';
}

function DialogPanel({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  headerActions,
  identity,
  footer,
  children,
  sizeClass,
  appearance = 'default',
  pane = false,
}: BaseDialogProps & {
  sizeClass: string;
  appearance?: ModalAppearance;
  pane?: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const layer = useContext(DialogLayerContext);
  const z = dialogLayerZ(layer);
  const isShop = appearance === 'shop';
  const isCheckout = appearance === 'checkout';
  const isGateway = appearance === 'gateway';
  const isFeed = appearance === 'feed';
  const hideChrome = isShop || isCheckout;
  return (
    <Dialog.Root modal open={open} onOpenChange={onOpenChange}>
      {trigger ? <Dialog.Trigger asChild ref={triggerRef}>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal>
        <Dialog.Overlay
          data-slot="dialog-overlay"
          className={`fixed inset-0 backdrop-blur-xs transition-opacity duration-200 motion-reduce:transition-none ${layer > 0 ? 'bg-overlay/55' : 'bg-overlay/35'}`}
          style={{ zIndex: z.overlay }}
        />
        <Dialog.Content
          data-slot="dialog-content"
          style={{ zIndex: z.content }}
          className={`fixed top-1/2 left-1/2 flex max-h-[calc(100dvh_-_2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl text-content ${sizeClass} ${isShop ? 'billing-shop-shell billing-shop-dialog shadow-overlay' : 'border border-hairline bg-surface shadow-overlay'} ${isCheckout ? 'overflow-hidden' : ''} ${isGateway ? 'gw-flowbox' : ''}`}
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
            <div className={`min-w-0 flex-1 space-y-1 ${isCheckout ? 'sr-only' : ''}`}>
              <Dialog.Title
                className={`${isGateway ? 'text-section font-semibold leading-snug text-content' : isFeed ? 'text-viral-modal font-semibold text-content' : 'text-section font-semibold text-content'} ${hideChrome || identity ? 'sr-only' : ''}`}
              >
                {title}
              </Dialog.Title>
              {identity}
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
          <DialogLayerContext.Provider value={layer + 1}>
            <div
              data-slot="modal-body"
              className={`${
                pane
                  ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                  : 'modal-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain'
              } ${isCheckout ? 'p-0' : isGateway ? 'gw-inside px-5 py-4' : `px-6 py-5 ${isShop ? 'billing-shop-body' : ''}`}`}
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
          </DialogLayerContext.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Modal({
  size = 'md',
  appearance = 'default',
  viewport = 'hug',
  scroll = 'body',
  ...props
}: ModalProps) {
  return (
    <DialogPanel
      {...props}
      appearance={appearance}
      pane={bodyLocksScroll(appearance, viewport, scroll)}
      sizeClass={resolveSizeClass(size, appearance, viewport)}
    />
  );
}
