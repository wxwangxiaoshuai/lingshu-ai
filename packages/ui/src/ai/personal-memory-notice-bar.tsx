import type { PersonalMemoryNoticeBarProps } from '@lingshu/shared';
import { BookmarkCheck, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { LiquidActionButton } from './liquid-action-button.js';

export interface PersonalMemoryNoticeBarComponentProps extends PersonalMemoryNoticeBarProps {
  readonly readonlyMode?: boolean;
}

/**
 * UI-03：个人偏好静默记住轻提示条（personal_memory_notice）
 * - 极轻单行贴合在回复下方，含 DIRECT_API(memory.undo_personal)「撤销」与 INSPECT_NAV(memory_manager)「管理」；
 * - 撤销后原地收敛为 COPY-08「已撤销该条个人偏好」，不可重复点击。
 */
export function PersonalMemoryNoticeBar({
  memoryId,
  summary,
  resolvedState,
  readonlyMode = false,
}: PersonalMemoryNoticeBarComponentProps) {
  const [undone, setUndone] = useState(resolvedState?.status === 'UNDONE');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (undone || resolvedState?.status === 'UNDONE') {
    return (
      <div className="flex items-center gap-2 rounded-md border border-outline/60 bg-canvas-subtle px-3 py-1.5 text-label text-content-muted">
        <RotateCcw className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
        <span>已撤销该条个人偏好</span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-outline/70 bg-surface px-3 py-1.5 text-label">
      <div className="flex min-w-0 items-center gap-1.5 text-content-muted">
        <BookmarkCheck className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
        <span className="truncate">
          已记住您的个人偏好：<span className="font-medium text-content">{summary}</span>
        </span>
      </div>
      {!readonlyMode ? (
        <div className="flex shrink-0 items-center gap-1">
          <LiquidActionButton
            label="撤销"
            variant="ghost"
            size="sm"
            action={{
              kind: 'DIRECT_API',
              handlerKey: 'memory.undo_personal',
              payload: { memoryId },
              idempotencyKey: `undo_pm_${memoryId}`,
            }}
            onSuccess={() => {
              setErrorMsg(null);
              setUndone(true);
            }}
            onError={(err) => setErrorMsg(err instanceof Error ? err.message : '撤销失败')}
          />
          <LiquidActionButton
            label="管理"
            variant="ghost"
            size="sm"
            action={{
              kind: 'INSPECT_NAV',
              target: { modalKind: 'memory_manager', refId: 'personal' },
            }}
          />
        </div>
      ) : null}
      {errorMsg ? (
        <span role="alert" aria-live="polite" className="w-full text-label text-danger">
          {errorMsg}
        </span>
      ) : null}
    </div>
  );
}
