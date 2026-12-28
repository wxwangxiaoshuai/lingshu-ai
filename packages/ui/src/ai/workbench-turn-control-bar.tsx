import type { ActiveTurnViewDto } from '@lingshu/shared';
import { AlertCircle, ArrowUpRight, Clock, Loader2, Pause, Play, RefreshCw, Square, WifiOff } from 'lucide-react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export type WorkbenchConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

/** FR-17：离屏待确认审批 / 任务计划摘要 */
export interface OffscreenTaskSummary {
  readonly kind: 'pending_approval' | 'active_plan';
  readonly surfaceId: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly remainingCount?: number;
  readonly approvalId?: string;
  readonly planId?: string;
  /** 计划未完结时的真实静态状态，用于在无轮次运行时区分待确认/受阻/待继续 */
  readonly planState?: 'waiting_approval' | 'failed' | 'idle';
}

export interface WorkbenchTurnControlBarProps {
  readonly activeTurn: ActiveTurnViewDto | null;
  readonly agentName?: string;
  readonly currentProgressLabel?: string | null;
  readonly pendingApprovalCount?: number;
  readonly connectionStatus?: WorkbenchConnectionStatus;
  readonly busyAction?: 'pause' | 'resume' | 'cancel' | null;
  readonly readonlyMode?: boolean;
  /** FR-19：融入纯白一体输入胶囊顶部状态槽时去掉外置边框与灰底 */
  readonly embedded?: boolean;
  /** FR-17：离屏任务入口（原卡离开视口时显现，待确认优先于执行中计划） */
  readonly offscreenTask?: OffscreenTaskSummary | null;
  readonly onInspectOffscreenTask?: (task: OffscreenTaskSummary) => void;
  readonly onLocateOffscreenTask?: (task: OffscreenTaskSummary) => void;
  readonly onPause?: () => void;
  readonly onResume?: () => void;
  readonly onCancel?: () => void;
  readonly onJumpToPendingApproval?: () => void;
  readonly onReconnect?: () => void;
  readonly className?: string;
}

function formatTimerDeadline(iso: string | null): string {
  if (!iso) return '稍后';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '稍后';
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

/**
 * 工作台输入框正上方单行 5 态运行控制条（严格对齐 PRD UI-01 §5.2 与 D11）：
 * - 空闲且连接正常时返回 null（零常驻占位）；
 * - RUNNING：暂停 + 停止；
 * - WAITING(HITL)：隐藏暂停，提供「查看待确认」+ 弱化「取消本轮」；
 * - WAITING(ASYNC/TIMER)：离页继续提示 + 弱化「停止」；
 * - PAUSED：主按钮「继续执行」+ 弱化「停止」及待生效补充计数；
 * - CANCELLING / 断流未知：禁用或只读「查看进度」（COPY-07，绝不重放写操作）。
 */
export function WorkbenchTurnControlBar({
  activeTurn,
  agentName = '总管家',
  currentProgressLabel,
  pendingApprovalCount = 0,
  connectionStatus = 'connected',
  busyAction = null,
  readonlyMode = false,
  embedded = false,
  offscreenTask = null,
  onInspectOffscreenTask,
  onLocateOffscreenTask,
  onPause,
  onResume,
  onCancel,
  onJumpToPendingApproval,
  onReconnect,
  className,
}: WorkbenchTurnControlBarProps) {
  const showConnectionBanner = connectionStatus === 'reconnecting' || connectionStatus === 'disconnected';
  const isTerminal =
    !activeTurn ||
    activeTurn.status === 'COMPLETED' ||
    activeTurn.status === 'CANCELLED' ||
    activeTurn.status === 'FAILED' ||
    activeTurn.status === 'QUEUED';

  // FR-17：优先级：断线追平 > 离屏待确认审批 > 在屏待审批控制条 > 离屏执行中计划 > 执行/暂停控制条
  const isInScreenHitlWaiting =
    activeTurn?.status === 'WAITING' &&
    activeTurn.waitKind !== 'ASYNC_TOOL_HANDS' &&
    activeTurn.waitKind !== 'SUBAGENT' &&
    activeTurn.waitKind !== 'TIMER';
  const isTurnRunning = activeTurn?.status === 'RUNNING';
  const shouldShowOffscreenTask =
    !showConnectionBanner &&
    Boolean(offscreenTask) &&
    (offscreenTask?.kind === 'pending_approval' || (isTurnRunning && !isInScreenHitlWaiting));

  if (shouldShowOffscreenTask && offscreenTask) {
    const isApproval = offscreenTask.kind === 'pending_approval';
    const countPart =
      isApproval && offscreenTask.remainingCount && offscreenTask.remainingCount > 1
        ? `（共 ${offscreenTask.remainingCount} 项待确认）`
        : '';
    return (
      <div
        role="status"
        aria-live="polite"
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 text-label transition-colors duration-200 motion-reduce:transition-none',
          embedded
            ? 'bg-transparent px-0 py-0.5 text-content'
            : 'rounded-lg border border-warning/30 bg-surface px-3 py-2 text-content',
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              isApproval ? 'bg-warning' : 'bg-brand motion-safe:animate-pulse',
            )}
            aria-hidden="true"
          />
          <span className="truncate font-medium text-content">
            {isApproval ? `待确认：${offscreenTask.title}${countPart}` : `执行中计划：${offscreenTask.title}`}
          </span>
          {offscreenTask.subtitle ? (
            <span className="hidden truncate text-content-muted sm:inline">· {offscreenTask.subtitle}</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onInspectOffscreenTask ? (
            <button
              type="button"
              onClick={() => onInspectOffscreenTask(offscreenTask)}
              className="workbench-exec-pill focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span>{isApproval ? '立即审阅' : '查看完整计划'}</span>
            </button>
          ) : null}
          {onLocateOffscreenTask ? (
            <button
              type="button"
              onClick={() => onLocateOffscreenTask(offscreenTask)}
              className="workbench-exec-pill focus-visible:outline-2 focus-visible:outline-focus"
            >
              <ArrowUpRight className="h-3 w-3 text-content-muted" aria-hidden="true" />
              <span>定位</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (!showConnectionBanner && isTerminal) {
    return null;
  }

  let statusLabel = currentProgressLabel?.trim() || `${agentName}正在处理`;
  let showPause = false;
  let showResume = false;
  let showCancel = false;
  let showJumpToApproval = false;
  let cancelLabel = '停止';
  let cancelDisabled = false;
  let isHitlWaiting = false;
  let toneClass = 'border-hairline bg-surface-subtle/70 text-content';

  if (connectionStatus === 'disconnected') {
    statusLabel = '连接已中断，已保留草稿，不会重复提交写操作。';
    toneClass = 'border-danger/30 bg-danger-subtle/40 text-content';
  } else if (connectionStatus === 'reconnecting') {
    statusLabel = '正在同步最新进展…';
    toneClass = 'border-warning/30 bg-warning-subtle/40 text-content';
  } else if (activeTurn) {
    switch (activeTurn.status) {
      case 'RUNNING':
        statusLabel = currentProgressLabel?.trim() || `${agentName}正在处理`;
        showPause = true;
        showCancel = true;
        break;
      case 'WAITING':
        showCancel = true;
        if (activeTurn.waitKind === 'ASYNC_TOOL_HANDS' || activeTurn.waitKind === 'SUBAGENT') {
          statusLabel = '外部执行中 · 离开页面也会继续';
        } else if (activeTurn.waitKind === 'TIMER') {
          statusLabel = `定时等待中 · 预计 ${formatTimerDeadline(activeTurn.deadlineAt)} 自动继续`;
        } else {
          // WAITING(HITL)：隐藏“暂停”，突出定位待确认卡片与弱化取消
          isHitlWaiting = true;
          statusLabel =
            pendingApprovalCount > 1
              ? `等待您确认操作后继续（剩余 ${pendingApprovalCount} 项）`
              : '等待您确认操作后继续';
          showJumpToApproval = Boolean(onJumpToPendingApproval);
          cancelLabel = '取消本轮';
          toneClass = 'border-warning/30 bg-warning-subtle/35 text-content';
        }
        break;
      case 'PAUSED':
        statusLabel =
          activeTurn.pendingSteersCount > 0
            ? `已暂停 · 已记录 ${activeTurn.pendingSteersCount} 条补充，继续后生效`
            : '已暂停';
        showResume = true;
        showCancel = true;
        break;
      case 'CANCELLING':
        statusLabel = '正在停止本轮任务…';
        showCancel = true;
        cancelDisabled = true;
        toneClass = 'border-warning/30 bg-warning-subtle/40 text-content';
        break;
      default:
        break;
    }
  }

  const renderIcon = () => {
    if (connectionStatus === 'disconnected') {
      return <WifiOff className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />;
    }
    if (connectionStatus === 'reconnecting' || activeTurn?.status === 'RUNNING' || activeTurn?.status === 'CANCELLING') {
      return <Loader2 className="h-3.5 w-3.5 shrink-0 text-brand motion-safe:animate-spin" aria-hidden="true" />;
    }
    if (isHitlWaiting) {
      return <AlertCircle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />;
    }
    if (activeTurn?.status === 'PAUSED') {
      return <Pause className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />;
    }
    return <Clock className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />;
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 text-label transition-colors duration-200 motion-reduce:transition-none',
        embedded ? 'bg-transparent px-0 py-0.5 text-content' : cn('rounded-lg border px-3 py-2', toneClass),
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {renderIcon()}
        <span className="truncate font-medium tabular-nums">{statusLabel}</span>
        {activeTurn &&
        activeTurn.pendingSteersCount > 0 &&
        activeTurn.status !== 'PAUSED' &&
        !showConnectionBanner ? (
          <span className="rounded-sm bg-brand-subtle px-1.5 py-0.5 font-mono text-label text-brand tabular-nums">
            已补充 {activeTurn.pendingSteersCount} 条
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {connectionStatus === 'disconnected' && onReconnect ? (
          <button
            type="button"
            onClick={onReconnect}
            className="workbench-exec-pill focus-visible:outline-2 focus-visible:outline-focus"
          >
            <RefreshCw className="h-3 w-3 text-content-muted" aria-hidden="true" />
            <span>查看进度并重连</span>
          </button>
        ) : null}

        {!showConnectionBanner && !readonlyMode ? (
          <>
            {showJumpToApproval && onJumpToPendingApproval ? (
              <button
                type="button"
                onClick={onJumpToPendingApproval}
                className="workbench-exec-pill focus-visible:outline-2 focus-visible:outline-focus"
              >
                <ArrowUpRight className="h-3 w-3 text-content-muted" aria-hidden="true" />
                <span>查看待确认</span>
              </button>
            ) : null}
            {showPause && onPause ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={onPause}
                className="workbench-exec-pill focus-visible:outline-2 focus-visible:outline-focus"
              >
                <Pause className="h-3 w-3 text-content-muted" aria-hidden="true" />
                <span>暂停</span>
              </button>
            ) : null}
            {showResume && onResume ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={onResume}
                className="workbench-exec-pill focus-visible:outline-2 focus-visible:outline-focus"
              >
                <Play className="h-3 w-3 text-brand" aria-hidden="true" />
                <span>继续执行</span>
              </button>
            ) : null}
            {showCancel && onCancel ? (
              <button
                type="button"
                disabled={cancelDisabled || busyAction !== null}
                onClick={onCancel}
                className="workbench-exec-pill hover:border-danger/30 hover:text-danger focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="inline-block h-2 w-2 rounded-xs bg-danger" aria-hidden="true" />
                <span>{cancelLabel}</span>
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
