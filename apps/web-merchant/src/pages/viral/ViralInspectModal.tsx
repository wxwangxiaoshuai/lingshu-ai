import { VIRAL_CONTENT_FORMAT_LABELS, VIRAL_PLATFORM_LABELS, type ViralPlatform } from '@lingshu/shared';
import { ExternalLink } from 'lucide-react';
import { Modal, Surface, Text, ViralButton } from '@lingshu/ui';
import type { ViralRadarItemView } from '../../api/viral';
import {
  radarInsight,
  radarMetricText,
  radarNarrativeLine,
  radarOpeningLine,
  radarSourceMeta,
  safeExternalHttpUrl,
} from './viral-page-helpers';

export interface ViralInspectModalProps {
  readonly item: ViralRadarItemView | null;
  readonly coverUrl?: string | null;
  readonly chaseDisabled: boolean;
  readonly chaseLoading?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onStartChase: (item: ViralRadarItemView) => void;
}

/** 爆款拆解弹窗：展示真实封面、指标、拆解要点与安全外链 */
export function ViralInspectModal(props: ViralInspectModalProps) {
  const item = props.item;
  const safeUrl = safeExternalHttpUrl(item?.sourceUrl);

  return (
    <Modal
      open={Boolean(item)}
      onOpenChange={props.onOpenChange}
      title="爆款亮点拆解"
      appearance="viral"
      footer={
        item ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            {safeUrl ? (
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5"
              >
                <ExternalLink aria-hidden="true" />
                <Text as="span" size="label" weight="medium">
                  查看原作品
                </Text>
              </a>
            ) : (
              <span />
            )}
            <ViralButton
              variant="primary"
              loading={props.chaseLoading}
              disabled={props.chaseDisabled}
              onClick={() => props.onStartChase(item)}
            >
              一键照着做
            </ViralButton>
          </div>
        ) : null
      }
    >
      {item ? (
        <div className="flex flex-col gap-3">
          {props.coverUrl ? (
            <img src={props.coverUrl} alt="" width={640} height={180} className="h-44 w-full object-cover" />
          ) : (
            <Surface tone="subtle" radius="lg" className="h-36 w-full" />
          )}
          <Text weight="medium">{item.title}</Text>
          <Text size="label" tone="muted">
            {VIRAL_PLATFORM_LABELS[item.platform as ViralPlatform] ?? item.platform} · {radarSourceMeta(item)} ·{' '}
            {radarMetricText(item)}
          </Text>
          <Surface tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-col gap-1">
            <Text size="label" weight="medium">
              爆款看点与开场
            </Text>
            <Text size="label" tone="muted">
              {radarOpeningLine(item)}
            </Text>
          </Surface>
          <Surface tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-col gap-1">
            <Text size="label" weight="medium">
              推荐叙事节奏
            </Text>
            <Text size="label" tone="muted">
              {radarNarrativeLine(item)}
            </Text>
          </Surface>
          <Text size="label">{radarInsight(item)}</Text>
          <Text size="label" tone="muted">
            推荐改编形式：{VIRAL_CONTENT_FORMAT_LABELS[item.recommendedFormat]}
          </Text>
        </div>
      ) : null}
    </Modal>
  );
}
