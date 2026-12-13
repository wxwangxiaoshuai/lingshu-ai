# 963 供评审代码设计附录（CODE_DESIGN）

> 关联主文档：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码，未执行编译/测试）
> 本附录展示决定系统正确性的核心类型、契约纯函数引擎、端点物化解析、L3 微探针与反向保护事务骨架，不隐藏待审分支。

---

## 1. `packages/shared` 契约与策略纯函数引擎

**对应文件**：`packages/shared/src/model-runtime.ts`（扩展） + `packages/shared/src/model-policy-contract.ts`（新增）
**审查重点**：
1. 能力模型 v2 与 `thinkingMode` 不变量（`none` 严禁带 `reasoning`；`always_on`/`toggleable` 必带 `reasoning`）。
2. `auto_tier` 思考分档与 `NATIVE` 模态并入契约的边界判定是否完备。
3. 资产变更反向保护三态判定（`SAFE` / `CONFIRM_REMOVE_BACKUP` / `BLOCKED`）是否覆盖编辑能力、停用模型、停用厂商、清空异构凭证与停用辅助策略全部场景。

```ts
// 设计示意：packages/shared/src/model-policy-contract.ts
import type { ModelCapability, ModelEntityStatus, ModelType, RoutingMode } from './model-runtime.js';

export type ThinkingMode = 'none' | 'always_on' | 'toggleable';
export type CapabilitySource = 'manual' | 'probed' | 'vendor_native' | 'open_catalog' | 'heuristic';
export type ModelLockedField = 'capabilities' | 'thinkingMode' | 'configJson';
export type ModalityKey = 'image' | 'audio' | 'video' | 'document';
export type ModalityFulfillmentMode = 'OFF' | 'NATIVE' | 'BRIDGE';
export type ThinkingPolicy = 'off' | 'user_controlled' | 'always_on';

export interface ModalityPolicyEntry {
  readonly mode: ModalityFulfillmentMode;
  /** 仅 mode === 'BRIDGE' 时必填；video 禁止 BRIDGE */
  readonly bridgeProfileKey?: string;
}

export interface ModalityPolicyJson {
  readonly image: ModalityPolicyEntry;
  readonly audio: ModalityPolicyEntry;
  readonly video: ModalityPolicyEntry;
  readonly document: ModalityPolicyEntry;
}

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
  readonly profileType: 'system' | 'custom';
  readonly requiredCapabilities: readonly ModelCapability[];
  readonly proRequiredCapabilities: readonly ModelCapability[];
  readonly modalityPolicyJson: ModalityPolicyJson | null;
  readonly thinkingPolicy: ThinkingPolicy;
  readonly routingMode: RoutingMode;
  readonly fixedChainJson: readonly string[];
  readonly fastChainJson: readonly string[];
  readonly proChainJson: readonly string[];
  readonly status: ModelEntityStatus;
}

export interface ContractViolation {
  readonly code:
    | 'EMPTY_CHAIN'
    | 'MODEL_NOT_FOUND_OR_INACTIVE'
    | 'MISSING_CAPABILITY'
    | 'THINKING_POLICY_MISMATCH'
    | 'BRIDGE_TARGET_INVALID'
    | 'VIDEO_BRIDGE_FORBIDDEN';
  readonly chain?: 'fixed' | 'fast' | 'pro';
  readonly modelKey?: string;
  readonly modality?: ModalityKey;
  readonly message: string;
}

/** 计算策略对模型链生效的必填能力集合（基础必填 ∪ NATIVE 模态自动并入能力） */
export function resolveEffectiveRequiredCapabilities(
  profile: Pick<PolicyContractProfileRef, 'requiredCapabilities' | 'proRequiredCapabilities' | 'modalityPolicyJson'>,
): {
  readonly baseRequired: readonly ModelCapability[];
  readonly proRequired: readonly ModelCapability[];
} {
  const base = new Set<ModelCapability>(profile.requiredCapabilities);
  const mp = profile.modalityPolicyJson;
  if (mp) {
    for (const key of ['image', 'audio', 'video', 'document'] as const) {
      if (mp[key].mode === 'NATIVE') {
        base.add(MODALITY_TO_NATIVE_CAPABILITY[key]);
      }
    }
  }
  const pro = new Set<ModelCapability>([...base, ...profile.proRequiredCapabilities]);
  return { baseRequired: [...base], proRequired: [...pro] };
}

/** BR-08：校验单个模态 BRIDGE 绑定的辅助策略合法性（按有效必填能力判定，禁止自环） */
function isBridgeTargetCompatible(
  sourceProfileKey: string,
  modality: ModalityKey,
  target: PolicyContractProfileRef,
): boolean {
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

/** BR-07 & BR-08：策略强一致契约全量校验（仅对 ACTIVE 且非冷启动空链执行） */
export function evaluateRoutingProfileContract(
  profile: PolicyContractProfileRef,
  assetsByKey: ReadonlyMap<string, PolicyContractAssetRef>,
  allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>,
  options?: { readonly allowEmptySystemColdStart?: boolean },
): { readonly valid: boolean; readonly violations: readonly ContractViolation[] } {
  if (profile.status !== 'ACTIVE') return { valid: true, violations: [] };

  const isAllEmpty =
    profile.fixedChainJson.length === 0 &&
    profile.fastChainJson.length === 0 &&
    profile.proChainJson.length === 0;
  if (isAllEmpty && options?.allowEmptySystemColdStart && profile.profileType === 'system') {
    return { valid: true, violations: [] };
  }

  const violations: ContractViolation[] = [];
  const { baseRequired, proRequired } = resolveEffectiveRequiredCapabilities(profile);

  // 1. 模态 BRIDGE 强绑定校验
  const mp = profile.modalityPolicyJson;
  if (mp) {
    if (mp.video.mode === 'BRIDGE') {
      violations.push({
        code: 'VIDEO_BRIDGE_FORBIDDEN',
        modality: 'video',
        message: '视频模态暂不支持策略桥接，仅可选择「关闭」或「模型原生」',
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

  // 2. 链路非空、节点 ACTIVE 与能力集强一致校验
  const checkChain = (
    chain: 'fixed' | 'fast' | 'pro',
    keys: readonly string[],
    required: readonly ModelCapability[],
  ): PolicyContractAssetRef[] => {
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
        violations.push({
          code: 'MISSING_CAPABILITY',
          chain,
          modelKey: key,
          message: `模型「${asset.displayName}」缺少必填能力：${missing.join('、')}`,
        });
      }
    }
    return resolved;
  };

  const isLlmProfile = profile.requiredCapabilities.includes('chat');
  if (profile.routingMode === 'fixed') {
    const nodes = checkChain('fixed', profile.fixedChainJson, baseRequired);
    if (isLlmProfile) {
      for (const node of nodes) {
        if (profile.thinkingPolicy === 'off' && node.thinkingMode === 'always_on') {
          violations.push({
            code: 'THINKING_POLICY_MISMATCH',
            chain: 'fixed',
            modelKey: node.modelKey,
            message: `策略关闭深度思考，但模型「${node.displayName}」为始终开启思考`,
          });
        } else if (profile.thinkingPolicy === 'always_on' && node.thinkingMode === 'none') {
          violations.push({
            code: 'THINKING_POLICY_MISMATCH',
            chain: 'fixed',
            modelKey: node.modelKey,
            message: `策略强制开启深度思考，但模型「${node.displayName}」不支持思考`,
          });
        } else if (profile.thinkingPolicy === 'user_controlled' && node.thinkingMode !== 'toggleable') {
          violations.push({
            code: 'THINKING_POLICY_MISMATCH',
            chain: 'fixed',
            modelKey: node.modelKey,
            message: `固定链用户可控思考要求模型支持思考开关，但「${node.displayName}」为 ${node.thinkingMode}`,
          });
        }
      }
    }
  } else {
    const fastNodes = checkChain('fast', profile.fastChainJson, baseRequired);
    const proNodes = checkChain('pro', profile.proChainJson, proRequired);
    if (isLlmProfile) {
      validateAutoTierThinking(profile.thinkingPolicy, fastNodes, proNodes, violations);
    }
  }

  return { valid: violations.length === 0, violations };
}

/** BR-08：auto_tier 三档深度思考矩阵校验 */
function validateAutoTierThinking(
  policy: ThinkingPolicy,
  fastNodes: readonly PolicyContractAssetRef[],
  proNodes: readonly PolicyContractAssetRef[],
  violations: ContractViolation[],
): void {
  if (policy === 'off') {
    for (const [chain, nodes] of [['fast', fastNodes], ['pro', proNodes]] as const) {
      for (const n of nodes) {
        if (n.thinkingMode === 'always_on') {
          violations.push({
            code: 'THINKING_POLICY_MISMATCH',
            chain,
            modelKey: n.modelKey,
            message: `策略关闭深度思考，${chain} 链不允许始终开启思考模型「${n.displayName}」`,
          });
        }
      }
    }
    return;
  }
  if (policy === 'always_on') {
    for (const [chain, nodes] of [['fast', fastNodes], ['pro', proNodes]] as const) {
      for (const n of nodes) {
        if (n.thinkingMode === 'none') {
          violations.push({
            code: 'THINKING_POLICY_MISMATCH',
            chain,
            modelKey: n.modelKey,
            message: `策略强制开启深度思考，${chain} 链不允许不支持思考的模型「${n.displayName}」`,
          });
        }
      }
    }
    return;
  }
  // policy === 'user_controlled'：
  // 合法组合 1：全为 toggleable；合法组合 2：fast 全为 none|toggleable 且 pro 全为 always_on|toggleable
  // 两者合并等价于：fast 不允许 always_on，且 pro 不允许 none
  for (const n of fastNodes) {
    if (n.thinkingMode === 'always_on') {
      violations.push({
        code: 'THINKING_POLICY_MISMATCH',
        chain: 'fast',
        modelKey: n.modelKey,
        message: `用户可控模式下，快链承担关闭态，不允许始终开启思考模型「${n.displayName}」`,
      });
    }
  }
  for (const n of proNodes) {
    if (n.thinkingMode === 'none') {
      violations.push({
        code: 'THINKING_POLICY_MISMATCH',
        chain: 'pro',
        modelKey: n.modelKey,
        message: `用户可控模式下，强链承担开启态，不允许不支持思考的模型「${n.displayName}」`,
      });
    }
  }
}

export type AssetImpactVerdict = 'SAFE' | 'CONFIRM_REMOVE_BACKUP' | 'BLOCKED';

export interface AssetImpactItem {
  readonly profileKey: string;
  readonly profileDisplayName: string;
  readonly reason: string;
  readonly removableAsBackup: boolean;
  readonly affectedChains: readonly ('fixed' | 'fast' | 'pro')[];
}

/** BR-09：资产/厂商/辅助策略变更的统一反向依赖影响评估 */
export function evaluateAssetChangeImpact(input: {
  readonly kind: 'edit_model' | 'disable_or_delete_models' | 'disable_or_delete_profile';
  /** edit_model 时传入拟变更后的资产快照；disable_or_delete_models 时传入受影响的 modelKeys */
  readonly updatedModel?: PolicyContractAssetRef;
  readonly removedModelKeys?: readonly string[];
  readonly targetProfileKey?: string;
  readonly allAssetsByKey: ReadonlyMap<string, PolicyContractAssetRef>;
  readonly allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>;
}): {
  readonly verdict: AssetImpactVerdict;
  readonly impacts: readonly AssetImpactItem[];
} {
  const impacts: AssetImpactItem[] = [];

  if (input.kind === 'disable_or_delete_profile' && input.targetProfileKey) {
    for (const p of input.allProfilesByKey.values()) {
      if (p.status !== 'ACTIVE' || p.profileKey === input.targetProfileKey || !p.modalityPolicyJson) continue;
      for (const mod of ['image', 'audio', 'document'] as const) {
        const entry = p.modalityPolicyJson[mod];
        if (entry.mode === 'BRIDGE' && entry.bridgeProfileKey === input.targetProfileKey) {
          impacts.push({
            profileKey: p.profileKey,
            profileDisplayName: p.displayName,
            reason: `被策略「${p.displayName}」的 ${mod} 模态桥接绑定`,
            removableAsBackup: false,
            affectedChains: [],
          });
        }
      }
    }
    return { verdict: impacts.length > 0 ? 'BLOCKED' : 'SAFE', impacts };
  }

  if (input.kind === 'edit_model' && input.updatedModel) {
    const nextAssets = new Map(input.allAssetsByKey);
    nextAssets.set(input.updatedModel.modelKey, input.updatedModel);
    for (const p of input.allProfilesByKey.values()) {
      if (p.status !== 'ACTIVE') continue;
      const inProfile =
        p.fixedChainJson.includes(input.updatedModel.modelKey) ||
        p.fastChainJson.includes(input.updatedModel.modelKey) ||
        p.proChainJson.includes(input.updatedModel.modelKey);
      if (!inProfile) continue;
      const check = evaluateRoutingProfileContract(p, nextAssets, input.allProfilesByKey);
      if (!check.valid) {
        impacts.push({
          profileKey: p.profileKey,
          profileDisplayName: p.displayName,
          reason: check.violations.map((v) => v.message).join('；'),
          removableAsBackup: false,
          affectedChains: [],
        });
      }
    }
    return { verdict: impacts.length > 0 ? 'BLOCKED' : 'SAFE', impacts };
  }

  if (input.kind === 'disable_or_delete_models' && input.removedModelKeys?.length) {
    const removeSet = new Set(input.removedModelKeys);
    const nextAssets = new Map(input.allAssetsByKey);
    for (const mk of removeSet) nextAssets.delete(mk);

    let hasBlocker = false;
    for (const p of input.allProfilesByKey.values()) {
      if (p.status !== 'ACTIVE') continue;
      const hitFixed = p.fixedChainJson.some((k) => removeSet.has(k));
      const hitFast = p.fastChainJson.some((k) => removeSet.has(k));
      const hitPro = p.proChainJson.some((k) => removeSet.has(k));
      if (!hitFixed && !hitFast && !hitPro) continue;

      const prunedProfile: PolicyContractProfileRef = {
        ...p,
        fixedChainJson: p.fixedChainJson.filter((k) => !removeSet.has(k)),
        fastChainJson: p.fastChainJson.filter((k) => !removeSet.has(k)),
        proChainJson: p.proChainJson.filter((k) => !removeSet.has(k)),
      };
      const checkAfterPrune = evaluateRoutingProfileContract(prunedProfile, nextAssets, input.allProfilesByKey);
      const affectedChains: ('fixed' | 'fast' | 'pro')[] = [];
      if (hitFixed) affectedChains.push('fixed');
      if (hitFast) affectedChains.push('fast');
      if (hitPro) affectedChains.push('pro');

      if (!checkAfterPrune.valid) {
        hasBlocker = true;
        impacts.push({
          profileKey: p.profileKey,
          profileDisplayName: p.displayName,
          reason: checkAfterPrune.violations.map((v) => v.message).join('；'),
          removableAsBackup: false,
          affectedChains,
        });
      } else {
        impacts.push({
          profileKey: p.profileKey,
          profileDisplayName: p.displayName,
          reason: `移出后剩余链仍满足契约，可作为备选节点安全移出`,
          removableAsBackup: true,
          affectedChains,
        });
      }
    }
    if (impacts.length === 0) return { verdict: 'SAFE', impacts };
    return { verdict: hasBlocker ? 'BLOCKED' : 'CONFIRM_REMOVE_BACKUP', impacts };
  }

  return { verdict: 'SAFE', impacts: [] };
}
```

---

## 2. 统一厂商目录与端点物化解析

**对应文件**：`packages/model-runtime/src/protocols/presets.ts`（重构，彻底删除 `PROVIDER_PRESETS` 与 `SERVICE_PROVIDER_PRESETS`）
**审查重点**：
1. 内置厂商多能力域默认映射清晰无重复；`custom` 保持单端点极简模式。
2. 异构凭证域（如阿里云内容安全 `moderation_aliyun` 的 AK/SK）缺失覆写凭证时 Fail-Fast 报错，不影响同厂商其他能力域。

```ts
// 设计示意：packages/model-runtime/src/protocols/presets.ts
import {
  AppError,
  MODEL_PROTOCOL_MANIFEST,
  type ModelProviderPreset,
  type ModelType,
  type ModelWireProtocol,
} from '@lingshu/shared';
import type { DecryptedProviderAccount, DecryptedProviderConfig } from '../types.js';

export interface VendorDomainDefault {
  readonly defaultProtocol: ModelWireProtocol;
  readonly allowedProtocols: readonly ModelWireProtocol[];
  readonly defaultBaseUrl: string;
  /** 'primary' 复用厂商主 API Key；'aliyun_ak_sk' 需在能力域覆写独立 AK/SK */
  readonly credentialMode: 'primary' | 'aliyun_ak_sk';
  readonly supportsDiscovery: boolean;
}

export interface UnifiedVendorSpec {
  readonly preset: ModelProviderPreset;
  readonly displayName: string;
  readonly defaultProviderCode: string;
  readonly domains: Partial<Record<ModelType, VendorDomainDefault>>;
}

export const UNIFIED_VENDOR_CATALOG: Record<ModelProviderPreset, UnifiedVendorSpec> = {
  // 沿用 0020 决议：aliyun_bailian 作为「千问」统一网关预设；后续需接入百炼 DashScope 官方时另增独立预设
  aliyun_bailian: {
    preset: 'aliyun_bailian',
    displayName: '千问',
    defaultProviderCode: 'qianwen',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat', 'openai_responses'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      embedding: {
        defaultProtocol: 'embedding_openai',
        allowedProtocols: ['embedding_openai'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      rerank: {
        defaultProtocol: 'dashscope_rerank',
        allowedProtocols: ['dashscope_rerank'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      ocr: {
        // 文档解析报文与千问网关不同，沿用原文档解析默认地址
        defaultProtocol: 'ocr_cloud_aliyun',
        allowedProtocols: ['ocr_cloud_aliyun'],
        defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      moderation: {
        defaultProtocol: 'moderation_aliyun',
        allowedProtocols: ['moderation_aliyun'],
        defaultBaseUrl: 'https://green-cip.cn-shanghai.aliyuncs.com',
        credentialMode: 'aliyun_ak_sk',
        supportsDiscovery: true,
      },
      image_gen: {
        defaultProtocol: 'dashscope_image_async',
        allowedProtocols: ['dashscope_image_async', 'image_openai'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      video_gen: {
        defaultProtocol: 'dashscope_video_async',
        allowedProtocols: ['dashscope_video_async'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      asr: {
        defaultProtocol: 'dashscope_asr_async',
        allowedProtocols: ['dashscope_asr_async'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      tts: {
        defaultProtocol: 'dashscope_tts',
        allowedProtocols: ['dashscope_tts'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
    },
  },
  volcengine_ark: {
    preset: 'volcengine_ark',
    displayName: '火山方舟',
    defaultProviderCode: 'volcengine_ark',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat', 'openai_responses'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      embedding: {
        defaultProtocol: 'embedding_openai',
        allowedProtocols: ['embedding_openai'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      image_gen: {
        defaultProtocol: 'image_openai',
        allowedProtocols: ['image_openai'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      video_gen: {
        defaultProtocol: 'ark_video_async',
        allowedProtocols: ['ark_video_async'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
    },
  },
  zhipu_glm: {
    preset: 'zhipu_glm',
    displayName: '智谱 GLM',
    defaultProviderCode: 'zhipu_glm',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      embedding: {
        defaultProtocol: 'embedding_openai',
        allowedProtocols: ['embedding_openai'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      ocr: {
        defaultProtocol: 'ocr_zhipu_layout',
        allowedProtocols: ['ocr_zhipu_layout'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      image_gen: {
        defaultProtocol: 'image_openai',
        allowedProtocols: ['image_openai'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      video_gen: {
        defaultProtocol: 'zhipu_video_async',
        allowedProtocols: ['zhipu_video_async'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
    },
  },
  deepseek: {
    preset: 'deepseek',
    displayName: 'DeepSeek 官方',
    defaultProviderCode: 'deepseek',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat'],
        defaultBaseUrl: 'https://api.deepseek.com/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
    },
  },
  moonshot_kimi: {
    preset: 'moonshot_kimi',
    displayName: '月之暗面 Kimi',
    defaultProviderCode: 'moonshot_kimi',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat'],
        defaultBaseUrl: 'https://api.moonshot.cn/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
    },
  },
  custom: {
    preset: 'custom',
    displayName: '自定义接入',
    defaultProviderCode: '',
    domains: {},
  },
};

/**
 * 将「统一厂商账号 + 能力域局部覆写 + 单模型协议覆写」物化为驱动层消费的标准 DecryptedProviderConfig
 * 驱动层完全无感知统一账号结构，零重复代码。
 */
export function resolveEffectiveProviderEndpoint(
  account: DecryptedProviderAccount,
  modelType: ModelType,
  protocolOverride?: ModelWireProtocol | null,
): DecryptedProviderConfig {
  if (account.preset === 'custom') {
    if (!account.customProtocol || !account.customBaseUrl) {
      throw AppError.of({
        code: 'PROVIDER_MISCONFIGURED',
        httpStatus: 422,
        message: `自定义渠道「${account.displayName}」缺少协议或接口地址`,
      });
    }
    return {
      id: account.id,
      providerCode: account.providerCode,
      displayName: account.displayName,
      preset: account.preset,
      protocol: protocolOverride ?? account.customProtocol,
      baseUrl: account.customBaseUrl,
      apiKey: account.apiKey,
      customHeaders: account.customHeaders,
      defaultTimeoutMs: account.defaultTimeoutMs,
    };
  }

  const vendorSpec = UNIFIED_VENDOR_CATALOG[account.preset];
  const domainDefault = vendorSpec.domains[modelType];
  const domainOverride = account.capabilityOverrides[modelType];
  if (!domainDefault && !domainOverride?.protocol) {
    throw AppError.of({
      code: 'PROVIDER_DOMAIN_UNSUPPORTED',
      httpStatus: 422,
      message: `厂商「${account.displayName}」未配置能力域 ${modelType} 的协议与端点`,
    });
  }

  const protocol = protocolOverride ?? domainOverride?.protocol ?? domainDefault!.defaultProtocol;
  const baseUrl = domainOverride?.baseUrl ?? domainDefault?.defaultBaseUrl ?? '';
  const needsIndependentCred = domainDefault?.credentialMode === 'aliyun_ak_sk';
  // 阿里云内容安全 AK/SK 沿用既有 parseAcs3Credential 协议：前端双框拼合为 "ak:sk" 经 AES-256-GCM 存入 capabilityOverrides[moderation].encryptedApiKey；
  // PATCH /providers/:id 仅在显式传入 clearCredential: true 时清空该域覆写凭证。
  const apiKey = needsIndependentCred
    ? (domainOverride?.apiKey ?? '')
    : (domainOverride?.apiKey ?? account.apiKey);

  if (!MODEL_PROTOCOL_MANIFEST[protocol].allowEmptyApiKey && apiKey.trim().length < 4) {
    throw AppError.of({
      code: 'PROVIDER_DOMAIN_CREDENTIAL_MISSING',
      httpStatus: 422,
      message: `厂商「${account.displayName}」的 ${modelType} 能力域需补充独立凭证后方可使用`,
    });
  }

  return {
    id: account.id,
    providerCode: account.providerCode,
    displayName: account.displayName,
    preset: account.preset,
    protocol,
    baseUrl,
    apiKey,
    customHeaders: { ...account.customHeaders, ...(domainOverride?.customHeaders ?? {}) },
    defaultTimeoutMs: account.defaultTimeoutMs,
  };
}

/**
 * 同步补齐：packages/model-runtime/src/core/async-job-engine.ts（Worker 异步轮询与延迟执行端点物化）
 */
export function resolveProviderForAsyncJob(
  snapshot: ModelRuntimeSnapshot,
  job: Pick<ModelAsyncJobRow, 'providerId' | 'modelKey' | 'protocol'>,
): { readonly asset: ModelAssetRow; readonly provider: DecryptedProviderConfig } | null {
  const asset = job.modelKey ? snapshot.assetsByKey.get(job.modelKey) : undefined;
  const account = job.providerId ? snapshot.providersById.get(job.providerId) : undefined;
  if (!asset || !account) return null;
  const provider = resolveEffectiveProviderEndpoint(
    account,
    asset.modelType,
    job.protocol ?? asset.protocolOverride,
  );
  return { asset, provider };
}
```

---

## 3. L3 真实能力微探针与思考透传

**对应文件**：`packages/model-runtime/src/domain/thinking-params.ts`（新增）+ `packages/model-runtime/src/protocols/capability-probe.ts`（新增）
**审查重点**：
1. `thinking-params.ts` 按 `preset` + `protocol` 精确映射关闭/开启思考字段，确保 `toggleable` 模型关闭态零思考泄漏。
2. `capability-probe.ts` 异常分类严格区分「业务确认不支持（写回阴性标 `probed`）」与「网络/401/429/5xx（保留原值标 `error`）」。

```ts
// 设计示意：packages/model-runtime/src/domain/thinking-params.ts
import type { ModelProviderPreset, ModelWireProtocol, ThinkingMode } from '@lingshu/shared';

export type EffectiveThinkingIntent = 'on' | 'off' | 'inherit';

/**
 * BR-04：按厂商与协议生成精确透传的深度思考控制参数（供 openai-compat-driver 与 vercel-driver 共用）
 */
export function buildOpenAiCompatThinkingBodyFields(input: {
  readonly preset: ModelProviderPreset;
  readonly thinkingMode: ThinkingMode;
  readonly effectiveThinking: EffectiveThinkingIntent;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
}): Record<string, unknown> {
  if (input.thinkingMode !== 'toggleable' || input.effectiveThinking === 'inherit') {
    if (input.thinkingMode === 'always_on' && input.reasoningEffort) {
      return { reasoning_effort: input.reasoningEffort };
    }
    return {};
  }

  // 智谱 GLM 与火山方舟采用 { thinking: { type: 'enabled' | 'disabled' } }
  if (input.preset === 'zhipu_glm' || input.preset === 'volcengine_ark') {
    return {
      thinking: { type: input.effectiveThinking === 'on' ? 'enabled' : 'disabled' },
      ...(input.effectiveThinking === 'on' && input.reasoningEffort
        ? { reasoning_effort: input.reasoningEffort }
        : {}),
    };
  }

  // 千问 / DeepSeek / 月之暗面 / 通用 OpenAI 兼容采用 enable_thinking
  return {
    enable_thinking: input.effectiveThinking === 'on',
    ...(input.effectiveThinking === 'on' && input.reasoningEffort
      ? { reasoning_effort: input.reasoningEffort }
      : {}),
  };
}

/**
 * BR-04：Vercel AI SDK v4 驱动（openai_responses / anthropic_messages / google_gemini）思考透传映射
 * 供 packages/model-runtime/src/protocols/vercel-driver.ts 传入 generateText/streamText 的 providerOptions
 */
export function buildVercelThinkingProviderOptions(input: {
  readonly protocol: ModelWireProtocol;
  readonly thinkingMode: ThinkingMode;
  readonly effectiveThinking: EffectiveThinkingIntent;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
}): Record<string, Record<string, unknown>> | undefined {
  if (input.thinkingMode === 'none' || input.effectiveThinking === 'inherit') return undefined;

  if (input.protocol === 'openai_responses') {
    const effort =
      input.effectiveThinking === 'off'
        ? 'low'
        : (input.reasoningEffort ?? 'medium');
    return { openai: { reasoningEffort: effort } };
  }
  if (input.protocol === 'anthropic_messages') {
    if (input.effectiveThinking === 'off') {
      return { anthropic: { thinking: { type: 'disabled' } } };
    }
    const budgetTokens = input.reasoningEffort === 'high' ? 8192 : input.reasoningEffort === 'low' ? 2048 : 4096;
    return { anthropic: { thinking: { type: 'enabled', budgetTokens } } };
  }
  if (input.protocol === 'google_gemini') {
    if (input.effectiveThinking === 'off') {
      return { google: { thinkingConfig: { thinkingBudget: 0 } } };
    }
    const thinkingBudget = input.reasoningEffort === 'high' ? 8192 : input.reasoningEffort === 'low' ? 1024 : 4096;
    return { google: { thinkingConfig: { thinkingBudget } } };
  }
  return undefined;
}

/**
 * 设计示意：openai-compat-driver.ts 多模态内容块序列化（audio / video / file）与思考参数注入
 * MergedParams 扩展携带 thinkingMode + effectiveThinking，由 candidate-planner 统一写入。
 */
export function serializeCompatContentPart(part: ChatContentPart): Record<string, unknown> {
  if (part.type === 'text') return { type: 'text', text: part.text };
  if (part.type === 'image') return { type: 'image_url', image_url: { url: part.imageUrl } };
  if (part.type === 'audio') {
    return { type: 'input_audio', input_audio: { data: part.dataBase64, format: part.format } };
  }
  if (part.type === 'video') {
    return { type: 'video_url', video_url: { url: part.videoUrl } };
  }
  return {
    type: 'file',
    file: part.fileUrl
      ? { file_url: part.fileUrl, filename: part.fileName }
      : { file_data: `data:${part.mimeType};base64,${part.fileDataBase64}`, filename: part.fileName },
  };
}
```

```ts
// 设计示意：packages/model-runtime/src/protocols/capability-probe.ts（错误分类与 thinking_toggle 双探针真值表）
export type ProbeOutcomeStatus = 'supported' | 'unsupported' | 'error';

/** BR-06：严格区分传输/限流/鉴权异常（不可覆盖原标签）与业务能力不支持（可写回阴性） */
export function classifyProbeError(err: unknown): {
  readonly status: 'unsupported' | 'error';
  readonly reason: string;
} {
  const statusCode =
    typeof err === 'object' && err !== null && 'statusCode' in err
      ? Number((err as { statusCode?: unknown }).statusCode)
      : undefined;
  const message = err instanceof Error ? err.message : String(err);

  // 鉴权失败、限流、上游 5xx、超时、网络断开一律归类 error，严禁误判为不支持
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 408 ||
    statusCode === 429 ||
    (statusCode !== undefined && statusCode >= 500) ||
    /abort|timeout|fetch failed|econn|enotfound|socket/i.test(message)
  ) {
    return { status: 'error', reason: message.slice(0, 160) };
  }

  // 上游明确返回 400/422（参数、模态、工具格式不支持）归类业务不支持
  if (statusCode === 400 || statusCode === 422) {
    return { status: 'unsupported', reason: message.slice(0, 160) };
  }

  return { status: 'error', reason: message.slice(0, 160) };
}

export interface SingleThinkingProbeResult {
  readonly outcome: 'ok' | 'unsupported' | 'error';
  readonly hasReasoningOutput: boolean;
  readonly errorReason?: string;
}

/**
 * BR-06：thinking_toggle 双探针（探针 1 显式开启思考，探针 2 显式关闭思考）真值表：
 * - 任一次遇传输/401/429/5xx 异常（outcome === 'error'）→ 整体判 'error'，严禁覆写原 thinkingMode
 * - 开启有思考 且 关闭无思考 → thinkingMode = 'toggleable'
 * - 开启有思考 且 关闭仍有思考（或关闭报参数不支持）→ thinkingMode = 'always_on'
 * - 开启无思考（或开启报参数不支持）→ thinkingMode = 'none'
 */
export function evaluateThinkingToggleProbe(
  onProbe: SingleThinkingProbeResult,
  offProbe: SingleThinkingProbeResult,
): {
  readonly status: ProbeOutcomeStatus;
  readonly thinkingModeDetected?: ThinkingMode;
  readonly errorReason?: string;
} {
  if (onProbe.outcome === 'error' || offProbe.outcome === 'error') {
    return {
      status: 'error',
      errorReason: onProbe.errorReason ?? offProbe.errorReason ?? '思考开关探测异常',
    };
  }
  if (onProbe.outcome === 'unsupported' || !onProbe.hasReasoningOutput) {
    return { status: 'unsupported', thinkingModeDetected: 'none' };
  }
  if (offProbe.outcome === 'ok' && !offProbe.hasReasoningOutput) {
    return { status: 'supported', thinkingModeDetected: 'toggleable' };
  }
  return { status: 'unsupported', thinkingModeDetected: 'always_on' };
}
```

---

## 4. 反向保护原子事务与 API 编排

**对应文件**：`apps/api/src/modules/model-gateway/model-gateway.service.ts`
**审查重点**：
1. 停用/删除模型、停用/删除统一厂商、清空异构域凭证三类操作复用同一 `guardAndPruneBackupChains` 事务编排，零重复分支。
2. 在同一 `withPlatformAdminTransaction` 内完成：评估影响 →（若确认移出）原子更新全部受影响策略链 → 更新目标资产 → 写入双侧审计日志，最后统一刷新 Redis `config_ver`。

```ts
// 设计示意：apps/api/src/modules/model-gateway/model-gateway.service.ts
/** NFR-03：控制面低频写操作统一获取事务级咨询锁，零死锁消除并发编辑竞态违约（提交/回滚自动释放） */
async function acquireModelGatewayConfigLock(tx: PlatformTx): Promise<void> {
  await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
  // 仓储内部封装：SELECT pg_advisory_xact_lock(hashtext('lingshu:model_gateway_config'))
}

async function executeModelRemovalInTx(
  tx: PlatformTx,
  ctx: TenantContext,
  input: {
    readonly removedModelKeys: readonly string[];
    readonly removeFromBackupChains: boolean;
    readonly applyTargetChange: () => Promise<void>;
    readonly targetAudit: { readonly action: string; readonly targetType: string; readonly targetId: string };
  },
): Promise<{ readonly removedFromProfileKeys: string[] }> {
  await acquireModelGatewayConfigLock(tx);

  const [allAssets, allProfiles] = await Promise.all([
    modelAssetRepository.listPlatform(tx),
    modelRoutingProfileRepository.listPlatform(tx),
  ]);
  const assetsByKey = new Map(allAssets.map((a) => [a.modelKey, a]));
  const profilesByKey = new Map(allProfiles.map((p) => [p.profileKey, p]));

  const impact = evaluateAssetChangeImpact({
    kind: 'disable_or_delete_models',
    removedModelKeys: input.removedModelKeys,
    allAssetsByKey: assetsByKey,
    allProfilesByKey: profilesByKey,
  });

  if (impact.verdict === 'BLOCKED') {
    throw AppError.of({
      code: 'MODEL_POLICY_IMPACT_BLOCKED',
      httpStatus: 409,
      message: '该操作会破坏以下启用中的路由策略，请先调整策略后再操作',
      details: { impacts: impact.impacts },
    });
  }

  const removedFromProfileKeys: string[] = [];
  if (impact.verdict === 'CONFIRM_REMOVE_BACKUP') {
    if (!input.removeFromBackupChains) {
      throw AppError.of({
        code: 'MODEL_POLICY_BACKUP_CONFIRM_REQUIRED',
        httpStatus: 409,
        message: '目标模型在以下启用策略中作为备选节点，勾选确认后可同步移出并停用',
        details: { impacts: impact.impacts },
      });
    }
    const removeSet = new Set(input.removedModelKeys);
    for (const item of impact.impacts) {
      const profile = profilesByKey.get(item.profileKey)!;
      const nextFixed = profile.fixedChainJson.filter((k) => !removeSet.has(k));
      const nextFast = profile.fastChainJson.filter((k) => !removeSet.has(k));
      const nextPro = profile.proChainJson.filter((k) => !removeSet.has(k));
      await modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, profile.profileKey, {
        fixedChainJson: nextFixed,
        fastChainJson: nextFast,
        proChainJson: nextPro,
        updatedBy: ctx.userId,
      });
      removedFromProfileKeys.push(profile.profileKey);
      // 策略侧审计日志
      await auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: ctx.userId,
        action: 'model_routing_profile.backup_nodes_pruned',
        targetType: 'model_routing_profile',
        targetId: profile.id,
        traceId: ctx.traceId,
        afterSnapshot: {
          profileKey: profile.profileKey,
          removedModelKeys: input.removedModelKeys,
          reason: 'atomic_backup_removal_on_asset_disable',
        },
      });
    }
  }

  await input.applyTargetChange();
  // 资产侧审计日志
  await auditRepository.append(tx, {
    tenantId: PLATFORM_TENANT_ID,
    actorUserId: ctx.userId,
    action: input.targetAudit.action,
    targetType: input.targetAudit.targetType,
    targetId: input.targetAudit.targetId,
    traceId: ctx.traceId,
    afterSnapshot: {
      removedModelKeys: input.removedModelKeys,
      removedFromProfileKeys,
    },
  });

  return { removedFromProfileKeys };
}
```
