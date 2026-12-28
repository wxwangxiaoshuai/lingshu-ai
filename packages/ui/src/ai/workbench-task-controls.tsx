import type { ActiveTurnViewDto } from '@lingshu/shared';
import { Clock3, Pause, Play, Square, X } from 'lucide-react';
import { cn } from '../utils/cn.js';

export interface WorkbenchTaskControlsProps {
  readonly activeTurn: ActiveTurnViewDto | null;
  readonly busyAction?: 'pause' | 'resume' | 'cancel' | null;
  readonly readonlyMode?: boolean;
  readonly onPause?: () => void;
  readonly onResume?: () => void;
  readonly onCancel?: () => void;
  readonly onJumpToPendingApproval?: () => void;
}

function isHitlWaiting(turn: ActiveTurnViewDto): boolean {
  return (
    turn.status === 'WAITING' &&
    turn.waitKind !== 'ASYNC_TOOL_HANDS' &&
    turn.waitKind !== 'SUBAGENT' &&
    turn.waitKind !== 'TIMER'
  );
}

/** 输入坞工具行内的当前任务控制，对齐设计稿暂停/停止与待确认/取消本轮。 */
export function WorkbenchTaskControls({
  activeTurn,
  busyAction = null,
  readonlyMode = false,
  onPause,
  onResume,
  onCancel,
  onJumpToPendingApproval,
}: WorkbenchTaskControlsProps) {
  if (!activeTurn || readonlyMode) return null;
  if (
    activeTurn.status === 'COMPLETED' ||
    activeTurn.status === 'CANCELLED' ||
    activeTurn.status === 'FAILED' ||
    activeTurn.status === 'QUEUED'
  ) {
    return null;
  }

  const busy = busyAction !== null;
  const waiting = isHitlWaiting(activeTurn);
  const paused = activeTurn.status === 'PAUSED';
  const cancelling = activeTurn.status === 'CANCELLING';

  return (
    <div role="group" aria-label="当前任务" className="contents">
      {waiting ? (
        <button
          type="button"
          aria-label="待确认"
          title="待确认"
          disabled={busy}
          onClick={onJumpToPendingApproval}
          className="workbench-task-btn workbench-task-wait focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>待确认</span>
        </button>
      ) : paused ? (
        <button
          type="button"
          aria-label="继续"
          title="继续"
          disabled={busy || !onResume}
          onClick={onResume}
          className="workbench-task-btn workbench-task-hold focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          <span>继续</span>
        </button>
      ) : cancelling ? null : (
        <button
          type="button"
          aria-label="暂停"
          title="暂停"
          disabled={busy || !onPause || activeTurn.status !== 'RUNNING'}
          onClick={onPause}
          className="workbench-task-btn workbench-task-hold focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          <span>暂停</span>
        </button>
      )}
      <button
        type="button"
        aria-label={waiting ? '取消本轮' : '停止'}
        title={waiting ? '取消本轮' : '停止'}
        disabled={busy || cancelling || !onCancel}
        onClick={onCancel}
        className={cn(
          'workbench-task-btn workbench-task-stop focus-visible:outline-2 focus-visible:outline-focus',
        )}
      >
        {waiting ? (
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Square className="h-3 w-3 fill-current text-danger" aria-hidden="true" />
        )}
        <span>{waiting ? '取消本轮' : '停止'}</span>
      </button>
    </div>
  );
}
