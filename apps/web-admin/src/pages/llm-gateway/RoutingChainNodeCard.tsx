import { MODEL_PROTOCOL_LABELS } from '@lingshu/shared/model-runtime';
import { microsToYuanString } from '@lingshu/shared/money';
import { Button, StatusBadge, Surface, Tag, Text } from '@lingshu/ui';
import type { AdminModelAssetDto } from '../../api/model-gateway-api';

export interface RoutingChainNodeCardProps {
  readonly modelKey: string;
  readonly index: number;
  readonly total: number;
  readonly asset: AdminModelAssetDto | undefined;
  readonly circuitState?: string;
  readonly isVisionFallback?: boolean;
  readonly isJevProfile?: boolean;
  readonly canManagePricing: boolean;
  readonly onMoveUp: () => void;
  readonly onMoveDown: () => void;
  readonly onRemove: () => void;
  readonly onConfigurePricing?: (asset: AdminModelAssetDto) => void;
}

function formatPriceSummary(asset: AdminModelAssetDto): string | null {
  if (asset.meterStatus !== 'ACTIVE') return null;
  if (asset.meterMode === 'FLAT_UNIT' && asset.unitCostMicros !== null) {
    return `¥${microsToYuanString(asset.unitCostMicros)}/${asset.unitName ?? '次'}${asset.pointsPerUnit !== null ? ` · ${asset.pointsPerUnit}点` : ''}`;
  }
  if (asset.inputUncachedPricePerMillionMicros !== null) {
    return `入 ¥${microsToYuanString(asset.inputUncachedPricePerMillionMicros)} / 出 ¥${microsToYuanString(asset.outputPricePerMillionMicros ?? 0)} / 百万`;
  }
  return '已生效';
}

/** 路由策略可视化模型节点卡（展示角色、可读名、渠道、单价/待配价原位入口与熔断态） */
export function RoutingChainNodeCard({
  modelKey,
  index,
  total,
  asset,
  circuitState,
  isVisionFallback,
  isJevProfile,
  canManagePricing,
  onMoveUp,
  onMoveDown,
  onRemove,
  onConfigurePricing,
}: RoutingChainNodeCardProps) {
  const priceText = asset ? formatPriceSummary(asset) : null;
  const isUnpriced = Boolean(asset && asset.modelType !== 'realtime_voice' && asset.meterStatus !== 'ACTIVE');

  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {isJevProfile && asset ? (
              asset.modelType === 'jev' ? (
                <Tag tone="green">主用 · 专用模型</Tag>
              ) : (
                <>
                  <Tag tone="wathet">兜底 · 大模型</Tag>
                  {asset.capabilities.includes('logprobs') ? <Tag tone="blue">支持置信度校准</Tag> : null}
                </>
              )
            ) : (
              <Tag tone={index === 0 ? 'blue' : 'gray'}>{index === 0 ? '主模型' : `备选 ${index}`}</Tag>
            )}
            <Text size="body" weight="semibold">
              {asset?.displayName ?? modelKey}
            </Text>
            {asset?.providerName ? <Tag tone="gray">{asset.providerName}</Tag> : null}
            {isVisionFallback ? <Tag tone="wathet">视觉兜底</Tag> : null}
            {circuitState === 'open' ? (
              <StatusBadge tone="red">熔断中</StatusBadge>
            ) : circuitState === 'half_open' ? (
              <StatusBadge tone="orange">半开试探</StatusBadge>
            ) : (
              <StatusBadge tone="green">正常</StatusBadge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Text size="label" tone="muted" mono>
              {modelKey}
            </Text>
            {asset?.protocol ? (
              <Text size="label" tone="muted">
                · {MODEL_PROTOCOL_LABELS[asset.protocol]}
              </Text>
            ) : null}
            {priceText ? (
              <Text size="label" tone="muted" mono>
                · {priceText}
              </Text>
            ) : isUnpriced && asset ? (
              <div className="flex items-center gap-1">
                <Tag tone="orange">待配价</Tag>
                {canManagePricing && onConfigurePricing ? (
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    onClick={() => onConfigurePricing(asset)}
                  >
                    去配价
                  </Button>
                ) : (
                  <Text size="label" tone="muted">
                    （需定价管理员配价）
                  </Text>
                )}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="text" size="sm" disabled={index === 0} onClick={onMoveUp}>
            上移
          </Button>
          <Button type="button" variant="text" size="sm" disabled={index === total - 1} onClick={onMoveDown}>
            下移
          </Button>
          <Button type="button" variant="text" size="sm" onClick={onRemove}>
            移出
          </Button>
        </div>
      </div>
    </Surface>
  );
}
