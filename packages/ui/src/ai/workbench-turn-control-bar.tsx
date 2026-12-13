import type { ActiveTurnViewDto } from '@lingshu/shared';
import { Clock, Loader2, Pause, Play, RefreshCw, Square, WifiOff } from 'lucide-react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export type WorkbenchConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

export interface WorkbenchTurnControlBarProps {
  readonly activeTurn: ActiveTurnViewDto | null;
  readonly agentName?: string;
  readonly connectionStatus?: WorkbenchConnectionStatus;
  readonly busyAction?: 'pause' | 'resume' | 'cancel' | null;
  readonly readonlyMode?: boolean;
  readonly onPause?: () => void;
  readonly onResume?: () => void;
  readonly onCancel?: () => void;
  readonly onReconnect?: () => void;
  readonly className?: string;
}

function formatTimerDeadline(iso: string | null): string {
  if (!iso) return '稍后';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '稍后';
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mi}`;
}

/**
 * 工作台输入框正上方单行运行态控制条（严格对齐 PRD COPY-02 ~ COPY-09）：
 * - 空闲且连接正常时返回 null（零常驻占位）；
 * - 覆盖 RUNNING / WAITING(外部/定时/人工) / PAUSED / CANCELLING / RECONNECTING / DISCONNECTED。
 */
export function WorkbenchTurnControlBar({
  activeTurn,
  agentName = '总管家',
  connectionStatus = 'connected',
  busyAction = null,
  readonlyMode = false,
  onPause,
  onResume,
  onCancel,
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

  if (!showConnectionBanner && isTerminal) {
    return null;
  }

  let statusLabel = `${agentName}处理中`;
  let showPause = false;
  let showResume = false;
  let showCancel = false;
  let cancelDisabled = false;
  let toneClass = 'border-hairline bg-surface-subtle/70 text-content';

  if (connectionStatus === 'disconnected') {
    statusLabel = '连接中断，请重新连接';
    toneClass = 'border-danger/30 bg-danger-soft/40 text-content';
  } else if (connectionStatus === 'reconnecting') {
    statusLabel = '连接已断开，正在自动追平…';
    toneClass = 'border-warning/30 bg-warning-soft/40 text-content';
  } else if (activeTurn) {
    switch (activeTurn.status) {
      case 'RUNNING':
        statusLabel = `${agentName}处理中`;
        showPause = true;
        showCancel = true;
        break;
      case 'WAITING':
        showPause = true;
        showCancel = true;
        if (activeTurn.waitKind === 'ASYNC_TOOL_HANDS' || activeTurn.waitKind === 'SUBAGENT') {
          statusLabel = '外部执行中 · 离开页面也会继续';
        } else if (activeTurn.waitKind === 'TIMER') {
          statusLabel = `定时等待中 · 预计 ${formatTimerDeadline(activeTurn.deadlineAt)} 自动继续`;
        } else {
          statusLabel = '等待确认后继续';
        }
        break;
      case 'PAUSED':
        statusLabel = '已暂停';
        showResume = true;
        showCancel = true;
        break;
      case 'CANCELLING':
        statusLabel = '正在向执行端确认取消，最多等待 30 秒…';
        showCancel = true;
        cancelDisabled = true;
        toneClass = 'border-warning/30 bg-warning-soft/40 text-content';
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
        'flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-label transition-colors duration-200',
        toneClass,
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {renderIcon()}
        <span className="truncate font-medium tabular-nums">{statusLabel}</span>
        {activeTurn && activeTurn.pendingSteersCount > 0 && !showConnectionBanner ? (
          <span className="rounded-sm bg-brand-soft px-1.5 py-0.5 font-mono text-caption text-brand tabular-nums">
            已插入纠偏 {activeTurn.pendingSteersCount}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {connectionStatus === 'disconnected' && onReconnect ? (
          <Button type="button" variant="primary" size="sm" onClick={onReconnect}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>重新连接</span>
          </Button>
        ) : null}

        {!showConnectionBanner && !readonlyMode ? (
          <>
            {showPause && onPause ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={busyAction === 'pause'}
                disabled={busyAction !== null}
                onClick={onPause}
              >
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                <span>暂停</span>
              </Button>
            ) : null}
            {showResume && onResume ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busyAction === 'resume'}
                disabled={busyAction !== null}
                onClick={onResume}
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>继续</span>
              </Button>
            ) : null}
            {showCancel && onCancel ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                loading={busyAction === 'cancel'}
                disabled={cancelDisabled || busyAction !== null}
                onClick={onCancel}
              >
                <Square className="h-3 w-3" aria-hidden="true" />
                <span>停止</span>
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
