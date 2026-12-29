import type { LegalContractFinding, LegalFindingSeverity } from '@lingshu/shared';
import { cn } from '../utils/cn.js';

export interface ContractRedlineClauseProps {
  readonly clauseId: string;
  readonly heading?: string;
  readonly text: string;
  readonly finding?: LegalContractFinding;
  readonly active?: boolean;
  readonly onSelect?: (clauseId: string) => void;
  readonly className?: string;
}

/**
 * 905 合同左栏 Redline 条款渲染器：
 * - 无风险条款保持纯白干净排版；
 * - 命中风险条款左侧带 2px 语义竖条；
 * - 采纳/微调后在原位平滑呈现柔和删除线 + 明亮科技蓝替换文；
 * - 缺失条款以浅绿虚线块原位插入。
 */
export function ContractRedlineClause({
  clauseId,
  heading,
  text,
  finding,
  active = false,
  onSelect,
  className,
}: ContractRedlineClauseProps) {
  const severity: LegalFindingSeverity | undefined = finding?.severity;
  const isApplied = finding?.decision === 'ACCEPTED' || finding?.decision === 'EDITED';
  const finalText =
    finding?.decision === 'EDITED' && finding.editedText
      ? finding.editedText
      : finding?.suggestedText;

  return (
    <div
      id={`clause-${clauseId}`}
      role={finding ? 'button' : undefined}
      tabIndex={finding ? 0 : undefined}
      data-severity={severity}
      data-active={active ? 'true' : undefined}
      onClick={() => finding && onSelect?.(clauseId)}
      onKeyDown={(e) => {
        if (finding && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onSelect?.(clauseId);
        }
      }}
      className={cn(
        'legal-redline-clause px-3 py-2 text-body leading-relaxed text-content',
        finding && 'cursor-pointer focus-visible:outline-2 focus-visible:outline-focus',
        className,
      )}
    >
      {heading && <span className="mr-1.5 font-semibold text-content">{heading}</span>}
      {severity === 'MISSING' ? (
        <span className="legal-redline-ins">
          {isApplied ? finalText : `【建议补充】${finding?.suggestedText ?? text}`}
        </span>
      ) : isApplied && finalText ? (
        <span>
          <span className="legal-redline-del">{text}</span>{' '}
          <span className="legal-redline-ins">{finalText}</span>
        </span>
      ) : (
        <span>{text}</span>
      )}
    </div>
  );
}
