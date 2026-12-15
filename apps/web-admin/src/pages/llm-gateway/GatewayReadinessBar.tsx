import { Button, Text } from '@lingshu/ui';
import type { AdminGatewayReadinessDto } from '../../api/model-gateway-api';

export interface GatewayReadinessBarProps {
  readonly readiness: AdminGatewayReadinessDto | null;
  readonly canManageGateway: boolean;
  readonly canManagePricing: boolean;
  readonly onFixUnboundProfiles: (firstProfileKey?: string) => void;
  readonly onFixUnpricedModels: () => void;
  readonly onFixUnhealthyProviders: () => void;
  readonly onFixOpenCircuitProfiles: (firstProfileKey?: string) => void;
  readonly onFixUpstreamMissingModels: () => void;
}

/** 网关就绪度引导条（1:1 对齐 gateway.html .healthbar）：Tabs 下方；待办项本身即为可点按钮 */
export function GatewayReadinessBar({
  readiness,
  canManageGateway,
  canManagePricing,
  onFixUnboundProfiles,
  onFixUnpricedModels,
  onFixUnhealthyProviders,
  onFixOpenCircuitProfiles,
  onFixUpstreamMissingModels,
}: GatewayReadinessBarProps) {
  if (!readiness || readiness.totalPendingCount <= 0) {
    return null;
  }

  const canAct = canManageGateway || canManagePricing;

  return (
    <div className="gw-healthbar" role="status">
      <b className="gw-healthbar-lead">配置待完善</b>

      {readiness.unboundSystemProfilesCount > 0 ? (
        <span className="gw-healthbar-item">
          <Button
            type="button"
            variant="text"
            size="sm"
            disabled={!canManageGateway}
            onClick={() => onFixUnboundProfiles(readiness.unboundSystemProfileKeys[0])}
          >
            {readiness.unboundSystemProfilesCount} 条策略未绑定
          </Button>
        </span>
      ) : null}

      {readiness.unpricedModelsCount > 0 ? (
        <span className="gw-healthbar-item">
          <Button
            type="button"
            variant="text"
            size="sm"
            disabled={!canManagePricing}
            onClick={onFixUnpricedModels}
          >
            {readiness.unpricedModelsCount} 个模型待配价
          </Button>
        </span>
      ) : null}

      {readiness.unhealthyProvidersCount > 0 ? (
        <span className="gw-healthbar-item">
          <Button
            type="button"
            variant="text"
            size="sm"
            disabled={!canManageGateway}
            onClick={onFixUnhealthyProviders}
          >
            {readiness.unhealthyProvidersCount} 个渠道异常
          </Button>
        </span>
      ) : null}

      {readiness.openCircuitProfilesCount > 0 ? (
        <span className="gw-healthbar-item">
          <Button
            type="button"
            variant="text"
            size="sm"
            disabled={!canManageGateway}
            onClick={() => onFixOpenCircuitProfiles(readiness.openCircuitProfileKeys[0])}
          >
            {readiness.openCircuitProfilesCount} 条策略熔断
          </Button>
        </span>
      ) : null}

      {readiness.upstreamMissingModelsCount > 0 ? (
        <span className="gw-healthbar-item">
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={onFixUpstreamMissingModels}
          >
            {readiness.upstreamMissingAffectedProfilesCount > 0
              ? `${readiness.upstreamMissingModelsCount} 个模型上游已下线（影响 ${readiness.upstreamMissingAffectedProfilesCount} 条策略）`
              : `${readiness.upstreamMissingModelsCount} 个模型上游已下线`}
          </Button>
        </span>
      ) : null}

      {!canAct ? (
        <Text size="label" tone="muted">
          只读账号，请联系具备网关管理权限的同事处理
        </Text>
      ) : null}
    </div>
  );
}
