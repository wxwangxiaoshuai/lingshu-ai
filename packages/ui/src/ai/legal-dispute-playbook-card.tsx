import { useState } from 'react';
import {
  LEGAL_COPY,
  type LegalDisputePlaybookCardProps,
} from '@lingshu/shared';
import { Briefcase, Download } from 'lucide-react';
import { SegmentedControl } from '../segmented-control.js';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton } from './liquid-action-button.js';
import { LiquidSurfaceFrame, type LiquidSurfaceState } from './liquid-surface-frame.js';

export interface LegalDisputePlaybookCardComponentProps {
  readonly props: LegalDisputePlaybookCardProps;
  readonly state?: LiquidSurfaceState;
}

const CASE_TYPE_LABELS: Record<LegalDisputePlaybookCardProps['caseType'], string> = {
  LABOR_DISMISS: '用工辞退研判',
  LABOR_DAILY: '日常用工顾问',
  COMPLAINT_12315: '12315 客诉应急',
  DEBT: '尾款催收方案',
  IPR_LETTER: '侵权维权函件',
};

/** 工作台 A2UI 业务卡：纠纷与用工实战研判卡（内建 LOCAL_UI 切页 + DIRECT_API 导出落袋文书） */
export function LegalDisputePlaybookCard({
  props,
  state = 'interactive',
}: LegalDisputePlaybookCardComponentProps) {
  const [tab, setTab] = useState<'scripts' | 'evidence' | 'forbidden'>('scripts');

  return (
    <LiquidSurfaceFrame
      state={state}
      title={props.title}
      headerExtra={
        <div className="flex items-center gap-1.5">
          <StatusBadge tone="blue">{CASE_TYPE_LABELS[props.caseType]}</StatusBadge>
          {props.city && <StatusBadge tone="gray">{props.city}</StatusBadge>}
        </div>
      }
      footerActions={
        <div className="flex flex-wrap items-center gap-2">
          <LiquidActionButton
            variant="primary"
            size="sm"
            label={
              <span className="inline-flex items-center gap-1">
                <Download size={13} aria-hidden="true" />
                导出落袋文书 Word
              </span>
            }
            action={{
              kind: 'DIRECT_API',
              handlerKey: 'legal.export_case_docx',
              payload: { caseId: props.caseId, format: 'DOCX_DRAFT' },
            }}
          />
          <LiquidActionButton
            variant="secondary"
            size="sm"
            label={
              <span className="inline-flex items-center gap-1">
                <Briefcase size={13} aria-hidden="true" />
                导出律师交底包
              </span>
            }
            action={{
              kind: 'DIRECT_API',
              handlerKey: 'legal.export_lawyer_pack',
              payload: { caseId: props.caseId, format: 'LAWYER_PACK' },
            }}
          />
        </div>
      }
    >
      <div className="space-y-2.5 text-label">
        <p className="text-content">{props.riskAssessment}</p>
        {props.costEstimate && (
          <p className="font-mono text-caption tabular-nums text-content-muted">
            参考成本/赔付区间：{props.costEstimate}
          </p>
        )}

        <SegmentedControl
          aria-label="切换研判视角"
          value={tab}
          onValueChange={(v) => setTab(v as 'scripts' | 'evidence' | 'forbidden')}
          options={[
            { value: 'scripts', label: `安全话术 (${props.safeScripts.length})` },
            { value: 'evidence', label: `取证清单 (${props.evidenceChecklist.length})` },
            { value: 'forbidden', label: `禁说雷区 (${props.forbiddenPhrases.length})` },
          ]}
        />

        {tab === 'scripts' && (
          <ul className="list-disc space-y-1 pl-4 text-content-muted">
            {props.safeScripts.map((s, idx) => (
              <li key={idx}>{s}</li>
            ))}
          </ul>
        )}
        {tab === 'evidence' && (
          <ul className="list-disc space-y-1 pl-4 text-content-muted">
            {props.evidenceChecklist.map((e, idx) => (
              <li key={idx}>{e}</li>
            ))}
          </ul>
        )}
        {tab === 'forbidden' && (
          <ul className="list-disc space-y-1 pl-4 text-danger">
            {props.forbiddenPhrases.map((f, idx) => (
              <li key={idx}>{f}</li>
            ))}
          </ul>
        )}

        <p className="text-caption text-content-muted">{LEGAL_COPY.DISCLAIMER_INLINE}</p>
      </div>
    </LiquidSurfaceFrame>
  );
}
