import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button, EmptyState, InlineCallout, SelectInput, StatusBadge, Surface, Text, buttonVariants, linkClassName } from '@lingshu/ui';
import type { ScrmFeedbackInsightDto } from './scrm-nurture.api';

export interface ScrmFeedbackPanelProps {
  readonly scope: 'TOP3_READONLY' | 'FULL_WITH_FEEDBACK';
  readonly windowDays: 7 | 30;
  readonly items: readonly ScrmFeedbackInsightDto[];
  readonly onWindowDaysChange: (days: 7 | 30) => void;
  readonly onIgnore: (id: string) => void;
  readonly onApply: (item: ScrmFeedbackInsightDto) => void;
}

/** 盲区与反哺列表：支持 7/30 天切换、类型筛选、已反哺产物直达链接 */
export function ScrmFeedbackPanel(props: ScrmFeedbackPanelProps) {
  const [kindFilter, setKindFilter] = useState('ALL');

  const visibleItems = useMemo(
    () => props.items.filter((i) => kindFilter === 'ALL' || i.kind === kindFilter),
    [props.items, kindFilter],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5" role="group" aria-label="统计周期">
          {([7, 30] as const).map((days) => (
            <Button
              key={days}
              variant={props.windowDays === days ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={props.windowDays === days}
              onClick={() => props.onWindowDaysChange(days)}
            >
              近 {days} 天
            </Button>
          ))}
        </div>
        <SelectInput
          aria-label="按洞察类型筛选"
          value={kindFilter}
          onValueChange={setKindFilter}
          options={[
            { value: 'ALL', label: '全部洞察类型' },
            { value: 'KF_BLIND_SPOT', label: '高频未答盲区' },
            { value: 'SIDEBAR_QA_CANDIDATE', label: '侧边栏推荐' },
            { value: 'LOST_OBJECTION', label: '流失抗拒点' },
          ]}
        />
      </div>

      {props.scope === 'TOP3_READONLY' && (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label">
              轻量获客组仅支持预览前 3 条高频盲区，升级全能增长小队可解锁全量分析与一键沉淀至知识库、品牌页及追爆选题。
            </Text>
            <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
              升级全能增长小队
            </Link>
          </div>
        </InlineCallout>
      )}

      {visibleItems.length === 0 ? (
        <EmptyState
          title={`近 ${props.windowDays} 天暂无匹配的盲区或流失抗拒点`}
          description="当私域微信客服出现高频转人工提问或线索池标记流失原因时，系统将自动聚类并建议反哺方案。"
        />
      ) : (
        <div className="flex flex-col gap-2">
          {visibleItems.map((item) => {
            const appliedLink = Object.values(item.appliedTargetsJson ?? {})[0]?.deepLink;
            return (
              <Surface key={item.id} tone="plain" radius="lg" border="hairline" padding="md">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusBadge
                        tone={
                          item.kind === 'KF_BLIND_SPOT'
                            ? 'orange'
                            : item.kind === 'SIDEBAR_QA_CANDIDATE'
                              ? 'blue'
                              : 'gray'
                        }
                      >
                        {item.kind === 'KF_BLIND_SPOT'
                          ? '高频未答盲区'
                          : item.kind === 'SIDEBAR_QA_CANDIDATE'
                            ? '侧边栏推荐'
                            : '流失抗拒点'}
                      </StatusBadge>
                      <Text size="body" weight="semibold" truncate>{item.title}</Text>
                      <Text size="label" tone="muted" mono className="shrink-0">命中 {item.hitCount} 次</Text>
                    </div>
                    {item.submittedByName && (
                      <Text size="label" tone="muted">推荐导购：{item.submittedByName}</Text>
                    )}
                    {item.maskedSampleQuotesJson[0] && (
                      <Text size="label" tone="muted" className="break-words line-clamp-2">
                        客户原声：{item.maskedSampleQuotesJson[0]}
                      </Text>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {item.status === 'FEEDBACK_APPLIED' ? (
                      <div className="flex items-center gap-2">
                        <StatusBadge tone="green">已反哺</StatusBadge>
                        {appliedLink ? (
                          <Link to={appliedLink} className={linkClassName()}>
                            查看产物 <span aria-hidden="true">↗</span>
                          </Link>
                        ) : null}
                      </div>
                    ) : item.status === 'IGNORED' ? (
                      <StatusBadge tone="gray">已忽略</StatusBadge>
                    ) : props.scope === 'FULL_WITH_FEEDBACK' ? (
                      <>
                        <Button variant="ghost" size="sm" onClick={() => props.onIgnore(item.id)}>忽略</Button>
                        <Button variant="primary" size="sm" onClick={() => props.onApply(item)}>一键反哺</Button>
                      </>
                    ) : null}
                  </div>
                </div>
              </Surface>
            );
          })}
        </div>
      )}
    </div>
  );
}
