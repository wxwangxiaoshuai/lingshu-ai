import { useMemo } from 'react';
import {
  DEFAULT_MODALITY_POLICY_JSON,
  MODALITY_KEYS,
  MODALITY_KEY_LABELS,
  MODALITY_MODE_LABELS,
  MODALITY_TO_NATIVE_CAPABILITY,
  MODEL_CAPABILITY_LABELS,
  THINKING_POLICY_LABELS,
  computeEffectiveProfileCapabilities,
  isBridgeTargetCompatible,
  type ModalityFulfillmentMode,
  type ModalityKey,
  type ModalityPolicyJson,
  type PolicyContractProfileRef,
  type RoutingMode,
  type ThinkingPolicy,
} from '@lingshu/shared';
import {
  FormField,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  Surface,
  Tag,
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
}

/** UI-03：对话策略顶部「有效能力预览条」+ 4 行模态矩阵卡（视频禁桥接）+ 3 档深度思考分段器 */
export function RoutingProfileContractSection({
  profileRef,
  allProfiles,
  routingMode,
  modalityPolicy,
  thinkingPolicy,
  onModalityChange,
  onThinkingPolicyChange,
}: RoutingProfileContractSectionProps) {
  const profilesMap = useMemo(
    () =>
      new Map<string, PolicyContractProfileRef>(
        allProfiles.map((p) => [
          p.profileKey,
          {
            profileKey: p.profileKey,
            displayName: p.displayName,
            profileType: p.profileType,
            requiredCapabilities: p.requiredCapabilities,
            proRequiredCapabilities: p.proRequiredCapabilities ?? [],
            modalityPolicyJson: p.modalityPolicyJson ?? null,
            thinkingPolicy: p.thinkingPolicy ?? 'off',
            routingMode: p.routingMode,
            fixedChainJson: p.fixedChainJson,
            fastChainJson: p.fastChainJson,
            proChainJson: p.proChainJson,
            status: p.status,
          },
        ]),
      ),
    [allProfiles],
  );

  const effective = useMemo(
    () => computeEffectiveProfileCapabilities(profileRef, profilesMap),
    [profileRef, profilesMap],
  );

  function getBridgeOptions(mod: ModalityKey) {
    return allProfiles
      .filter((p) => {
        const ref = profilesMap.get(p.profileKey);
        return ref ? isBridgeTargetCompatible(profileRef.profileKey, mod, ref) : false;
      })
      .map((p) => ({
        value: p.profileKey,
        label: `${p.displayName}（${p.profileKey}${(p.unpricedModelKeys?.length ?? 0) > 0 ? ' · 含待配价' : ''}）`,
      }));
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

  return (
    <div className="space-y-4">
      {/* 吸顶有效能力预览条 */}
      <Surface tone="subtle" border="hairline" radius="md" padding="sm">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Text size="label" weight="semibold">
              生效能力预览：
            </Text>
            <Tag tone="blue">思考：{THINKING_POLICY_LABELS[effective.thinkingPolicy]}</Tag>
            {MODALITY_KEYS.map((mod) => {
              const m = effective.modalities[mod];
              if (m.mode === 'OFF') return null;
              return (
                <Tag key={mod} tone={m.mode === 'NATIVE' ? 'green' : 'wathet'}>
                  {MODALITY_KEY_LABELS[mod]}：
                  {m.mode === 'NATIVE'
                    ? '原生'
                    : `桥接(${m.bridgeProfileDisplayName ?? m.bridgeProfileKey ?? '待选'})`}
                </Tag>
              );
            })}
          </div>
          <Text as="div" size="label" tone="muted">
            {routingMode === 'fixed' ? '主备链必填能力：' : '快链必填能力：'}
            {effective.baseRequired.map((c) => MODEL_CAPABILITY_LABELS[c] ?? c).join('、')}
            {routingMode === 'auto_tier'
              ? ` ｜ 强链必填能力：${effective.proRequired.map((c) => MODEL_CAPABILITY_LABELS[c] ?? c).join('、')}`
              : ''}
          </Text>
        </div>
      </Surface>

      {/* 4 行模态履行矩阵卡 */}
      <div className="space-y-2">
        <Text size="label" weight="semibold">
          多模态履行契约（图片 / 音频 / 视频 / 文档）
        </Text>
        <div className="space-y-2">
          {MODALITY_KEYS.map((mod) => {
            const entry = modalityPolicy[mod];
            const bridgeOpts = mod === 'video' ? [] : getBridgeOptions(mod);
            const nativeCap = MODALITY_TO_NATIVE_CAPABILITY[mod];

            return (
              <Surface key={mod} tone="subtle" border="hairline" radius="md" padding="sm">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Text size="body" weight="medium">
                        {MODALITY_KEY_LABELS[mod]}
                      </Text>
                      {entry.mode === 'NATIVE' ? (
                        <Tag tone="green">自动要求：{MODEL_CAPABILITY_LABELS[nativeCap]}</Tag>
                      ) : null}
                    </div>
                    <SegmentedControl
                      aria-label={`${MODALITY_KEY_LABELS[mod]}履行方式`}
                      value={entry.mode}
                      onValueChange={(v: string) => {
                        const mode = v as ModalityFulfillmentMode;
                        updateModality(mod, mode, mode === 'BRIDGE' ? (entry.bridgeProfileKey ?? bridgeOpts[0]?.value) : undefined);
                      }}
                      options={[
                        { value: 'OFF', label: MODALITY_MODE_LABELS.OFF },
                        { value: 'NATIVE', label: MODALITY_MODE_LABELS.NATIVE },
                        { value: 'BRIDGE', label: MODALITY_MODE_LABELS.BRIDGE, disabled: mod === 'video' },
                      ]}
                    />
                  </div>

                  {entry.mode === 'BRIDGE' ? (
                    bridgeOpts.length === 0 ? (
                      <InlineCallout tone="warn">
                        暂无可用的活跃辅助策略，请先配置并启用对应的识别/转写策略后再开启桥接。
                      </InlineCallout>
                    ) : (
                      <FormField label="绑定活跃辅助策略" id={`prf-bridge-${mod}`}>
                        {(c) => (
                          <SelectInput
                            {...c}
                            value={entry.bridgeProfileKey ?? ''}
                            onValueChange={(v) => updateModality(mod, 'BRIDGE', v)}
                            options={bridgeOpts}
                          />
                        )}
                      </FormField>
                    )
                  ) : null}
                </div>
              </Surface>
            );
          })}
        </div>
      </div>

      {/* 3 档深度思考契约 */}
      <div className="space-y-2">
        <Text size="label" weight="semibold">
          深度思考契约
        </Text>
        <SegmentedControl
          aria-label="策略深度思考契约"
          value={thinkingPolicy}
          onValueChange={(v: string) => onThinkingPolicyChange(v as ThinkingPolicy)}
          options={[...THINKING_POLICY_OPTIONS]}
        />
        <Text as="div" size="label" tone="muted">
          {thinkingPolicy === 'off'
            ? '关闭思考：仅允许「不支持思考」或「可开关」模型（关闭态零思考泄漏）。'
            : thinkingPolicy === 'always_on'
              ? '强制开启：仅允许「始终开启」或「可开关」模型。'
              : routingMode === 'fixed'
                ? '固定链用户可控：链上全部模型必须为「可开关」模式。'
                : '智能分级用户可控：快链承担关闭态（不支持/可开关），强链承担开启态（始终开启/可开关）。'}
        </Text>
      </div>
    </div>
  );
}
