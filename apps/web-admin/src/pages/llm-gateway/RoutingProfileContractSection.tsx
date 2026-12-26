import { useMemo } from 'react';
import {
  BUILTIN_PROFILE_CONSTRAINTS,
  DEFAULT_BRIDGE_PROFILE_BY_MODALITY,
  DEFAULT_MODALITY_POLICY_JSON,
  MODALITY_KEYS,
  MODALITY_KEY_LABELS,
  MODALITY_MODE_LABELS,
  THINKING_POLICY_LABELS,
  computeEffectiveProfileCapabilities,
  resolveEffectiveRequiredCapabilities,
  type BuiltinRoutingProfileKey,
  type ModalityFulfillmentMode,
  type ModalityKey,
  type ModalityPolicyJson,
  type PolicyContractProfileRef,
  type RoutingMode,
  type ThinkingPolicy,
} from '@lingshu/shared';
import {
  Button,
  FormField,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  Text,
} from '@lingshu/ui';
import type { AdminRoutingProfileDto } from '../../api/model-gateway-api';

const THINKING_POLICY_OPTIONS: readonly { readonly value: ThinkingPolicy; readonly label: string }[] = [
  { value: 'off', label: THINKING_POLICY_LABELS.off },
  { value: 'user_controlled', label: THINKING_POLICY_LABELS.user_controlled },
  { value: 'always_on', label: THINKING_POLICY_LABELS.always_on },
];

export interface RoutingProfileContractSectionProps {
  readonly profileRef: PolicyContractProfileRef;
  readonly allProfiles: readonly AdminRoutingProfileDto[];
  readonly routingMode: RoutingMode;
  readonly modalityPolicy: ModalityPolicyJson;
  readonly thinkingPolicy: ThinkingPolicy;
  readonly onModalityChange: (next: ModalityPolicyJson) => void;
  readonly onThinkingPolicyChange: (next: ThinkingPolicy) => void;
  readonly onJumpToProfile?: (profile: AdminRoutingProfileDto) => void;
  /** 仅渲染表格契约区（不含顶部预览条；预览由父级 info 条负责） */
  readonly hidePreview?: boolean;
}

function isProfileUnbound(p: AdminRoutingProfileDto): boolean {
  return p.fixedChainJson.length === 0 && p.fastChainJson.length === 0 && p.proChainJson.length === 0;
}

function toRef(p: AdminRoutingProfileDto): PolicyContractProfileRef {
  return {
    profileKey: p.profileKey,
    displayName: p.displayName,
    requiredCapabilities: p.requiredCapabilities,
    modalityPolicyJson: p.modalityPolicyJson ?? null,
    thinkingPolicy: p.thinkingPolicy ?? 'off',
    routingMode: p.routingMode,
    fixedChainJson: p.fixedChainJson,
    fastChainJson: p.fastChainJson,
    proChainJson: p.proChainJson,
    canaryConfigJson: p.canaryConfigJson ?? null,
    status: p.status,
  };
}

/** 筛选能力域匹配的内置辅助策略（包含未绑定空链项，便于展示默认选中与「去配置」引导） */
function isBridgeDomainCandidate(
  sourceProfileKey: string,
  modality: Exclude<ModalityKey, 'video'>,
  target: AdminRoutingProfileDto,
): boolean {
  if (target.profileKey === sourceProfileKey) return false;
  if (target.status !== 'ACTIVE') return false;
  const baseCaps = resolveEffectiveRequiredCapabilities(toRef(target)).baseRequired;
  if (modality === 'image') return baseCaps.includes('ocr') || baseCaps.includes('vision');
  if (modality === 'audio') return baseCaps.includes('asr');
  if (modality === 'document') return baseCaps.includes('ocr');
  return false;
}

/** 多模态履行契约四态表 + 深度思考契约（唯一能力真源，无重复手勾选框） */
export function RoutingProfileContractSection({
  profileRef,
  allProfiles,
  routingMode,
  modalityPolicy,
  thinkingPolicy,
  onModalityChange,
  onThinkingPolicyChange,
  onJumpToProfile,
  hidePreview = true,
}: RoutingProfileContractSectionProps) {
  const profilesMap = useMemo(
    () => new Map<string, PolicyContractProfileRef>(allProfiles.map((p) => [p.profileKey, toRef(p)])),
    [allProfiles],
  );
  const dtoByKey = useMemo(
    () => new Map<string, AdminRoutingProfileDto>(allProfiles.map((p) => [p.profileKey, p])),
    [allProfiles],
  );

  const constraint = BUILTIN_PROFILE_CONSTRAINTS[profileRef.profileKey as BuiltinRoutingProfileKey];
  const requireNativeImage = Boolean(constraint?.requireNativeImage);
  const allowAlwaysOnThinking = constraint ? constraint.allowedThinkingPolicies.includes('always_on') : true;

  const effective = useMemo(
    () => computeEffectiveProfileCapabilities(profileRef, profilesMap),
    [profileRef, profilesMap],
  );

  function getBridgeCandidates(mod: Exclude<ModalityKey, 'video'>) {
    return allProfiles.filter((p) => isBridgeDomainCandidate(profileRef.profileKey, mod, p));
  }

  function updateModality(mod: ModalityKey, mode: ModalityFulfillmentMode, bridgeProfileKey?: string) {
    const next: ModalityPolicyJson = {
      ...DEFAULT_MODALITY_POLICY_JSON,
      ...modalityPolicy,
      [mod]:
        mode === 'BRIDGE'
          ? { mode: 'BRIDGE', bridgeProfileKey: bridgeProfileKey ?? modalityPolicy[mod].bridgeProfileKey }
          : { mode },
    };
    onModalityChange(next);
  }

  const previewBits = MODALITY_KEYS.map((mod) => {
    const m = effective.modalities[mod];
    if (m.mode === 'OFF') return null;
    return `${MODALITY_KEY_LABELS[mod]}·${MODALITY_MODE_LABELS[m.mode]}`;
  }).filter(Boolean);

  return (
    <div className="space-y-3">
      {!hidePreview ? (
        <div className="gw-sticky-preview">
          <InlineCallout tone="info">
            生效能力预览　思考：{THINKING_POLICY_LABELS[effective.thinkingPolicy]}
            {previewBits.length > 0 ? ` · ${previewBits.join(' / ')}` : ''}
          </InlineCallout>
        </div>
      ) : null}

      <table className="gw-contract-table">
        <thead>
          <tr>
            <th scope="col">输入模态</th>
            <th scope="col">履行方式</th>
            <th scope="col">辅助策略 / 说明</th>
          </tr>
        </thead>
        <tbody>
          {MODALITY_KEYS.map((mod) => {
            const entry = modalityPolicy[mod];
            const isImageLocked = requireNativeImage && mod === 'image';
            const bridgeCandidates = mod === 'video' ? [] : getBridgeCandidates(mod);
            const bridgeOpts = bridgeCandidates.map((p) => ({
              value: p.profileKey,
              label: `${p.displayName}（${p.profileKey}${isProfileUnbound(p) ? ' · 未绑定模型' : (p.unpricedModelKeys?.length ?? 0) > 0 ? ' · 含待配价' : ''}）`,
            }));
            const selectedBridgeDto =
              entry.mode === 'BRIDGE' && entry.bridgeProfileKey
                ? dtoByKey.get(entry.bridgeProfileKey)
                : undefined;
            const selectedBridgeUnbound = Boolean(selectedBridgeDto && isProfileUnbound(selectedBridgeDto));

            return (
              <tr key={mod}>
                <td>
                  <Text size="label" weight="medium">
                    {MODALITY_KEY_LABELS[mod]}
                  </Text>
                </td>
                <td>
                  <SegmentedControl
                    aria-label={`${MODALITY_KEY_LABELS[mod]}履行方式`}
                    size="sm"
                    value={entry.mode}
                    onValueChange={(v: string) => {
                      const mode = v as ModalityFulfillmentMode;
                      if (mode === 'BRIDGE' && mod !== 'video') {
                        const defaultKey = DEFAULT_BRIDGE_PROFILE_BY_MODALITY[mod];
                        const chosen =
                          entry.bridgeProfileKey ??
                          (bridgeCandidates.some((c) => c.profileKey === defaultKey)
                            ? defaultKey
                            : bridgeCandidates[0]?.profileKey);
                        updateModality(mod, mode, chosen);
                      } else {
                        updateModality(mod, mode);
                      }
                    }}
                    options={[
                      { value: 'OFF', label: MODALITY_MODE_LABELS.OFF, disabled: isImageLocked },
                      { value: 'NATIVE', label: MODALITY_MODE_LABELS.NATIVE },
                      {
                        value: 'PRO_NATIVE',
                        label: MODALITY_MODE_LABELS.PRO_NATIVE,
                        disabled: routingMode === 'fixed',
                      },
                      {
                        value: 'BRIDGE',
                        label: MODALITY_MODE_LABELS.BRIDGE,
                        disabled: mod === 'video' || isImageLocked,
                      },
                    ]}
                  />
                </td>
                <td>
                  {isImageLocked ? (
                    <Text size="label" tone="muted">
                      多模态对话策略承接图片理解任务，图片模态须保持原生（全链原生或仅强链原生）
                    </Text>
                  ) : mod === 'video' ? (
                    <Text size="label" tone="muted">
                      不支持桥接
                    </Text>
                  ) : entry.mode === 'BRIDGE' ? (
                    <div className="space-y-1.5">
                      {bridgeOpts.length === 0 ? (
                        <Text size="label" tone="danger">
                          暂无可用辅助策略
                        </Text>
                      ) : (
                        <SelectInput
                          aria-label={`${MODALITY_KEY_LABELS[mod]}辅助策略`}
                          value={entry.bridgeProfileKey ?? ''}
                          onValueChange={(v) => updateModality(mod, 'BRIDGE', v)}
                          options={bridgeOpts}
                        />
                      )}
                      {selectedBridgeUnbound && selectedBridgeDto ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Text size="label" tone="warning">
                            辅助策略「{selectedBridgeDto.displayName}」尚未绑定模型
                          </Text>
                          {onJumpToProfile ? (
                            <Button
                              type="button"
                              variant="text"
                              size="sm"
                              onClick={() => onJumpToProfile(selectedBridgeDto)}
                            >
                              去配置
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : entry.mode === 'PRO_NATIVE' ? (
                    <Text size="label" tone="muted">
                      仅强链校验能力，含该模态原生块时自动升档强链
                    </Text>
                  ) : (
                    <Text size="label" tone="muted">
                      —
                    </Text>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <FormField label="深度思考契约" id="prf-thinking">
        {(c) => (
          <SegmentedControl
            {...c}
            aria-label="策略深度思考契约"
            value={thinkingPolicy}
            onValueChange={(v: string) => onThinkingPolicyChange(v as ThinkingPolicy)}
            options={THINKING_POLICY_OPTIONS.map((opt) => ({
              ...opt,
              disabled: opt.value === 'always_on' && !allowAlwaysOnThinking,
            }))}
          />
        )}
      </FormField>
      <Text as="div" size="label" tone="muted">
        {!allowAlwaysOnThinking
          ? '极速轻量对话禁止设为「强制开启」，保障高频客服与摘要回退时延。'
          : thinkingPolicy === 'off'
            ? '关闭思考：仅允许「不支持思考」或「可开关」模型。'
            : thinkingPolicy === 'always_on'
              ? '强制开启：仅允许「始终开启」或「可开关」模型。'
              : routingMode === 'fixed'
                ? '固定链用户可控：链上全部模型必须为「可开关」模式。'
                : '智能分级：快链承担关闭态，强链承担开启态；快链支持思考时按正文长度正常分级。'}
      </Text>
    </div>
  );
}

/** 生成路由弹窗顶部 info 预览文案 */
export function formatRoutingCapabilityPreview(
  profileRef: PolicyContractProfileRef,
  allProfiles: readonly AdminRoutingProfileDto[],
  typeLabel: string,
): string {
  const profilesMap = new Map(allProfiles.map((p) => [p.profileKey, toRef(p)]));
  const effective = computeEffectiveProfileCapabilities(profileRef, profilesMap);
  const mods = MODALITY_KEYS.map((mod) => {
    const m = effective.modalities[mod];
    if (m.mode === 'OFF') return null;
    return `${MODALITY_KEY_LABELS[mod]}·${MODALITY_MODE_LABELS[m.mode]}`;
  }).filter(Boolean);
  return `生效能力预览　${typeLabel}${mods.length ? ` · ${mods.join(' / ')}` : ''} · ${THINKING_POLICY_LABELS[effective.thinkingPolicy]}`;
}
