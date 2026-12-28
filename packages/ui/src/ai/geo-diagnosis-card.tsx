import {
  GEO_PROBE_MODE_LABELS,
  type GeoDiagnosisCardProps,
} from '@lingshu/shared';
import { StatusBadge } from '../tag.js';
import { Text } from '../primitives.js';
import { A2uiListItem, A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface GeoDiagnosisCardComponentProps extends GeoDiagnosisCardProps {
  readonly readonlyMode?: boolean;
}

/** 对话流 A2UI 业务卡：AI 搜店体检报告（仅允许 INSPECT_NAV / AGENT_CONTINUE） */
function GeoDiagnosisCardInner({
  diagnosisId,
  mentionRatePct,
  validCount,
  probeMode,
  lostKeywords,
  previewAnchorPageId,
  previewAnchorUrl,
  upgradeHint,
  readonlyMode = false,
}: GeoDiagnosisCardComponentProps) {
  const modeLabel = GEO_PROBE_MODE_LABELS[probeMode] ?? 'AI 搜店查询';
  const hasNoValidResults = validCount === 0;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title="AI 搜店体检报告"
      headerExtra={
        <>
          <StatusBadge tone="gray">{modeLabel}</StatusBadge>
          <StatusBadge tone={hasNoValidResults ? 'orange' : mentionRatePct >= 50 ? 'green' : 'orange'}>
            AI 推荐比例 <span className="tabular-nums">{hasNoValidResults ? '暂缺有效结果' : `${mentionRatePct}%`}</span>
          </StatusBadge>
        </>
      }
      footerActions={
        <>
          <LiquidActionButton
            label="打开 AI 搜店主页"
            variant="link"
            className="mr-auto"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/geo' } }}
          />
          {previewAnchorUrl || previewAnchorPageId ? (
            <LiquidActionButton
              label="查看官方名片"
              variant="secondary"
              action={{
                kind: 'INSPECT_NAV',
                target: { modalKind: 'geo_anchor_preview', refId: previewAnchorPageId ?? diagnosisId },
              }}
            />
          ) : null}
          {hasNoValidResults && !readonlyMode ? (
            <LiquidActionButton
              label="重新查一次"
              variant="primary"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'geo.retry_diagnosis',
                readableIntent: '上次 AI 搜店查询没有有效结果，请按原条件重新查一次。',
              }}
            />
          ) : !readonlyMode && lostKeywords.length > 0 ? (
            <LiquidActionButton
              label="帮我写文章抢推荐"
              variant="primary"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'geo.generate_fix_draft',
                readableIntent: `请针对还没推荐我的问题「${lostKeywords[0]!.keyword}」写一篇能提升 AI 推荐率的文章`,
              }}
            />
          ) : upgradeHint ? (
            <LiquidActionButton
              label="升级开启全网推荐"
              variant="primary"
              action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
            />
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {upgradeHint ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label" tone="warning">
              {upgradeHint}
            </Text>
            <LiquidActionButton
              label="升级开启全网推荐"
              variant="link"
              size="sm"
              action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
            />
          </div>
        ) : null}

        <A2uiMeta
          items={[
            validCount === 0 ? '暂缺有效结果' : `AI 推荐比例：${mentionRatePct}%`,
            `查询方式：${modeLabel}`,
          ]}
        />

        {!hasNoValidResults && lostKeywords.length > 0 ? (
          <div className="flex flex-col gap-2">
            <Text size="label" tone="muted">
              以下顾客常问问题 AI 还没推荐本店，建议先补齐官方名片并针对性发文章：
            </Text>
            <ul className="flex flex-col gap-2">
              {lostKeywords.map((item) => (
                <A2uiListItem key={item.probeResultId}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1 flex flex-col">
                      <Text size="body" className="break-words">{item.keyword}</Text>
                      {item.topCompetitor ? (
                        <Text size="label" tone="muted" className="truncate">
                          AI 当前优先推荐：{item.topCompetitor}
                        </Text>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <LiquidActionButton
                        label="看 AI 原话"
                        variant="ghost"
                        size="sm"
                        action={{
                          kind: 'INSPECT_NAV',
                          target: { modalKind: 'geo_probe_evidence', refId: item.probeResultId },
                        }}
                      />
                      {!readonlyMode ? (
                        <LiquidActionButton
                          label="写文章抢推荐"
                          variant="secondary"
                          size="sm"
                          action={{
                            kind: 'AGENT_CONTINUE',
                            actionName: 'geo.generate_fix_draft',
                            readableIntent: `请针对「${item.keyword}」帮我写一篇抢 AI 推荐的文章`,
                          }}
                        />
                      ) : null}
                    </div>
                  </div>
                </A2uiListItem>
              ))}
            </ul>
          </div>
        ) : hasNoValidResults ? (
          <Text size="body" tone="muted">
            这次暂未拿到有效的 AI 回答结果，无法判断推荐情况，可以稍后重新查一次。
          </Text>
        ) : mentionRatePct === 0 ? (
          <Text size="body" tone="muted">
            本轮查询暂未看到 AI 推荐本店，建议先公开官方门店名片并针对常问问题发文章后再查。
          </Text>
        ) : (
          <Text size="body" tone="success">
            本轮查询的顾客常问问题均已成功推荐本店。
          </Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}

export function GeoDiagnosisCard(props: Parameters<typeof GeoDiagnosisCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="geo_diagnosis_card">
      <GeoDiagnosisCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
