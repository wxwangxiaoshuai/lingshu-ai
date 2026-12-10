import type { ModelTarget } from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import { Surface, Tag, Text } from '@lingshu/ui';
import type {
  AdminAsyncJobDto,
  AdminAsyncJobHandleDto,
  AdminModelAssetDto,
  PlaygroundBillingSummaryDto,
  PlaygroundCallMetaDto,
} from '../../api/model-gateway-api';

export interface PlaygroundExecutionSummary {
  readonly modelKey: string;
  readonly modelDisplayName: string;
  readonly providerName: string | null;
  readonly routeTag: string;
  readonly fallbackReason?: string | null;
  readonly latencyMs?: number | null;
  readonly costCnyMicros?: number;
  readonly chargedPoints?: number;
}

/** 根据试跑返回的 meta 与前端模型目录映射组装人类可读命中摘要 */
export function buildPlaygroundSummary(
  target: ModelTarget | null,
  meta: PlaygroundCallMetaDto | undefined,
  billingSummary: Partial<PlaygroundBillingSummaryDto> | undefined,
  modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>,
): PlaygroundExecutionSummary | null {
  if (!meta?.modelKey) return null;
  const asset = modelsByKey?.get(meta.modelKey);
  const modelDisplayName =
    asset?.displayName ?? (meta.modelKey.split('.').slice(2).join('.') || meta.modelKey);
  const providerName = asset?.providerName ?? null;

  let routeTag = '指定模型直连';
  let fallbackReason: string | null = null;
  if ((meta.attempts?.length ?? 0) > 1) {
    routeTag = '已切换至备选';
    const firstFailed = meta.attempts?.find((a) => Boolean(a.errorCode));
    fallbackReason = firstFailed?.errorCode ?? null;
  } else if (meta.tierDecisionSource === 'tier_escalation') {
    routeTag = '已自动升档至旗舰';
  } else if (meta.resolvedTier === 'fast') {
    routeTag = '极速档命中';
  } else if (meta.resolvedTier === 'pro') {
    routeTag = '旗舰档命中';
  } else if (target?.mode === 'profile') {
    routeTag = '主模型直达';
  }

  return {
    modelKey: meta.modelKey,
    modelDisplayName,
    providerName,
    routeTag,
    fallbackReason,
    latencyMs: meta.latencyMs,
    costCnyMicros: billingSummary?.costCnyMicros,
    chargedPoints: billingSummary?.chargedPoints ?? billingSummary?.estimatedPoints,
  };
}

/** 根据异步作业句柄与轮询详情组装人类可读命中摘要（图像/视频试跑） */
export function buildAsyncJobPlaygroundSummary(
  target: ModelTarget | null,
  handle: AdminAsyncJobHandleDto | null,
  detail: AdminAsyncJobDto | null,
  modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>,
): PlaygroundExecutionSummary | null {
  const modelKey = detail?.modelKey ?? handle?.modelKey ?? null;
  if (!modelKey) return null;
  const asset = modelsByKey?.get(modelKey);
  const modelDisplayName =
    detail?.modelDisplayName ??
    asset?.displayName ??
    (modelKey.split('.').slice(2).join('.') || modelKey);
  const providerName = asset?.providerName ?? null;

  const attempts = detail?.fallbackTrace ?? [];
  let routeTag = target?.mode === 'profile' ? '主模型直达' : '指定模型直连';
  let fallbackReason: string | null = null;
  if (attempts.length > 1) {
    routeTag = '已切换至备选';
    const firstFailed = attempts.find((a) => Boolean(a.errorCode));
    fallbackReason = firstFailed?.errorCode ?? null;
  }

  const createdMs = detail?.createdAt ? Date.parse(detail.createdAt) : Number.NaN;
  const finishedMs = detail?.finishedAt ? Date.parse(detail.finishedAt) : Number.NaN;
  const latencyMs =
    Number.isFinite(createdMs) && Number.isFinite(finishedMs) && finishedMs >= createdMs
      ? finishedMs - createdMs
      : null;

  return {
    modelKey,
    modelDisplayName,
    providerName,
    routeTag,
    fallbackReason,
    latencyMs,
    costCnyMicros: detail?.billingSummary?.costCnyMicros,
    chargedPoints:
      detail?.billingSummary?.chargedPoints ??
      detail?.billingSummary?.estimatedPoints ??
      handle?.estimatedPoints,
  };
}

/** 试跑抽屉命中链路摘要条（FR-07 / COPY-11） */
export function PlaygroundExecutionSummaryBar({
  summary,
}: {
  readonly summary: PlaygroundExecutionSummary | null;
}) {
  if (!summary) return null;

  const isFallback = summary.routeTag === '已切换至备选';
  const costYuan =
    summary.costCnyMicros !== undefined ? microsToYuanString(summary.costCnyMicros) : null;

  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone={isFallback ? 'orange' : 'wathet'}>{summary.routeTag}</Tag>
          <Text size="label" weight="medium">
            命中：{summary.modelDisplayName}
            {summary.providerName ? `（${summary.providerName}）` : ''}
          </Text>
          {summary.fallbackReason ? (
            <Text size="label" tone="muted">
              切换原因：{summary.fallbackReason}
            </Text>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {summary.latencyMs !== undefined && summary.latencyMs !== null ? (
            <Text size="label" tone="muted" mono>
              耗时 {summary.latencyMs} ms
            </Text>
          ) : null}
          {costYuan !== null ? (
            <Text size="label" tone="muted" mono>
              估算成本 ¥{costYuan}
            </Text>
          ) : null}
          {summary.chargedPoints !== undefined ? (
            <Text size="label" tone="muted" mono>
              预计 {summary.chargedPoints} 点
            </Text>
          ) : null}
        </div>
      </div>
    </Surface>
  );
}
