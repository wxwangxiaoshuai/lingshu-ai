import {
  LEGAL_COPY,
  type LegalCompanyRiskCardProps,
} from '@lingshu/shared';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { StatusBadge, type TagTone } from '../tag.js';
import { LiquidActionButton } from './liquid-action-button.js';
import { LiquidSurfaceFrame, type LiquidSurfaceState } from './liquid-surface-frame.js';

export interface LegalCompanyRiskCardComponentProps {
  readonly props: LegalCompanyRiskCardProps;
  readonly state?: LiquidSurfaceState;
}

const RISK_META: Record<LegalCompanyRiskCardProps['riskLevel'], { label: string; tone: TagTone }> = {
  RED: { label: '红灯高危', tone: 'red' },
  YELLOW: { label: '黄灯提醒', tone: 'orange' },
  GREEN: { label: '绿灯正常', tone: 'green' },
  UNVERIFIED: { label: '暂未核验', tone: 'gray' },
};

/** 工作台 A2UI 业务卡：签约合作方工商司法风控体检卡 */
export function LegalCompanyRiskCard({
  props,
  state = 'interactive',
}: LegalCompanyRiskCardComponentProps) {
  const meta = RISK_META[props.riskLevel];

  return (
    <LiquidSurfaceFrame
      state={state}
      title={props.companyName}
      headerExtra={<StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>}
      footerActions={
        <div className="flex flex-wrap items-center gap-2">
          <LiquidActionButton
            variant="secondary"
            size="sm"
            label={
              <span className="inline-flex items-center gap-1">
                <ExternalLink size={13} aria-hidden="true" />
                查看完整背调档案
              </span>
            }
            action={{
              kind: 'INSPECT_NAV',
              target: { routePath: `/legal?tab=contracts&subTab=company&checkId=${props.checkId}` },
            }}
          />
          <LiquidActionButton
            variant="ghost"
            size="sm"
            label={
              <span className="inline-flex items-center gap-1">
                <RefreshCw size={13} aria-hidden="true" />
                强制刷新工商
              </span>
            }
            action={{
              kind: 'DIRECT_API',
              handlerKey: 'legal.company_refresh',
              payload: { checkId: props.checkId },
            }}
          />
        </div>
      }
    >
      <div className="space-y-2 text-label">
        {props.creditCode && (
          <p className="font-mono text-caption text-content-muted">
            统一社会信用代码：{props.creditCode}
          </p>
        )}
        {props.triggers.length > 0 && (
          <ul className="list-disc space-y-1 pl-4 text-content">
            {props.triggers.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        )}
        {props.trademarkSummary?.checked && (
          <p className="rounded-control bg-workspace px-2.5 py-1.5 text-caption text-content-muted">
            商标 3 维核验：状态 {props.trademarkSummary.status} · 类别
            {props.trademarkSummary.classMatched ? '匹配' : '不匹配'} · 权利人
            {props.trademarkSummary.holderMatchesCounterparty ? '与签约主体一致' : '与签约主体不一致'}
          </p>
        )}
        {props.suggestedTerms.length > 0 && (
          <p className="text-content-muted">建议底线：{props.suggestedTerms.join('；')}</p>
        )}
        {props.degraded && (
          <p className="text-caption text-content-muted">{LEGAL_COPY.COMPANY_DEGRADED}</p>
        )}
        <p className="text-caption text-content-muted">{LEGAL_COPY.DISCLAIMER_INLINE}</p>
      </div>
    </LiquidSurfaceFrame>
  );
}
