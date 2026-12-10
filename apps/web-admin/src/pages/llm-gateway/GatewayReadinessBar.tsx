import { Button, Surface, Tag, Text } from '@lingshu/ui';
import type { AdminGatewayReadinessDto } from '../../api/model-gateway-api';

export interface GatewayReadinessBarProps {
  readonly readiness: AdminGatewayReadinessDto | null;
  readonly canManageGateway: boolean;
  readonly canManagePricing: boolean;
  readonly onFixUnboundProfiles: (firstProfileKey?: string) => void;
  readonly onFixUnpricedModels: () => void;
  readonly onFixUnhealthyProviders: () => void;
  readonly onFixOpenCircuitProfiles: (firstProfileKey?: string) => void;
}

/** 网关就绪度引导条（FR-01）：有待办项时轻量展示并支持一键直达修复，全部就绪时自动隐藏 */
export function GatewayReadinessBar({
  readiness,
  canManageGateway,
  canManagePricing,
  onFixUnboundProfiles,
  onFixUnpricedModels,
  onFixUnhealthyProviders,
  onFixOpenCircuitProfiles,
}: GatewayReadinessBarProps) {
  if (!readiness || readiness.totalPendingCount <= 0) {
    return null;
  }

  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone="orange">待完善</Tag>
          <Text size="label" weight="medium">
            当前有{' '}
            <Text as="span" size="label" weight="semibold" mono>
              {readiness.totalPendingCount}
            </Text>{' '}
            项配置待完善，完成后模型网关即可全链路就绪
          </Text>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {readiness.unboundSystemProfilesCount > 0 ? (
            <div className="flex items-center gap-1">
              <Text size="label" tone="muted">
                <Text as="span" size="label" weight="semibold" mono>
                  {readiness.unboundSystemProfilesCount}
                </Text>{' '}
                条内置策略未绑模型
              </Text>
              {canManageGateway ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => onFixUnboundProfiles(readiness.unboundSystemProfileKeys[0])}
                >
                  去配置
                </Button>
              ) : null}
            </div>
          ) : null}

          {readiness.unpricedModelsCount > 0 ? (
            <div className="flex items-center gap-1">
              <Text size="label" tone="muted">
                <Text as="span" size="label" weight="semibold" mono>
                  {readiness.unpricedModelsCount}
                </Text>{' '}
                个模型待配价
              </Text>
              {canManagePricing ? (
                <Button type="button" variant="text" size="sm" onClick={onFixUnpricedModels}>
                  去配价
                </Button>
              ) : null}
            </div>
          ) : null}

          {readiness.unhealthyProvidersCount > 0 ? (
            <div className="flex items-center gap-1">
              <Text size="label" tone="muted">
                <Text as="span" size="label" weight="semibold" mono>
                  {readiness.unhealthyProvidersCount}
                </Text>{' '}
                个渠道连接异常
              </Text>
              {canManageGateway ? (
                <Button type="button" variant="text" size="sm" onClick={onFixUnhealthyProviders}>
                  去排查
                </Button>
              ) : null}
            </div>
          ) : null}

          {readiness.openCircuitProfilesCount > 0 ? (
            <div className="flex items-center gap-1">
              <Text size="label" tone="muted">
                <Text as="span" size="label" weight="semibold" mono>
                  {readiness.openCircuitProfilesCount}
                </Text>{' '}
                条策略存在熔断
              </Text>
              {canManageGateway ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => onFixOpenCircuitProfiles(readiness.openCircuitProfileKeys[0])}
                >
                  查看恢复
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Surface>
  );
}
