import {
  evaluateRoutingProfileContract,
  type PolicyContractAssetRef,
  type PolicyContractProfileRef,
} from './model-policy-contract.js';

export type AssetImpactVerdict = 'SAFE' | 'CONFIRM_REMOVE_BACKUP' | 'BLOCKED';

export interface AssetImpactItem {
  readonly profileKey: string;
  readonly profileDisplayName: string;
  readonly reason: string;
  readonly removableAsBackup: boolean;
  readonly affectedChains: readonly ('fixed' | 'fast' | 'pro')[];
}

function evaluateProfileDisableImpact(
  targetProfileKey: string,
  allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>,
): { readonly verdict: AssetImpactVerdict; readonly impacts: readonly AssetImpactItem[] } {
  const impacts: AssetImpactItem[] = [];
  for (const p of allProfilesByKey.values()) {
    if (p.status !== 'ACTIVE' || p.profileKey === targetProfileKey || !p.modalityPolicyJson) continue;
    for (const mod of ['image', 'audio', 'document'] as const) {
      const entry = p.modalityPolicyJson[mod];
      if (entry.mode === 'BRIDGE' && entry.bridgeProfileKey === targetProfileKey) {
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

function evaluateModelEditImpact(
  updatedModel: PolicyContractAssetRef,
  allAssetsByKey: ReadonlyMap<string, PolicyContractAssetRef>,
  allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>,
): { readonly verdict: AssetImpactVerdict; readonly impacts: readonly AssetImpactItem[] } {
  const impacts: AssetImpactItem[] = [];
  const nextAssets = new Map(allAssetsByKey);
  nextAssets.set(updatedModel.modelKey, updatedModel);

  for (const p of allProfilesByKey.values()) {
    if (p.status !== 'ACTIVE') continue;
    const affectedChains: ('fixed' | 'fast' | 'pro')[] = [];
    if (p.fixedChainJson.includes(updatedModel.modelKey)) affectedChains.push('fixed');
    if (p.fastChainJson.includes(updatedModel.modelKey)) affectedChains.push('fast');
    if (p.proChainJson.includes(updatedModel.modelKey)) affectedChains.push('pro');
    if (affectedChains.length === 0) continue;

    const check = evaluateRoutingProfileContract(p, nextAssets, allProfilesByKey);
    if (!check.valid) {
      impacts.push({
        profileKey: p.profileKey,
        profileDisplayName: p.displayName,
        reason: check.violations.map((v) => v.message).join('；'),
        removableAsBackup: false,
        affectedChains,
      });
    }
  }
  return { verdict: impacts.length > 0 ? 'BLOCKED' : 'SAFE', impacts };
}

function evaluateModelsRemovalImpact(
  removedModelKeys: readonly string[],
  allAssetsByKey: ReadonlyMap<string, PolicyContractAssetRef>,
  allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>,
): { readonly verdict: AssetImpactVerdict; readonly impacts: readonly AssetImpactItem[] } {
  const removeSet = new Set(removedModelKeys);
  const nextAssets = new Map(allAssetsByKey);
  for (const mk of removeSet) nextAssets.delete(mk);

  const impacts: AssetImpactItem[] = [];
  let hasBlocker = false;

  for (const p of allProfilesByKey.values()) {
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
    const checkAfterPrune = evaluateRoutingProfileContract(prunedProfile, nextAssets, allProfilesByKey);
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
        reason: '移出后剩余链仍满足契约，可作为备选节点安全移出',
        removableAsBackup: true,
        affectedChains,
      });
    }
  }

  if (impacts.length === 0) return { verdict: 'SAFE', impacts };
  return { verdict: hasBlocker ? 'BLOCKED' : 'CONFIRM_REMOVE_BACKUP', impacts };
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
  if (input.kind === 'disable_or_delete_profile' && input.targetProfileKey) {
    return evaluateProfileDisableImpact(input.targetProfileKey, input.allProfilesByKey);
  }
  if (input.kind === 'edit_model' && input.updatedModel) {
    return evaluateModelEditImpact(input.updatedModel, input.allAssetsByKey, input.allProfilesByKey);
  }
  if (input.kind === 'disable_or_delete_models' && input.removedModelKeys?.length) {
    return evaluateModelsRemovalImpact(input.removedModelKeys, input.allAssetsByKey, input.allProfilesByKey);
  }
  return { verdict: 'SAFE', impacts: [] };
}
