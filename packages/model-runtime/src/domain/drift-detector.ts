import { createHash } from 'node:crypto';
import type {
  ModelCapability,
  ModelDriftDiffItem,
  ModelDriftStatus,
  ModelLockedField,
  ModelType,
} from '@lingshu/shared';

export interface EvaluatedAssetDrift {
  readonly assetId: string;
  readonly modelKey: string;
  readonly driftStatus: ModelDriftStatus;
  readonly driftFingerprint: string | null;
  readonly diffs: readonly ModelDriftDiffItem[];
  /** 恢复正常时应清除历史 ignoredDriftFingerprint */
  readonly shouldClearIgnore: boolean;
}

/**
 * 955 上游模型漂移比对纯函数（FR-03 / BR-06 / BR-07 / P0-2）：
 * - 按 modelType 能力域严格隔离判定；
 * - 调用方必须保证该域 checkStatus === 'OK' 且上游模型集合非空，失败/超时/跳过域严禁进入本函数；
 * - 任何上游空集合一律直接返回空数组，绝不误标 UPSTREAM_MISSING。
 */
export function evaluateDomainAssetDrifts(input: {
  readonly modelType: ModelType;
  readonly localAssets: readonly {
    readonly id: string;
    readonly modelKey: string;
    readonly providerModelId: string;
    readonly capabilities: readonly ModelCapability[];
    readonly contextWindowTokens: number | null;
    readonly lockedFields: readonly ModelLockedField[];
  }[];
  readonly upstreamByProviderModelId: ReadonlyMap<
    string,
    {
      readonly capabilities: readonly ModelCapability[];
      readonly contextWindowTokens: number | null;
    }
  >;
}): readonly EvaluatedAssetDrift[] {
  if (input.upstreamByProviderModelId.size === 0) return [];

  return input.localAssets.map((asset) => {
    const upstream = input.upstreamByProviderModelId.get(asset.providerModelId);
    if (!upstream) {
      return {
        assetId: asset.id,
        modelKey: asset.modelKey,
        driftStatus: 'UPSTREAM_MISSING',
        driftFingerprint: `missing:${asset.providerModelId}`,
        diffs: [],
        shouldClearIgnore: false,
      };
    }

    const diffs: ModelDriftDiffItem[] = [];
    if (
      upstream.contextWindowTokens !== null &&
      asset.contextWindowTokens !== null &&
      upstream.contextWindowTokens !== asset.contextWindowTokens
    ) {
      diffs.push({
        field: 'contextWindowTokens',
        label: '上下文窗口',
        localValue: `${asset.contextWindowTokens}`,
        upstreamValue: `${upstream.contextWindowTokens}`,
        lockedByManual: asset.lockedFields.includes('configJson'),
      });
    }

    const localCaps = [...asset.capabilities].sort().join(',');
    const upCaps = [...upstream.capabilities].sort().join(',');
    if (upCaps && localCaps !== upCaps) {
      diffs.push({
        field: 'capabilities',
        label: '模型能力标签',
        localValue: localCaps || '无',
        upstreamValue: upCaps,
        lockedByManual: asset.lockedFields.includes('capabilities'),
      });
    }

    if (diffs.length === 0) {
      return {
        assetId: asset.id,
        modelKey: asset.modelKey,
        driftStatus: 'NORMAL',
        driftFingerprint: null,
        diffs: [],
        shouldClearIgnore: true,
      };
    }

    const raw = diffs
      .map((d) => `${d.field}:${d.localValue}->${d.upstreamValue}`)
      .sort()
      .join('|');
    const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16);
    return {
      assetId: asset.id,
      modelKey: asset.modelKey,
      driftStatus: 'CAPABILITY_DRIFT',
      driftFingerprint: `cap:${hash}`,
      diffs,
      shouldClearIgnore: false,
    };
  });
}
