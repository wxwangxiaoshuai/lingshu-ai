import { HelpCircle } from 'lucide-react';
import { Button } from './button.js';
import { Text } from './primitives.js';
import { cn } from './utils/cn.js';

export interface CockpitRoiActionHighlight {
  readonly label: string;
  readonly count: number;
  readonly unit: string;
}

export interface CockpitRoiStripProps {
  readonly savedHours: number;
  readonly actionHighlights: readonly CockpitRoiActionHighlight[];
  readonly creditConsumedPoints?: number;
  readonly isPartialStoreCost?: boolean;
  readonly onOpenFormula: () => void;
  readonly className?: string;
}

/** 经营驾驶舱一行式 AI 省人 ROI 透明战绩条（运营角色不传积分时自动收敛隐藏） */
export function CockpitRoiStrip({
  savedHours,
  actionHighlights,
  creditConsumedPoints,
  isPartialStoreCost = false,
  onOpenFormula,
  className,
}: CockpitRoiStripProps) {
  const summaryParts = actionHighlights
    .filter((item) => item.count > 0)
    .slice(0, 3)
    .map((item) => `${item.label} ${item.count.toLocaleString()} ${item.unit}`);

  return (
    <section className={cn('cockpit-roi-strip', className)} aria-label="AI 省人战绩">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Text size="label" weight="semibold">
          AI 省人战绩
        </Text>
        <Text size="label" tone="muted">
          累计节省人工约
        </Text>
        <span className="cockpit-roi-hours">{savedHours.toFixed(1)} 小时</span>
        {summaryParts.length > 0 ? (
          <Text size="label" tone="muted">
            （{summaryParts.join(' · ')}）
          </Text>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {typeof creditConsumedPoints === 'number' ? (
          <Text size="label" tone="muted" mono>
            同期消耗 {creditConsumedPoints.toLocaleString()} 积分
            {isPartialStoreCost ? '（仅本店可归属消耗）' : ''}
          </Text>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenFormula}
        >
          <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          <span>折算公式</span>
        </Button>
      </div>
    </section>
  );
}
