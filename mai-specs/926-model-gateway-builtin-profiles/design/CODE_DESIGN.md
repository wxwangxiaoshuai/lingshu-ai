# 代码设计附录 — 926 模型网关内置策略体系重构与多模态契约极简化

> 返回主技术方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 性质：设计示意骨架（未写入生产源码，待评审确认后实施）

---

## 1. `@lingshu/shared` 内置策略 SSOT 与四态契约

### 1.1 17 条内置策略目录与特化约束（`packages/shared/src/model-runtime.ts`）

- **变更语义**：物理删除 `RoutingProfileTypeSchema`、`CHAT_DEFAULT`、`CHAT_GENERAL`、`AutoTierRules.upgradeOnToolsMinCount` / `upgradeOnVision` / `upgradeOnReasoning`；新增 `PRO_NATIVE` 模态履行方式与 `BUILTIN_ROUTING_PROFILE_SPECS` 唯一真源。
- **审查重点**：核对 4 档对话策略与 13 条系统专用策略的锁定基础能力、允许思考模式及图片锁定约束是否与 PRD §8.2 逐项一致。

```ts
// 设计示意：packages/shared/src/model-runtime.ts
export const MODALITY_FULFILLMENT_MODES = ['OFF', 'NATIVE', 'PRO_NATIVE', 'BRIDGE'] as const;
export const ModalityFulfillmentModeSchema = z.enum(MODALITY_FULFILLMENT_MODES);
export type ModalityFulfillmentMode = z.infer<typeof ModalityFulfillmentModeSchema>;

export const MODALITY_MODE_LABELS: Record<ModalityFulfillmentMode, string> = {
  OFF: '关闭',
  NATIVE: '全链原生',
  PRO_NATIVE: '仅强链原生',
  BRIDGE: '桥接',
};

/** 固定 4 档数字员工对话策略（有序） */
export const BUILTIN_CHAT_PROFILE_KEYS = [
  'chat.standard',
  'chat.deep',
  'chat.fast',
  'chat.multimodal',
] as const;
export const BuiltinChatProfileKeySchema = z.enum(BUILTIN_CHAT_PROFILE_KEYS);
export type BuiltinChatProfileKey = z.infer<typeof BuiltinChatProfileKeySchema>;

/** 固定 13 条系统专用功能策略（有序） */
export const SYSTEM_SPECIALIZED_PROFILE_KEYS = [
  'compliance.rewrite',
  'compliance.semantic_review',
  'compliance.candidate_scorer',
  'kb.embedding',
  'kb.rerank',
  'doc.ocr',
  'safety.moderation',
  'media.image_gen',
  'media.video_gen',
  'speech.asr',
  'speech.tts',
  'jev.default',
  'agent.utility',
] as const;

export const SYSTEM_ROUTING_PROFILE_KEYS = {
  CHAT_STANDARD: 'chat.standard',
  CHAT_DEEP: 'chat.deep',
  CHAT_FAST: 'chat.fast',
  CHAT_MULTIMODAL: 'chat.multimodal',
  COMPLIANCE_REWRITE: 'compliance.rewrite',
  COMPLIANCE_SEMANTIC_REVIEW: 'compliance.semantic_review',
  COMPLIANCE_CANDIDATE_SCORER: 'compliance.candidate_scorer',
  KB_EMBEDDING: 'kb.embedding',
  KB_RERANK: 'kb.rerank',
  DOC_OCR: 'doc.ocr',
  SAFETY_MODERATION: 'safety.moderation',
  MEDIA_IMAGE_GEN: 'media.image_gen',
  MEDIA_VIDEO_GEN: 'media.video_gen',
  SPEECH_ASR: 'speech.asr',
  SPEECH_TTS: 'speech.tts',
  JEV_DEFAULT: 'jev.default',
  AGENT_UTILITY: 'agent.utility',
} as const;

export const ALL_BUILTIN_ROUTING_PROFILE_KEYS = [
  ...BUILTIN_CHAT_PROFILE_KEYS,
  ...SYSTEM_SPECIALIZED_PROFILE_KEYS,
] as const;
export type BuiltinRoutingProfileKey = (typeof ALL_BUILTIN_ROUTING_PROFILE_KEYS)[number];
export const BuiltinRoutingProfileKeySchema = z.enum(ALL_BUILTIN_ROUTING_PROFILE_KEYS);

/** 方案 A 瘦身后的双档智能分级规则（物理移除 upgradeOnToolsMinCount / upgradeOnVision / upgradeOnReasoning） */
export const AutoTierRulesSchema = z.object({
  /** 仅统计本轮最新用户消息正文字符数（剔除 System Prompt、工具定义与历史消息） */
  inputCharThreshold: z.number().int().min(200).max(50_000).default(1500),
  enableJevRouter: z.boolean().default(false),
  jevTimeoutMs: z.number().int().min(300).max(2000).default(800),
});

export const DEFAULT_AUTO_TIER_RULES: AutoTierRules = {
  inputCharThreshold: 1500,
  enableJevRouter: false,
  jevTimeoutMs: 800,
};

/** 桥接模态默认匹配的内置辅助策略（COPY-04 / FR-08） */
export const DEFAULT_BRIDGE_PROFILE_BY_MODALITY: Record<Exclude<ModalityKey, 'video'>, BuiltinRoutingProfileKey> = {
  image: 'doc.ocr',
  audio: 'speech.asr',
  document: 'doc.ocr',
};

export interface BuiltinProfileConstraintSpec {
  readonly profileGroup: 'chat' | 'specialized';
  readonly lockedRequiredCapabilities: readonly ModelCapability[];
  readonly allowAutoTier: boolean;
  /** 允许的深度思考契约集合（chat.fast 禁 always_on） */
  readonly allowedThinkingPolicies: readonly ThinkingPolicy[];
  /** 图片模态必须原生（chat.multimodal 为 true） */
  readonly requireNativeImage: boolean;
  /** 后台业务调用方摘要（供管理端策略行辅助展示） */
  readonly bizUsageSummary: string;
}

export const BUILTIN_PROFILE_CONSTRAINTS: Record<BuiltinRoutingProfileKey, BuiltinProfileConstraintSpec> = {
  'chat.standard': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled', 'always_on'],
    requireNativeImage: false,
    bizUsageSummary: '含 GEO 长文改写',
  },
  'chat.deep': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled', 'always_on'],
    requireNativeImage: false,
    bizUsageSummary: '',
  },
  'chat.fast': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled'],
    requireNativeImage: false,
    bizUsageSummary: '含企微客服/养熟/线索抽取、素材摘要预估与摘要回退',
  },
  'chat.multimodal': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled', 'always_on'],
    requireNativeImage: true,
    bizUsageSummary: '含知识库图片理解、企微发图描述与素材视觉预估',
  },
  // 13 条系统专用功能策略均锁定 allowAutoTier: false, requireNativeImage: false（省略其余 12 条样板）
  'compliance.rewrite': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['chat', 'structured'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '商家文案发布前触发合规改写',
  },
  // ...其余 12 条系统专用策略严格按 PRD §8.2(3) 定义
} as Record<BuiltinRoutingProfileKey, BuiltinProfileConstraintSpec>;
```

### 1.2 四模态四态唯一真源推导与强一致校验（`packages/shared/src/model-policy-contract.ts`）

- **变更语义**：`PolicyContractProfileRef` 删除 `profileType` 与 `proRequiredCapabilities`；`resolveEffectiveRequiredCapabilities` 按 `NATIVE`（进 `baseRequired` 和 `proRequired`）与 `PRO_NATIVE`（仅进 `proRequired`）推导；`evaluateRoutingProfileContract` 校验 `PRO_NATIVE` 路由模式与内置策略特化约束。

```ts
// 设计示意：packages/shared/src/model-policy-contract.ts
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
  readonly canaryConfigJson?: CanaryConfig | null;
  readonly status: ModelEntityStatus;
}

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

/** 校验内置策略特化约束与 PRO_NATIVE 路由模式约束（BR-01 / BR-03） */
function validateBuiltinAndModalityConstraints(
  profile: PolicyContractProfileRef,
  violations: ContractViolation[],
): void {
  const mp = profile.modalityPolicyJson;
  if (mp && profile.routingMode === 'fixed') {
    for (const mod of MODALITY_KEYS) {
      if (mp[mod].mode === 'PRO_NATIVE') {
        violations.push({
          code: 'PRO_NATIVE_REQUIRES_AUTO_TIER',
          modality: mod,
          message: `固定主备链模式下不支持「仅强链原生」，请切换为「全链原生」或启用双档智能分级`,
        });
      }
    }
  }

  const constraint = BUILTIN_PROFILE_CONSTRAINTS[profile.profileKey as BuiltinRoutingProfileKey];
  if (!constraint) return;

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
}
```

---

## 2. 数据库迁移 0063 与 Seed 幂等回迁

### 2.1 幂等 SQL 迁移（`packages/db/migrations/0063_model_gateway_builtin_profiles.sql`）

- **审查重点**：确认重复执行不会覆盖运营后续绑定的模型链；确认旧列删除前已完成全部数据读取与迁移；确认零物理外键与完整中文 `COMMENT`。

```sql
-- 设计示意：packages/db/migrations/0063_model_gateway_builtin_profiles.sql
-- 926: 模型网关固定 17 条内置策略体系重构、存量平滑回迁与废弃列物理清理（幂等可重入）

-- 1. 初始化 4 档新内置对话策略（若不存在）
INSERT INTO model_routing_profiles (
  id, profile_key, display_name, description, owner_module, trigger_description,
  required_capabilities, modality_policy_json, thinking_policy, routing_mode,
  fixed_chain_json, fast_chain_json, pro_chain_json, auto_tier_rules_json,
  default_max_output_tokens, attempt_timeout_ms, total_timeout_ms,
  status, created_by, updated_by
)
VALUES
  (
    'mprf_builtin_chat_standard', 'chat.standard', '标准经营对话',
    '面向日常经营对话与多步协作的主力档，兼顾响应速度与复杂分析质量',
    'agent', '默认数字员工对话档位及 GEO 一稿多态长文改写',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"OFF"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'user_controlled', 'auto_tier', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    '{"inputCharThreshold":1500,"enableJevRouter":false,"jevTimeoutMs":800}'::jsonb,
    4096, 45000, 90000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  ),
  (
    'mprf_builtin_chat_deep', 'chat.deep', '深度决策对话',
    '面向法务审核、经营参谋与复杂策略推演，默认开启深度推理',
    'agent', '法务合规顾问、多店经营参谋等深度推理数字员工',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"OFF"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'always_on', 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, NULL,
    8192, 90000, 180000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  ),
  (
    'mprf_builtin_chat_fast', 'chat.fast', '极速轻量对话',
    '面向高频短对话、企微客服自动回复与轻量后台生成，低延迟低成本',
    'agent', '企微基础客服、语音外呼、企微自动回复/养熟/线索抽取及摘要回退',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"OFF"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'off', 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, NULL,
    2048, 30000, 60000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  ),
  (
    'mprf_builtin_chat_multimodal', 'chat.multimodal', '多模态对话',
    '面向图文/音视频理解、创意内容与图片语义识别，保障原生视觉理解能力',
    'agent', '直播场控、知识库图片理解与企微客户发图描述',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"PRO_NATIVE"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'user_controlled', 'auto_tier', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    '{"inputCharThreshold":1500,"enableJevRouter":false,"jevTimeoutMs":800}'::jsonb,
    4096, 45000, 90000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  )
ON CONFLICT (profile_key) WHERE deleted_at IS NULL DO NOTHING;

-- 2. 若 chat.standard 仍为空链，按 chat.default → chat.general 优先级继承存量已绑定路由配置
WITH legacy_source AS (
  SELECT *
  FROM model_routing_profiles
  WHERE deleted_at IS NULL
    AND profile_key IN ('chat.default', 'chat.general')
    AND (
      jsonb_array_length(fixed_chain_json) > 0
      OR jsonb_array_length(fast_chain_json) > 0
      OR jsonb_array_length(pro_chain_json) > 0
    )
  ORDER BY CASE profile_key WHEN 'chat.default' THEN 1 ELSE 2 END
  LIMIT 1
)
UPDATE model_routing_profiles target
SET
  routing_mode = src.routing_mode,
  fixed_chain_json = src.fixed_chain_json,
  fast_chain_json = src.fast_chain_json,
  pro_chain_json = src.pro_chain_json,
  modality_policy_json = COALESCE(src.modality_policy_json, target.modality_policy_json),
  thinking_policy = src.thinking_policy,
  auto_tier_rules_json = src.auto_tier_rules_json,
  sticky_ttl_seconds = src.sticky_ttl_seconds,
  canary_config_json = src.canary_config_json,
  default_max_output_tokens = src.default_max_output_tokens,
  attempt_timeout_ms = src.attempt_timeout_ms,
  total_timeout_ms = src.total_timeout_ms,
  updated_at = NOW(),
  updated_by = 'usr_system_migration'
FROM legacy_source src
WHERE target.profile_key = 'chat.standard'
  AND target.deleted_at IS NULL
  AND jsonb_array_length(target.fixed_chain_json) = 0
  AND jsonb_array_length(target.fast_chain_json) = 0
  AND jsonb_array_length(target.pro_chain_json) = 0;

-- 3. 清洗所有策略 auto_tier_rules_json 中的废弃键（upgradeOnToolsMinCount / upgradeOnVision / upgradeOnReasoning），并校准旧默认阈值 4000 → 1500
UPDATE model_routing_profiles
SET auto_tier_rules_json = (
  CASE
    WHEN (auto_tier_rules_json - 'upgradeOnToolsMinCount' - 'upgradeOnVision' - 'upgradeOnReasoning') ->> 'inputCharThreshold' = '4000'
      THEN jsonb_set(auto_tier_rules_json - 'upgradeOnToolsMinCount' - 'upgradeOnVision' - 'upgradeOnReasoning', '{inputCharThreshold}', '1500'::jsonb, true)
    ELSE auto_tier_rules_json - 'upgradeOnToolsMinCount' - 'upgradeOnVision' - 'upgradeOnReasoning'
  END
)
WHERE auto_tier_rules_json IS NOT NULL;

-- 3.5 规范化清洗 13 条系统专用策略存量字段（清除旧版 Seed 写入的 modality_policy_json 及误改的 auto_tier / thinking_policy）
UPDATE model_routing_profiles
SET
  fixed_chain_json = CASE
    WHEN jsonb_array_length(fixed_chain_json) > 0 THEN fixed_chain_json
    WHEN jsonb_array_length(fast_chain_json) > 0 THEN fast_chain_json
    WHEN jsonb_array_length(pro_chain_json) > 0 THEN pro_chain_json
    ELSE fixed_chain_json
  END,
  fast_chain_json = '[]'::jsonb,
  pro_chain_json = '[]'::jsonb,
  routing_mode = 'fixed',
  modality_policy_json = NULL,
  auto_tier_rules_json = NULL,
  thinking_policy = 'off',
  required_capabilities = CASE profile_key
    WHEN 'compliance.rewrite' THEN '["chat","structured"]'::jsonb
    WHEN 'compliance.semantic_review' THEN '["chat","structured"]'::jsonb
    WHEN 'compliance.candidate_scorer' THEN '["jev"]'::jsonb
    WHEN 'kb.embedding' THEN '["embedding"]'::jsonb
    WHEN 'kb.rerank' THEN '["rerank"]'::jsonb
    WHEN 'doc.ocr' THEN '["ocr"]'::jsonb
    WHEN 'safety.moderation' THEN '["moderation"]'::jsonb
    WHEN 'media.image_gen' THEN '["image_gen"]'::jsonb
    WHEN 'media.video_gen' THEN '["video_gen"]'::jsonb
    WHEN 'speech.asr' THEN '["asr"]'::jsonb
    WHEN 'speech.tts' THEN '["tts"]'::jsonb
    WHEN 'jev.default' THEN '["jev"]'::jsonb
    WHEN 'agent.utility' THEN '["chat"]'::jsonb
    ELSE required_capabilities
  END,
  updated_at = NOW(),
  updated_by = 'usr_system_migration'
WHERE deleted_at IS NULL
  AND profile_key IN (
    'compliance.rewrite', 'compliance.semantic_review', 'compliance.candidate_scorer',
    'kb.embedding', 'kb.rerank', 'doc.ocr', 'safety.moderation',
    'media.image_gen', 'media.video_gen', 'speech.asr', 'speech.tts',
    'jev.default', 'agent.utility'
  );

-- 4. 回迁数字员工版本 model_profile_key 至 4 档内置对话策略，并更新列 DDL 默认值
UPDATE agent_preset_versions
SET model_profile_key = CASE
  WHEN agent_code IN ('legal', 'multi_store_brain') THEN 'chat.deep'
  WHEN agent_code IN ('wecom_basic', 'voice_outbound') THEN 'chat.fast'
  WHEN agent_code = 'live_host' THEN 'chat.multimodal'
  ELSE 'chat.standard'
END
WHERE model_profile_key NOT IN ('chat.standard', 'chat.deep', 'chat.fast', 'chat.multimodal');

ALTER TABLE agent_preset_versions
  ALTER COLUMN model_profile_key SET DEFAULT 'chat.standard';

COMMENT ON COLUMN agent_preset_versions.model_profile_key IS
  '绑定的系统内置对话路由策略键（仅限 chat.standard / chat.deep / chat.fast / chat.multimodal）';

-- 5. 物理删除旧策略行（chat.default / chat.general 及全部历史自定义策略）与废弃表列/索引
DELETE FROM model_routing_profiles
WHERE profile_key NOT IN (
  'chat.standard', 'chat.deep', 'chat.fast', 'chat.multimodal',
  'compliance.rewrite', 'compliance.semantic_review', 'compliance.candidate_scorer',
  'kb.embedding', 'kb.rerank', 'doc.ocr', 'safety.moderation',
  'media.image_gen', 'media.video_gen', 'speech.asr', 'speech.tts',
  'jev.default', 'agent.utility'
);

DROP INDEX IF EXISTS idx_mprf_type_status;
ALTER TABLE model_routing_profiles
  DROP COLUMN IF EXISTS pro_required_capabilities,
  DROP COLUMN IF EXISTS profile_type;

COMMENT ON TABLE model_routing_profiles IS
  '模型路由策略表（固定 17 条系统内置策略：4 档数字员工对话 + 13 条系统专用功能）';
COMMENT ON COLUMN model_routing_profiles.modality_policy_json IS
  '对话策略四模态履行契约 JSON（image/audio/video/document，四态：OFF/NATIVE/PRO_NATIVE/BRIDGE）';
```

### 2.2 关联数字员工批量聚合查询（`packages/db/src/repositories/agent-preset.repo.ts`）

- **审查重点**：单条 SQL 聚合，严禁 N+1；每个活跃数字员工优先按 `published_version` 统计，尚未发布则按最新 `version`（草稿）统计。

```ts
// 设计示意：packages/db/src/repositories/agent-preset.repo.ts
async countActivePresetsByModelProfileKeyPlatform(
  tx: PlatformTx,
): Promise<Record<string, number>> {
  const rows = await tx.execute<{ model_profile_key: string; cnt: string }>(sql`
    WITH effective_versions AS (
      SELECT DISTINCT ON (p.id)
        p.id AS preset_id,
        v.model_profile_key
      FROM agent_presets p
      INNER JOIN agent_preset_versions v ON v.preset_id = p.id
      WHERE p.deleted_at IS NULL
        AND p.status = 'ACTIVE'
      ORDER BY
        p.id,
        CASE WHEN p.published_version IS NOT NULL AND v.version = p.published_version THEN 0 ELSE 1 END,
        v.version DESC
    )
    SELECT model_profile_key, COUNT(*)::text AS cnt
    FROM effective_versions
    GROUP BY model_profile_key
  `);
  const counts: Record<string, number> = {};
  for (const r of rows.rows) {
    counts[r.model_profile_key] = Number(r.cnt);
  }
  return counts;
}
```

---

## 3. 运行时分流、自省与思考协议保护

### 3.1 `candidate-planner.ts` + `tier-router.ts`（BR-05 / BR-06）

- **审查重点**：
  1. `latestUserMessageChars` 只统计最后一条 `user` 消息的纯文本字数，剔除 `system`、工具定义与历史轮次；
  2. `presentNativeModalities` 扫描**全量 `messages`**，确保多轮保留历史原图时仍稳定升档至强链；
  3. 优先级严格按：`explicitHint` → 硬能力升档（`PRO_NATIVE` ∨ 思考升档）→ `latestUserMessageChars >= inputCharThreshold` → 可选 JEV → `fast`。

```ts
// 设计示意：packages/model-runtime/src/core/candidate-planner.ts
export function extractInputSignals(
  messages: readonly ChatMessage[],
  tools?: readonly ChatToolDefinition[],
) {
  let totalInputChars = 0;
  let latestUserMessageChars = 0;
  let latestUserPromptSnippet = '';
  const presentNativeModalities: Record<ModalityKey, boolean> = {
    image: false,
    audio: false,
    video: false,
    document: false,
  };

  for (const m of messages) {
    let msgText = '';
    if (typeof m.content === 'string') {
      totalInputChars += m.content.length;
      msgText = m.content;
    } else {
      for (const p of m.content) {
        if (p.type === 'text') {
          totalInputChars += p.text.length;
          msgText += (msgText ? ' ' : '') + p.text;
        } else if (p.type === 'image') {
          presentNativeModalities.image = true;
          totalInputChars += 512;
        } else if (p.type === 'audio') {
          presentNativeModalities.audio = true;
          totalInputChars += 1024;
        } else if (p.type === 'video') {
          presentNativeModalities.video = true;
          totalInputChars += 2048;
        } else if (p.type === 'file') {
          presentNativeModalities.document = true;
          totalInputChars += 1024;
        }
      }
    }
    if (m.role === 'user') {
      latestUserMessageChars = msgText.length;
      if (msgText.trim()) latestUserPromptSnippet = msgText.trim().slice(0, 600);
    }
  }

  const toolCount = tools?.length ?? 0;
  const estimatedInputTokens = Math.max(16, Math.ceil(totalInputChars / 2) + toolCount * 80);
  return {
    latestUserMessageChars,
    presentNativeModalities,
    estimatedInputTokens,
    latestUserPromptSnippet,
  };
}

// resolveCandidatePlan 中 auto_tier 判定分支：
if (input.target.complexityHint) {
  resolvedTier = input.target.complexityHint;
  tierDecisionSource = 'explicit_hint';
} else {
  const mp = profile.modalityPolicyJson;
  const needsProByProNative = Boolean(
    mp &&
      MODALITY_KEYS.some(
        (mod) => mp[mod].mode === 'PRO_NATIVE' && sig.presentNativeModalities[mod],
      ),
  );
  const fastHasNonThinking = profile.fastChainJson.some(
    (k) => input.snapshot.assetsByKey.get(k)?.thinkingMode === 'none',
  );
  // auto_tier 下快链全部支持思考时留在快链走正常分级；仅当快链含 thinkingMode === 'none' 模型时硬升档至强链
  const needsProByThinking = effectiveThinking === 'on' && fastHasNonThinking;

  if (needsProByProNative || needsProByThinking) {
    resolvedTier = 'pro';
    tierDecisionSource = 'rule_engine';
  } else {
    const tierRes = await resolveComplexityTier(
      {
        latestUserMessageChars: sig.latestUserMessageChars,
        latestUserPromptSnippet: sig.latestUserPromptSnippet,
        profileKey: profile.profileKey,
        isInternalCostOnly: input.ctx.tenantId === PLATFORM_TENANT_ID,
        traceId: input.ctx.traceId,
      },
      profile.autoTierRulesJson ?? DEFAULT_AUTO_TIER_RULES,
      input.customRouter,
    );
    resolvedTier = tierRes.tier;
    tierDecisionSource = tierRes.source;
    tierDecisionLatencyMs = tierRes.tierDecisionLatencyMs ?? null;
  }
}
```

> **同步变更**：`packages/model-runtime/src/domain/tier-router.ts` 同步物理移除 `ComplexitySignals.hasVisionContent` / `toolCount` / `hasReasoningEffort` 及 `resolveComplexityTier` 中对应的三条硬规则分支，仅保留 `explicitHint → latestUserMessageChars >= inputCharThreshold → 可选 JEV → fast`；`packages/model-runtime/src/adapters/asset-encoder.ts` 路由表同步将 `VISION` 归口至 `keys.CHAT_MULTIMODAL`、`SUMMARY` 归口至 `keys.CHAT_FAST`。

### 3.2 `capability-introspector.ts`（`PRO_NATIVE` 投影与强链熔断检查）

```ts
// 设计示意：packages/model-runtime/src/core/capability-introspector.ts
// 统一 NATIVE 与 PRO_NATIVE 的活跃灰度节点核查口径
const activeCanaryKeys = profile.canaryConfigJson?.enabled
  ? (profile.routingMode === 'fixed'
      ? [profile.canaryConfigJson.fixedModelKey]
      : [profile.canaryConfigJson.fastModelKey, profile.canaryConfigJson.proModelKey]
    ).filter((k): k is string => Boolean(k))
  : [];

const mainChainKeys = [
  ...new Set([
    ...profile.fixedChainJson,
    ...profile.fastChainJson,
    ...profile.proChainJson,
    ...activeCanaryKeys,
  ]),
];

if (entry.mode === 'NATIVE' || entry.mode === 'PRO_NATIVE') {
  const reqCap = MODALITY_TO_NATIVE_CAPABILITY[mod];
  // PRO_NATIVE 仅核查强链（含启用中强链灰度）具备该模态能力的活跃节点；NATIVE 核查主链（含对应活跃灰度）
  const candidatePoolKeys =
    entry.mode === 'PRO_NATIVE'
      ? [
          ...new Set([
            ...profile.proChainJson,
            ...(profile.canaryConfigJson?.enabled && profile.canaryConfigJson.proModelKey
              ? [profile.canaryConfigJson.proModelKey]
              : []),
          ]),
        ]
      : mainChainKeys;

  const capableKeys = candidatePoolKeys
    .map((k) => snapshot.assetsByKey.get(k))
    .filter((a): a is NonNullable<typeof a> => Boolean(a && a.capabilities.includes(reqCap)))
    .map((a) => a.modelKey);

  const healthy = await hasHealthyNode(capableKeys, snapshot);
  return healthy
    ? {
        status: 'NATIVE', // 对外统一投影为 NATIVE，严禁泄漏 PRO_NATIVE（NFR-02）
        allowedMimeTypes: defaults.allowedMimeTypes,
        maxSizeBytes: defaults.maxSizeBytes,
        ...durationProp,
      }
    : {
        status: 'DEGRADED',
        allowedMimeTypes: defaults.allowedMimeTypes,
        maxSizeBytes: defaults.maxSizeBytes,
        ...durationProp,
        degradedReason: `${defaults.label}识别暂时繁忙，请稍后再试`,
      };
}
```

### 3.3 `thinking-params.ts`（`always_on` 模型严禁下发关闭思考参数）

```ts
// 设计示意：packages/model-runtime/src/domain/thinking-params.ts
export function buildVercelThinkingProviderOptions(input: {
  readonly protocol: ModelWireProtocol;
  readonly thinkingMode: ThinkingMode;
  readonly effectiveThinking: EffectiveThinkingIntent;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
}): Record<string, Record<string, unknown>> | undefined {
  if (input.thinkingMode === 'none' || input.effectiveThinking === 'inherit') return undefined;
  // BR-05：PRO_NATIVE 升档命中 always_on 强链模型且用户关思考时，严禁下发关闭思考参数
  if (input.thinkingMode === 'always_on' && input.effectiveThinking === 'off') return undefined;
  // ...其余 toggleable / on 分支保持不变
}
```

---

## 4. 控制面写保护与前端四态联动骨架

### 4.1 `model-gateway.service.ts`（`updateProfile` 锁定白名单与上游 `BRIDGE` 反向保护）

```ts
// 设计示意：apps/api/src/modules/model-gateway/model-gateway.service.ts
async updateProfile(ctx: TenantContext, profileKey: string, input: UpdateBuiltinProfileInput) {
  const parsedKey = BuiltinRoutingProfileKeySchema.safeParse(profileKey);
  if (!parsedKey.success) {
    throw AppError.validation({ profileKey: ['仅允许配置系统内置的 17 条路由策略'] });
  }
  const spec = BUILTIN_PROFILE_CONSTRAINTS[parsedKey.data];

  // 系统锁定基础能力强制从 SSOT 读取，忽略客户端传入；系统专用策略锁定 fixed + 无多模态/分级规则
  const lockedRequiredCapabilities = [...spec.lockedRequiredCapabilities];
  const resolvedRoutingMode: RoutingMode = spec.allowAutoTier ? input.routingMode : 'fixed';
  const resolvedModalityPolicy = spec.profileGroup === 'chat' ? (input.modalityPolicyJson ?? DEFAULT_MODALITY_POLICY_JSON) : null;
  const resolvedAutoTierRules = resolvedRoutingMode === 'auto_tier' ? (input.autoTierRulesJson ?? DEFAULT_AUTO_TIER_RULES) : null;

  // 事务内持咨询锁校验：
  // 1) 自身契约校验（含 PRO_NATIVE、chat.multimodal 图片原生、chat.fast 禁 always_on、BRIDGE 目标就绪）
  // 2) 若停用或清空模型链，复核全部上游 BRIDGE 引用方，违约则抛 409 MODEL_POLICY_BRIDGE_REFERENCED
  // 3) 落库 + 写审计日志 + invalidateAllInstances()
}
```

### 4.2 前端模式切换自动降级与桥接未绑定引导（`RoutingProfileFormModal.tsx` / `RoutingProfileContractSection.tsx`）

```tsx
// 设计示意：apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx
function handleRoutingModeChange(nextMode: RoutingMode) {
  setRoutingMode(nextMode);
  if (nextMode === 'fixed') {
    let downgraded = false;
    const nextPolicy: ModalityPolicyJson = { ...modalityPolicy };
    for (const mod of MODALITY_KEYS) {
      if (nextPolicy[mod].mode === 'PRO_NATIVE') {
        nextPolicy[mod] = { mode: 'NATIVE' };
        downgraded = true;
      }
    }
    if (downgraded) {
      setModalityPolicy(nextPolicy);
      toast.info('已将「仅强链原生」模态自动切换为「全链原生」');
    }
  }
}

// RoutingProfileContractSection.tsx：四态分段控件禁用规则
// - 'OFF' / 'BRIDGE'：若 profileKey === 'chat.multimodal' && mod === 'image' -> disabled: true
// - 'PRO_NATIVE'：若 routingMode === 'fixed' -> disabled: true
// - 'BRIDGE'：若 mod === 'video' -> disabled: true
// - 切换为 'BRIDGE' 时，bridgeProfileKey 默认取 DEFAULT_BRIDGE_PROFILE_BY_MODALITY[mod]
// - 若目标辅助策略 fixedChainJson.length === 0，原位展示 Text(tone="warning") + Button(variant="text")「去配置」
```
