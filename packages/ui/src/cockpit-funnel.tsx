import { Text } from './primitives.js';
import { cn } from './utils/cn.js';

export interface CockpitPublicVoiceItem {
  readonly key: string;
  readonly label: string;
  readonly valueText: string;
  readonly available: boolean;
}

export interface CockpitFunnelStage {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly conversionPct: number | null;
  readonly colorIndex: 1 | 2 | 4 | 5;
}

export interface CockpitFunnelProps {
  readonly publicVoiceItems: readonly CockpitPublicVoiceItem[];
  readonly stages: readonly CockpitFunnelStage[];
  readonly onStageClick?: (stageKey: string) => void;
  readonly className?: string;
}

const STAGE_COLOR_VAR: Record<CockpitFunnelStage['colorIndex'], string> = {
  1: 'var(--color-dataviz-1)',
  2: 'var(--color-dataviz-2)',
  4: 'var(--color-dataviz-4)',
  5: 'var(--color-dataviz-5)',
};

/** 经营驾驶舱公域声量前置条 + 4 阶同源单调转化漏斗 */
export function CockpitFunnel({
  publicVoiceItems,
  stages,
  onStageClick,
  className,
}: CockpitFunnelProps) {
  const maxCount = Math.max(1, stages[0]?.count ?? 0);

  return (
    <div className={cn('space-y-3', className)}>
      {publicVoiceItems.length > 0 ? (
        <div className="cockpit-voice-strip" aria-label="公域声量前置概览">
          {publicVoiceItems.map((item) => (
            <div key={item.key} className="min-w-0">
              <Text size="label" tone="muted" as="div">
                {item.label}
              </Text>
              <div className="cockpit-voice-value">
                {item.available ? item.valueText : '数据接入中'}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="cockpit-funnel-list" role="list" aria-label="全域获客转化漏斗">
        {stages.map((stage) => {
          const widthPct = stage.count > 0 ? Math.max(6, Math.round((stage.count / maxCount) * 100)) : 0;
          const pctSuffix =
            stage.conversionPct !== null ? ` (${stage.conversionPct.toFixed(0)}%)` : '';
          return (
            <div key={stage.key} role="listitem">
              <button
                type="button"
                className="cockpit-funnel-step"
                onClick={() => onStageClick?.(stage.key)}
                aria-label={`${stage.label} ${stage.count.toLocaleString()} 条${pctSuffix}，点击查看明细`}
              >
                <Text size="label" tone="default" className="truncate">
                  {stage.label}
                </Text>
                <div className="cockpit-funnel-track" aria-hidden="true">
                  <div
                    className="cockpit-funnel-fill"
                    style={{
                      width: `${widthPct}%`,
                      backgroundColor: STAGE_COLOR_VAR[stage.colorIndex],
                    }}
                  />
                </div>
                <span className="cockpit-mono text-right text-label font-medium">
                  {stage.count.toLocaleString()}
                  {pctSuffix}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
