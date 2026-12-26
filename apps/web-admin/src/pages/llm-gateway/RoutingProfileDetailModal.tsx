import {
  MODALITY_KEYS,
  MODALITY_KEY_LABELS,
  MODALITY_MODE_LABELS,
  MODEL_CAPABILITY_LABELS,
  MODEL_RESOURCE_POOL_LABELS,
  MODEL_TYPE_LABELS,
  THINKING_POLICY_LABELS,
  inferModelTypeFromCapabilities,
  type ModelCapability,
} from '@lingshu/shared/model-runtime';
import { Button, Modal, StatusBadge, Surface, Tag, Text } from '@lingshu/ui';
import type { AdminModelAssetDto, AdminRoutingProfileDto } from '../../api/model-gateway-api';

export interface RoutingProfileDetailModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly profile: AdminRoutingProfileDto | null;
  readonly allProfiles: readonly AdminRoutingProfileDto[];
  readonly models: readonly AdminModelAssetDto[];
  readonly canManageGateway: boolean;
  readonly onEdit: (profile: AdminRoutingProfileDto) => void;
}

/** 路由策略只读详情弹窗：收纳完整定位说明、触发场景、多模态契约与运行治理参数，保持列表轻量 */
export function RoutingProfileDetailModal({
  open,
  onOpenChange,
  profile,
  allProfiles,
  models,
  canManageGateway,
  onEdit,
}: RoutingProfileDetailModalProps) {
  if (!profile) return null;

  const modelMap = new Map(models.map((m) => [m.modelKey, m]));
  const profileNameMap = new Map(allProfiles.map((p) => [p.profileKey, p.displayName]));

  const isChat = profile.profileGroup === 'chat';
  const hasOpenCircuit = Object.values(profile.circuitStates).some((s) => s === 'open');
  const isUnbound =
    profile.fixedChainJson.length === 0 &&
    profile.fastChainJson.length === 0 &&
    profile.proChainJson.length === 0;
  const modeLabel = profile.routingMode === 'auto_tier' ? '双档智能分级' : '固定主备链';

  const usageSummary = isChat
    ? `${profile.boundAgentCount > 0 ? `已关联 ${profile.boundAgentCount} 位数字员工` : '暂未关联数字员工'}${
        profile.bizUsageSummary ? ` · ${profile.bizUsageSummary}` : ''
      }`
    : profile.bizUsageSummary || profile.triggerDescription || '系统内置专用策略';

  const stickyMins = profile.stickyTtlSeconds > 0 ? Math.round(profile.stickyTtlSeconds / 60) : 0;
  const canary = profile.canaryConfigJson;
  const unpricedSet = new Set(profile.unpricedModelKeys ?? []);

  function renderChainList(title: string, keys: readonly string[]) {
    return (
      <div className="space-y-1.5">
        <Text as="div" size="label" tone="muted">
          {title}
        </Text>
        {keys.length === 0 ? (
          <Text as="div" size="body" tone="muted">
            未配置模型
          </Text>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {keys.map((mk, idx) => {
              const asset = modelMap.get(mk);
              const circuitOpen = profile?.circuitStates[mk] === 'open';
              const unpriced = unpricedSet.has(mk);
              return (
                <div key={mk} className="flex items-center gap-1.5">
                  {idx > 0 ? (
                    <Text as="span" size="label" tone="muted">
                      →
                    </Text>
                  ) : null}
                  <Tag tone={circuitOpen ? 'red' : unpriced ? 'orange' : 'gray'} size="sm">
                    {asset ? asset.displayName : `${mk}（已归档）`}
                    {circuitOpen ? ' · 熔断中' : unpriced ? ' · 待配价' : ''}
                  </Tag>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      appearance="gateway"
      title={`策略详情 · ${profile.displayName}`}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {canManageGateway ? (
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                onOpenChange(false);
                onEdit(profile);
              }}
            >
              去配置
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={hasOpenCircuit ? 'red' : isUnbound ? 'orange' : 'green'}>
            {hasOpenCircuit ? '存在熔断' : isUnbound ? '待绑定' : '已就绪'}
          </StatusBadge>
          {profile.status === 'DISABLED' ? <Tag tone="gray" size="sm">草稿/停用</Tag> : null}
          <Tag tone="blue" size="sm">
            {isChat ? '数字员工对话策略' : '系统专用功能策略'}
          </Tag>
          <Tag tone="gray" size="sm">
            {modeLabel}
          </Tag>
          <Text as="span" size="label" tone="muted" mono>
            {profile.profileKey}
          </Text>
        </div>

        <Surface tone="plain" radius="md" border="hairline" padding="md" className="space-y-3">
          <Text as="div" size="body" weight="semibold">
            定位与使用场景
          </Text>
          {profile.description ? (
            <div className="space-y-0.5">
              <Text as="div" size="label" tone="muted">
                策略说明
              </Text>
              <Text as="div" size="body">
                {profile.description}
              </Text>
            </div>
          ) : null}
          <div className="space-y-0.5">
            <Text as="div" size="label" tone="muted">
              关联使用方与触发场景
            </Text>
            <Text as="div" size="body" className="tabular-nums">
              {usageSummary}
            </Text>
          </div>
        </Surface>

        <Surface tone="plain" radius="md" border="hairline" padding="md" className="space-y-3">
          <Text as="div" size="body" weight="semibold">
            能力与履行契约
          </Text>
          <div className="space-y-1.5">
            <Text as="div" size="label" tone="muted">
              系统锁定基础能力
            </Text>
            <div className="flex flex-wrap items-center gap-1.5">
              {profile.requiredCapabilities.map((cap) => (
                <Tag key={cap} tone="gray" size="sm">
                  {MODEL_CAPABILITY_LABELS[cap as ModelCapability] ?? cap}
                </Tag>
              ))}
              {!isChat && profile.embeddingDimensions ? (
                <Tag tone="wathet" size="sm">
                  固定 {profile.embeddingDimensions} 维
                </Tag>
              ) : null}
              {!isChat ? (
                <Tag tone="gray" size="sm">
                  {MODEL_TYPE_LABELS[inferModelTypeFromCapabilities(profile.requiredCapabilities)]}
                </Tag>
              ) : null}
            </div>
          </div>

          {isChat ? (
            <>
              <div className="space-y-1">
                <Text as="div" size="label" tone="muted">
                  深度思考契约
                </Text>
                <div>
                  <Tag tone="blue" size="sm">
                    {THINKING_POLICY_LABELS[profile.thinkingPolicy ?? 'off']}
                  </Tag>
                </div>
              </div>
              <div className="space-y-1.5">
                <Text as="div" size="label" tone="muted">
                  多模态履行方式
                </Text>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {MODALITY_KEYS.map((mod) => {
                    const entry = profile.modalityPolicyJson?.[mod];
                    const mode = entry?.mode ?? 'OFF';
                    const bridgeLabel =
                      mode === 'BRIDGE' && entry?.bridgeProfileKey
                        ? ` → ${profileNameMap.get(entry.bridgeProfileKey) ?? entry.bridgeProfileKey}`
                        : '';
                    return (
                      <div key={mod} className="flex items-center justify-between gap-2">
                        <Text as="span" size="label" tone="muted">
                          {MODALITY_KEY_LABELS[mod]}
                        </Text>
                        <Tag tone={mode === 'OFF' ? 'gray' : 'wathet'} size="sm">
                          {MODALITY_MODE_LABELS[mode]}
                          {bridgeLabel}
                        </Tag>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}
        </Surface>

        <Surface tone="plain" radius="md" border="hairline" padding="md" className="space-y-3">
          <Text as="div" size="body" weight="semibold">
            模型链与运行治理
          </Text>
          {profile.routingMode === 'auto_tier' ? (
            <div className="space-y-3">
              {renderChainList('极速省钱档', profile.fastChainJson)}
              {renderChainList('旗舰强推理档', profile.proChainJson)}
            </div>
          ) : (
            renderChainList('固定主备链', profile.fixedChainJson)
          )}

          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {profile.poolOverride ? (
              <Tag tone={profile.poolOverride === 'kb_ingest' ? 'wathet' : 'gray'} size="sm">
                资源池：{MODEL_RESOURCE_POOL_LABELS[profile.poolOverride]}
              </Tag>
            ) : null}
            {isChat && stickyMins > 0 ? (
              <Tag tone="turquoise" size="sm">
                会话粘滞：{stickyMins} 分钟
              </Tag>
            ) : null}
            {isChat && canary?.enabled ? (
              <Tag tone="blue" size="sm">
                {canary.percent > 0 ? `灰度分流：${canary.percent}%` : '白名单灰度'}
              </Tag>
            ) : null}
            <Tag tone="gray" size="sm">
              单次超时 {Math.round(profile.attemptTimeoutMs / 1000)}s / 总超时{' '}
              {Math.round(profile.totalTimeoutMs / 1000)}s
            </Tag>
            {profile.defaultMaxOutputTokens ? (
              <Tag tone="gray" size="sm">
                最大输出 {profile.defaultMaxOutputTokens} tokens
              </Tag>
            ) : null}
          </div>
        </Surface>
      </div>
    </Modal>
  );
}
