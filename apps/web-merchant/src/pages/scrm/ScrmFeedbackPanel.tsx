import { Link } from 'react-router';
import { Button, EmptyState, InlineCallout, StatusBadge, Surface, Text, buttonVariants } from '@lingshu/ui';
import type { ScrmFeedbackInsightDto } from './scrm-nurture.api';

export interface ScrmFeedbackPanelProps {
  readonly scope: 'TOP3_READONLY' | 'FULL_WITH_FEEDBACK';
  readonly items: readonly ScrmFeedbackInsightDto[];
  readonly onIgnore: (id: string) => void;
  readonly onApply: (item: ScrmFeedbackInsightDto) => void;
}

/** 928 盲区与反哺列表子面板（从 ScrmNurtureTab 拆分以保持单文件精简） */
export function ScrmFeedbackPanel(props: ScrmFeedbackPanelProps) {
  return (
    <div className="flex flex-col gap-3">
      {props.scope === 'TOP3_READONLY' && (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label">
              轻量版仅支持预览前 3 条高频盲区，升级专业版可解锁全量分析与一键沉淀至知识库、品牌页及追爆选题。
            </Text>
            <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
              升级专业版
            </Link>
          </div>
        </InlineCallout>
      )}
      {props.items.length === 0 ? (
        <EmptyState
          title="近 7 天暂无高频盲区或流失抗拒点"
          description="当私域微信客服出现高频转人工提问或线索池标记流失原因时，系统将自动聚类并建议反哺方案。"
        />
      ) : (
        <div className="flex flex-col gap-2">
          {props.items.map((item) => (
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
                    <Text size="label" tone="muted">
                      推荐导购：{item.submittedByName}
                    </Text>
                  )}
                  {item.maskedSampleQuotesJson[0] && (
                    <Text size="label" tone="muted" className="break-words line-clamp-2">
                      客户原声：{item.maskedSampleQuotesJson[0]}
                    </Text>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {item.status === 'FEEDBACK_APPLIED' ? (
                    <StatusBadge tone="green">已反哺</StatusBadge>
                  ) : item.status === 'IGNORED' ? (
                    <StatusBadge tone="gray">已忽略</StatusBadge>
                  ) : props.scope === 'FULL_WITH_FEEDBACK' ? (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => props.onIgnore(item.id)}>
                        忽略
                      </Button>
                      <Button variant="primary" size="sm" onClick={() => props.onApply(item)}>
                        一键反哺
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            </Surface>
          ))}
        </div>
      )}
    </div>
  );
}
