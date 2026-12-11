import { and, eq, isNull } from 'drizzle-orm';
import {
  DEFAULT_AUTO_TIER_RULES,
  IdFactory,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type AutoTierRules,
  type ModelCapability,
  type ModelResourcePool,
  type RoutingMode,
  type UserId,
} from '@lingshu/shared';
import { withPlatformAdminTransaction, type LingShuDb } from '../client.js';
import { modelRoutingProfiles } from '../schema/model-runtime.js';

interface SystemRoutingProfileSeedSpec {
  readonly profileKey: string;
  readonly displayName: string;
  readonly description: string;
  readonly ownerModule: string;
  readonly triggerDescription: string;
  readonly requiredCapabilities: readonly ModelCapability[];
  readonly routingMode: RoutingMode;
  readonly fixedChainJson: readonly string[];
  readonly fastChainJson: readonly string[];
  readonly proChainJson: readonly string[];
  readonly autoTierRulesJson: AutoTierRules | null;
  readonly defaultMaxOutputTokens: number;
  readonly attemptTimeoutMs: number;
  readonly totalTimeoutMs: number;
  readonly poolOverride: ModelResourcePool | null;
}

const SYSTEM_SEED_ACTOR = 'usr_system_seed' as UserId;

/**
 * 979 4 条系统内置路由策略 Seed 定义（代码常量绑定、运营台禁止删除，仅允许运营调整模型链与超时限流参数）
 */
export const DEFAULT_SYSTEM_ROUTING_PROFILES: readonly SystemRoutingProfileSeedSpec[] = [
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_REWRITE,
    displayName: '合规文案改写',
    description: '商家文案命中敏感词后由模型自动改写为合规表达，并输出词级替换对',
    ownerModule: 'compliance',
    triggerDescription: '商家文案发布前触发合规改写时自动调用',
    requiredCapabilities: ['chat', 'structured'],
    routingMode: 'fixed',
    fixedChainJson: ['llm.deepseek.deepseek-chat', 'llm.aliyun_bailian.qwen-max'],
    fastChainJson: [],
    proChainJson: [],
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 2048,
    attemptTimeoutMs: 30_000,
    totalTimeoutMs: 60_000,
    poolOverride: null,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_SEMANTIC_REVIEW,
    displayName: '合规语义复核',
    description: '对疑似隐晦夸大承诺或变体规避文案执行语义级合规复核',
    ownerModule: 'compliance',
    triggerDescription: '静态词库初筛命中 WARN 或开启深度语义审查时自动调用',
    requiredCapabilities: ['chat', 'structured'],
    routingMode: 'fixed',
    fixedChainJson: ['llm.deepseek.deepseek-chat', 'llm.aliyun_bailian.qwen-max'],
    fastChainJson: [],
    proChainJson: [],
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 1024,
    attemptTimeoutMs: 25_000,
    totalTimeoutMs: 50_000,
    poolOverride: null,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_CANDIDATE_SCORER,
    displayName: '合规改写候选裁决',
    description: '平台级词库进化裁决器，通过智能判定（高置信度校准）比较新旧替换词质量',
    ownerModule: 'compliance',
    triggerDescription: '平台词库进化引擎评估候选替换词是否自动转正时调用',
    requiredCapabilities: ['chat', 'logprobs'],
    routingMode: 'fixed',
    fixedChainJson: ['llm.deepseek.deepseek-chat'],
    fastChainJson: [],
    proChainJson: [],
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 512,
    attemptTimeoutMs: 20_000,
    totalTimeoutMs: 40_000,
    poolOverride: 'platform',
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_GENERAL,
    displayName: '通用对话与智能分级',
    description: '面向商家日常对话与复杂任务的默认策略，支持极速省钱档与旗舰强推理档自动切换',
    ownerModule: 'general',
    triggerDescription: '通用对话、视觉理解或工具调用未指定专用策略时默认命中',
    requiredCapabilities: ['chat'],
    routingMode: 'auto_tier',
    fixedChainJson: [],
    fastChainJson: ['llm.deepseek.deepseek-chat'],
    proChainJson: ['llm.aliyun_bailian.qwen-max', 'llm.deepseek.deepseek-chat'],
    autoTierRulesJson: { ...DEFAULT_AUTO_TIER_RULES },
    defaultMaxOutputTokens: 4096,
    attemptTimeoutMs: 45_000,
    totalTimeoutMs: 90_000,
    poolOverride: null,
  },
  // Agent Runtime 预设默认 model_profile_key=chat.default；与 chat.general 同链，避免缺策略导致整轮失败
  {
    profileKey: 'chat.default',
    displayName: '经营对话默认策略',
    description: 'Agent Runtime 默认 Profile，路由链与 chat.general 对齐',
    ownerModule: 'agent',
    triggerDescription: 'Agent 预设未显式指定专用策略时命中',
    requiredCapabilities: ['chat'],
    routingMode: 'auto_tier',
    fixedChainJson: [],
    fastChainJson: ['llm.deepseek.deepseek-chat'],
    proChainJson: ['llm.aliyun_bailian.qwen-max', 'llm.deepseek.deepseek-chat'],
    autoTierRulesJson: { ...DEFAULT_AUTO_TIER_RULES },
    defaultMaxOutputTokens: 4096,
    attemptTimeoutMs: 45_000,
    totalTimeoutMs: 90_000,
    poolOverride: null,
  },
];

/**
 * 幂等初始化 4 条系统内置模型路由策略（可重复执行，不覆盖运营已修改的路由链）
 */
export async function seedModelRoutingProfiles(db: LingShuDb): Promise<{
  readonly profilesEnsured: number;
}> {
  let profilesEnsured = 0;

  await withPlatformAdminTransaction(db, async (tx) => {
    for (const spec of DEFAULT_SYSTEM_ROUTING_PROFILES) {
      const existing = await tx
        .select({ id: modelRoutingProfiles.id })
        .from(modelRoutingProfiles)
        .where(
          and(
            eq(modelRoutingProfiles.profileKey, spec.profileKey),
            isNull(modelRoutingProfiles.deletedAt),
          ),
        )
        .limit(1);

      if (existing.length > 0) continue;

      await tx.insert(modelRoutingProfiles).values({
        id: IdFactory.modelRoutingProfile(),
        profileKey: spec.profileKey,
        displayName: spec.displayName,
        description: spec.description,
        profileType: 'system',
        ownerModule: spec.ownerModule,
        triggerDescription: spec.triggerDescription,
        requiredCapabilities: [...spec.requiredCapabilities],
        routingMode: spec.routingMode,
        fixedChainJson: [...spec.fixedChainJson],
        fastChainJson: [...spec.fastChainJson],
        proChainJson: [...spec.proChainJson],
        autoTierRulesJson: spec.autoTierRulesJson,
        defaultMaxOutputTokens: spec.defaultMaxOutputTokens,
        attemptTimeoutMs: spec.attemptTimeoutMs,
        totalTimeoutMs: spec.totalTimeoutMs,
        poolOverride: spec.poolOverride,
        status: 'ACTIVE',
        createdBy: SYSTEM_SEED_ACTOR,
        updatedBy: SYSTEM_SEED_ACTOR,
      });
      profilesEnsured += 1;
    }
  });

  return { profilesEnsured };
}
