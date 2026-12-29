import { Sparkles } from 'lucide-react';
import type { FormEvent } from 'react';
import { Button } from '../button.js';
import { Text } from '../primitives.js';
import { cn } from '../utils/cn.js';

export interface CockpitAskDockProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly suggestions: readonly string[];
  readonly onSelectSuggestion: (text: string) => void;
  readonly loading?: boolean;
  readonly disabledReason?: string | null;
  readonly placeholder?: string;
  readonly className?: string;
}

/** 经营驾驶舱「问数即生视图」轻盈输入坞（纯明亮科技蓝主按钮 + 单层聚焦环） */
export function CockpitAskDock({
  value,
  onChange,
  onSubmit,
  suggestions,
  onSelectSuggestion,
  loading = false,
  disabledReason = null,
  placeholder = '问经营数据，直接生成图表（如：近 7 天各渠道线索转化排行）…',
  className,
}: CockpitAskDockProps) {
  const isDisabled = Boolean(disabledReason);
  const canSubmit = !isDisabled && !loading && value.trim().length >= 2;

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) onSubmit();
  };

  return (
    <form
      onSubmit={handleFormSubmit}
      className={cn('cockpit-ask-dock', className)}
      aria-label="智能问数分析"
    >
      <div className="cockpit-ask-row">
        <input
          type="text"
          name="dashboardQuestion"
          className="cockpit-ask-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label="输入经营分析问题"
          autoComplete="off"
          maxLength={200}
          disabled={isDisabled || loading}
        />
        <Button
          type="submit"
          variant="primary"
          size="md"
          loading={loading}
          disabled={!canSubmit}
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span>生成视图</span>
        </Button>
      </div>

      {disabledReason ? (
        <Text size="label" tone="muted" role="status" aria-live="polite">
          {disabledReason}
        </Text>
      ) : suggestions.length > 0 ? (
        <div className="cockpit-chip-row" role="group" aria-label="推荐分析问题">
          {suggestions.map((text) => (
            <button
              key={text}
              type="button"
              className="cockpit-chip"
              disabled={loading}
              onClick={() => onSelectSuggestion(text)}
            >
              {text}
            </button>
          ))}
        </div>
      ) : null}
    </form>
  );
}
