import {
  BUILTIN_PROFILE_CONSTRAINTS,
  DEFAULT_MODALITY_POLICY_JSON,
  MODALITY_KEYS,
  MODEL_CAPABILITY_LABELS,
  THINKING_MODE_LABELS,
  type BuiltinRoutingProfileKey,
  type CanaryConfig,
  type ModalityFulfillmentMode,
  type ModalityKey,
  type ModalityPolicyJson,
  type ModelCapability,
  type ModelEntityStatus,
  type ModelType,
  type RoutingMode,
  type ThinkingMode,
  type ThinkingPolicy,
} from './model-runtime.js';

/** 四模态在 NATIVE 模式下自动并入的基础必填能力 */
export const MODALITY_TO_NATIVE_CAPABILITY: Record<ModalityKey, ModelCapability> = {
  image: 'vision',
  audio: 'audio_in',
  video: 'video_in',
  document: 'file_in',
};

/** BR-03：维护 thinkingMode 与 reasoning 标签的双向不变量 */
export function normalizeLlmCapabilitiesWithThinking(
  capabilities: readonly ModelCapability[],
  thinkingMode: ThinkingMode,
): ModelCapability[] {
  const set = new Set<ModelCapability>(capabilities);
  if (thinkingMode === 'none') {
    set.delete('reasoning');
  } else {
    set.add('reasoning');
  }
  return [...set];
}

export interface PolicyContractAssetRef {
  readonly modelKey: string;
  readonly displayName: string;
  readonly providerId: string;
  readonly modelType: ModelType;
  readonly capabilities: readonly ModelCapability[];
  readonly thinkingMode: ThinkingMode;
  readonly status: ModelEntityStatus;
}

export interface PolicyContractProfileRef {
  readonly profileKey: string;
  readonly displayName: string;
  readonly requiredCapabilities: readonly ModelCapability[];
  readonly modalityPolicyJson: ModalityPolicyJson | null;
  readonly thinkingPolicy: ThinkingPolicy;
  readonly routingMode: RoutingMode;
  readonly fixedChainJson: readonly string[];
  readonly fastChainJson: readonly string[];
  readonly proChainJson: readonly string[];
  /** 955 可选策略级灰度配置（启用时纳入 958 能力强一致契约校验） */
  readonly canaryConfigJson?: CanaryConfig | null;
  readonly status: ModelEntityStatus;
}

export interface ContractViolation {
  readonly code:
    | 'EMPTY_CHAIN'
    | 'MODEL_NOT_FOUND_OR_INACTIVE'
    | 'MISSING_CAPABILITY'
    | 'THINKING_POLICY_MISMATCH'
    | 'BRIDGE_TARGET_INVALID'
    | 'VIDEO_BRIDGE_FORBIDDEN'
    | 'PRO_NATIVE_REQUIRES_AUTO_TIER'
    | 'BUILTIN_PROFILE_CONSTRAINT_VIOLATION';
  readonly chain?: 'fixed' | 'fast' | 'pro' | 'canary_fixed' | 'canary_fast' | 'canary_pro';
  readonly modelKey?: string;
  readonly modality?: ModalityKey;
  readonly message: string;
}

export interface EffectiveModalitySummary {
  readonly mode: ModalityFulfillmentMode;
  readonly bridgeProfileKey?: string;
  readonly bridgeProfileDisplayName?: string;
}

export interface EffectiveProfileCapabilities {
  readonly baseRequired: readonly ModelCapability[];
  readonly proRequired: readonly ModelCapability[];
  readonly thinkingPolicy: ThinkingPolicy;
  readonly modalities: Record<ModalityKey, EffectiveModalitySummary>;
  readonly isUnboundColdStart: boolean;
}

/** 计算策略对模型链生效的必填能力集合（唯一真源：系统锁定基础能力 ∪ NATIVE 进全链 ∪ PRO_NATIVE 仅进强链） */
export function resolveEffectiveRequiredCapabilities(
  profile: Pick<PolicyContractProfileRef, 'requiredCapabilities' | 'modalityPolicyJson'>,
): {
  readonly baseRequired: readonly ModelCapability[];
  readonly proRequired: readonly ModelCapability[];
} {
  const base = new Set<ModelCapability>(profile.requiredCapabilities);
  const pro = new Set<ModelCapability>(profile.requiredCapabilities);
  const mp = profile.modalityPolicyJson;
  if (mp) {
    for (const key of MODALITY_KEYS) {
      const cap = MODALITY_TO_NATIVE_CAPABILITY[key];
      if (mp[key].mode === 'NATIVE') {
        base.add(cap);
        pro.add(cap);
      } else if (mp[key].mode === 'PRO_NATIVE') {
        pro.add(cap);
      }
    }
  }
  return { baseRequired: [...base], proRequired: [...pro] };
}

/** 计算策略顶部「有效能力预览条」与 962 自省所需的确定性能力摘要 */
export function computeEffectiveProfileCapabilities(
  profile: PolicyContractProfileRef,
  allProfilesByKey?: ReadonlyMap<string, PolicyContractProfileRef>,
): EffectiveProfileCapabilities {
  const { baseRequired, proRequired } = resolveEffectiveRequiredCapabilities(profile);
  const mp = profile.modalityPolicyJson ?? DEFAULT_MODALITY_POLICY_JSON;
  const resolveMod = (key: ModalityKey): EffectiveModalitySummary => {
    const entry = mp[key];
    if (entry.mode !== 'BRIDGE' || !entry.bridgeProfileKey) {
      return { mode: entry.mode };
    }
    const target = allProfilesByKey?.get(entry.bridgeProfileKey);
    return {
      mode: 'BRIDGE',
      bridgeProfileKey: entry.bridgeProfileKey,
      ...(target ? { bridgeProfileDisplayName: target.displayName } : {}),
    };
  };
  const isUnboundColdStart =
    profile.fixedChainJson.length === 0 &&
    profile.fastChainJson.length === 0 &&
    profile.proChainJson.length === 0;

  return {
    baseRequired,
    proRequired,
    thinkingPolicy: profile.thinkingPolicy,
    modalities: {
      image: resolveMod('image'),
      audio: resolveMod('audio'),
      video: resolveMod('video'),
      document: resolveMod('document'),
    },
    isUnboundColdStart,
  };
}

/** BR-08：校验单个模态 BRIDGE 绑定的辅助策略合法性（按有效必填能力判定，禁止自环） */
export function isBridgeTargetCompatible(
  sourceProfileKey: string,
  modality: ModalityKey,
  target: PolicyContractProfileRef,
): boolean {
  if (modality === 'video') return false;
  if (target.profileKey === sourceProfileKey) return false;
  if (target.status !== 'ACTIVE') return false;
  const hasModels =
    target.routingMode === 'fixed'
      ? target.fixedChainJson.length > 0
      : target.fastChainJson.length > 0 && target.proChainJson.length > 0;
  if (!hasModels) return false;
  const targetEffectiveBase = resolveEffectiveRequiredCapabilities(target).baseRequired;
  if (modality === 'image') {
    return targetEffectiveBase.includes('ocr') || targetEffectiveBase.includes('vision');
  }
  if (modality === 'audio') return targetEffectiveBase.includes('asr');
  if (modality === 'document') return targetEffectiveBase.includes('ocr');
  return false;
}

function validateModalityBridges(
  profile: PolicyContractProfileRef,
  allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>,
  violations: ContractViolation[],
): void {
  const mp = profile.modalityPolicyJson;
  if (!mp) return;
  if (mp.video.mode === 'BRIDGE') {
    violations.push({
      code: 'VIDEO_BRIDGE_FORBIDDEN',
      modality: 'video',
      message: '视频模态暂不支持策略桥接，仅可选择「关闭」「全链原生」或「仅强链原生」',
    });
  }
  for (const mod of ['image', 'audio', 'document'] as const) {
    const entry = mp[mod];
    if (entry.mode !== 'BRIDGE') continue;
    const target = entry.bridgeProfileKey ? allProfilesByKey.get(entry.bridgeProfileKey) : undefined;
    if (!target || !isBridgeTargetCompatible(profile.profileKey, mod, target)) {
      violations.push({
        code: 'BRIDGE_TARGET_INVALID',
        modality: mod,
        message: `模态 ${mod} 的桥接辅助策略不存在、已停用、未绑定模型或能力域不匹配`,
      });
    }
  }
}

function validateChainAssets(
  chain: 'fixed' | 'fast' | 'pro' | 'canary_fixed' | 'canary_fast' | 'canary_pro',
  keys: readonly string[],
  required: readonly ModelCapability[],
  assetsByKey: ReadonlyMap<string, PolicyContractAssetRef>,
  violations: ContractViolation[],
): PolicyContractAssetRef[] {
  if (keys.length === 0) {
    violations.push({ code: 'EMPTY_CHAIN', chain, message: `${chain} 链路不能为空` });
    return [];
  }
  const resolved: PolicyContractAssetRef[] = [];
  for (const key of keys) {
    const asset = assetsByKey.get(key);
    if (!asset || asset.status !== 'ACTIVE') {
      violations.push({
        code: 'MODEL_NOT_FOUND_OR_INACTIVE',
        chain,
        modelKey: key,
        message: `模型 ${key} 不存在或已停用`,
      });
      continue;
    }
    resolved.push(asset);
    const missing = required.filter((cap) => !asset.capabilities.includes(cap));
    if (missing.length > 0) {
      const missingLabels = missing.map((c) => MODEL_CAPABILITY_LABELS[c] ?? c).join('、');
      violations.push({
        code: 'MISSING_CAPABILITY',
        chain,
        modelKey: key,
        message: `模型「${asset.displayName}」缺少必填能力：${missingLabels}`,
      });
    }
  }
  return resolved;
}

/** 校验单个节点在指定链与思考策略下是否合规，返回中文不合规原因（合规返回 null） */
function checkNodeThinkingCompatibility(
  routingMode: RoutingMode,
  chain: 'fixed' | 'fast' | 'pro',
  policy: ThinkingPolicy,
  node: PolicyContractAssetRef,
): string | null {
  if (policy === 'off' && node.thinkingMode === 'always_on') {
    return `策略关闭深度思考，不允许始终开启思考模型「${node.displayName}」`;
  }
  if (policy === 'always_on' && node.thinkingMode === 'none') {
    return `策略强制开启深度思考，不允许不支持思考的模型「${node.displayName}」`;
  }
  if (policy !== 'user_controlled') return null;

  if (routingMode === 'fixed' && node.thinkingMode !== 'toggleable') {
    return `固定链用户可控思考要求模型支持思考开关，但「${node.displayName}」为${THINKING_MODE_LABELS[node.thinkingMode]}`;
  }
  if (chain === 'fast' && node.thinkingMode === 'always_on') {
    return `用户可控模式下，快链承担关闭态，不允许始终开启思考模型「${node.displayName}」`;
  }
  if (chain === 'pro' && node.thinkingMode === 'none') {
    return `用户可控模式下，强链承担开启态，不允许不支持思考的模型「${node.displayName}」`;
  }
  return null;
}

/** BR-03：轻量裁决策略禁止挂载始终开启深度思考的模型 */
function checkJevThinkingViolation(
  required: readonly ModelCapability[],
  node: PolicyContractAssetRef,
): string | null {
  if (!required.includes('jev')) return null;
  if (node.thinkingMode === 'always_on') {
    return `轻量裁决策略不允许挂载始终开启深度思考的模型「${node.displayName}」`;
  }
  return null;
}

/** 校验内置策略特化约束与 PRO_NATIVE 路由模式结构不变量（任意状态均生效，不受停用或冷启动空链豁免） */
export function validateBuiltinAndModalityConstraints(
  profile: Pick<
    PolicyContractProfileRef,
    'profileKey' | 'displayName' | 'routingMode' | 'thinkingPolicy' | 'modalityPolicyJson'
  >,
): ContractViolation[] {
  const violations: ContractViolation[] = [];
  const mp = profile.modalityPolicyJson;

  if (mp && profile.routingMode === 'fixed') {
    for (const mod of MODALITY_KEYS) {
      if (mp[mod].mode === 'PRO_NATIVE') {
        violations.push({
          code: 'PRO_NATIVE_REQUIRES_AUTO_TIER',
          modality: mod,
          message: '固定主备链模式下不支持「仅强链原生」，请切换为「全链原生」或启用双档智能分级',
        });
      }
    }
  }

  if (mp?.video.mode === 'BRIDGE') {
    violations.push({
      code: 'VIDEO_BRIDGE_FORBIDDEN',
      modality: 'video',
      message: '视频模态暂不支持策略桥接，仅可选择「关闭」「全链原生」或「仅强链原生」',
    });
  }

  const constraint = BUILTIN_PROFILE_CONSTRAINTS[profile.profileKey as BuiltinRoutingProfileKey];
  if (!constraint) return violations;

  if (!constraint.allowAutoTier && profile.routingMode === 'auto_tier') {
    violations.push({
      code: 'BUILTIN_PROFILE_CONSTRAINT_VIOLATION',
      message: `系统专用策略「${profile.displayName}」仅支持固定主备链模式`,
    });
  }
  if (!constraint.allowedThinkingPolicies.includes(profile.thinkingPolicy)) {
    violations.push({
      code: 'BUILTIN_PROFILE_CONSTRAINT_VIOLATION',
      message: `策略「${profile.displayName}」不支持当前深度思考契约`,
    });
  }
  if (constraint.requireNativeImage) {
    const imgMode = mp?.image.mode ?? 'OFF';
    if (imgMode !== 'NATIVE' && imgMode !== 'PRO_NATIVE') {
      violations.push({
        code: 'BUILTIN_PROFILE_CONSTRAINT_VIOLATION',
        modality: 'image',
        message: '多模态对话策略承接图片理解任务，图片模态须保持原生（全链原生或仅强链原生）',
      });
    }
  }
  return violations;
}

/** BR-07 & BR-08：策略强一致契约全量校验（结构与内置特化约束任意状态生效，模型链校验对 ACTIVE 非冷启动执行） */
export function evaluateRoutingProfileContract(
  profile: PolicyContractProfileRef,
  assetsByKey: ReadonlyMap<string, PolicyContractAssetRef>,
  allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>,
  options?: { readonly allowEmptySystemColdStart?: boolean },
): { readonly valid: boolean; readonly violations: readonly ContractViolation[] } {
  const structuralViolations = validateBuiltinAndModalityConstraints(profile);
  if (structuralViolations.length > 0 && profile.status !== 'ACTIVE') {
    return { valid: false, violations: structuralViolations };
  }
  if (profile.status !== 'ACTIVE') return { valid: true, violations: [] };

  const isAllEmpty =
    profile.fixedChainJson.length === 0 &&
    profile.fastChainJson.length === 0 &&
    profile.proChainJson.length === 0;
  if (isAllEmpty && options?.allowEmptySystemColdStart) {
    return { valid: structuralViolations.length === 0, violations: structuralViolations };
  }

  const violations: ContractViolation[] = [...structuralViolations];
  const { baseRequired, proRequired } = resolveEffectiveRequiredCapabilities(profile);
  // validateBuiltinAndModalityConstraints 已检查 video BRIDGE，避免重复追加
  const bridgeViolations: ContractViolation[] = [];
  validateModalityBridges(profile, allProfilesByKey, bridgeViolations);
  for (const bv of bridgeViolations) {
    if (bv.code !== 'VIDEO_BRIDGE_FORBIDDEN') violations.push(bv);
  }

  const isLlmProfile = profile.requiredCapabilities.includes('chat');
  const checkThinking = (
    chain: 'fixed' | 'fast' | 'pro' | 'canary_fixed' | 'canary_fast' | 'canary_pro',
    nodes: readonly PolicyContractAssetRef[],
    required: readonly ModelCapability[],
  ) => {
    const baseChain: 'fixed' | 'fast' | 'pro' =
      chain === 'canary_fixed'
        ? 'fixed'
        : chain === 'canary_fast'
          ? 'fast'
          : chain === 'canary_pro'
            ? 'pro'
            : chain;
    for (const node of nodes) {
      if (isLlmProfile) {
        const msg = checkNodeThinkingCompatibility(profile.routingMode, baseChain, profile.thinkingPolicy, node);
        if (msg) {
          violations.push({ code: 'THINKING_POLICY_MISMATCH', chain, modelKey: node.modelKey, message: msg });
        }
      }
      const jevMsg = checkJevThinkingViolation(required, node);
      if (jevMsg) {
        violations.push({ code: 'THINKING_POLICY_MISMATCH', chain, modelKey: node.modelKey, message: jevMsg });
      }
    }
  };

  if (profile.routingMode === 'fixed') {
    const nodes = validateChainAssets('fixed', profile.fixedChainJson, baseRequired, assetsByKey, violations);
    checkThinking('fixed', nodes, baseRequired);
    if (profile.canaryConfigJson?.enabled && profile.canaryConfigJson.fixedModelKey) {
      const canaryNodes = validateChainAssets(
        'canary_fixed',
        [profile.canaryConfigJson.fixedModelKey],
        baseRequired,
        assetsByKey,
        violations,
      );
      checkThinking('canary_fixed', canaryNodes, baseRequired);
    }
  } else {
    const fastNodes = validateChainAssets('fast', profile.fastChainJson, baseRequired, assetsByKey, violations);
    const proNodes = validateChainAssets('pro', profile.proChainJson, proRequired, assetsByKey, violations);
    checkThinking('fast', fastNodes, baseRequired);
    checkThinking('pro', proNodes, proRequired);
    if (profile.canaryConfigJson?.enabled) {
      if (profile.canaryConfigJson.fastModelKey) {
        const canaryFast = validateChainAssets(
          'canary_fast',
          [profile.canaryConfigJson.fastModelKey],
          baseRequired,
          assetsByKey,
          violations,
        );
        checkThinking('canary_fast', canaryFast, baseRequired);
      }
      if (profile.canaryConfigJson.proModelKey) {
        const canaryPro = validateChainAssets(
          'canary_pro',
          [profile.canaryConfigJson.proModelKey],
          proRequired,
          assetsByKey,
          violations,
        );
        checkThinking('canary_pro', canaryPro, proRequired);
      }
    }
  }

  return { valid: violations.length === 0, violations };
}

/** UI-03 / COPY-05：候选模型选择器实时分组，不达标模型置灰并逐条列明缺失项 */
export function filterCandidateModelsForChain<T extends PolicyContractAssetRef>(input: {
  readonly profile: Pick<
    PolicyContractProfileRef,
    'requiredCapabilities' | 'modalityPolicyJson' | 'thinkingPolicy' | 'routingMode'
  >;
  readonly chain: 'fixed' | 'fast' | 'pro';
  readonly assets: readonly T[];
}): {
  readonly eligible: T[];
  readonly ineligible: Array<{ readonly model: T; readonly reasons: string[] }>;
} {
  const { baseRequired, proRequired } = resolveEffectiveRequiredCapabilities(input.profile);
  const required = input.chain === 'pro' ? proRequired : baseRequired;
  const isLlmProfile = input.profile.requiredCapabilities.includes('chat');
  const eligible: T[] = [];
  const ineligible: Array<{ readonly model: T; readonly reasons: string[] }> = [];

  for (const model of input.assets) {
    const reasons: string[] = [];
    if (model.status !== 'ACTIVE') {
      reasons.push('模型已停用');
    }
    const missing = required.filter((cap) => !model.capabilities.includes(cap));
    if (missing.length > 0) {
      reasons.push(`缺少能力：${missing.map((c) => MODEL_CAPABILITY_LABELS[c] ?? c).join('、')}`);
    }
    if (isLlmProfile) {
      const thinkingErr = checkNodeThinkingCompatibility(
        input.profile.routingMode,
        input.chain,
        input.profile.thinkingPolicy,
        model,
      );
      if (thinkingErr) reasons.push(thinkingErr);
    }
    const jevThinkingErr = checkJevThinkingViolation(required, model);
    if (jevThinkingErr) reasons.push(jevThinkingErr);
    if (reasons.length === 0) {
      eligible.push(model);
    } else {
      ineligible.push({ model, reasons });
    }
  }

  return { eligible, ineligible };
}

export * from './model-policy-impact.js';
