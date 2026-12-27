import {
  DraftChatPayloadSchema,
  evaluateA2UIActionGuard,
  isAllowedMerchantPath,
  type A2UICatalogId,
  type A2UIDirectApiKey,
  type A2UIUserAction,
  type DraftChatPayload,
  type FileId,
  type LiquidActionSpec,
  type LiquidInspectModalKind,
  type SurfaceId,
} from '@lingshu/shared';
import { Check, CheckCircle2, Loader2, MinusCircle } from 'lucide-react';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Button, type ButtonProps } from '../button.js';
import { cn } from '../utils/cn.js';

/** DIRECT_API 动作透传元信息（含幂等键，供宿主直调接口使用） */
export interface LiquidDirectApiMeta {
  readonly idempotencyKey?: string;
}

/** 宿主注入的统一动作执行适配器（仅由 useLiquidActionDispatch 消费，卡片不得绕过） */
export interface LiquidActionHostAdapter {
  readonly onInspectModal?: (req: { readonly modalKind: LiquidInspectModalKind; readonly source?:'asset'|'generated'; readonly refId: string }) => void;
  readonly onSafeNavigate?: (path: string) => void;
  readonly onDraftChat?: (payload: DraftChatPayload) => void;
  readonly onAgentContinue?: (action: A2UIUserAction, readableIntent: string) => Promise<void>;
  readonly directApiHandlers?: Readonly<
    Partial<
      Record<
        A2UIDirectApiKey,
        (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => Promise<unknown>
      >
    >
  >;
  readonly onHitlDecide?: (
    input: Extract<LiquidActionSpec, { kind: 'HITL_DECISION' }>,
  ) => Promise<{ readonly preferenceCreatedId?: string | null }>;
  readonly canDecide?: boolean;
  /** 925 R2-P2-1：宿主按 content.generate 权限注入，控制情报卡写动作按钮可用态 */
  readonly canGenerate?: boolean;
  readonly readonlyMode?: boolean;
  /** FR-17：非最新轮次自动收起邀请回执复制区 */
  readonly collapsedInviteReceipt?: boolean;
  /** 只读媒资签名预览 URL 解析器（由宿主实现并带短 TTL 缓存，确保 packages/ui/src/ai/** 零 fetch，满足 U8） */
  readonly resolveMediaUrl?: (fileId: FileId) => Promise<string>;
}

interface LiquidActionContextValue {
  readonly adapter: LiquidActionHostAdapter;
  readonly surfaceId: string;
  readonly catalogId: A2UICatalogId;
  readonly dispatch: (action: LiquidActionSpec, meta?: { readonly componentId?: string }) => Promise<unknown>;
}

const LiquidActionContext = createContext<LiquidActionContextValue | null>(null);

function createIdempotencyKey(): string {
  const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `a2ui_${rand}`;
}

export interface LiquidActionProviderProps {
  readonly adapter: LiquidActionHostAdapter;
  readonly surfaceId: string;
  readonly catalogId: A2UICatalogId;
  readonly children: ReactNode;
}

export function LiquidActionProvider({
  adapter,
  surfaceId,
  catalogId,
  children,
}: LiquidActionProviderProps) {
  const dispatch = useCallback(
    async (action: LiquidActionSpec, meta?: { readonly componentId?: string }): Promise<unknown> => {
      switch (action.kind) {
        case 'LOCAL_UI': {
          if (action.op === 'copy' && typeof action.payload === 'string') {
            await navigator.clipboard?.writeText(action.payload).catch(() => {});
            return { ok: true };
          }
          if (action.op === 'draft_chat') {
            if (catalogId !== 'lingshu.business') {
              throw new Error('开放液态组件禁止发起带上下文的新会话草稿');
            }
            const parsed = DraftChatPayloadSchema.parse(action.payload);
            adapter.onDraftChat?.(parsed);
            return { ok: true };
          }
          return { ok: true };
        }
        case 'INSPECT_NAV': {
          if ('modalKind' in action.target) {
            adapter.onInspectModal?.(action.target);
            return { ok: true };
          }
          if (!isAllowedMerchantPath(action.target.routePath)) {
            throw new Error('目标路径不在允许的站内导航白名单中');
          }
          adapter.onSafeNavigate?.(action.target.routePath);
          return { ok: true };
        }
        case 'AGENT_CONTINUE': {
          const guard = evaluateA2UIActionGuard(action.actionName, action.formValues);
          if (guard.decision !== 'ALLOW_LOCAL_OR_AGENT') {
            throw new Error(guard.reason);
          }
          const userAction: A2UIUserAction = {
            surfaceId: surfaceId as SurfaceId,
            componentId: meta?.componentId ?? 'action_btn',
            actionName: action.actionName,
            idempotencyKey: createIdempotencyKey(),
            ...(action.formValues ? { formValues: action.formValues as A2UIUserAction['formValues'] } : {}),
          };
          await adapter.onAgentContinue?.(userAction, action.readableIntent);
          return { ok: true };
        }
        case 'DIRECT_API': {
          if (catalogId !== 'lingshu.business') {
            throw new Error('开放液态组件禁止直接调用业务接口');
          }
          const handler = adapter.directApiHandlers?.[action.handlerKey];
          if (!handler) {
            throw new Error(`未注册的直调业务动作：${action.handlerKey}`);
          }
          return action.idempotencyKey !== undefined
            ? handler(action.payload, { idempotencyKey: action.idempotencyKey })
            : handler(action.payload);
        }
        case 'HITL_DECISION': {
          if (catalogId !== 'lingshu.business') {
            throw new Error('开放液态组件禁止发起强事务审批裁决');
          }
          if (!adapter.onHitlDecide) {
            throw new Error('当前环境未注入审批裁决处理器');
          }
          return adapter.onHitlDecide(action);
        }
      }
    },
    [adapter, catalogId, surfaceId],
  );

  return (
    <LiquidActionContext.Provider value={{ adapter, surfaceId, catalogId, dispatch }}>
      {children}
    </LiquidActionContext.Provider>
  );
}

/** 读取当前画布受控动作分发器（卡片不得绕过直接调网络或外链） */
export function useLiquidActionDispatch() {
  const ctx = useContext(LiquidActionContext);
  if (!ctx) {
    throw new Error('useLiquidActionDispatch 必须在 LiquidActionProvider 内使用');
  }
  return ctx;
}

/** 可选读取当前画布动作分发器（供只读预览无 Provider 场景安全降级） */
export function useOptionalLiquidActionDispatch() {
  return useContext(LiquidActionContext);
}

export type LiquidSurfaceState = 'skeleton' | 'streaming' | 'interactive' | 'converged';

export interface LiquidSurfaceFrameProps {
  readonly state: LiquidSurfaceState;
  readonly title?: string;
  readonly headerExtra?: ReactNode;
  readonly children?: ReactNode;
  /** 唯一底部操作栏槽位（结构上杜绝双排操作栏与卡片套卡片） */
  readonly footerActions?: ReactNode;
  /** 收敛态单行摘要与轻操作 */
  readonly convergedSummary?: ReactNode;
  readonly convergedAction?: ReactNode;
  /** 收敛态图标语义：'success'（默认绿对勾）或 'neutral'（取消等中性灰图标） */
  readonly convergedTone?: 'success' | 'neutral';
  readonly className?: string;
  /** 嵌入详情抽屉时去掉卡片外框与重复标题，只保留正文和单行操作 */
  readonly plain?: boolean;
  /** 紧凑胶囊模式（供 WebSourcesCard 折叠态使用，白底 1px outline + 8px 圆角） */
  readonly compact?: boolean;
}

/** 统一液态画布容器：托管 4 态（skeleton / streaming / interactive / converged）与唯一底部操作栏 */
export function LiquidSurfaceFrame({
  state,
  title,
  headerExtra,
  children,
  footerActions,
  convergedSummary,
  convergedAction,
  convergedTone = 'success',
  className,
  plain = false,
  compact = false,
}: LiquidSurfaceFrameProps) {
  if (state === 'skeleton') {
    return (
      <div
        role="status"
        aria-label="正在生成交互卡片"
        className={cn('workbench-surface min-h-28 space-y-3.5 p-5 motion-safe:animate-pulse', className)}
      >
        <div className="flex items-center justify-between border-b border-hairline pb-3">
          <div className="h-4 w-40 rounded-sm bg-surface-subtle" />
          <div className="h-5 w-16 rounded-full bg-surface-subtle" />
        </div>
        <div className="space-y-2">
          <div className="h-3 w-full rounded-sm bg-surface-subtle" />
          <div className="h-3 w-4/5 rounded-sm bg-surface-subtle" />
        </div>
      </div>
    );
  }

  if (state === 'converged') {
    return (
      <div
        className={cn(
          plain
            ? 'ops-hitl text-label text-content-muted'
            : convergedTone === 'neutral'
              ? 'workbench-surface flex flex-wrap items-center justify-between gap-3 rounded-lg border-hairline bg-surface-subtle/60 px-4 py-3 text-label text-content-muted shadow-none transition-opacity duration-200'
              : 'workbench-surface workbench-surface-done flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-label text-content-muted transition-opacity duration-200',
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {convergedTone === 'neutral' ? (
            <MinusCircle className="h-4 w-4 shrink-0 text-content-muted" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          )}
          <div className="min-w-0">{convergedSummary ?? title ?? '已完成'}</div>
        </div>
        {convergedAction ? <div className="flex shrink-0 items-center gap-2">{convergedAction}</div> : null}
      </div>
    );
  }

  return (
    <section
      className={cn(
        plain
          ? 'ops-hitl text-body'
          : compact
            ? 'workbench-surface rounded-md px-3 py-2 text-label transition-opacity duration-200'
            : 'workbench-surface px-5 py-5 text-body transition-opacity duration-200',
        !plain && state === 'streaming' && 'border-brand/35',
        className,
      )}
    >
      {!plain && (title || headerExtra) ? (
        <header className="mb-3.5 flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
          {title ? <h4 className="text-body font-semibold text-content">{title}</h4> : <span />}
          {headerExtra ? <div className="flex items-center gap-2">{headerExtra}</div> : null}
        </header>
      ) : null}
      <div className="space-y-3">{children}</div>
      {footerActions ? (
        <footer
          className={cn(
            'flex flex-wrap items-center justify-end border-t border-hairline',
            plain
              ? 'mt-3.5 gap-2 pt-3 [&_button]:min-h-control-md'
              : 'mt-4 gap-2 pt-3 [&_button]:min-h-control-sm',
          )}
        >
          {footerActions}
        </footer>
      ) : null}
    </section>
  );
}

export interface LiquidActionButtonProps extends Omit<ButtonProps, 'onClick' | 'children'> {
  readonly action: LiquidActionSpec;
  readonly componentId?: string;
  readonly label: string;
  readonly triggeredLabel?: string;
  readonly onSuccess?: (result: unknown) => void;
  readonly onError?: (err: unknown) => void;
}

/** 工作台唯一受控动作按钮：按 5 类动作契约托管复制回馈、防连点锁、护栏校验与 Loading */
export function LiquidActionButton({
  action,
  componentId,
  label,
  triggeredLabel = '已触发',
  disabled,
  onSuccess,
  onError,
  variant = 'secondary',
  size = 'sm',
  ...rest
}: LiquidActionButtonProps) {
  const { dispatch } = useLiquidActionDispatch();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [triggered, setTriggered] = useState(false);

  const handleClick = async () => {
    if (busy || triggered) return;
    // 原位展开无需等待网络，避免临时禁用按钮导致键盘焦点丢失。
    if (action.kind !== 'LOCAL_UI' || action.op !== 'toggle') setBusy(true);
    try {
      const result = await dispatch(action, { componentId });
      if (action.kind === 'LOCAL_UI' && action.op === 'copy') {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } else if (action.kind === 'AGENT_CONTINUE') {
        setTriggered(true);
      }
      onSuccess?.(result);
    } catch (err) {
      onError?.(err);
    } finally {
      setBusy(false);
    }
  };

  const displayLabel = copied ? '已复制' : triggered ? triggeredLabel : label;

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={disabled || busy || triggered}
      onClick={() => void handleClick()}
      {...rest}
      className={cn(
        'relative after:absolute after:-inset-y-2 after:inset-x-0 after:content-[""] sm:after:hidden',
        rest.className,
      )}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" /> : null}
      {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : null}
      <span>{displayLabel}</span>
    </Button>
  );
}
