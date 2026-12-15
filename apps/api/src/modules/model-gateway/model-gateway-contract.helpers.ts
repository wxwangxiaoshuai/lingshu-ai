import {
  AppError,
  PLATFORM_TENANT_ID,
  evaluateAssetChangeImpact,
  filterCandidateModelsForChain,
  type EmbeddingModelConfig,
  type ModelCapability,
  type PolicyContractAssetRef,
  type PolicyContractProfileRef,
  type PricingMeterEntity,
  type TenantContext,
} from '@lingshu/shared';
import {
  auditRepository,
  modelAssetRepository,
  modelRoutingProfileRepository,
  type ModelAssetRow,
  type ModelRoutingProfileRow,
  type PlatformTx,
} from '@lingshu/db';

export interface RecommendedProfileDto {
  readonly profileKey: string;
  readonly displayName: string;
  readonly isUnboundColdStart: boolean;
  readonly matchedModelKeys: readonly string[];
  readonly suggestedChain: 'fixed' | 'fast' | 'pro';
}

export function toPolicyAssetRef(row: ModelAssetRow): PolicyContractAssetRef {
  return {
    modelKey: row.modelKey,
    displayName: row.displayName,
    providerId: row.providerId,
    modelType: row.modelType,
    capabilities: row.capabilities,
    thinkingMode: row.thinkingMode,
    status: row.status,
  };
}

export function toPolicyProfileRef(row: ModelRoutingProfileRow): PolicyContractProfileRef {
  return {
    profileKey: row.profileKey,
    displayName: row.displayName,
    profileType: row.profileType,
    requiredCapabilities: row.requiredCapabilities,
    proRequiredCapabilities: row.proRequiredCapabilities ?? [],
    modalityPolicyJson: row.modalityPolicyJson ?? null,
    thinkingPolicy: row.thinkingPolicy ?? 'off',
    routingMode: row.routingMode,
    fixedChainJson: row.fixedChainJson,
    fastChainJson: row.fastChainJson,
    proChainJson: row.proChainJson,
    canaryConfigJson: row.canaryConfigJson ?? null,
    status: row.status,
  };
}

/** 978 BR-03：向量策略固定维度与跨族容灾红线校验 */
export function validateEmbeddingProfileConstraints(input: {
  readonly requiredCapabilities: readonly ModelCapability[];
  readonly embeddingDimensions?: number | null;
  readonly allowCrossFamilyFallback?: boolean;
  readonly orderedChainKeys: readonly string[];
  readonly assetMap: ReadonlyMap<string, ModelAssetRow>;
}): void {
  if (!input.requiredCapabilities.includes('embedding')) return;

  if (!input.embeddingDimensions || input.embeddingDimensions <= 0) {
    throw AppError.validation({
      embeddingDimensions: ['向量检索策略必须设置固定输出维度（如 1024 或 1536）'],
    });
  }

  let baselineFamily: string | null = null;
  for (const mk of input.orderedChainKeys) {
    const asset = input.assetMap.get(mk);
    if (!asset) continue;
    const cfg = asset.configJson as Partial<EmbeddingModelConfig> | undefined;
    const supported = cfg?.supportedDimensions ?? (cfg?.defaultDimensions ? [cfg.defaultDimensions] : []);
    if (!supported.includes(input.embeddingDimensions)) {
      throw AppError.validation({
        fixedChainJson: [
          `模型「${asset.displayName}」不支持 ${input.embeddingDimensions} 维输出，请更换模型或调整策略固定维度。`,
        ],
      });
    }

    const family = (cfg?.embeddingFamily?.trim() || asset.providerModelId).toLowerCase();
    if (baselineFamily === null) {
      baselineFamily = family;
    } else if (family !== baselineFamily && !input.allowCrossFamilyFallback) {
      throw AppError.validation({
        fixedChainJson: [
          '不同向量模型的向量空间不可混用，请仅为同一模型配置多渠道主备，避免污染知识库索引。',
        ],
      });
    }
  }
}

/** BR-11：计算单条策略（含主备链及 BRIDGE 辅助策略节点）中尚未生效配价的 modelKey 列表 */
export function computeUnpricedModelKeysForProfile(
  profile: PolicyContractProfileRef,
  allProfilesByKey: ReadonlyMap<string, PolicyContractProfileRef>,
  assetsByKey: ReadonlyMap<string, ModelAssetRow>,
  metersMap: ReadonlyMap<string, PricingMeterEntity>,
): string[] {
  const keys = new Set<string>([
    ...profile.fixedChainJson,
    ...profile.fastChainJson,
    ...profile.proChainJson,
  ]);
  const mp = profile.modalityPolicyJson;
  if (mp) {
    for (const mod of ['image', 'audio', 'document'] as const) {
      const entry = mp[mod];
      if (entry.mode === 'BRIDGE' && entry.bridgeProfileKey) {
        const bridge = allProfilesByKey.get(entry.bridgeProfileKey);
        if (bridge) {
          for (const k of [...bridge.fixedChainJson, ...bridge.fastChainJson, ...bridge.proChainJson]) {
            keys.add(k);
          }
        }
      }
    }
  }
  const unpriced: string[] = [];
  for (const mk of keys) {
    const asset = assetsByKey.get(mk);
    if (!asset || asset.modelType === 'realtime_voice') continue;
    const meter = metersMap.get(mk);
    if (!meter || meter.status !== 'ACTIVE') {
      unpriced.push(mk);
    }
  }
  return unpriced;
}

/** FR-05：模型挂载后自动计算契约匹配的推荐关联策略（空链待绑定优先展示，绝不静默改链） */
export function recommendProfilesForAssets(
  targetAssets: readonly ModelAssetRow[],
  allProfiles: readonly ModelRoutingProfileRow[],
): RecommendedProfileDto[] {
  if (targetAssets.length === 0) return [];
  const refs = targetAssets.map(toPolicyAssetRef);
  const recs: RecommendedProfileDto[] = [];

  for (const row of allProfiles) {
    if (row.status !== 'ACTIVE') continue;
    const pref = toPolicyProfileRef(row);
    const isUnboundColdStart =
      pref.fixedChainJson.length === 0 &&
      pref.fastChainJson.length === 0 &&
      pref.proChainJson.length === 0;

    if (pref.routingMode === 'fixed') {
      const matched = filterCandidateModelsForChain({ profile: pref, chain: 'fixed', assets: refs }).eligible;
      if (matched.length > 0) {
        recs.push({
          profileKey: pref.profileKey,
          displayName: pref.displayName,
          isUnboundColdStart,
          matchedModelKeys: matched.map((m) => m.modelKey),
          suggestedChain: 'fixed',
        });
      }
    } else {
      const proMatched = filterCandidateModelsForChain({ profile: pref, chain: 'pro', assets: refs }).eligible;
      const fastMatched = filterCandidateModelsForChain({ profile: pref, chain: 'fast', assets: refs }).eligible;
      if (proMatched.length > 0 || fastMatched.length > 0) {
        const chosen = proMatched.length > 0 ? proMatched : fastMatched;
        recs.push({
          profileKey: pref.profileKey,
          displayName: pref.displayName,
          isUnboundColdStart,
          matchedModelKeys: chosen.map((m) => m.modelKey),
          suggestedChain: proMatched.length > 0 ? 'pro' : 'fast',
        });
      }
    }
  }

  return recs.sort((a, b) => Number(b.isUnboundColdStart) - Number(a.isUnboundColdStart));
}

/**
 * FR-09 / BR-09 / NFR-03：停用/删除模型、停用/删除统一厂商、清空异构凭证统一的持锁单事务编排
 * - 获取 pg_advisory_xact_lock 咨询锁防并发编辑竞态
 * - 评估三态影响：BLOCKED -> 409；CONFIRM_REMOVE_BACKUP 未确认 -> 409；已确认 -> 同事务原子移出备选节点并写双侧审计
 */
export async function executeModelRemovalInTx(
  tx: PlatformTx,
  ctx: TenantContext,
  input: {
    readonly removedModelKeys: readonly string[];
    readonly removeFromBackupChains: boolean;
    readonly applyTargetChange: () => Promise<void>;
    readonly targetAudit: { readonly action: string; readonly targetType: string; readonly targetId: string };
  },
): Promise<{ readonly removedFromProfileKeys: string[] }> {
  await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);

  const [allAssets, allProfiles] = await Promise.all([
    modelAssetRepository.listPlatform(tx),
    modelRoutingProfileRepository.listPlatform(tx),
  ]);
  const assetsByKey = new Map(allAssets.map((a) => [a.modelKey, toPolicyAssetRef(a)]));
  const profilesByKey = new Map(allProfiles.map((p) => [p.profileKey, toPolicyProfileRef(p)]));
  const profileRowsByKey = new Map(allProfiles.map((p) => [p.profileKey, p]));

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
      meta: { impacts: impact.impacts },
    });
  }

  const removedFromProfileKeys: string[] = [];
  const removeSet = new Set(input.removedModelKeys);
  const pruneCanaryConfig = (
    canary: ModelRoutingProfileRow['canaryConfigJson'],
  ): ModelRoutingProfileRow['canaryConfigJson'] => {
    if (!canary) return canary;
    const nextFixedKey = canary.fixedModelKey && removeSet.has(canary.fixedModelKey) ? null : canary.fixedModelKey;
    const nextFastKey = canary.fastModelKey && removeSet.has(canary.fastModelKey) ? null : canary.fastModelKey;
    const nextProKey = canary.proModelKey && removeSet.has(canary.proModelKey) ? null : canary.proModelKey;
    const changed =
      nextFixedKey !== canary.fixedModelKey ||
      nextFastKey !== canary.fastModelKey ||
      nextProKey !== canary.proModelKey;
    if (!changed) return canary;
    const hasAny = Boolean(nextFixedKey || nextFastKey || nextProKey);
    return {
      ...canary,
      fixedModelKey: nextFixedKey ?? null,
      fastModelKey: nextFastKey ?? null,
      proModelKey: nextProKey ?? null,
      enabled: canary.enabled && hasAny,
      startedAt: canary.enabled && hasAny ? canary.startedAt : null,
    };
  };

  if (impact.verdict === 'CONFIRM_REMOVE_BACKUP') {
    if (!input.removeFromBackupChains) {
      throw AppError.of({
        code: 'MODEL_POLICY_BACKUP_CONFIRM_REQUIRED',
        httpStatus: 409,
        message: '目标模型在以下启用策略中作为备选或灰度节点，勾选确认后可同步移出并停用',
        meta: { impacts: impact.impacts },
      });
    }
    for (const item of impact.impacts) {
      const profileRow = profileRowsByKey.get(item.profileKey)!;
      await modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, profileRow.profileKey, {
        fixedChainJson: profileRow.fixedChainJson.filter((k) => !removeSet.has(k)),
        fastChainJson: profileRow.fastChainJson.filter((k) => !removeSet.has(k)),
        proChainJson: profileRow.proChainJson.filter((k) => !removeSet.has(k)),
        canaryConfigJson: pruneCanaryConfig(profileRow.canaryConfigJson),
        updatedBy: ctx.userId,
      });
      removedFromProfileKeys.push(profileRow.profileKey);
      await auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: ctx.userId,
        action: 'model_routing_profile.backup_nodes_pruned',
        targetType: 'model_routing_profile',
        targetId: profileRow.id,
        traceId: ctx.traceId,
        afterSnapshot: {
          profileKey: profileRow.profileKey,
          removedModelKeys: input.removedModelKeys,
          reason: 'atomic_backup_removal_on_asset_disable',
        },
      });
    }
  }

  // 静默清理已关闭灰度草稿中的悬空模型引用，防止后续重新开启灰度时引用已删除模型
  const prunedSet = new Set(removedFromProfileKeys);
  for (const profileRow of allProfiles) {
    if (prunedSet.has(profileRow.profileKey) || !profileRow.canaryConfigJson) continue;
    const nextCanary = pruneCanaryConfig(profileRow.canaryConfigJson);
    if (nextCanary !== profileRow.canaryConfigJson) {
      await modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, profileRow.profileKey, {
        canaryConfigJson: nextCanary,
        updatedBy: ctx.userId,
      });
    }
  }

  await input.applyTargetChange();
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
