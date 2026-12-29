import { useState } from 'react';
import type { LegalOffPaperPitfall } from '@lingshu/shared';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { cn } from '../utils/cn.js';

export interface OffPaperPitfallStripProps {
  readonly pitfalls: readonly LegalOffPaperPitfall[];
  readonly className?: string;
}

/**
 * 905 纸面外三大防坑紧凑警示条（空白待填项 / 缺失附件 / 私户异名收款预警）
 * 仅当检出问题时渲染，默认单行摘要不占首屏，点击展开核对明细。
 */
export function OffPaperPitfallStrip({ pitfalls, className }: OffPaperPitfallStripProps) {
  const [expanded, setExpanded] = useState(false);
  if (pitfalls.length === 0) return null;

  const hasHigh = pitfalls.some((p) => p.severity === 'HIGH');

  return (
    <section
      data-severity={hasHigh ? 'HIGH' : 'MEDIUM'}
      className={cn('legal-pitfall-strip px-4 py-2.5', className)}
      aria-label="纸面外防坑预警"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangle size={15} className="shrink-0 text-danger" aria-hidden="true" />
          <span className="text-label font-semibold text-content">
            纸面外防坑提示（{pitfalls.length} 项）
          </span>
          <span className="truncate text-label text-content-muted">
            {pitfalls.map((p) => p.title).join(' · ')}
          </span>
        </div>
        <Button
          variant="text"
          size="sm"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          {expanded ? '收起明细' : '展开核对'}
        </Button>
      </div>

      {expanded && (
        <ul className="mt-2.5 space-y-2 border-t border-hairline pt-2.5">
          {pitfalls.map((p) => (
            <li key={p.id} className="flex items-start gap-2 text-label">
              <StatusBadge tone={p.severity === 'HIGH' ? 'red' : 'orange'}>
                {p.severity === 'HIGH' ? '高危' : '核对'}
              </StatusBadge>
              <div className="min-w-0">
                <p className="font-medium text-content">{p.title}</p>
                <p className="text-content-muted">{p.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
