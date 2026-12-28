import { CheckCircle2, Sparkles } from 'lucide-react';
import { Button, Icon, Surface, Text } from '@lingshu/ui';
import type { GeoActionGuideItem, GeoTabKey } from './geo-page-helpers';

/** 顶部动态「建议先做」行动指引条（FR-03, BR-02） */
export function GeoActionGuideBar({
  guide,
  onNavigateTab,
}: {
  readonly guide: GeoActionGuideItem;
  readonly onNavigateTab: (tab: GeoTabKey) => void;
}) {
  const isSuccess = guide.tone === 'success';
  return (
    <Surface
      tone={isSuccess ? 'success' : 'selected'}
      radius="lg"
      border="hairline"
      padding="sm"
      className="flex flex-wrap items-center justify-between gap-3 px-4"
      role="status"
      aria-live="polite"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <Icon tone={isSuccess ? 'success' : 'brand'}>
          {isSuccess ? <CheckCircle2 aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
        </Icon>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <Text size="label" tone={isSuccess ? 'success' : 'brand'} weight="semibold">
            {isSuccess ? '经营状态良好' : '建议先做'}
          </Text>
          <Text size="body" tone="default">
            {guide.message}
          </Text>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {guide.secondaryLabel && guide.secondaryTab ? (
          <Button variant="text" size="sm" onClick={() => onNavigateTab(guide.secondaryTab!)}>
            {guide.secondaryLabel}
          </Button>
        ) : null}
        <Button variant={isSuccess ? 'secondary' : 'primary'} size="sm" onClick={() => onNavigateTab(guide.targetTab)}>
          {guide.primaryLabel}
        </Button>
      </div>
    </Surface>
  );
}
