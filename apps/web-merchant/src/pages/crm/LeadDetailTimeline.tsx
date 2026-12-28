import { useState } from 'react';
import { Link } from 'react-router';
import type { LeadDetailDto } from '@lingshu/shared';
import { Button, Divider, Heading, StatusBadge, Surface, Text, buttonVariants } from '@lingshu/ui';
import { ChevronDown, ChevronRight } from 'lucide-react';

export interface LeadDetailTimelineProps {
  readonly detail: LeadDetailDto;
  readonly onCloseModal: () => void;
}

export function LeadDetailTimeline({ detail, onCloseModal }: LeadDetailTimelineProps) {
  const [touchpointsOpen, setTouchpointsOpen] = useState(false);

  return (
    <div className="space-y-4">
      <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-2">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-0.5">
            <Text size="label" tone="muted" as="div">首次获客来源</Text>
            <Text size="body" weight="medium" as="div">{detail.firstTouchChannelLabel}</Text>
            {detail.firstTouchObjectName ? (
              <Text size="label" tone="muted" as="div">{detail.firstTouchObjectName}</Text>
            ) : null}
          </div>
          <div className="space-y-0.5">
            <Text size="label" tone="muted" as="div">最近一次互动（累计 {detail.touchpointCount} 次）</Text>
            <Text size="body" weight="medium" as="div">{detail.lastTouchChannelLabel}</Text>
            {detail.lastTouchIntentTag ? (
              <Text size="label" tone="muted" as="div">意向词：{detail.lastTouchIntentTag}</Text>
            ) : null}
          </div>
        </div>
        {detail.touchpoints.length > 0 ? (
          <div>
            <Button
              variant="text"
              size="sm"
              aria-expanded={touchpointsOpen}
              onClick={() => setTouchpointsOpen((v) => !v)}
            >
              {touchpointsOpen ? (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              查看全部 {detail.touchpoints.length} 次互动明细
            </Button>
            {touchpointsOpen ? (
              <div className="mt-2 space-y-1.5">
                {detail.touchpoints.map((tp) => (
                  <Surface
                    key={tp.id}
                    tone="subtle"
                    border="hairline"
                    radius="sm"
                    padding="sm"
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Text size="label" weight="medium">{tp.sourceChannelLabel}</Text>
                      {tp.intentTag ? <Text size="label" tone="muted">{tp.intentTag}</Text> : null}
                    </div>
                    <Text size="label" tone="muted" mono>
                      {new Date(tp.touchedAt).toLocaleString('zh-CN')}
                    </Text>
                  </Surface>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </Surface>

      <Divider />

      <div className="space-y-2">
        <Heading level={4} size="section">跟进与承接记录（{detail.activities.length}）</Heading>
        {detail.activities.length === 0 ? (
          <Text size="label" tone="muted">暂无跟进或承接记录</Text>
        ) : (
          <div className="space-y-2">
            {detail.activities.map((act) => {
              const isWecomWakeup =
                act.activityType === 'WECOM_WAKEUP_SENT' || act.activityType === 'WECOM_WAKEUP_REPLIED';
              return (
                <Surface key={act.id} tone="plain" border="hairline" radius="sm" padding="sm" className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Text size="label" weight="medium">{act.actorName}</Text>
                      {isWecomWakeup ? (
                        <StatusBadge tone={act.activityType === 'WECOM_WAKEUP_REPLIED' ? 'green' : 'blue'}>
                          {act.activityType === 'WECOM_WAKEUP_REPLIED' ? '私域唤醒回聊' : '私域沉默唤醒'}
                        </StatusBadge>
                      ) : null}
                    </div>
                    <Text size="label" tone="muted" mono>
                      {new Date(act.createdAt).toLocaleString('zh-CN')}
                    </Text>
                  </div>
                  <Text size="body" as="p">{act.summary}</Text>
                  {isWecomWakeup ? (
                    <div className="pt-1">
                      <Link
                        to="/scrm?tab=nurture&view=wakeup"
                        onClick={onCloseModal}
                        className={buttonVariants({ variant: 'text', size: 'sm' })}
                      >
                        查看养熟回执
                      </Link>
                    </div>
                  ) : null}
                </Surface>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
