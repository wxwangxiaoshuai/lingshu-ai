import {
  HANDOFF_STATUS_LABELS,
  HANDOFF_TYPE_LABELS,
  type HandoffReceiptCardProps,
  type HandoffStatus,
} from '@lingshu/shared';
import { ArrowRight, GitBranch } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { StatusBadge, type TagTone } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

const STATUS_TONE: Readonly<Record<HandoffStatus, TagTone>> = {
  CREATED: 'gray',
  PENDING_GATE: 'orange',
  DISPATCHED: 'blue',
  ACCEPTED: 'blue',
  COMPLETED: 'green',
  REJECTED: 'orange',
  FAILED: 'red',
  EXPIRED: 'gray',
  CANCELLED: 'gray',
};

/** L5 跨会话 9 态交接回执卡（居中 Modal 检视 + 白名单路由跳转，严禁抽屉与直调网络） */
export function HandoffReceiptCard({
  handoffId,
  fromAgentName,
  toAgentName,
  handoffType,
  status,
  hopCount,
  maxHops = 5,
  goalSummary,
  targetSessionId,
  canOpenTarget = false,
  degradedToManual = false,
  failureReasonZh,
}: HandoffReceiptCardProps) {
  return (
    <LiquidSurfaceFrame
      state="interactive"
      convergedSummary={
        <span className="inline-flex items-center gap-2">
          <GitBranch className="h-4 w-4 text-brand" aria-hidden="true" />
          <span>
            {fromAgentName} → {toAgentName} · {HANDOFF_STATUS_LABELS[status]}
          </span>
        </span>
      }
      footerActions={
        <>
          <LiquidActionButton
            label="查看交接单"
            variant="secondary"
            action={{
              kind: 'INSPECT_NAV',
              target: { modalKind: 'handoff_detail', refId: handoffId },
            }}
          />
          {canOpenTarget && targetSessionId ? (
            <LiquidActionButton
              label="前往目标会话"
              variant="primary"
              action={{
                kind: 'INSPECT_NAV',
                target: { routePath: `/workbench?session=${encodeURIComponent(targetSessionId)}` },
              }}
            />
          ) : null}
        </>
      }
    >
      <div className="space-y-2.5 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-body font-semibold text-content">
            <span>{fromAgentName}</span>
            <ArrowRight className="h-3.5 w-3.5 text-content-muted" aria-hidden="true" />
            <span>{toAgentName}</span>
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge tone="gray">{HANDOFF_TYPE_LABELS[handoffType]}</StatusBadge>
            <StatusBadge tone={STATUS_TONE[status]}>{HANDOFF_STATUS_LABELS[status]}</StatusBadge>
            <span className="text-caption text-content-muted tabular-nums">
              第 {hopCount}/{maxHops} 跳
            </span>
          </div>
        </div>

        <p className="text-label text-content-secondary">{goalSummary}</p>

        {degradedToManual || status === 'REJECTED' ? (
          <InlineCallout tone="warn">
            <div className="space-y-0.5">
              <p className="font-medium">已自动拦截并转为人工跟进</p>
              <p>{failureReasonZh ?? '交接链路触发防环保护或超出流转上限，请人工核查后跟进处理。'}</p>
            </div>
          </InlineCallout>
        ) : failureReasonZh ? (
          <p className="text-caption text-danger">{failureReasonZh}</p>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
