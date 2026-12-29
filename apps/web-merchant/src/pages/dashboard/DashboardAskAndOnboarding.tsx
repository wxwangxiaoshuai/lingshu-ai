import {
  DASHBOARD_PIN_MAX_COUNT,
  type DashboardAskResultDto,
  type DashboardOnboardingStepDto,
} from '@lingshu/shared';
import {
  Button,
  CockpitOnboardingGrid,
  LiquidSurfaceFrame,
  StatusBadge,
  Text,
  type CockpitStepArtKind,
} from '@lingshu/ui';
import { Pin, Sparkles } from 'lucide-react';
import { DashboardPayloadRenderer } from './DashboardPayloadRenderer';

export interface DashboardAskResultSlotProps {
  readonly question: string;
  readonly result: DashboardAskResultDto;
  readonly pinCount: number;
  readonly pinning: boolean;
  readonly onPin: () => void;
  readonly onSelectSuggestion: (text: string) => void;
  readonly onContinueInWorkbench: (prompt: string) => void;
  readonly onDismiss: () => void;
}

/** 问数即生视图原位结果插槽（复用 LiquidSurfaceFrame） */
export function DashboardAskResultSlot({
  question,
  result,
  pinCount,
  pinning,
  onPin,
  onSelectSuggestion,
  onContinueInWorkbench,
  onDismiss,
}: DashboardAskResultSlotProps) {
  const canPinMore = pinCount < DASHBOARD_PIN_MAX_COUNT;
  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={result.title ?? '智能问数分析结果'}
      headerExtra={
        <StatusBadge tone={result.status === 'OK' ? 'blue' : 'orange'}>
          消耗 {result.consumedPoints} 积分
        </StatusBadge>
      }
      footerActions={
        <>
          {result.status === 'OK' && result.canPin ? (
            <Button
              type="button"
              size="sm"
              variant="primary"
              loading={pinning}
              disabled={!canPinMore}
              onClick={onPin}
            >
              <Pin className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {canPinMore
                  ? `固定到驾驶舱（${pinCount}/${DASHBOARD_PIN_MAX_COUNT}）`
                  : '固定视角已满（3/3）'}
              </span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              onContinueInWorkbench(`继续深入分析：${question}。当前结论：${result.summary}`)
            }
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>带入总管家继续办</span>
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
            收起
          </Button>
        </>
      }
    >
      <Text size="label" tone="muted" as="p">
        {result.summary}
      </Text>
      {result.payload ? (
        <DashboardPayloadRenderer
          payload={result.payload}
          ariaLabel={result.title ?? '智能问数视图'}
        />
      ) : null}
      {result.suggestions && result.suggestions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {result.suggestions.map((s) => (
            <Button
              key={s}
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onSelectSuggestion(s)}
            >
              {s}
            </Button>
          ))}
        </div>
      ) : null}
    </LiquidSurfaceFrame>
  );
}

export interface DashboardOnboardingPanelProps {
  readonly steps: readonly DashboardOnboardingStepDto[];
  readonly onNavigate: (path: string) => void;
  readonly onContinueInWorkbench: (prompt: string) => void;
}

const STEP_ART_MAP: Record<DashboardOnboardingStepDto['key'], CockpitStepArtKind> = {
  CONNECT_CHANNEL: 'connect',
  FIRST_LEAD_OR_CONTENT: 'engine',
  ENABLE_BRIEF: 'brief',
};

/** 冷启动 3 列精雕起步画布（定制瓷釉科技插画 + 仅当前一步高亮，零框套框） */
export function DashboardOnboardingPanel({
  steps,
  onNavigate,
  onContinueInWorkbench,
}: DashboardOnboardingPanelProps) {
  const doneCount = steps.filter((s) => s.completed).length;
  const firstPendingIndex = steps.findIndex((s) => !s.completed);

  return (
    <CockpitOnboardingGrid
      title="3 步点亮你的 AI 经营驾驶舱"
      subtitle="完成基础连接后，实时漏斗、AI 省人战绩与异常雷达将自动激活"
      progressText={`已完成 ${doneCount} / ${steps.length}`}
      items={steps.map((step, idx) => ({
        key: step.key,
        indexLabel: `0${idx + 1}`,
        artKind: STEP_ART_MAP[step.key] ?? 'connect',
        title: step.title,
        description: step.description,
        ctaLabel: step.ctaLabel,
        completed: step.completed,
        isCurrent: idx === firstPendingIndex,
        onClick: () => {
          if (step.actionType === 'INSPECT_NAV' && step.targetPath) {
            onNavigate(step.targetPath);
            return;
          }
          onContinueInWorkbench(step.prefillPrompt ?? step.title);
        },
      }))}
    />
  );
}
