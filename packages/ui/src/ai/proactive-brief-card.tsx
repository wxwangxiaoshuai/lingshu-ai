import type { ProactiveBriefProps } from '@lingshu/shared';
import { useState } from 'react';
import { InlineCallout } from '../banner.js';
import { StatusBadge } from '../tag.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  type LiquidSurfaceState,
} from './liquid-action-button.js';

export interface ProactiveBriefCardComponentProps extends ProactiveBriefProps {
  readonly readonlyMode?: boolean;
  readonly surfaceState?: LiquidSurfaceState;
}

const KIND_BADGE: Readonly<
  Record<ProactiveBriefProps['broadcastKind'], { readonly label: string; readonly tone: 'blue' | 'orange' | 'red' }>
> = {
  BRIEF: { label: '经营简报', tone: 'blue' },
  THRESHOLD_ALERT: { label: '阈值预警', tone: 'orange' },
  MORNING_DIGEST: { label: '晨间提醒', tone: 'orange' },
  CREDIT_SKIP: { label: '能量点跳过', tone: 'orange' },
  AUTO_PAUSED: { label: '已自动暂停', tone: 'red' },
  PERMISSION_PAUSED: { label: '权限变更暂停', tone: 'orange' },
};

/** 主动播报简报与预警卡（UI-03：纯白轻描边 + 唯一底部操作栏，严格归口 A2UI 五类动作） */
export function ProactiveBriefCard({
  broadcastId,
  broadcastKind,
  routineId,
  routineName,
  title,
  timestampLabel,
  metaHint,
  summaryText,
  metrics,
  bullets,
  alertRows,
  primaryNavPath,
  primaryNavLabel,
  allowDraftChat,
  draftChatLabel,
  draftPrompt,
  allowPauseRoutine,
  allowResumeRoutine,
  readonlyMode = false,
  surfaceState,
}: ProactiveBriefCardComponentProps) {
  const [actionDoneText, setActionDoneText] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (surfaceState === 'skeleton' || surfaceState === 'streaming') {
    return <LiquidSurfaceFrame state={surfaceState} title={title} />;
  }

  const badge = KIND_BADGE[broadcastKind];
  const briefSummaryForChat =
    summaryText ?? bullets?.slice(0, 3).join('；') ?? title;

  const hasFooter =
    !readonlyMode &&
    Boolean(
      (allowPauseRoutine && routineId) ||
        (allowResumeRoutine && routineId) ||
        primaryNavPath ||
        (allowDraftChat && broadcastId),
    );

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={title}
      headerExtra={<StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
      footerActions={
        hasFooter ? (
          <>
            {allowPauseRoutine && routineId ? (
              <LiquidActionButton
                label="暂停此任务"
                variant="secondary"
                action={{
                  kind: 'DIRECT_API',
                  handlerKey: 'routine.pause',
                  payload: { routineId },
                }}
                onSuccess={() => {
                  setErrorMsg(null);
                  setActionDoneText(`已暂停「${routineName ?? title}」，可随时在管家设置中恢复`);
                }}
                onError={(err) => setErrorMsg(err instanceof Error ? err.message : '暂停失败，请稍后重试')}
              />
            ) : null}

            {allowResumeRoutine && routineId ? (
              <LiquidActionButton
                label="恢复任务"
                variant="secondary"
                action={{
                  kind: 'DIRECT_API',
                  handlerKey: 'routine.resume',
                  payload: { routineId },
                }}
                onSuccess={() => {
                  setErrorMsg(null);
                  setActionDoneText(`已恢复「${routineName ?? title}」自动值守`);
                }}
                onError={(err) => setErrorMsg(err instanceof Error ? err.message : '恢复失败，请先核对能量点或权限')}
              />
            ) : null}

            {primaryNavPath ? (
              <LiquidActionButton
                label={primaryNavLabel ?? '前往处理'}
                variant={allowDraftChat ? 'secondary' : 'primary'}
                action={{
                  kind: 'INSPECT_NAV',
                  target: { routePath: primaryNavPath },
                }}
              />
            ) : null}

            {allowDraftChat && broadcastId ? (
              <LiquidActionButton
                label={draftChatLabel ?? '围绕简报深聊'}
                variant="primary"
                action={{
                  kind: 'LOCAL_UI',
                  op: 'draft_chat',
                  payload: {
                    broadcastId,
                    briefTitle: title,
                    briefSummary: briefSummaryForChat.slice(0, 900),
                    ...(routineId ? { routineId } : {}),
                    ...(draftPrompt ? { draftPrompt } : {}),
                  },
                }}
              />
            ) : null}
          </>
        ) : undefined
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-content-muted">
          <span className="font-mono">{timestampLabel}</span>
          {metaHint ? <span>· {metaHint}</span> : null}
        </div>

        {summaryText ? <p className="text-body text-content leading-relaxed">{summaryText}</p> : null}

        {metrics && metrics.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 border-y border-hairline py-3 sm:grid-cols-3">
            {metrics.map((m) => (
              <div key={m.label} className="min-w-0">
                <p className="text-label text-content-muted">{m.label}</p>
                <p className="mt-0.5 font-mono tabular-nums text-section font-semibold text-content">{m.value}</p>
                {m.delta ? <p className="mt-0.5 text-label text-content-subtle">{m.delta}</p> : null}
              </div>
            ))}
          </div>
        ) : null}

        {bullets && bullets.length > 0 ? (
          <ul className="space-y-1.5 text-body text-content">
            {bullets.map((line, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />
                <span className="min-w-0 leading-relaxed">{line}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {alertRows && alertRows.length > 0 ? (
          <ul className="divide-y divide-hairline border-t border-hairline">
            {alertRows.map((row, idx) => (
              <li key={idx} className="py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-body font-medium text-content">{row.title}</span>
                  {row.firstTriggeredAtLabel ? (
                    <span className="font-mono text-label text-content-subtle">
                      首次触发 {row.firstTriggeredAtLabel}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-label text-content-muted">{row.detail}</p>
              </li>
            ))}
          </ul>
        ) : null}

        {actionDoneText ? <InlineCallout tone="success">{actionDoneText}</InlineCallout> : null}
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
