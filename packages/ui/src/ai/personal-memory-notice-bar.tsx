import { InlineCallout } from '../banner.js';
import type { PersonalMemoryNoticeBarProps } from '@lingshu/shared';
import { BookmarkCheck } from 'lucide-react';
import { useState } from 'react';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface PersonalMemoryNoticeBarComponentProps extends PersonalMemoryNoticeBarProps {
  readonly readonlyMode?: boolean;
}

/**
 * UI-03：个人偏好静默记住轻提示条（personal_memory_notice）
 * - 统一包裹在 LiquidSurfaceFrame（compact 单行态 / converged 撤销态），完成 44/44 业务卡材质统一；
 * - 含 DIRECT_API(memory.undo_personal)「撤销」与 INSPECT_NAV(memory_manager)「管理」；
 * - 撤销后原地收敛为「已撤销该条个人偏好」，不可重复点击。
 */
function PersonalMemoryNoticeBarInner({
  memoryId,
  summary,
  resolvedState,
  readonlyMode = false,
}: PersonalMemoryNoticeBarComponentProps) {
  const [undone, setUndone] = useState(resolvedState?.status === 'UNDONE');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (undone || resolvedState?.status === 'UNDONE') {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone="neutral"
        convergedSummary="已撤销该条个人偏好"
      />
    );
  }

  return (
    <LiquidSurfaceFrame state="interactive" compact>
      <div className="flex flex-wrap items-center justify-between gap-2 text-label">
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
          <div className="w-full"><InlineCallout tone="error">{errorMsg}</InlineCallout></div>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function PersonalMemoryNoticeBar(props: Parameters<typeof PersonalMemoryNoticeBarInner>[0]) {
  return (
    <A2uiCardNameProvider name="personal_memory_notice">
      <PersonalMemoryNoticeBarInner {...props} />
    </A2uiCardNameProvider>
  );
}
