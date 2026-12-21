import type {
  ComplianceAnnotationItem,
  ComplianceChannel,
  TenantIndustry,
} from '@lingshu/shared';
import { CheckCircle2, ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { Textarea } from '../textarea.js';
import { ComplianceHighlightedText } from './compliance-highlighted-text.js';
import { LiquidActionButton, LiquidSurfaceFrame, useLiquidActionDispatch } from './liquid-action-button.js';

export interface ComplianceFieldDraft {
  readonly key: string;
  readonly label: string;
  readonly decision: 'PASS' | 'WARN' | 'BLOCK';
  readonly text: string;
  readonly annotations?: readonly ComplianceAnnotationItem[];
}

export interface ComplianceRewriteCardProps {
  readonly decision: 'PASS' | 'WARN' | 'BLOCK';
  readonly blockCount: number;
  readonly warnCount: number;
  readonly affectedFields: readonly string[];
  readonly fields?: readonly ComplianceFieldDraft[];
  readonly channel?: ComplianceChannel;
  readonly industry?: TenantIndustry;
  readonly className?: string;
}

/** 多字段合规改写单卡（lingshu.business）：单卡收敛、PASS 字段默认折叠、DIRECT_API 改写/复检、全通过后衔接 LOCAL_UI 复制与 AGENT_CONTINUE */
export function ComplianceRewriteCard({
  decision,
  blockCount,
  warnCount,
  affectedFields,
  fields: initialFields,
  channel,
  industry,
  className,
}: ComplianceRewriteCardProps) {
  const { dispatch } = useLiquidActionDispatch();
  const [fields, setFields] = useState<ComplianceFieldDraft[]>(() =>
    initialFields && initialFields.length > 0
      ? [...initialFields]
      : affectedFields.map((key) => ({ key, label: key, decision, text: '' })),
  );
  const [expandedPass, setExpandedPass] = useState<Record<string, boolean>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const curBlockCount = fields.filter((f) => f.decision === 'BLOCK').length;
  const curWarnCount = fields.filter((f) => f.decision === 'WARN').length;
  const allPassed = fields.length > 0 ? curBlockCount === 0 && curWarnCount === 0 : decision === 'PASS';
  const combinedText = fields.map((f) => `${f.label}：${f.text}`).join('\n\n');

  async function rewriteField(targetKey: string | 'ALL') {
    setBusyKey(targetKey);
    setErrorMsg(null);
    try {
      const targetFields = targetKey === 'ALL' ? fields.filter((f) => f.decision !== 'PASS') : fields.filter((f) => f.key === targetKey);
      const res = (await dispatch({
        kind: 'DIRECT_API',
        handlerKey: 'compliance.rewrite',
        payload: {
          fields: targetFields.map((f) => ({ key: f.key, text: f.text })),
          ...(channel ? { channel } : {}),
          ...(industry ? { industry } : {}),
        },
      })) as
        | {
            readonly rewritten?: Readonly<Record<string, string>>;
            readonly fieldDecisions?: Readonly<Record<string, 'PASS' | 'WARN' | 'BLOCK'>>;
            readonly fieldAnnotations?: Readonly<Record<string, readonly ComplianceAnnotationItem[]>>;
          }
        | undefined;

      if (res?.rewritten) {
        setFields((prev) =>
          prev.map((f) => {
            const nextText = res.rewritten?.[f.key];
            if (nextText === undefined) return f;
            // 933：严格按后端真实复检结果更新字段态，严禁硬编码 PASS 造成反导流假绿标
            const nextDecision = res.fieldDecisions?.[f.key] ?? 'PASS';
            const nextAnnotations = res.fieldAnnotations?.[f.key] ?? [];
            return { ...f, text: nextText, decision: nextDecision, annotations: nextAnnotations };
          }),
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '合规改写失败，请稍后重试');
    } finally {
      setBusyKey(null);
    }
  }

  async function recheckField(key: string, text: string) {
    setBusyKey(`check:${key}`);
    setErrorMsg(null);
    try {
      const res = (await dispatch({
        kind: 'DIRECT_API',
        handlerKey: 'compliance.check',
        payload: {
          key,
          text,
          ...(channel ? { channel } : {}),
          ...(industry ? { industry } : {}),
        },
      })) as { readonly decision?: 'PASS' | 'WARN' | 'BLOCK'; readonly annotations?: readonly ComplianceAnnotationItem[] } | undefined;
      if (res?.decision) {
        setFields((prev) =>
          prev.map((f) =>
            f.key === key ? { ...f, decision: res.decision!, annotations: res.annotations ?? [] } : f,
          ),
        );
      }
    } catch {
      // 失焦复检失败不打断输入
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title="合规检测与原位改写"
      className={className}
      headerExtra={
        allPassed ? (
          <StatusBadge tone="green">全部字段合规通过</StatusBadge>
        ) : (
          <div className="flex items-center gap-1.5">
            {curBlockCount > 0 || blockCount > 0 ? (
              <StatusBadge tone="red">{curBlockCount || blockCount} 项拦截</StatusBadge>
            ) : null}
            {curWarnCount > 0 || warnCount > 0 ? (
              <StatusBadge tone="orange">{curWarnCount || warnCount} 项建议优化</StatusBadge>
            ) : null}
          </div>
        )
      }
      footerActions={
        allPassed ? (
          <>
            <LiquidActionButton
              label="复制改写后全文"
              variant="secondary"
              action={{ kind: 'LOCAL_UI', op: 'copy', payload: combinedText }}
            />
            <LiquidActionButton
              label="按此版本继续执行"
              variant="primary"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'compliance_continue_with_rewritten',
                readableIntent: '已按合规通过版本继续执行',
                formValues: Object.fromEntries(fields.map((f) => [f.key, f.text])),
              }}
            />
          </>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busyKey !== null}
            onClick={() => void rewriteField('ALL')}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            {busyKey === 'ALL' ? 'AI 改写中…' : 'AI 一键改写全篇'}
          </Button>
        )
      }
    >
      {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

      <div className="divide-y divide-hairline">
        {fields.map((field) => {
          if (field.decision === 'PASS') {
            const isOpen = Boolean(expandedPass[field.key]);
            return (
              <div key={field.key} className="py-2.5 first:pt-0 last:pb-0">
                <div className="rounded-md bg-surface-subtle/60 px-3 py-2">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedPass((prev) => ({ ...prev, [field.key]: !prev[field.key] }))}
                    className="flex w-full items-center justify-between text-left text-label text-content focus-visible:outline-2 focus-visible:outline-brand"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                      <span className="font-medium">{field.label}</span>
                      <span className="text-label text-content-muted">· 合规通过</span>
                    </span>
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 text-content-muted" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-content-muted" aria-hidden="true" />
                    )}
                  </button>
                  {isOpen ? <p className="mt-2 whitespace-pre-wrap text-label text-content-muted">{field.text}</p> : null}
                </div>
              </div>
            );
          }

          return (
            <div key={field.key} className="space-y-2.5 py-3 first:pt-0 last:pb-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-label font-semibold text-content">{field.label}</span>
                  <StatusBadge tone={field.decision === 'BLOCK' ? 'red' : 'orange'}>
                    {field.decision === 'BLOCK' ? '触发拦截' : '建议优化'}
                  </StatusBadge>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busyKey !== null}
                  onClick={() => void rewriteField(field.key)}
                >
                  {busyKey === field.key ? '改写中…' : 'AI 改写此项'}
                </Button>
              </div>
              {field.annotations && field.annotations.length > 0 ? (
                <ComplianceHighlightedText content={field.text} annotations={field.annotations} />
              ) : null}
              <Textarea
                aria-label={`编辑${field.label}`}
                rows={3}
                value={field.text}
                onChange={(e) =>
                  setFields((prev) => prev.map((f) => (f.key === field.key ? { ...f, text: e.target.value } : f)))
                }
                onBlur={(e) => void recheckField(field.key, e.target.value)}
              />
            </div>
          );
        })}
      </div>
    </LiquidSurfaceFrame>
  );
}
