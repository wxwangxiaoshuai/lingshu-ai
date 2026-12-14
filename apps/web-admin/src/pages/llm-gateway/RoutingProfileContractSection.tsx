import { useMemo } from 'react';
import {
  DEFAULT_MODALITY_POLICY_JSON,
  MODALITY_KEYS,
  MODALITY_KEY_LABELS,
  MODALITY_MODE_LABELS,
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
  /** 仅渲染表格契约区（不含顶部预览条；预览由父级 info 条负责） */
  readonly hidePreview?: boolean;
}

/** 多模态履行契约表 + 深度思考（对齐 gateway.html routeDialog contract） */
export function RoutingProfileContractSection({
  profileRef,
  allProfiles,
  routingMode,
  modalityPolicy,
  thinkingPolicy,
  onModalityChange,
  onThinkingPolicyChange,
  hidePreview = true,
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

  const previewBits = MODALITY_KEYS.map((mod) => {
    const m = effective.modalities[mod];
    if (m.mode === 'OFF') return null;
    return `${MODALITY_KEY_LABELS[mod]}${m.mode === 'NATIVE' ? '原生' : '桥接'}`;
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
            <th scope="col">辅助策略</th>
          </tr>
        </thead>
        <tbody>
          {MODALITY_KEYS.map((mod) => {
            const entry = modalityPolicy[mod];
            const bridgeOpts = mod === 'video' ? [] : getBridgeOptions(mod);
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
                      updateModality(
                        mod,
                        mode,
                        mode === 'BRIDGE' ? (entry.bridgeProfileKey ?? bridgeOpts[0]?.value) : undefined,
                      );
                    }}
                    options={[
                      { value: 'OFF', label: MODALITY_MODE_LABELS.OFF },
                      { value: 'NATIVE', label: '原生' },
                      {
                        value: 'BRIDGE',
                        label: '桥接',
                        disabled: mod === 'video',
                      },
                    ]}
                  />
                </td>
                <td>
                  {mod === 'video' ? (
                    <Text size="label" tone="muted">
                      不支持桥接
                    </Text>
                  ) : entry.mode === 'BRIDGE' ? (
                    bridgeOpts.length === 0 ? (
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
                    )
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
            options={[...THINKING_POLICY_OPTIONS]}
          />
        )}
      </FormField>
      <Text as="div" size="label" tone="muted">
        {thinkingPolicy === 'off'
          ? '关闭思考：仅允许「不支持思考」或「可开关」模型。'
          : thinkingPolicy === 'always_on'
            ? '强制开启：仅允许「始终开启」或「可开关」模型。'
            : routingMode === 'fixed'
              ? '固定链用户可控：链上全部模型必须为「可开关」模式。'
              : '智能分级：快链承担关闭态，强链承担开启态。'}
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
  const profilesMap = new Map(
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
      } satisfies PolicyContractProfileRef,
    ]),
  );
  const effective = computeEffectiveProfileCapabilities(profileRef, profilesMap);
  const mods = MODALITY_KEYS.map((mod) => {
    const m = effective.modalities[mod];
    if (m.mode === 'OFF') return null;
    return `${MODALITY_KEY_LABELS[mod]}${m.mode === 'NATIVE' ? '原生' : '桥接'}`;
  }).filter(Boolean);
  return `生效能力预览　${typeLabel}${mods.length ? ` · ${mods.join(' / ')}` : ''} · ${THINKING_POLICY_LABELS[effective.thinkingPolicy]}`;
}
