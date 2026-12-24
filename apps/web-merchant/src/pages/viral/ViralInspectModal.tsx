import { VIRAL_CONTENT_FORMAT_LABELS, VIRAL_PLATFORM_LABELS, type ViralPlatform } from '@lingshu/shared';
import { Modal, Surface, Text, ViralButton } from '@lingshu/ui';
import type { ViralRadarItemView } from '../../api/viral';
import { radarInsight, radarMetricText, radarNarrativeLine, radarOpeningLine, radarSourceMeta } from './viral-page-helpers';

export interface ViralInspectModalProps {
  readonly item: ViralRadarItemView | null;
  readonly coverUrl?: string | null;
  readonly chaseDisabled: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onStartChase: (item: ViralRadarItemView) => void;
}

/** 雷达封面拆解弹窗：封面、开场、叙事顺序与一键追爆 */
export function ViralInspectModal(props: ViralInspectModalProps) {
  const item = props.item;
  return (
    <Modal
      open={Boolean(item)}
      onOpenChange={props.onOpenChange}
      title="爆款拆解"
      appearance="viral"
      footer={
        item ? (
          <ViralButton variant="primary" disabled={props.chaseDisabled} onClick={() => props.onStartChase(item)}>
            一键追爆
          </ViralButton>
        ) : null
      }
    >
      {item ? (
        <div className="flex flex-col gap-3">
          {props.coverUrl ? (
            <img src={props.coverUrl} alt="" width={640} height={180} className="h-40 w-full object-cover" />
          ) : (
            <Surface tone="subtle" radius="lg" className="h-40 w-full" />
          )}
          <Text weight="medium">{item.title}</Text>
          <Text size="label" tone="muted">
            {VIRAL_PLATFORM_LABELS[item.platform as ViralPlatform] ?? item.platform} · {radarSourceMeta(item)} ·{' '}
            {radarMetricText(item)}
          </Text>
          <Surface tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-wrap items-start gap-2">
            <Text as="span" weight="medium">
              开场
            </Text>
            <Text size="label">{radarOpeningLine(item)}</Text>
          </Surface>
          <Surface tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-wrap items-start gap-2">
            <Text as="span" weight="medium">
              叙事顺序
            </Text>
            <Text size="label">{radarNarrativeLine(item)}</Text>
          </Surface>
          <Text size="label">{radarInsight(item)}</Text>
          <Text size="label" tone="muted">
            建议形态：{VIRAL_CONTENT_FORMAT_LABELS[item.recommendedFormat]}
          </Text>
        </div>
      ) : null}
    </Modal>
  );
}
