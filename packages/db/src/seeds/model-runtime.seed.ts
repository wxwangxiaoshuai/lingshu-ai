import { and, eq, isNull } from 'drizzle-orm';
import {
  DEFAULT_AUTO_TIER_RULES,
  DEFAULT_MODALITY_POLICY_JSON,
  IdFactory,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type AutoTierRules,
  type ModalityPolicyJson,
  type ModelCapability,
  type ModelResourcePool,
  type PlanConcurrencyMap,
  type RoutingMode,
  type ThinkingPolicy,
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
  readonly proRequiredCapabilities: readonly ModelCapability[];
  readonly modalityPolicyJson: ModalityPolicyJson | null;
  readonly thinkingPolicy: ThinkingPolicy;
  readonly routingMode: RoutingMode;
  readonly autoTierRulesJson: AutoTierRules | null;
  readonly defaultMaxOutputTokens: number;
  readonly attemptTimeoutMs: number;
  readonly totalTimeoutMs: number;
  readonly poolOverride: ModelResourcePool | null;
  readonly tenantMaxConcurrency?: number;
  readonly tenantRpmLimit?: number;
  readonly tenantTpmLimit?: number;
  readonly embeddingDimensions?: number | null;
  readonly planConcurrencyJson?: PlanConcurrencyMap | null;
}

const SYSTEM_SEED_ACTOR = 'usr_system_seed' as UserId;

/**
 * 963 全量 13 条系统内置路由策略 Seed 唯一初始化源（运营台禁止删除）
 * 全部以空链（[]）待绑定态初始化，彻底杜绝幽灵模型 Key 硬编码
 */
export const DEFAULT_SYSTEM_ROUTING_PROFILES: readonly SystemRoutingProfileSeedSpec[] = [
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT,
    displayName: '经营对话默认策略',
    description: 'Agent Runtime 默认对话策略，支持极速省钱档与旗舰强推理档智能分级及用户可控深度思考',
    ownerModule: 'agent',
    triggerDescription: 'Agent 预设未显式指定专用策略时命中',
    requiredCapabilities: ['chat', 'tool_use'],
    proRequiredCapabilities: ['structured'],
    modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON },
    thinkingPolicy: 'user_controlled',
    routingMode: 'auto_tier',
    autoTierRulesJson: { ...DEFAULT_AUTO_TIER_RULES },
    defaultMaxOutputTokens: 4_096,
    attemptTimeoutMs: 45_000,
    totalTimeoutMs: 90_000,
    poolOverride: null,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_GENERAL,
    displayName: '通用对话与智能分级',
    description: '面向商家日常对话与复杂任务的默认策略，支持极速省钱档与旗舰强推理档自动切换',
    ownerModule: 'general',
    triggerDescription: '通用对话、视觉理解或工具调用未指定专用策略时默认命中',
    requiredCapabilities: ['chat', 'tool_use'],
    proRequiredCapabilities: ['structured'],
    modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON },
    thinkingPolicy: 'user_controlled',
    routingMode: 'auto_tier',
    autoTierRulesJson: { ...DEFAULT_AUTO_TIER_RULES },
    defaultMaxOutputTokens: 4_096,
    attemptTimeoutMs: 45_000,
    totalTimeoutMs: 90_000,
    poolOverride: null,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_REWRITE,
    displayName: '合规文案改写',
    description: '商家文案命中敏感词后由模型自动改写为合规表达，并输出词级替换对',
    ownerModule: 'compliance',
    triggerDescription: '商家文案发布前触发合规改写时自动调用',
    requiredCapabilities: ['chat', 'structured'],
    proRequiredCapabilities: [],
    modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON },
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 2_048,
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
    proRequiredCapabilities: [],
    modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON },
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 1_024,
    attemptTimeoutMs: 25_000,
    totalTimeoutMs: 50_000,
    poolOverride: null,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_CANDIDATE_SCORER,
    displayName: '合规改写候选裁决',
    description: '平台级词库进化裁决器，支持专用轻量裁决模型主用与大模型兜底比较新旧替换词质量',
    ownerModule: 'compliance',
    triggerDescription: '平台词库进化引擎评估候选替换词是否自动转正时调用',
    requiredCapabilities: ['jev'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 512,
    attemptTimeoutMs: 20_000,
    totalTimeoutMs: 40_000,
    poolOverride: 'platform',
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING,
    displayName: '知识库向量化',
    description: '用于品牌知识库文档切片与查询文本向量化，强制维度一致与入库专用池隔离',
    ownerModule: 'brand_kb',
    triggerDescription: '文档切片入库与知识库检索向量生成',
    requiredCapabilities: ['embedding'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 0,
    attemptTimeoutMs: 30_000,
    totalTimeoutMs: 120_000,
    poolOverride: 'kb_ingest',
    tenantMaxConcurrency: 2,
    tenantRpmLimit: 120,
    tenantTpmLimit: 500_000,
    embeddingDimensions: 1_024,
    planConcurrencyJson: { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 },
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_RERANK,
    displayName: '检索结果重排',
    description: '对向量与全文混合召回的候选片段按相关性精排，走实时在线池',
    ownerModule: 'brand_kb',
    triggerDescription: '对话 RAG 检索重排',
    requiredCapabilities: ['rerank'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 0,
    attemptTimeoutMs: 15_000,
    totalTimeoutMs: 30_000,
    poolOverride: null,
    tenantMaxConcurrency: 5,
    tenantRpmLimit: 120,
    tenantTpmLimit: 200_000,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.DOC_OCR,
    displayName: '文档解析与识别',
    description: '用于 PDF/扫描件/图片结构化提取 Markdown，支持商业云/开源自建/VLM 兜底，走入库专用池',
    ownerModule: 'brand_kb',
    triggerDescription: '商家上传 PDF/图片资料解析',
    requiredCapabilities: ['ocr'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 4_096,
    attemptTimeoutMs: 60_000,
    totalTimeoutMs: 180_000,
    poolOverride: 'kb_ingest',
    tenantMaxConcurrency: 2,
    tenantRpmLimit: 60,
    tenantTpmLimit: 300_000,
    planConcurrencyJson: { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 },
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION,
    displayName: '内容安全审核',
    description: '多模态文本与图片底线内容安全审核（涉黄/涉政/暴恐/违禁），全通道不可用时 Fail-Close',
    ownerModule: 'content_safety',
    triggerDescription: '图文素材与对外发布前底线安全审核',
    requiredCapabilities: ['moderation'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 512,
    attemptTimeoutMs: 15_000,
    totalTimeoutMs: 30_000,
    poolOverride: null,
    tenantMaxConcurrency: 10,
    tenantRpmLimit: 180,
    tenantTpmLimit: 200_000,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.MEDIA_IMAGE_GEN,
    displayName: '图像生成与编辑',
    description: '用于追爆内容工厂与商品视觉图像生成/编辑，走媒资异步专用池隔离',
    ownerModule: 'content_factory',
    triggerDescription: '文生图与图生图异步生成请求',
    requiredCapabilities: ['image_gen'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 0,
    attemptTimeoutMs: 60_000,
    totalTimeoutMs: 600_000,
    poolOverride: 'media_async',
    tenantMaxConcurrency: 2,
    tenantRpmLimit: 60,
    tenantTpmLimit: 200_000,
    planConcurrencyJson: { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 },
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.MEDIA_VIDEO_GEN,
    displayName: 'AI 视频生成',
    description: '用于 AIGC 短视频生成（支持文生视频、首尾帧与原生音效），走媒资异步专用池隔离',
    ownerModule: 'short_video',
    triggerDescription: 'AIGC 短视频异步生成请求',
    requiredCapabilities: ['video_gen'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 0,
    attemptTimeoutMs: 60_000,
    totalTimeoutMs: 1_800_000,
    poolOverride: 'media_async',
    tenantMaxConcurrency: 2,
    tenantRpmLimit: 30,
    tenantTpmLimit: 200_000,
    planConcurrencyJson: { TRIAL: 1, LITE: 2, PRO: 4, ENTERPRISE: 8 },
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SPEECH_ASR,
    displayName: '离线语音转写',
    description: '用于音视频内容转写与知识入库（短音频同步快捷走实时池，长音视频走媒资异步池）',
    ownerModule: 'brand_kb',
    triggerDescription: '音频与视频语音转写请求',
    requiredCapabilities: ['asr'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 0,
    attemptTimeoutMs: 60_000,
    totalTimeoutMs: 1_800_000,
    poolOverride: 'media_async',
    tenantMaxConcurrency: 2,
    tenantRpmLimit: 60,
    tenantTpmLimit: 200_000,
    planConcurrencyJson: { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 },
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SPEECH_TTS,
    displayName: '语音合成配音',
    description: '用于口播配音与语音交互合成（短文本同步直出走实时池，长文本异步自动切媒资异步池）',
    ownerModule: 'content_factory',
    triggerDescription: '文本转语音合成请求',
    requiredCapabilities: ['tts'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 0,
    attemptTimeoutMs: 30_000,
    totalTimeoutMs: 600_000,
    poolOverride: null,
    tenantMaxConcurrency: 5,
    tenantRpmLimit: 120,
    tenantTpmLimit: 200_000,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT,
    displayName: '通用轻量裁决',
    description: '面向意图分流、是非判定、多选分类与连续打分的通用轻量裁决策略，支持专用小模型主用与大模型自动兜底',
    ownerModule: 'general',
    triggerDescription: '业务模块发起通用轻量裁决（choice / noul / score）时默认命中',
    requiredCapabilities: ['jev'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 256,
    attemptTimeoutMs: 10_000,
    totalTimeoutMs: 25_000,
    poolOverride: null,
  },
  {
    profileKey: SYSTEM_ROUTING_PROFILE_KEYS.AGENT_UTILITY,
    displayName: 'Agent 轻量辅助任务',
    description: '用于长会话上下文摘要（Compaction）、首轮语义标题生成等内部轻量辅助任务，强制关闭深度思考以控制延迟与成本',
    ownerModule: 'agent',
    triggerDescription: 'Agent Runtime 触发上下文压缩摘要或首轮会话标题生成时命中（未绑定模型链时自动回退 chat.default 极速档）',
    requiredCapabilities: ['chat'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 1_024,
    attemptTimeoutMs: 20_000,
    totalTimeoutMs: 45_000,
    poolOverride: null,
  },
];

/**
 * 幂等初始化 13 条系统内置模型路由策略（空链待绑定态，可重复执行，不覆盖运营已修改的路由链）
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
        proRequiredCapabilities: [...spec.proRequiredCapabilities],
        modalityPolicyJson: spec.modalityPolicyJson,
        thinkingPolicy: spec.thinkingPolicy,
        routingMode: spec.routingMode,
        fixedChainJson: [],
        fastChainJson: [],
        proChainJson: [],
        autoTierRulesJson: spec.autoTierRulesJson,
        defaultMaxOutputTokens: spec.defaultMaxOutputTokens,
        attemptTimeoutMs: spec.attemptTimeoutMs,
        totalTimeoutMs: spec.totalTimeoutMs,
        poolOverride: spec.poolOverride,
        ...(spec.tenantMaxConcurrency !== undefined ? { tenantMaxConcurrency: spec.tenantMaxConcurrency } : {}),
        ...(spec.tenantRpmLimit !== undefined ? { tenantRpmLimit: spec.tenantRpmLimit } : {}),
        ...(spec.tenantTpmLimit !== undefined ? { tenantTpmLimit: spec.tenantTpmLimit } : {}),
        ...(spec.embeddingDimensions !== undefined ? { embeddingDimensions: spec.embeddingDimensions } : {}),
        ...(spec.planConcurrencyJson !== undefined ? { planConcurrencyJson: spec.planConcurrencyJson } : {}),
        status: 'ACTIVE',
        createdBy: SYSTEM_SEED_ACTOR,
        updatedBy: SYSTEM_SEED_ACTOR,
      });
      profilesEnsured += 1;
    }
  });

  return { profilesEnsured };
}
