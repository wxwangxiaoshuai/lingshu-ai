import {
  GEO_PROBE_MODE_LABELS,
  type GeoDiagnosisCardProps,
} from '@lingshu/shared';
import { StatusBadge } from '../tag.js';
import { Heading, Text } from '../primitives.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface GeoDiagnosisCardComponentProps extends GeoDiagnosisCardProps {
  readonly readonlyMode?: boolean;
}

/** 对话流 A2UI 业务卡：AI 搜店首诊与失分词体检卡（仅允许 INSPECT_NAV / AGENT_CONTINUE） */
export function GeoDiagnosisCard({
  diagnosisId,
  mentionRatePct,validCount,
  probeMode,
  lostKeywords,
  previewAnchorPageId,
  previewAnchorUrl,
  upgradeHint,
  readonlyMode = false,
}: GeoDiagnosisCardComponentProps) {
  const modeLabel = GEO_PROBE_MODE_LABELS[probeMode] ?? '搜店诊断';

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <>
          {previewAnchorUrl || previewAnchorPageId ? (
            <LiquidActionButton
              label="预览托管名片页"
              variant="secondary"
              action={{
                kind: 'INSPECT_NAV',
                target: { modalKind: 'geo_anchor_preview', refId: previewAnchorPageId ?? diagnosisId },
              }}
            />
          ) : null}
          {upgradeHint ? (
            <LiquidActionButton
              label="升级开启全网收录"
              variant="secondary"
              action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
            />
          ) : null}
          {!readonlyMode && lostKeywords.length > 0 ? (
            <LiquidActionButton
              label="为失分词生成纠偏稿"
              variant="primary"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'geo.generate_fix_draft',
                readableIntent: `请针对失分词「${lostKeywords[0]!.keyword}」起草一篇合规纠偏稿`,
              }}
            />
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading level={3} size="section">
            AI 搜店诊断体检报告
          </Heading>
          <div className="flex items-center gap-2">
            <StatusBadge tone="gray">{modeLabel}</StatusBadge>
            <StatusBadge tone={mentionRatePct >= 50 ? 'green' : 'orange'}>
              品牌提及率 <span className="tabular-nums">{validCount===0?'暂缺有效结果':mentionRatePct+'%'}</span>
            </StatusBadge>
          </div>
        </div>

        {upgradeHint ? (
          <Text size="label" tone="warning">
            {upgradeHint}
          </Text>
        ) : null}

        {lostKeywords.length > 0 ? (
          <div className="flex flex-col gap-2">
            <Text size="label" tone="muted">
              以下核心买单意图词暂未提及本品牌，建议优先补齐名片页与高权重问答：
            </Text>
            <ul className="flex flex-col gap-1.5">
              {lostKeywords.map((item) => (
                <li
                  key={item.probeResultId}
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-1.5"
                >
                  <div className="min-w-0 flex-1 flex flex-col">
                    <Text size="body" className="break-words">{item.keyword}</Text>
                    {item.topCompetitor ? (
                      <Text size="label" tone="muted" className="truncate">
                        当前头部推荐：{item.topCompetitor}
                      </Text>
                    ) : null}
                  </div>
                  <LiquidActionButton
                    label="查看存证"
                    variant="ghost"
                    action={{
                      kind: 'INSPECT_NAV',
                      target: { modalKind: 'geo_probe_evidence', refId: item.probeResultId },
                    }}
                  />
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Text size="body" tone="success">
            本轮探测的核心买单意图词均已成功提及本品牌。
          </Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}
