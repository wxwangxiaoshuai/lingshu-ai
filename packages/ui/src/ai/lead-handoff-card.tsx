import {
  LEAD_HANDOFF_STATE_LABELS,
  type LeadHandoffCardProps,
} from '@lingshu/shared';
import { ArrowRight, Sparkles } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { StatusBadge, type TagTone } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface LeadHandoffCardViewProps extends Omit<LeadHandoffCardProps, 'fromAgentCode' | 'toAgentCode'> {
  readonly fromAgentCode?: string;
  readonly toAgentCode?: string;
  readonly readonlyMode?: boolean;
}

const STATUS_TONE: Readonly<Record<'DISPATCHED' | 'ACCEPTED' | 'COMPLETED' | 'DEGRADED', TagTone>> = {
  DISPATCHED: 'blue',
  ACCEPTED: 'blue',
  COMPLETED: 'green',
  DEGRADED: 'orange',
};

/**
 * 跨数字员工线索交接业务卡（Feature 944 / A2UI lingshu.business）：
 * - 严格收口 5 类 LiquidActionKind（INSPECT_NAV / DIRECT_API / LOCAL_UI）；
 * - 白底 + 1px outline，唯一底部操作栏，零 Drawer、零底层 fetch（U7/U8）；
 * - 覆盖 DISPATCHED / ACCEPTED / COMPLETED / DEGRADED 四态并向下兼容旧版极简 props。
 */
export function LeadHandoffCard({
  cardRefId,
  handoffId = null,
  leadId,
  customerName,
  sourceChannelName,
  intentTag,
  fromAgentName,
  fromAgentCode,
  toAgentName,
  toAgentCode,
  status = 'DISPATCHED',
  summary,
  degradedReasonZh,
  canRetry = false,
  readonlyMode = false,
}: LeadHandoffCardViewProps) {
  const fromLabel = fromAgentName || fromAgentCode || 'AI 总管家';
  const toLabel = toAgentName || toAgentCode || '目标数字员工';
  const statusLabel = LEAD_HANDOFF_STATE_LABELS[status] ?? '已派发';
  const isDegraded = status === 'DEGRADED';
  const crmRoute = leadId ? `/crm?leadId=${encodeURIComponent(leadId)}` : '/crm';

  const footerActions = readonlyMode ? undefined : (
    <div className="flex flex-wrap items-center gap-2">
      {isDegraded && canRetry && leadId ? (
        <LiquidActionButton
          label="重试交接"
          variant="primary"
          action={{
            kind: 'DIRECT_API',
            handlerKey: 'lead.retry_handoff',
            payload: {
              leadId,
              ...(handoffId ? { handoffId } : {}),
              ...(cardRefId ? { cardRefId } : {}),
              ...(toAgentCode ? { targetAgentCode: toAgentCode } : {}),
            },
          }}
        />
      ) : null}
      {!isDegraded && handoffId ? (
        <LiquidActionButton
          label="查看交接详情"
          variant="secondary"
          action={{
            kind: 'INSPECT_NAV',
            target: { modalKind: 'handoff_detail', refId: handoffId },
          }}
        />
      ) : null}
      <LiquidActionButton
        label="前往线索中心"
        variant="secondary"
        action={{
          kind: 'INSPECT_NAV',
          target: { routePath: crmRoute },
        }}
      />
    </div>
  );

  return (
    <LiquidSurfaceFrame
      state={status === 'COMPLETED' ? 'converged' : 'interactive'}
      title="跨员工线索交接"
      headerExtra={<StatusBadge tone={STATUS_TONE[status]}>{statusLabel}</StatusBadge>}
      convergedSummary={
        <span className="inline-flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-brand" aria-hidden="true" />
          <span>
            {fromLabel} → {toLabel}
            {customerName ? ` · ${customerName}` : ''} · {statusLabel}
          </span>
        </span>
      }
      footerActions={footerActions}
    >
      <div className="space-y-2.5 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-body font-semibold text-content">
            <Sparkles className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>{fromLabel}</span>
            <ArrowRight className="h-3.5 w-3.5 text-content-muted" aria-hidden="true" />
            <span>{toLabel}</span>
          </div>
          {customerName ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-label font-medium text-content">{customerName}</span>
              {sourceChannelName ? <StatusBadge tone="gray">{sourceChannelName}</StatusBadge> : null}
              {intentTag ? <StatusBadge tone="blue">{intentTag}</StatusBadge> : null}
            </div>
          ) : null}
        </div>

        {summary ? <p className="text-body text-content-secondary leading-relaxed">{summary}</p> : null}

        {isDegraded ? (
          <InlineCallout tone="warn">
            <p>{degradedReasonZh ?? '线索已安全入池，当前暂未唤醒目标数字员工，请点击重试交接或前往线索中心处理。'}</p>
          </InlineCallout>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
