import {
  LEAD_HANDOFF_STATE_LABELS,
  type LeadHandoffCardProps,
} from '@lingshu/shared';
import { ArrowRight } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { StatusBadge, type TagTone } from '../tag.js';
import { A2uiDevice, A2uiFacts } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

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
function LeadHandoffCardInner({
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
        <span>
          {fromLabel} → {toLabel}
          {customerName ? ` · ${customerName}` : ''} · {statusLabel}
        </span>
      }
      convergedAction={!readonlyMode ? (
        <LiquidActionButton label="前往线索中心" variant="ghost"
          action={{ kind: 'INSPECT_NAV', target: { routePath: crmRoute } }} />
      ) : null}
      footerActions={footerActions}
    >
      <div className="space-y-2.5 [overflow-wrap:anywhere]">
        <A2uiDevice>
          <span className="font-medium text-content">{fromLabel}</span>
          <ArrowRight className="h-3.5 w-3.5 text-content-muted" aria-hidden="true" />
          <span className="font-medium text-content">{toLabel}</span>
        </A2uiDevice>
        <A2uiFacts
          rows={[
            ...(customerName ? ([['顾客', customerName]] as const) : []),
            ...(sourceChannelName ? ([['来源渠道', sourceChannelName]] as const) : []),
            ...(intentTag ? ([['意向', intentTag]] as const) : []),
            ...(summary ? ([['意向摘要', summary]] as const) : []),
          ]}
        />

        {isDegraded ? (
          <InlineCallout tone="warn">
            <p>{degradedReasonZh ?? '线索已安全入池，当前暂未唤醒目标数字员工，请点击重试交接或前往线索中心处理。'}</p>
          </InlineCallout>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function LeadHandoffCard(props: Parameters<typeof LeadHandoffCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="lead_handoff">
      <LeadHandoffCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
