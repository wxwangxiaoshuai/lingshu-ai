import {
  LEGAL_CONTRACT_TYPE_LABELS,
  LEGAL_COPY,
  type LegalContractReviewCardProps,
} from '@lingshu/shared';
import { Download, ExternalLink } from 'lucide-react';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton } from './liquid-action-button.js';
import { LiquidSurfaceFrame, type LiquidSurfaceState } from './liquid-surface-frame.js';

export interface LegalContractReviewCardComponentProps {
  readonly props: LegalContractReviewCardProps;
  readonly state?: LiquidSurfaceState;
}

/** 工作台 A2UI 业务卡：合同深度审查摘要卡（仅派发 INSPECT_NAV / DIRECT_API / AGENT_CONTINUE） */
export function LegalContractReviewCard({
  props,
  state = 'interactive',
}: LegalContractReviewCardComponentProps) {
  return (
    <LiquidSurfaceFrame
      state={state}
      title={props.title}
      headerExtra={
        <StatusBadge tone={props.redlineCount > 0 ? 'red' : 'green'}>
          {LEGAL_CONTRACT_TYPE_LABELS[props.contractType] ?? '商业合同'}
        </StatusBadge>
      }
      footerActions={
        <div className="flex flex-wrap items-center gap-2">
          <LiquidActionButton
            variant="primary"
            size="sm"
            label={
              <span className="inline-flex items-center gap-1">
                <ExternalLink size={13} aria-hidden="true" />
                进入对照审阅台
              </span>
            }
            action={{
              kind: 'INSPECT_NAV',
              target: { routePath: `/legal?tab=contracts&reviewId=${props.reviewId}` },
            }}
          />
          <LiquidActionButton
            variant="secondary"
            size="sm"
            label={
              <span className="inline-flex items-center gap-1">
                <Download size={13} aria-hidden="true" />
                导出修订版 Word
              </span>
            }
            action={{
              kind: 'DIRECT_API',
              handlerKey: 'legal.export_docx',
              payload: { reviewId: props.reviewId, format: 'DOCX_REDLINE' },
            }}
          />
        </div>
      }
    >
      <div className="space-y-2 text-label">
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
          <StatusBadge tone="red">红线必改 {props.redlineCount}</StatusBadge>
          <StatusBadge tone="orange">可谈筹码 {props.negotiableCount}</StatusBadge>
          <StatusBadge tone="green">缺失条款 {props.missingCount}</StatusBadge>
          {props.pitfallCount > 0 && (
            <StatusBadge tone="red">纸面外防坑 {props.pitfallCount}</StatusBadge>
          )}
        </div>
        <p className="text-content-muted">{props.summary}</p>
        {props.authorityDegraded && (
          <p className="text-caption text-content-muted">{LEGAL_COPY.AUTHORITY_DEGRADED}</p>
        )}
        <p className="text-caption text-content-muted">{LEGAL_COPY.DISCLAIMER_INLINE}</p>
      </div>
    </LiquidSurfaceFrame>
  );
}
