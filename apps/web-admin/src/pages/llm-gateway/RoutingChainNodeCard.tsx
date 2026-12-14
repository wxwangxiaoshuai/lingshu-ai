import { MODEL_PROTOCOL_LABELS } from '@lingshu/shared/model-runtime';
import { microsToYuanString } from '@lingshu/shared/money';
import { Button, StatusBadge, Tag, Text } from '@lingshu/ui';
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

/** 路由策略模型链节点（对齐 gateway.html nodes：主/备选行 + 配价标签 + 上移/下移/移出） */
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
  const roleLabel = isJevProfile
    ? asset?.modelType === 'jev'
      ? '主用'
      : '兜底'
    : index === 0
      ? '主模型'
      : `备选 ${index}`;

  return (
    <div className="gw-well-line">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Text size="body" weight="semibold">
            {roleLabel}　{asset?.displayName ?? modelKey}
          </Text>
          {isVisionFallback ? <Tag tone="wathet">视觉兜底</Tag> : null}
          {circuitState === 'open' ? <StatusBadge tone="red">熔断</StatusBadge> : null}
        </div>
        <Text as="div" size="label" tone="muted">
          {asset?.providerName ? `${asset.providerName} · ` : ''}
          {asset?.protocol ? MODEL_PROTOCOL_LABELS[asset.protocol] : modelKey}
          {priceText ? ` · ${priceText}` : ''}
        </Text>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        {isUnpriced && asset ? (
          canManagePricing && onConfigurePricing ? (
            <Button type="button" variant="text" size="sm" onClick={() => onConfigurePricing(asset)}>
              去配价
            </Button>
          ) : (
            <Tag tone="orange">待配价</Tag>
          )
        ) : asset && asset.modelType !== 'realtime_voice' ? (
          <Tag tone="green">已配价</Tag>
        ) : null}
        {index > 0 ? (
          <Button type="button" variant="text" size="sm" onClick={onMoveUp}>
            上移
          </Button>
        ) : null}
        {index < total - 1 ? (
          <Button type="button" variant="text" size="sm" onClick={onMoveDown}>
            下移
          </Button>
        ) : null}
        <Button type="button" variant="text" size="sm" onClick={onRemove}>
          移出
        </Button>
      </div>
    </div>
  );
}
