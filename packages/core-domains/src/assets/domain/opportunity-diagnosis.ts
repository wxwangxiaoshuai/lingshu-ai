import type {
  AssetComplianceStatus,
  AssetGrowthOpportunityType,
  AssetId,
  AssetMediaType,
  AssetShotRole,
  BrandAnchorSlot,
} from '@lingshu/shared';

export interface SyncedAssetSignal {
  readonly assetId: AssetId;
  readonly mediaType: AssetMediaType;
  readonly shotRole: AssetShotRole;
  readonly light: AssetComplianceStatus;
  readonly semanticTags: readonly string[];
  readonly tags: readonly string[];
}

export interface StoreGrowthGapContext {
  readonly missingAnchorSlots: readonly BrandAnchorSlot[];
  readonly geoEnabled: boolean;
  readonly viralEnabled: boolean;
  readonly wecomBound: boolean;
}

export interface DiagnosedOpportunity {
  readonly type: AssetGrowthOpportunityType;
  readonly titleZh: string;
  readonly reasonZh: string;
  readonly ctaLabel: string;
  readonly matchedAssetIds: readonly AssetId[];
  readonly draftPrompt: string;
}

const GEO_ANCHOR_KEYWORDS = ['门头', '门店', '环境', '招牌', '菜品', '产品', '资质', '证书', '团队'];

/**
 * 922 商业机会确定性诊断引擎（纯函数，零 LLM 成本，零额外积分消耗）：
 * - 严格仅消费 light === 'PASS' 的合规素材（BLOCKED / WARNING / UNCHECKED 绝不推荐）；
 * - 按 GEO 视觉锚点缺口 → 同城追爆高潜实拍 → 企微朋友圈私域种草优先级输出最多 2 条机会；
 * - 点击后仅经 LOCAL_UI (draft_chat) 带入总管家新会话，严守 L2 确认。
 */
export function diagnoseAssetGrowthOpportunities(
  assets: readonly SyncedAssetSignal[],
  gap: StoreGrowthGapContext,
): readonly DiagnosedOpportunity[] {
  const passAssets = assets.filter((a) => a.light === 'PASS');
  if (passAssets.length === 0) return [];

  const opportunities: DiagnosedOpportunity[] = [];

  // 1. GEO 品牌视觉锚点缺口机会
  const geoMatched = passAssets.filter((a) => {
    const text = [...a.semanticTags, ...a.tags].join(' ');
    return GEO_ANCHOR_KEYWORDS.some((kw) => text.includes(kw));
  });
  if (gap.geoEnabled && gap.missingAnchorSlots.length > 0 && geoMatched.length > 0) {
    const ids = geoMatched.slice(0, 6).map((a) => a.assetId);
    opportunities.push({
      type: 'GEO_ANCHOR_GAP',
      titleZh: '补齐品牌视觉锚点并更新 GEO 推广',
      reasonZh: `新入库 ${geoMatched.length} 份门店/产品实拍，正好补齐品牌名片视觉缺口`,
      ctaLabel: '一键补齐锚点并更新 GEO',
      matchedAssetIds: ids,
      draftPrompt: `请使用我刚从电脑同步并通过合规体检的 ${ids.length} 份实拍素材（assetIds: ${ids.join(', ')}），先帮我核对并建议补齐空缺的品牌视觉锚点，再起草一轮 GEO 品牌名片更新方案。`,
    });
  }

  // 2. 同城追爆高潜实拍机会
  const viralMatched = passAssets.filter(
    (a) => a.mediaType === 'VIDEO' || a.shotRole === 'HOOK' || a.shotRole === 'DEMO' || a.shotRole === 'PROOF',
  );
  if (gap.viralEnabled && viralMatched.length > 0) {
    const ids = viralMatched.slice(0, 6).map((a) => a.assetId);
    opportunities.push({
      type: 'VIRAL_CONTENT_READY',
      titleZh: '用这批高潜实拍生成同城追爆内容',
      reasonZh: `识别到 ${viralMatched.length} 份适合做钩子展示/过程演示的新实拍`,
      ctaLabel: '一键生成追爆内容',
      matchedAssetIds: ids,
      draftPrompt: `请基于我刚同步并通过合规体检的 ${ids.length} 份实拍素材（assetIds: ${ids.join(', ')}），帮我策划并生成一篇小红书/抖音同城追爆种草内容。`,
    });
  }

  // 3. 企微朋友圈私域种草机会
  if (opportunities.length < 2 && gap.wecomBound) {
    const ids = passAssets.slice(0, 6).map((a) => a.assetId);
    opportunities.push({
      type: 'WECOM_MOMENTS_READY',
      titleZh: '起草一条门店实拍朋友圈种草',
      reasonZh: `已就绪 ${passAssets.length} 份合规实拍，适合触达企微老客提升复购`,
      ctaLabel: '起草朋友圈种草',
      matchedAssetIds: ids,
      draftPrompt: `请用我刚同步并通过合规体检的 ${ids.length} 份门店实拍（assetIds: ${ids.join(', ')}），起草一条合规的企微朋友圈种草文案，确认后再发。`,
    });
  }

  return opportunities.slice(0, 2);
}
