import { useState, type ChangeEvent } from 'react';
import type { LegalContractFinding, VerifiedLegalCitation } from '@lingshu/shared';
import { Check, ChevronDown, ChevronUp, Edit3, EyeOff, MessageSquareText, RotateCcw } from 'lucide-react';
import { Button } from '../button.js';
import { Textarea } from '../textarea.js';
import { StatusBadge, type TagTone } from '../tag.js';
import { InlineSource, SourceScope } from '../ai/inline-source.js';
import type { InlineCitationEntry } from '../ai/ai-markdown.js';
import { cn } from '../utils/cn.js';

export interface LegalFindingCardProps {
  readonly finding: LegalContractFinding;
  readonly citations: readonly VerifiedLegalCitation[];
  readonly active?: boolean;
  /** 仅当存在显式次数上限时传入；缺省为按量计费无限次追问 */
  readonly followupRemaining?: number;
  readonly onSelect?: () => void;
  readonly onDecision: (action: 'ACCEPT' | 'UNDO' | 'EDIT' | 'IGNORE', editedText?: string) => void;
  readonly onFollowup?: (question: string) => Promise<{ candidateText: string; diffSummary: string } | null>;
  readonly onInspectCitation?: (key: string) => void;
  readonly className?: string;
}

const SEVERITY_META: Record<LegalContractFinding['severity'], { label: string; tone: TagTone }> = {
  REDLINE: { label: '红线必改', tone: 'red' },
  NEGOTIABLE: { label: '可谈筹码', tone: 'orange' },
  MISSING: { label: '缺失条款', tone: 'green' },
};

const QUICK_PROMPTS = ['对方不同意怎么折中？', '请改得更委婉好谈一点'] as const;

/**
 * 905 合同右栏风险批注与协同改稿卡（渐进披露：默认清爽呈现，追问/微调/话术原位展开）
 */
export function LegalFindingCard({
  finding,
  citations,
  active = false,
  followupRemaining,
  onSelect,
  onDecision,
  onFollowup,
  onInspectCitation,
  className,
}: LegalFindingCardProps) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(finding.editedText || finding.suggestedText);
  const [showScript, setShowScript] = useState(false);
  const [showFollowup, setShowFollowup] = useState(false);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [candidate, setCandidate] = useState<{ candidateText: string; diffSummary: string } | null>(null);

  const meta = SEVERITY_META[finding.severity];
  const isApplied = finding.decision === 'ACCEPTED' || finding.decision === 'EDITED';
  const isIgnored = finding.decision === 'IGNORED';

  const citationEntries: InlineCitationEntry[] = [];
  finding.citationKeys.forEach((key, idx) => {
    const hit = citations.find((c) => c.key === key);
    if (!hit) return;
    citationEntries.push({
      kind: hit.kind,
      index: idx + 1,
      key: hit.key,
      shortLabel: hit.badgeLabel,
      title: hit.title,
      meta: [hit.authority, hit.effectiveDate].filter(Boolean).join(' · ') || undefined,
      snippet: hit.excerpt,
      verifiedEffective: hit.kind === 'law' && hit.effectiveStatus === 'EFFECTIVE',
    });
  });

  const followupExhausted = followupRemaining !== undefined && followupRemaining <= 0;

  async function handleAsk(prompt: string) {
    if (!onFollowup || !prompt.trim() || asking || followupExhausted) return;
    setAsking(true);
    try {
      const res = await onFollowup(prompt.trim());
      if (res) {
        setCandidate(res);
        setQuestion('');
      }
    } finally {
      setAsking(false);
    }
  }

  return (
    <article
      data-active={active ? 'true' : undefined}
      data-ignored={isIgnored ? 'true' : undefined}
      className={cn('legal-finding-card p-3.5 space-y-2.5', className)}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={onSelect}
          className="flex flex-wrap items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded-sm"
        >
          <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
          <h4 className="text-body font-semibold text-content">{finding.title}</h4>
          {finding.evidenceLevel === 'PRACTICE_SUGGESTION' && (
            <StatusBadge tone="gray">实务谈判建议</StatusBadge>
          )}
        </button>
        {isApplied && <StatusBadge tone="blue">已采纳</StatusBadge>}
        {isIgnored && <StatusBadge tone="gray">已忽略</StatusBadge>}
      </div>

      {!isIgnored && (
        <>
          <p className="text-label leading-relaxed text-content-muted">
            {finding.explanation}
            {citationEntries.length > 0 && (
              <span className="ml-1 inline-flex flex-wrap items-center gap-1 align-middle">
                <SourceScope inspect={onInspectCitation}>
                  {citationEntries.map((entry) => (
                    <InlineSource key={entry.key} entry={entry} selected={false} />
                  ))}
                </SourceScope>
              </span>
            )}
          </p>

          {editing ? (
            <div className="space-y-2">
              <Textarea
                aria-label="编辑建议修改表述"
                value={draftText}
                onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setDraftText(e.target.value)}
                rows={3}
              />
              <div className="flex items-center justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onDecision('EDIT', draftText);
                    setEditing(false);
                  }}
                >
                  保存修改
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-control bg-workspace px-3 py-2 text-label text-content">
              <span className="font-medium text-content-muted">建议改为：</span>
              {finding.decision === 'EDITED' && finding.editedText
                ? finding.editedText
                : finding.suggestedText}
            </div>
          )}

          {finding.negotiationScript && (
            <div>
              <Button
                variant="text"
                size="sm"
                onClick={() => setShowScript((v) => !v)}
                aria-expanded={showScript}
              >
                {showScript ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                谈判沟通参考话术
              </Button>
              {showScript && (
                <p className="mt-1 rounded-control bg-workspace px-3 py-2 text-label text-content-muted">
                  “{finding.negotiationScript}”
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {isApplied ? (
              <Button variant="secondary" size="sm" onClick={() => onDecision('UNDO')}>
                <RotateCcw size={13} aria-hidden="true" />
                撤销采纳
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={() => onDecision('ACCEPT')}>
                <Check size={13} aria-hidden="true" />
                采纳修改
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setDraftText(finding.editedText || finding.suggestedText);
                setEditing(true);
              }}
            >
              <Edit3 size={13} aria-hidden="true" />
              微调
            </Button>
            {onFollowup && (
              <Button
                variant="ghost"
                size="sm"
                disabled={followupExhausted}
                onClick={() => setShowFollowup((v) => !v)}
              >
                <MessageSquareText size={13} aria-hidden="true" />
                {followupRemaining === undefined ? '追问这条（按量扣分）' : `追问这条（余 ${followupRemaining}）`}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => onDecision('IGNORE')}>
              <EyeOff size={13} aria-hidden="true" />
              忽略
            </Button>
          </div>

          {showFollowup && onFollowup && (
            <div className="space-y-2 border-t border-hairline pt-2.5">
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((q) => (
                  <Button
                    key={q}
                    variant="secondary"
                    size="sm"
                    disabled={asking || followupExhausted}
                    onClick={() => void handleAsk(q)}
                  >
                    {q}
                  </Button>
                ))}
              </div>
              <div className="flex items-end gap-2">
                <Textarea
                  aria-label="输入针对该条款的追问"
                  placeholder="输入你的谈判顾虑或想换一种说法…"
                  value={question}
                  onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setQuestion(e.target.value)}
                  rows={2}
                />
                <Button
                  variant="primary"
                  size="sm"
                  disabled={asking || !question.trim() || followupExhausted}
                  onClick={() => void handleAsk(question)}
                >
                  {asking ? '生成中…' : '发送'}
                </Button>
              </div>
              {candidate && (
                <div className="space-y-1.5 rounded-control bg-workspace p-2.5 text-label">
                  <p className="font-medium text-content">{candidate.diffSummary}</p>
                  <p className="text-content-muted">{candidate.candidateText}</p>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setCandidate(null)}>
                      放弃
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        onDecision('EDIT', candidate.candidateText);
                        setCandidate(null);
                        setShowFollowup(false);
                      }}
                    >
                      应用新建议
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {isIgnored && (
        <div className="flex justify-end">
          <Button variant="text" size="sm" onClick={() => onDecision('UNDO')}>
            恢复关注
          </Button>
        </div>
      )}
    </article>
  );
}
