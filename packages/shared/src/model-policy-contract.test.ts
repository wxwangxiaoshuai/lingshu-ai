import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODALITY_POLICY_JSON,
  RedisKeys,
  SYSTEM_ROUTING_PROFILE_KEYS,
  computeEffectiveProfileCapabilities,
  evaluateAssetChangeImpact,
  evaluateRoutingProfileContract,
  filterCandidateModelsForChain,
  isBridgeTargetCompatible,
  normalizeLlmCapabilitiesWithThinking,
  resolveEffectiveRequiredCapabilities,
  type PolicyContractAssetRef,
  type PolicyContractProfileRef,
} from './index.js';

function makeAsset(overrides: Partial<PolicyContractAssetRef> & { modelKey: string }): PolicyContractAssetRef {
  return {
    displayName: overrides.modelKey,
    providerId: 'mprv_1',
    modelType: 'llm',
    capabilities: ['chat', 'tool_use'],
    thinkingMode: 'none',
    status: 'ACTIVE',
    ...overrides,
  };
}

function makeProfile(overrides: Partial<PolicyContractProfileRef> & { profileKey: string }): PolicyContractProfileRef {
  return {
    displayName: overrides.profileKey,
    requiredCapabilities: ['chat', 'tool_use'],
    modalityPolicyJson: DEFAULT_MODALITY_POLICY_JSON,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    fixedChainJson: [],
    fastChainJson: [],
    proChainJson: [],
    status: 'ACTIVE',
    ...overrides,
  };
}

describe('963 model-policy-contract 纯函数引擎', () => {
  it('BR-03：normalizeLlmCapabilitiesWithThinking 维持 reasoning 与 thinkingMode 双向不变量', () => {
    expect(normalizeLlmCapabilitiesWithThinking(['chat', 'reasoning'], 'none')).toEqual(['chat']);
    expect(normalizeLlmCapabilitiesWithThinking(['chat'], 'toggleable')).toEqual(['chat', 'reasoning']);
    expect(normalizeLlmCapabilitiesWithThinking(['chat'], 'always_on')).toEqual(['chat', 'reasoning']);
  });

  it('常量与 RedisKeys 契约完整（17 条内置策略）', () => {
    expect(SYSTEM_ROUTING_PROFILE_KEYS.CHAT_STANDARD).toBe('chat.standard');
    expect(SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEEP).toBe('chat.deep');
    expect(SYSTEM_ROUTING_PROFILE_KEYS.CHAT_FAST).toBe('chat.fast');
    expect(SYSTEM_ROUTING_PROFILE_KEYS.CHAT_MULTIMODAL).toBe('chat.multimodal');
    expect(RedisKeys.modelRuntimeOpenCatalog()).toBe('ls:platform:model-runtime:open-catalog:v1');
  });

  it('AC-06/07：NATIVE 模态自动并入必填能力，BRIDGE 校验辅助策略能力域并防自环', () => {
    const ocrModel = makeAsset({ modelKey: 'ocr.qw.doc', modelType: 'ocr', capabilities: ['ocr'] });
    const asrModel = makeAsset({ modelKey: 'asr.qw.para', modelType: 'asr', capabilities: ['asr'] });
    const vlmModel = makeAsset({ modelKey: 'llm.qw.vl', capabilities: ['chat', 'vision'] });
    const chatPlain = makeAsset({ modelKey: 'llm.qw.plus', capabilities: ['chat', 'tool_use'] });

    const docOcr = makeProfile({
      profileKey: 'doc.ocr',
      requiredCapabilities: ['ocr'],
      modalityPolicyJson: null,
      fixedChainJson: ['ocr.qw.doc'],
    });
    const speechAsr = makeProfile({
      profileKey: 'speech.asr',
      requiredCapabilities: ['asr'],
      modalityPolicyJson: null,
      fixedChainJson: ['asr.qw.para'],
    });
    const visionLlm = makeProfile({
      profileKey: 'chat.vision_only',
      requiredCapabilities: ['chat'],
      modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON, image: { mode: 'NATIVE' } },
      fixedChainJson: ['llm.qw.vl'],
    });

    const assets = new Map([ocrModel, asrModel, vlmModel, chatPlain].map((a) => [a.modelKey, a]));
    const profiles = new Map([docOcr, speechAsr, visionLlm].map((p) => [p.profileKey, p]));

    // 图片 BRIDGE 绑定通过 NATIVE 声明 vision 的对话策略合法，且禁止自环
    expect(isBridgeTargetCompatible('chat.standard', 'image', visionLlm)).toBe(true);
    expect(isBridgeTargetCompatible('chat.vision_only', 'image', visionLlm)).toBe(false);
    expect(isBridgeTargetCompatible('chat.standard', 'audio', speechAsr)).toBe(true);
    expect(isBridgeTargetCompatible('chat.standard', 'document', docOcr)).toBe(true);
    expect(isBridgeTargetCompatible('chat.standard', 'video', docOcr)).toBe(false);

    // NATIVE 模态自动并入必填能力：chatPlain 缺少 audio_in 应拦截
    const audioNativeProfile = makeProfile({
      profileKey: 'chat.audio',
      modalityPolicyJson: {
        image: { mode: 'BRIDGE', bridgeProfileKey: 'chat.vision_only' },
        audio: { mode: 'NATIVE' },
        video: { mode: 'BRIDGE', bridgeProfileKey: 'doc.ocr' },
        document: { mode: 'BRIDGE', bridgeProfileKey: 'doc.ocr' },
      },
      fixedChainJson: ['llm.qw.plus'],
    });
    expect(resolveEffectiveRequiredCapabilities(audioNativeProfile).baseRequired).toContain('audio_in');

    const res = evaluateRoutingProfileContract(audioNativeProfile, assets, profiles);
    expect(res.valid).toBe(false);
    expect(res.violations.some((v) => v.code === 'VIDEO_BRIDGE_FORBIDDEN')).toBe(true);
    expect(res.violations.some((v) => v.code === 'MISSING_CAPABILITY' && v.modelKey === 'llm.qw.plus')).toBe(true);

    const summary = computeEffectiveProfileCapabilities(audioNativeProfile, profiles);
    expect(summary.modalities.image.bridgeProfileDisplayName).toBe('chat.vision_only');
    expect(summary.isUnboundColdStart).toBe(false);
  });

  it('AC-08：固定链与 auto_tier 三档深度思考契约矩阵', () => {
    const mNone = makeAsset({ modelKey: 'llm.qw.fast', capabilities: ['chat', 'tool_use'], thinkingMode: 'none' });
    const mAlways = makeAsset({
      modelKey: 'llm.ds.r1',
      capabilities: ['chat', 'tool_use', 'reasoning', 'structured'],
      thinkingMode: 'always_on',
    });
    const mToggle = makeAsset({
      modelKey: 'llm.qw.max',
      capabilities: ['chat', 'tool_use', 'reasoning', 'structured'],
      thinkingMode: 'toggleable',
    });
    const assets = new Map([mNone, mAlways, mToggle].map((a) => [a.modelKey, a]));
    const profiles = new Map<string, PolicyContractProfileRef>();

    // auto_tier + user_controlled + PRO_NATIVE：fast=纯文本 none、pro=视觉 always_on 合法
    const mAlwaysVision = makeAsset({
      modelKey: 'llm.ds.r1_vl',
      capabilities: ['chat', 'tool_use', 'reasoning', 'vision'],
      thinkingMode: 'always_on',
    });
    const mToggleVision = makeAsset({
      modelKey: 'llm.qw.max_vl',
      capabilities: ['chat', 'tool_use', 'reasoning', 'vision'],
      thinkingMode: 'toggleable',
    });
    const assetsWithVision = new Map([mNone, mAlways, mToggle, mAlwaysVision, mToggleVision].map((a) => [a.modelKey, a]));

    const validSplit = makeProfile({
      profileKey: 'chat.standard',
      routingMode: 'auto_tier',
      modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON, image: { mode: 'PRO_NATIVE' } },
      thinkingPolicy: 'user_controlled',
      fastChainJson: ['llm.qw.fast'],
      proChainJson: ['llm.ds.r1_vl'],
    });
    expect(resolveEffectiveRequiredCapabilities(validSplit).baseRequired).not.toContain('vision');
    expect(resolveEffectiveRequiredCapabilities(validSplit).proRequired).toContain('vision');
    expect(evaluateRoutingProfileContract(validSplit, assetsWithVision, profiles).valid).toBe(true);

    // auto_tier + user_controlled：fast=always_on 或 pro=none 非法
    const badSplit = makeProfile({
      profileKey: 'chat.standard',
      routingMode: 'auto_tier',
      thinkingPolicy: 'user_controlled',
      fastChainJson: ['llm.ds.r1'],
      proChainJson: ['llm.qw.fast'],
    });
    const badRes = evaluateRoutingProfileContract(badSplit, assetsWithVision, profiles);
    expect(badRes.valid).toBe(false);
    expect(badRes.violations.filter((v) => v.code === 'THINKING_POLICY_MISMATCH')).toHaveLength(2);

    // fixed + user_controlled 仅允许 toggleable
    const fixedUserCtrl = makeProfile({
      profileKey: 'chat.standard',
      routingMode: 'fixed',
      thinkingPolicy: 'user_controlled',
      fixedChainJson: ['llm.qw.fast'],
    });
    expect(evaluateRoutingProfileContract(fixedUserCtrl, assetsWithVision, profiles).valid).toBe(false);

    // filterCandidateModelsForChain 准确分组并附中文原因（PRO_NATIVE 仅强链要求 vision）
    const filteredPro = filterCandidateModelsForChain({
      profile: validSplit,
      chain: 'pro',
      assets: [mNone, mAlwaysVision, mToggleVision],
    });
    expect(filteredPro.eligible.map((m) => m.modelKey)).toEqual(['llm.ds.r1_vl', 'llm.qw.max_vl']);
    expect(filteredPro.ineligible).toHaveLength(1);
    expect(filteredPro.ineligible[0]?.model.modelKey).toBe('llm.qw.fast');
    expect(filteredPro.ineligible[0]?.reasons.length).toBeGreaterThanOrEqual(2);

    const filteredFast = filterCandidateModelsForChain({
      profile: validSplit,
      chain: 'fast',
      assets: [mNone, mAlwaysVision],
    });
    expect(filteredFast.eligible.map((m) => m.modelKey)).toEqual(['llm.qw.fast']);
  });

  it('926 BR-01/BR-03：内置特化约束与 fixed+PRO_NATIVE 在停用/冷启动态同样拦截', () => {
    const assets = new Map<string, PolicyContractAssetRef>();
    const profiles = new Map<string, PolicyContractProfileRef>();

    // fixed + PRO_NATIVE 即便 DISABLED 也必须拦截
    const fixedProNative = makeProfile({
      profileKey: 'chat.standard',
      routingMode: 'fixed',
      modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON, image: { mode: 'PRO_NATIVE' } },
      status: 'DISABLED',
    });
    const r1 = evaluateRoutingProfileContract(fixedProNative, assets, profiles, { allowEmptySystemColdStart: true });
    expect(r1.valid).toBe(false);
    expect(r1.violations.some((v) => v.code === 'PRO_NATIVE_REQUIRES_AUTO_TIER')).toBe(true);

    // chat.multimodal 图片禁止 OFF 或 BRIDGE
    const mmOff = makeProfile({
      profileKey: 'chat.multimodal',
      routingMode: 'auto_tier',
      modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON, image: { mode: 'OFF' } },
    });
    const r2 = evaluateRoutingProfileContract(mmOff, assets, profiles, { allowEmptySystemColdStart: true });
    expect(r2.valid).toBe(false);
    expect(r2.violations.some((v) => v.code === 'BUILTIN_PROFILE_CONSTRAINT_VIOLATION' && v.modality === 'image')).toBe(true);

    // chat.fast 禁止 always_on 思考
    const fastAlwaysOn = makeProfile({
      profileKey: 'chat.fast',
      routingMode: 'fixed',
      thinkingPolicy: 'always_on',
    });
    const r3 = evaluateRoutingProfileContract(fastAlwaysOn, assets, profiles, { allowEmptySystemColdStart: true });
    expect(r3.valid).toBe(false);
    expect(r3.violations.some((v) => v.code === 'BUILTIN_PROFILE_CONSTRAINT_VIOLATION')).toBe(true);
  });

  it('AC-09：资产变更反向保护三态（BLOCKED / CONFIRM_REMOVE_BACKUP / SAFE）', () => {
    const mPrimary = makeAsset({ modelKey: 'llm.qw.p1', capabilities: ['chat', 'vision'], thinkingMode: 'toggleable' });
    const mBackup = makeAsset({ modelKey: 'llm.qw.p2', capabilities: ['chat', 'vision'], thinkingMode: 'toggleable' });
    const ocrModel = makeAsset({ modelKey: 'ocr.qw.o1', modelType: 'ocr', capabilities: ['ocr'] });

    const docOcr = makeProfile({
      profileKey: 'doc.ocr',
      requiredCapabilities: ['ocr'],
      modalityPolicyJson: null,
      fixedChainJson: ['ocr.qw.o1'],
    });
    const chatMain = makeProfile({
      profileKey: 'chat.main',
      requiredCapabilities: ['chat'],
      modalityPolicyJson: {
        ...DEFAULT_MODALITY_POLICY_JSON,
        image: { mode: 'NATIVE' },
        document: { mode: 'BRIDGE', bridgeProfileKey: 'doc.ocr' },
      },
      thinkingPolicy: 'off',
      fixedChainJson: ['llm.qw.p1', 'llm.qw.p2'],
    });
    const assets = new Map([mPrimary, mBackup, ocrModel].map((a) => [a.modelKey, a]));
    const profiles = new Map([docOcr, chatMain].map((p) => [p.profileKey, p]));

    // 1. 删减 vision 能力破坏 chat.main → BLOCKED
    const editImpact = evaluateAssetChangeImpact({
      kind: 'edit_model',
      updatedModel: { ...mPrimary, capabilities: ['chat'] },
      allAssetsByKey: assets,
      allProfilesByKey: profiles,
    });
    expect(editImpact.verdict).toBe('BLOCKED');

    // 2. 停用备选模型 mBackup，剩余 mPrimary 仍完整 → CONFIRM_REMOVE_BACKUP
    const backupImpact = evaluateAssetChangeImpact({
      kind: 'disable_or_delete_models',
      removedModelKeys: ['llm.qw.p2'],
      allAssetsByKey: assets,
      allProfilesByKey: profiles,
    });
    expect(backupImpact.verdict).toBe('CONFIRM_REMOVE_BACKUP');
    expect(backupImpact.impacts[0]?.removableAsBackup).toBe(true);

    // 3. 同时停用全部两个模型令链变空 → BLOCKED
    const allRemoveImpact = evaluateAssetChangeImpact({
      kind: 'disable_or_delete_models',
      removedModelKeys: ['llm.qw.p1', 'llm.qw.p2'],
      allAssetsByKey: assets,
      allProfilesByKey: profiles,
    });
    expect(allRemoveImpact.verdict).toBe('BLOCKED');

    // 4. 停用或清空被 BRIDGE 绑定的 doc.ocr → BLOCKED
    const bridgeImpact = evaluateAssetChangeImpact({
      kind: 'disable_or_empty_profile',
      targetProfileKey: 'doc.ocr',
      allAssetsByKey: assets,
      allProfilesByKey: profiles,
    });
    expect(bridgeImpact.verdict).toBe('BLOCKED');
  });

  it('BR-03 / AC-04(D)：轻量裁决策略拒绝挂载 thinkingMode === always_on 的大模型', () => {
    const jevDedicated = makeAsset({
      modelKey: 'jev.vllm.bge',
      displayName: 'BGE 裁决小模型',
      modelType: 'jev',
      capabilities: ['jev'],
      thinkingMode: 'none',
    });
    const llmToggle = makeAsset({
      modelKey: 'llm.ds.chat',
      displayName: 'DeepSeek 对话',
      modelType: 'llm',
      capabilities: ['chat', 'logprobs', 'jev'],
      thinkingMode: 'toggleable',
    });
    const llmAlwaysOn = makeAsset({
      modelKey: 'llm.ds.r1',
      displayName: 'DeepSeek 深度思考',
      modelType: 'llm',
      capabilities: ['chat', 'reasoning', 'jev'],
      thinkingMode: 'always_on',
    });

    const jevProfile = makeProfile({
      profileKey: SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT,
      requiredCapabilities: ['jev'],
      modalityPolicyJson: null,
      thinkingPolicy: 'off',
      routingMode: 'fixed',
      fixedChainJson: ['jev.vllm.bge', 'llm.ds.chat'],
    });
    const assets = new Map([jevDedicated, llmToggle, llmAlwaysOn].map((a) => [a.modelKey, a]));
    const profiles = new Map([[jevProfile.profileKey, jevProfile]]);

    expect(evaluateRoutingProfileContract(jevProfile, assets, profiles).valid).toBe(true);

    const invalidProfile = makeProfile({
      ...jevProfile,
      fixedChainJson: ['jev.vllm.bge', 'llm.ds.r1'],
    });
    const res = evaluateRoutingProfileContract(invalidProfile, assets, profiles);
    expect(res.valid).toBe(false);
    expect(res.violations).toEqual([
      expect.objectContaining({
        code: 'THINKING_POLICY_MISMATCH',
        chain: 'fixed',
        modelKey: 'llm.ds.r1',
      }),
    ]);

    const filtered = filterCandidateModelsForChain({
      profile: jevProfile,
      chain: 'fixed',
      assets: [jevDedicated, llmToggle, llmAlwaysOn],
    });
    expect(filtered.eligible.map((m) => m.modelKey)).toEqual(['jev.vllm.bge', 'llm.ds.chat']);
    expect(filtered.ineligible).toHaveLength(1);
    expect(filtered.ineligible[0]?.model.modelKey).toBe('llm.ds.r1');
    expect(filtered.ineligible[0]?.reasons[0]).toContain('始终开启深度思考');
  });
});
