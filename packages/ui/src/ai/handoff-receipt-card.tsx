import { RadioTower, Check, FolderOpen, Repeat2 } from 'lucide-react';
import {
  HANDOFF_STATUS_LABELS,
  HANDOFF_TYPE_LABELS,
  type HandoffReceiptCardProps,
  type HandoffStatus,
} from '@lingshu/shared';
import { InlineCallout } from '../banner.js';
import { StatusBadge, type TagTone } from '../tag.js';

import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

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

/** L5 跨会话 9 态交接回执卡（居中 Modal 检视闭环，严禁跨会话跳转与抽屉） */
function HandoffReceiptCardInner({
  handoffId,
  fromAgentName,
  toAgentName,
  handoffType,
  status,
  hopCount,
  maxHops = 5,
  goalSummary,
  degradedToManual = false,
  failureReasonZh,
}: HandoffReceiptCardProps) {
  return (
    <LiquidSurfaceFrame
      state="interactive"
      className="transfer-card"
      footerActions={
        <LiquidActionButton
          label="查看交接单"
          variant="secondary"
          action={{
            kind: 'INSPECT_NAV',
            target: { modalKind: 'handoff_detail', refId: handoffId },
          }}
        />
      }
    >
      <div className="space-y-2.5 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-exhibit-identity">
          <span className="agent-seal">
            <RadioTower size={23} aria-hidden="true" />
            {status === 'ACCEPTED' || status === 'COMPLETED' ? (
              <i><Check size={10} strokeWidth={3} aria-hidden="true" /></i>
            ) : null}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="a2ui-exhibit-heading">{toAgentName}</h3>
            <p className="mt-exhibit-caption text-label text-content-muted">{fromAgentName}转交 · {HANDOFF_TYPE_LABELS[handoffType]}</p>
          </div>
          <StatusBadge tone={STATUS_TONE[status]}>{HANDOFF_STATUS_LABELS[status]}</StatusBadge>
        </div>
        <div className="transfer-details">
          <p><FolderOpen size={16} aria-hidden="true" />交接目标<b>{goalSummary}</b></p>
          <p><Repeat2 size={16} aria-hidden="true" />流转次数<b>{hopCount} / {maxHops}</b></p>
        </div>

        {degradedToManual || status === 'REJECTED' ? (
          <InlineCallout tone="warn">
            <div className="space-y-0.5">
              <p className="font-medium">已自动拦截并转为人工跟进</p>
              <p>{failureReasonZh ?? '交接链路触发防环保护或超出流转上限，请人工核查后跟进处理。'}</p>
            </div>
          </InlineCallout>
        ) : failureReasonZh ? (
          <p className="text-label text-danger">{failureReasonZh}</p>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function HandoffReceiptCard(props: Parameters<typeof HandoffReceiptCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="handoff_receipt">
      <HandoffReceiptCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
