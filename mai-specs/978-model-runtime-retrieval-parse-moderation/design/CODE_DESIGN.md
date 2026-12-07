# 978 检索、解析与安全审核模型引擎 — 供评审的代码设计（CODE_DESIGN）

> 返回主文：[技术方案主文档](TECH_DESIGN.md) | 需求真源：[PRD（v3）](../spec/PRD.md) | 状态：设计示意（尚未写入生产源码，未运行测试）

本附录承载 Feature 978 的核心契约扩展、增量迁移 DDL、995/985 聚合结算与 Hold 心跳续约事务、多模态治理管线、四大能力原语与多路协议驱动、向量维度与家族红线校验及管理端增量契约的代码骨架与代表性逻辑，供架构与研发评审质量与边界正确性。外围常规 CRUD 样板已省略，所有关键分支、不变量与异常处理均完整展开。

---

## 模块一：共享契约与错误码扩展（`packages/shared`）

**涉及文件**：
- 修改：`packages/shared/src/model-runtime.ts`、`packages/shared/src/errors.ts`、`packages/shared/src/tenant.ts`

**变更语义**：
1. 新增 `MODEL_TYPES`（`llm` / `embedding` / `rerank` / `ocr` / `moderation`，创建后只读），通过 `MODEL_TYPE_TO_KEY_PREFIX` 与 `MODEL_KEY_PREFIXES` 1:1 确定性映射；保留 `MODEL_CAPABILITIES`（多选，供路由过滤）并追加 `embedding` / `rerank` / `ocr` / `moderation`；扩展 `MODEL_WIRE_PROTOCOLS`（追加 6 个协议）、`ModelResourcePoolSchema`（追加 `kb_ingest`）、`ModelBillingModeSchema`（追加 `AGGREGATED_SUB_CALL`）。
2. `MODEL_KEY_PATTERN` 扩展为 `^(llm|emb|rerank|ocr|mod)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$`（总长 ≤ 64）；`buildModelKey(providerCode, modelSlug, modelTypeOrPrefix = 'llm')` 支持按 `modelType` 直接确定性生成。
3. 新增按 `modelType` 区分的差异化配置 Schema（`LlmModelConfigSchema` / `EmbeddingModelConfigSchema` / `RerankModelConfigSchema` / `OcrModelConfigSchema` / `ModerationModelConfigSchema` 与统一校验入口 `parseModelConfigByType`，存入 `model_assets.config_json`）以及轻量声明式 **`MODEL_TYPE_MANIFEST`**（驱动后端校验与前端动态表单渲染）。
4. 新增 `PlanConcurrencyMapSchema`（存入 `model_routing_profiles.plan_concurrency_json`）及 4 条系统内置策略键常量；`packages/shared/src/tenant.ts` 的 `TenantEntitlements` 新增 `readonly kbIngestConcurrency?: number`。
5. `packages/shared/src/errors.ts` 追加 `MODEL_EMBEDDING_DIMENSION_MISMATCH`、`MODEL_BATCH_LIMIT_EXCEEDED`、`MODEL_UNSUPPORTED_MEDIA_TYPE`。

**设计示意（`packages/shared/src/model-runtime.ts` 增量变更）**：

```ts
// [设计示意 — 未落盘] packages/shared/src/model-runtime.ts（增量扩展）
import { z } from 'zod';
import type { PlanCode } from './enums.js';

export const MODEL_WIRE_PROTOCOLS = [
  'openai_responses',
  'openai_chat',
  'anthropic_messages',
  'google_gemini',
  // 978 新增 6 类协议
  'rerank_standard',
  'dashscope_rerank',
  'ocr_open_http',
  'ocr_cloud_aliyun',
  'moderation_standard',
  'moderation_cloud',
] as const;
export const ModelWireProtocolSchema = z.enum(MODEL_WIRE_PROTOCOLS);
export type ModelWireProtocol = z.infer<typeof ModelWireProtocolSchema>;

export const MODEL_CAPABILITIES = [
  'chat',
  'reasoning',
  'vision',
  'tool_use',
  'structured',
  'logprobs',
  // 978 新增 4 类能力
  'embedding',
  'rerank',
  'ocr',
  'moderation',
] as const;
export const ModelCapabilitySchema = z.enum(MODEL_CAPABILITIES);
export type ModelCapability = z.infer<typeof ModelCapabilitySchema>;

export const MODEL_TYPES = ['llm', 'embedding', 'rerank', 'ocr', 'moderation'] as const;
export const ModelTypeSchema = z.enum(MODEL_TYPES);
export type ModelType = z.infer<typeof ModelTypeSchema>;

export const MODEL_KEY_PREFIXES = ['llm', 'emb', 'rerank', 'ocr', 'mod'] as const;
export type ModelKeyPrefix = (typeof MODEL_KEY_PREFIXES)[number];

/** BR-01：模型主类型与 model_key 前缀 1:1 确定性映射（创建后只读） */
export const MODEL_TYPE_TO_KEY_PREFIX: Record<ModelType, ModelKeyPrefix> = {
  llm: 'llm',
  embedding: 'emb',
  rerank: 'rerank',
  ocr: 'ocr',
  moderation: 'mod',
};

/** BR-01：多类型 1:1 自然键正则，总长 <= 64 */
export const MODEL_KEY_PATTERN = /^(?:llm|emb|rerank|ocr|mod)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$/;

export const ModelResourcePoolSchema = z.enum(['standard', 'priority', 'platform', 'kb_ingest']);
export type ModelResourcePool = z.infer<typeof ModelResourcePoolSchema>;

export const ModelBillingModeSchema = z.enum([
  'CREDIT_HOLD_COMMIT',
  'COST_ONLY',
  'AGGREGATED_SUB_CALL',
]);
export type ModelBillingMode = z.infer<typeof ModelBillingModeSchema>;

/** 仅在厂商模型自动发现（discoverVendorModels）阶段用于推断建议 modelType */
export function inferModelTypeFromCapabilities(capabilities: readonly ModelCapability[]): ModelType {
  if (capabilities.includes('chat') || capabilities.includes('vision') || capabilities.includes('reasoning')) {
    return 'llm';
  }
  if (capabilities.includes('embedding')) return 'embedding';
  if (capabilities.includes('rerank')) return 'rerank';
  if (capabilities.includes('ocr')) return 'ocr';
  if (capabilities.includes('moderation')) return 'moderation';
  return 'llm';
}

/**
 * 按 1:1 契约构造不可变 modelKey（同时作为 985 meterKey）
 * 第三参接受 ModelType（推荐）或直接传 ModelKeyPrefix，缺省为 'llm'
 */
export function buildModelKey(
  providerCode: string,
  modelSlug: string,
  modelTypeOrPrefix: ModelType | ModelKeyPrefix = 'llm',
): string {
  const prefix: ModelKeyPrefix =
    modelTypeOrPrefix in MODEL_TYPE_TO_KEY_PREFIX
      ? MODEL_TYPE_TO_KEY_PREFIX[modelTypeOrPrefix as ModelType]
      : (modelTypeOrPrefix as ModelKeyPrefix);
  const key = `${prefix}.${providerCode}.${modelSlug}`;
  if (key.length > 64 || !MODEL_KEY_PATTERN.test(key)) {
    throw new RangeError(`modelKey "${key}" 不符合 <prefix>.<providerCode>.<modelSlug> 且 <= 64 字符规范`);
  }
  return key;
}

/** 各模型类型专属 config_json 强校验 Schema（存入 model_assets.config_json） */
export const LlmModelConfigSchema = z
  .object({
    contextWindowTokens: z.number().int().min(1024).max(10_000_000).default(128_000),
    maxOutputTokens: z.number().int().min(64).max(1_000_000).default(8_192),
  })
  .strict();

export const EmbeddingModelConfigSchema = z
  .object({
    defaultDimensions: z.number().int().min(64).max(8192).default(1024),
    supportedDimensions: z.array(z.number().int().min(64).max(8192)).min(1).max(16).default([1024]),
    maxBatchSize: z.number().int().min(1).max(256).default(32),
    /** 向量空间家族标识（同开源模型多渠道托管时显式对齐，缺省退回 providerModelId） */
    embeddingFamily: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export const RerankModelConfigSchema = z
  .object({
    maxDocumentsPerCall: z.number().int().min(1).max(1000).default(100),
  })
  .strict();

export const OcrModelConfigSchema = z
  .object({
    ocrEngineType: z.enum(['cloud_aliyun', 'open_mineru', 'open_paddleocr', 'open_docling', 'vlm_fallback']).default('open_mineru'),
    supportedMimeTypes: z
      .array(z.string().trim().min(3).max(64))
      .min(1)
      .max(16)
      .default(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
    maxPagesPerCall: z.number().int().min(1).max(200).default(20),
    maxFileSizeBytes: z.number().int().min(1024).max(50 * 1024 * 1024).default(10 * 1024 * 1024),
  })
  .strict();

export const ModerationModelConfigSchema = z
  .object({
    moderationEngineType: z.enum(['openai_standard', 'cloud_aliyun', 'cloud_tencent', 'vlm_fallback']).default('openai_standard'),
    supportedModalities: z.array(z.enum(['text', 'image'])).min(1).max(2).default(['text', 'image']),
  })
  .strict();

export type LlmModelConfig = z.infer<typeof LlmModelConfigSchema>;
export type EmbeddingModelConfig = z.infer<typeof EmbeddingModelConfigSchema>;
export type RerankModelConfig = z.infer<typeof RerankModelConfigSchema>;
export type OcrModelConfig = z.infer<typeof OcrModelConfigSchema>;
export type ModerationModelConfig = z.infer<typeof ModerationModelConfigSchema>;
export type ModelConfigJson =
  | LlmModelConfig
  | EmbeddingModelConfig
  | RerankModelConfig
  | OcrModelConfig
  | ModerationModelConfig;

export const MODEL_CONFIG_SCHEMAS: Record<ModelType, z.ZodType<ModelConfigJson>> = {
  llm: LlmModelConfigSchema,
  embedding: EmbeddingModelConfigSchema,
  rerank: RerankModelConfigSchema,
  ocr: OcrModelConfigSchema,
  moderation: ModerationModelConfigSchema,
};

/** 后端唯一校验入口：按 modelType 解析并补齐 config_json 默认值 */
export function parseModelConfigByType(modelType: ModelType, raw: unknown): ModelConfigJson {
  return MODEL_CONFIG_SCHEMAS[modelType].parse(raw ?? {});
}

/** 轻量声明式模型配置清单（Manifest）：前后端唯一真源，驱动表单渲染、默认能力与计价推荐 */
export interface ModelConfigFieldManifest {
  readonly key: string;
  readonly label: string;
  readonly widget: 'number' | 'text' | 'select' | 'number_list' | 'string_list';
  readonly required?: boolean;
  readonly defaultValue?: unknown;
  readonly min?: number;
  readonly max?: number;
  readonly placeholder?: string;
  readonly helpText?: string;
  readonly options?: ReadonlyArray<{ readonly value: string; readonly label: string }>;
}

export interface ModelTypeManifest {
  readonly type: ModelType;
  readonly label: string;
  readonly keyPrefix: ModelKeyPrefix;
  readonly defaultCapabilities: readonly ModelCapability[];
  readonly recommendedMeterMode: 'LLM_TOKEN' | 'FLAT_UNIT';
  readonly recommendedUnitName: string;
  readonly fields: readonly ModelConfigFieldManifest[];
}

export const MODEL_TYPE_MANIFEST: Record<ModelType, ModelTypeManifest> = {
  llm: {
    type: 'llm',
    label: '对话与多模态',
    keyPrefix: 'llm',
    defaultCapabilities: ['chat', 'structured'],
    recommendedMeterMode: 'LLM_TOKEN',
    recommendedUnitName: '百万词元',
    fields: [
      { key: 'contextWindowTokens', label: '上下文窗口（Token）', widget: 'number', required: true, defaultValue: 128_000, min: 1024, max: 10_000_000 },
      { key: 'maxOutputTokens', label: '单次最大输出（Token）', widget: 'number', required: true, defaultValue: 8_192, min: 64, max: 1_000_000 },
    ],
  },
  embedding: {
    type: 'embedding',
    label: '向量检索',
    keyPrefix: 'emb',
    defaultCapabilities: ['embedding'],
    recommendedMeterMode: 'LLM_TOKEN',
    recommendedUnitName: '百万词元',
    fields: [
      { key: 'defaultDimensions', label: '默认向量维度', widget: 'number', required: true, defaultValue: 1024, min: 64, max: 8192 },
      { key: 'supportedDimensions', label: '支持维度列表', widget: 'number_list', required: true, defaultValue: [1024], placeholder: '如 1024, 1536' },
      { key: 'maxBatchSize', label: '单批最大条数', widget: 'number', required: true, defaultValue: 32, min: 1, max: 256 },
      { key: 'embeddingFamily', label: '向量家族标识（可选）', widget: 'text', placeholder: '同开源模型多渠道容灾时填写，如 bge-m3' },
    ],
  },
  rerank: {
    type: 'rerank',
    label: '结果重排',
    keyPrefix: 'rerank',
    defaultCapabilities: ['rerank'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '次',
    fields: [
      { key: 'maxDocumentsPerCall', label: '单次最大候选文档数', widget: 'number', required: true, defaultValue: 100, min: 1, max: 1000 },
    ],
  },
  ocr: {
    type: 'ocr',
    label: '文档解析',
    keyPrefix: 'ocr',
    defaultCapabilities: ['ocr'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '页',
    fields: [
      {
        key: 'ocrEngineType',
        label: '解析引擎类型',
        widget: 'select',
        required: true,
        defaultValue: 'open_mineru',
        options: [
          { value: 'open_mineru', label: '开源 MinerU API' },
          { value: 'open_paddleocr', label: '开源 PaddleOCR / PP-StructureV3' },
          { value: 'open_docling', label: '开源 Docling Serve' },
          { value: 'cloud_aliyun', label: '商业云文档解析' },
          { value: 'vlm_fallback', label: '多模态视觉兜底' },
        ],
      },
      { key: 'maxPagesPerCall', label: '单次最大解析页数', widget: 'number', required: true, defaultValue: 20, min: 1, max: 200 },
      { key: 'supportedMimeTypes', label: '支持文件格式', widget: 'string_list', required: true, defaultValue: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] },
    ],
  },
  moderation: {
    type: 'moderation',
    label: '内容审核',
    keyPrefix: 'mod',
    defaultCapabilities: ['moderation'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '张',
    fields: [
      {
        key: 'moderationEngineType',
        label: '审核引擎类型',
        widget: 'select',
        required: true,
        defaultValue: 'openai_standard',
        options: [
          { value: 'openai_standard', label: '标准内容安全接口' },
          { value: 'cloud_aliyun', label: '阿里云内容安全' },
          { value: 'cloud_tencent', label: '腾讯云内容安全' },
          { value: 'vlm_fallback', label: '多模态视觉兜底' },
        ],
      },
      { key: 'supportedModalities', label: '支持审核模态', widget: 'string_list', required: true, defaultValue: ['text', 'image'] },
    ],
  },
};

/** kb_ingest 等资源池按订阅套餐分档并发覆写表 */
export const PlanConcurrencyMapSchema = z
  .object({
    TRIAL: z.number().int().min(1).max(100).optional(),
    LITE: z.number().int().min(1).max(100).optional(),
    PRO: z.number().int().min(1).max(100).optional(),
    ENTERPRISE: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type PlanConcurrencyMap = z.infer<typeof PlanConcurrencyMapSchema>;

/** BR-07：kb_ingest 池默认按套餐分档并发上限 */
export const DEFAULT_KB_INGEST_PLAN_CONCURRENCY: Record<PlanCode, number> = {
  TRIAL: 1,
  LITE: 2,
  PRO: 5,
  ENTERPRISE: 10,
};

/** 系统内置路由策略键（979 4 条 + 978 新增 4 条） */
export const SYSTEM_ROUTING_PROFILE_KEYS = {
  COMPLIANCE_REWRITE: 'compliance.rewrite',
  COMPLIANCE_SEMANTIC_REVIEW: 'compliance.semantic_review',
  COMPLIANCE_CANDIDATE_SCORER: 'compliance.candidate_scorer',
  CHAT_GENERAL: 'chat.general',
  // 978 新增 4 条系统策略
  KB_EMBEDDING: 'kb.embedding',
  KB_RERANK: 'kb.rerank',
  DOC_OCR: 'doc.ocr',
  SAFETY_MODERATION: 'safety.moderation',
} as const;

// [设计示意 — 未落盘] packages/shared/src/tenant.ts（增量扩展）
export interface TenantEntitlements {
  /** 租户当前生效套餐编码（缺失时按无套餐折扣 10000 bps 兜底） */
  readonly planCode?: PlanCode;
  /** 企业版定制知识库入库并发上限覆写（从 tenants.entitlements_snapshot 透传，缺失时回落策略/套餐默认） */
  readonly kbIngestConcurrency?: number;
}
```

**审查要点**：
- `model_type` 与 `capabilities` 职责彻底解耦：`model_type`（创建后只读）决定 `model_key` 前缀、Manifest 表单与原位配价推荐；`capabilities`（多选可编辑）决定路由候选准入（例如 `model_type = 'llm'` 的 VLM 兼勾 `ocr`/`moderation` 后仍可参与 `doc.ocr`/`safety.moderation` 兜底路由）；
- 未来 977 新增 `image_gen`/`video_gen`/`asr`/`tts` 时，只需在 `MODEL_TYPES`、`MODEL_CONFIG_SCHEMAS` 与 `MODEL_TYPE_MANIFEST` 追加条目，数据库零加列、前端零写类型 `if/else`。

---

## 模块二：增量迁移 SQL 与 Drizzle Schema（`packages/db`）

**涉及文件**：
- 新增：`packages/db/migrations/0014_model_runtime_retrieval_parse_moderation.sql`
- 修改：`packages/db/src/schema/model-runtime.ts`、`packages/db/src/repositories/model-runtime.repository.ts`

**设计示意（`0014_model_runtime_retrieval_parse_moderation.sql` 核心 DDL）**：

```sql
-- [设计示意 — 未落盘] packages/db/migrations/0014_model_runtime_retrieval_parse_moderation.sql
-- 978: 检索、解析与安全审核模型引擎增量迁移（零物理外键、全中文 COMMENT、幂等 Seed）

-- 1. model_assets 升级：新增 model_type 与类型专属 config_json，并直接移除原 LLM 专属顶层列（方案 B）
ALTER TABLE model_assets
  ADD COLUMN IF NOT EXISTS model_type TEXT NOT NULL DEFAULT 'llm',
  ADD COLUMN IF NOT EXISTS config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  DROP COLUMN IF EXISTS context_window_tokens,
  DROP COLUMN IF EXISTS max_output_tokens;

COMMENT ON COLUMN model_assets.model_type IS
  '模型主类型（llm/embedding/rerank/ocr/moderation，创建后只读，与 model_key 前缀 1:1 映射并驱动 Manifest 配置）';
COMMENT ON COLUMN model_assets.config_json IS
  '按 model_type 区分的模型专属静态配置 JSONB（如 llm 的 contextWindowTokens/maxOutputTokens、embedding 的维度/批次/家族、ocr 的引擎/页数/格式等）';

CREATE INDEX IF NOT EXISTS idx_mmod_type_status
  ON model_assets (model_type, status);

-- 2. model_routing_profiles 新增向量维度护栏与按套餐分档并发配置
ALTER TABLE model_routing_profiles
  ADD COLUMN IF NOT EXISTS embedding_dimensions INTEGER,
  ADD COLUMN IF NOT EXISTS allow_cross_family_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS plan_concurrency_json JSONB;

COMMENT ON COLUMN model_routing_profiles.embedding_dimensions IS
  '向量路由策略绑定的固定输出维度（仅 embedding 策略必填，如 1024/1536）';
COMMENT ON COLUMN model_routing_profiles.allow_cross_family_fallback IS
  '是否允许跨向量模型家族 Fallback（默认 false 强阻断，防向量空间污染）';
COMMENT ON COLUMN model_routing_profiles.plan_concurrency_json IS
  '按订阅套餐分档的单租户并发上限覆写 JSONB（如 {"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}）';

-- 3. model_invocation_logs 新增复合业务聚合归因列与通用筛选索引
ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS parent_biz_key TEXT,
  ADD COLUMN IF NOT EXISTS parent_hold_id TEXT,
  ADD COLUMN IF NOT EXISTS computed_points INTEGER;

COMMENT ON COLUMN model_invocation_logs.parent_biz_key IS
  '复合业务聚合父业务键（如 kb.ingest；独立调用与平台内部调用为空）';
COMMENT ON COLUMN model_invocation_logs.parent_hold_id IS
  '复合业务聚合父级 995 预冻结单 ID（逻辑外键，用于按父单 100% 账实对账与明细下钻）';
COMMENT ON COLUMN model_invocation_logs.computed_points IS
  '聚合子调用按子模型 985 规则实时核算的折算积分（独立调用时为空，由父单统一扣减）';

CREATE INDEX IF NOT EXISTS idx_minv_parent_hold_id
  ON model_invocation_logs (parent_hold_id)
  WHERE parent_hold_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_minv_billing_mode_created
  ON model_invocation_logs (billing_mode, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_minv_parent_biz_created
  ON model_invocation_logs (parent_biz_key, created_at DESC)
  WHERE parent_biz_key IS NOT NULL;

-- 4. 幂等预置 978 四条系统内置路由策略 Seed（profile_type = 'system' 不可删除）
INSERT INTO model_routing_profiles (
  id, profile_key, display_name, description, profile_type, owner_module,
  trigger_description, required_capabilities, routing_mode,
  fixed_chain_json, fast_chain_json, pro_chain_json,
  default_max_output_tokens, attempt_timeout_ms, total_timeout_ms,
  circuit_failure_threshold, circuit_cooldown_seconds,
  pool_override, tenant_max_concurrency, tenant_rpm_limit, tenant_tpm_limit,
  embedding_dimensions, allow_cross_family_fallback, plan_concurrency_json,
  status, created_by, updated_by
)
VALUES
  (
    'mprf_sys_kb_embedding', 'kb.embedding', '知识库向量化',
    '用于品牌知识库文档切片与查询文本向量化，强制维度一致与入库专用池隔离',
    'system', 'brand_kb', '文档切片入库与知识库检索向量生成',
    '["embedding"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 30000, 120000, 5, 60,
    'kb_ingest', 2, 120, 500000,
    1024, FALSE, '{"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}'::jsonb,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_kb_rerank', 'kb.rerank', '检索结果重排',
    '对向量与全文混合召回的候选片段按相关性精排，走实时在线池',
    'system', 'brand_kb', '对话 RAG 检索重排',
    '["rerank"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 15000, 30000, 5, 60,
    NULL, 5, 120, 200000,
    NULL, FALSE, NULL,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_doc_ocr', 'doc.ocr', '文档解析与识别',
    '用于 PDF/扫描件/图片结构化提取 Markdown，支持商业云/开源自建/VLM 兜底，走入库专用池',
    'system', 'brand_kb', '商家上传 PDF/图片资料解析',
    '["ocr"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    4096, 60000, 180000, 5, 60,
    'kb_ingest', 2, 60, 300000,
    NULL, FALSE, '{"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}'::jsonb,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_safety_moderation', 'safety.moderation', '内容安全审核',
    '多模态文本与图片底线内容安全审核（涉黄/涉政/暴恐/违禁），全通道不可用时 Fail-Close',
    'system', 'content_safety', '图文素材与对外发布前底线安全审核',
    '["moderation"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    512, 15000, 30000, 5, 60,
    NULL, 10, 180, 200000,
    NULL, FALSE, NULL,
    'ACTIVE', 'usr_system', 'usr_system'
  )
ON CONFLICT (profile_key) WHERE deleted_at IS NULL DO NOTHING;

-- 5. 同步刷新 4 个既有枚举列的中文 COMMENT（保持元数据字典与 978 契约一致）
COMMENT ON COLUMN model_providers.protocol IS
  '底层通信协议（openai_responses/openai_chat/anthropic_messages/google_gemini/rerank_standard/dashscope_rerank/ocr_open_http/ocr_cloud_aliyun/moderation_standard/moderation_cloud）';
COMMENT ON COLUMN model_assets.capabilities IS
  '模型具备的能力标签数组（chat/reasoning/vision/tool_use/structured/logprobs/embedding/rerank/ocr/moderation）';
COMMENT ON COLUMN model_routing_profiles.pool_override IS
  '可选强制覆盖的资源隔离池（standard/priority/platform/kb_ingest）';
COMMENT ON COLUMN model_invocation_logs.billing_mode IS
  '计费归账模式：CREDIT_HOLD_COMMIT（商家独立扣积分）/ AGGREGATED_SUB_CALL（复合业务聚合子调用）/ COST_ONLY（平台仅记成本）';
```

**审查要点**：
- 所有新增列均可空或带明确默认值，与 979 存量数据零冲突；
- `idx_minv_parent_hold_id` 与 `idx_minv_parent_biz_created` 使用局部索引（`WHERE ... IS NOT NULL`），避免独立对话调用膨胀索引体积。

---

## 模块三：995 `renewHold`、985 `settleAggregatedCommit` 与 `ModelBillingPort` 升级

**涉及文件**：
- 修改：`packages/core-domains/src/credit/domain/credit.types.ts`、`packages/core-domains/src/credit/credit.store.ts`、`packages/core-domains/src/credit/credit-hold.service.ts`、`packages/db/src/repositories/credit.repository.ts`
- 修改：`apps/api/src/modules/catalog-pricing/domain/catalog-pricing.types.ts`、`apps/api/src/modules/catalog-pricing/metering.service.ts`
- 修改：`packages/model-runtime/src/types.ts`、`apps/api/src/modules/model-gateway/model-billing.adapter.ts`、`packages/billing/src/domain/catalog-seed-data.ts`

**变更语义**：
1. **995 `renewHold`（业务无关的长程任务探活续约）**：不改变 `heldPoints` 和 `credit_accounts` 余额，仅在单事务 `FOR UPDATE` 下延长 `HELD` 态记录的 `expires_at`，受 `maxLifetimeSeconds`（默认 `7200s`）上限护栏约束；非 `HELD` 态（`COMMITTED`/`RELEASED`/`EXPIRED`）幂等返回 `{ renewed: false, status, expiresAt }`，不抛异常阻断主链路。
2. **985 `settleAggregatedCommit`**：承接复合父任务（如 `kb.ingest`）按全部子调用实算汇总的 `actualPoints` 与 `costCnyMicros` 一次性结算（零消耗时自动转 `releaseHold`，防 `COMMITTED` 终态误伪装），写入 `breakdown` 至 `meta.metering`。
3. **`ModelBillingPort` 升级**：将 `estimateAndHold` / `settleCommit` / `calculatePlatformCost` 从硬编码 `LLM_TOKEN` 升级为 `MeteringUsageInput`（统一支持 `LLM_TOKEN` 与 `FLAT_UNIT`），并新增 `calculateSubCallMetering` 与 `renewHold`。

**设计示意（995 `renewHold` 与 985 `settleAggregatedCommit`）**：

```ts
// [设计示意 — 未落盘] packages/core-domains/src/credit/credit-hold.service.ts（新增方法）
export interface RenewHoldInput {
  readonly holdId: HoldId;
  /** 本次顺延秒数（自当前时间起算，范围 30..600） */
  readonly extendSeconds: number;
  /** 防死循环的最大累计生存上限秒数（自 hold.createdAt 起算，默认 7200，最大 86400） */
  readonly maxLifetimeSeconds?: number;
}

export interface RenewHoldResult {
  readonly holdId: HoldId;
  readonly renewed: boolean;
  readonly status: CreditHoldStatus;
  readonly expiresAt: Date;
  readonly reason?: 'NON_HELD_STATUS' | 'MAX_LIFETIME_REACHED';
}

const DEFAULT_MAX_HOLD_LIFETIME_SECONDS = 7_200;
const HARD_MAX_HOLD_LIFETIME_SECONDS = 86_400;

export async function renewHoldImpl(
  deps: CreditServiceDeps,
  ctx: TenantContext,
  input: RenewHoldInput,
): Promise<RenewHoldResult> {
  if (!Number.isInteger(input.extendSeconds) || input.extendSeconds < 30 || input.extendSeconds > 600) {
    throw AppError.validation({ extendSeconds: ['续约步长必须为 30~600 之间的整数秒'] });
  }
  if (
    input.maxLifetimeSeconds !== undefined &&
    (!Number.isInteger(input.maxLifetimeSeconds) || input.maxLifetimeSeconds < 60 || input.maxLifetimeSeconds > HARD_MAX_HOLD_LIFETIME_SECONDS)
  ) {
    throw AppError.validation({
      maxLifetimeSeconds: [`最大累计生存上限必须为 60~${HARD_MAX_HOLD_LIFETIME_SECONDS} 之间的整数秒`],
    });
  }
  const maxLifetimeSec = input.maxLifetimeSeconds ?? DEFAULT_MAX_HOLD_LIFETIME_SECONDS;

  return deps.store.withTenantTx(ctx.tenantId, async (tx) => {
    // 仅锁定单条 hold 行（显式传入 tenantId 强隔离），不锁账户行、不改 Redis 余额
    const hold = await deps.store.findHoldForUpdate(tx, ctx.tenantId, input.holdId);
    if (!hold) {
      throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
    }
    // BR-10：非 HELD 态幂等返回不阻断主链路（极端过期仍由 995 Late Commit 兜底）
    if (hold.status !== 'HELD') {
      return {
        holdId: hold.id,
        renewed: false,
        status: hold.status,
        expiresAt: hold.expiresAt,
        reason: 'NON_HELD_STATUS',
      };
    }

    const nowMs = Date.now();
    const maxExpiresMs = hold.createdAt.getTime() + maxLifetimeSec * 1000;
    if (nowMs >= maxExpiresMs || hold.expiresAt.getTime() >= maxExpiresMs) {
      return {
        holdId: hold.id,
        renewed: false,
        status: 'HELD',
        expiresAt: hold.expiresAt,
        reason: 'MAX_LIFETIME_REACHED',
      };
    }

    const candidateExpiresMs = Math.min(nowMs + input.extendSeconds * 1000, maxExpiresMs);
    // 单调不回退：若当前 expiresAt 已晚于目标值，保持原值
    const nextExpiresAt = new Date(Math.max(hold.expiresAt.getTime(), candidateExpiresMs));
    await deps.store.updateHoldExpiresAt(tx, ctx.tenantId, hold.id, nextExpiresAt);

    return {
      holdId: hold.id,
      renewed: true,
      status: 'HELD',
      expiresAt: nextExpiresAt,
    };
  });
}
```

```ts
// [设计示意 — 未落盘] apps/api/src/modules/catalog-pricing/metering.service.ts（新增方法）
export interface AggregatedSubCallBreakdownItem {
  readonly invocationId: string;
  readonly modelKey: string;
  readonly capabilityFamily: string;
  readonly points: number;
  readonly costCnyMicros: number;
}

export interface SettleAggregatedCommitInput {
  readonly holdId: HoldId;
  /** 全部子调用实算积分之和（>= 0 整型） */
  readonly actualPoints: number;
  /** 全部子调用实算采购成本之和（>= 0 微元整型） */
  readonly costCnyMicros: number;
  /** 子调用成本与积分归因明细（写入账本 meta 供审计与对账） */
  readonly breakdown: readonly AggregatedSubCallBreakdownItem[];
  readonly meta?: Record<string, unknown>;
}

export async function settleAggregatedCommitImpl(
  deps: MeteringServiceDeps,
  ctx: TenantContext,
  input: SettleAggregatedCommitInput,
): Promise<SettleCommitResult> {
  if (!Number.isInteger(input.actualPoints) || input.actualPoints < 0) {
    throw AppError.validation({ actualPoints: ['聚合结算积分必须为非负整数'] });
  }
  if (!Number.isInteger(input.costCnyMicros) || input.costCnyMicros < 0) {
    throw AppError.validation({ costCnyMicros: ['聚合结算成本必须为非负整数微元'] });
  }
  // 强不变量校验（AC-05 账实 0 误差）：breakdown 非空时必须与汇总值严格一致
  if (input.breakdown.length > 0) {
    const sumPoints = input.breakdown.reduce((acc, item) => acc + item.points, 0);
    const sumCost = input.breakdown.reduce((acc, item) => acc + item.costCnyMicros, 0);
    if (sumPoints !== input.actualPoints || sumCost !== input.costCnyMicros) {
      throw AppError.validation({
        breakdown: [
          `聚合明细加总（${sumPoints} 点 / ${sumCost} 微元）与申报总额（${input.actualPoints} 点 / ${input.costCnyMicros} 微元）不一致`,
        ],
      });
    }
  }
  if (input.actualPoints === 0 && input.costCnyMicros > 0) {
    throw AppError.validation({
      actualPoints: ['存在正向采购成本时不可按零消耗释放 Hold，请核对子调用积分核算结果'],
    });
  }

  const hold = await deps.creditQueryPort.getHoldById(ctx, input.holdId);
  if (!hold) {
    throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
  }
  const lockedMeta = extractLockedMeteringMeta(hold.meta);
  const rateCardVersion = lockedMeta?.rateCardVersion ?? 1;

  // 零消耗转释放（复用既有防 COMMITTED 伪装检查）
  if (input.actualPoints === 0) {
    if (hold.status === 'COMMITTED') {
      throw AppError.conflict('预冻结单已结算扣款，不能以零用量重放释放', 'BILLING_IDEMPOTENCY_CONFLICT');
    }
    const rel = await deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: 'ZERO_USAGE' });
    if (rel.status === 'COMMITTED') {
      throw AppError.conflict('预冻结单已结算扣款，不能以零用量重放释放', 'BILLING_IDEMPOTENCY_CONFLICT');
    }
    return {
      settledMode: 'RELEASED_ZERO_USAGE',
      holdId: rel.holdId,
      actualPoints: 0,
      costCnyMicros: 0,
      revenueCnyMicros: 0,
      rateCardVersion,
      isOffPeak: false,
      replayed: rel.replayed,
    };
  }

  // 直接透传 995 commitHold（多退少补 + 超预估自动补扣 + Late Commit 兜底）
  const commitRes = await deps.creditService.commitHold(ctx, {
    holdId: input.holdId,
    actualPoints: input.actualPoints,
    costCnyMicros: input.costCnyMicros,
    meterKey: hold.meterKey,
    meta: {
      ...(input.meta ?? {}),
      metering: {
        rateCardVersion,
        aggregated: true,
        subCallCount: input.breakdown.length,
        breakdown: input.breakdown,
      },
    },
  });

  return {
    settledMode: 'COMMITTED',
    holdId: commitRes.holdId,
    ledgerId: commitRes.ledgerId,
    actualPoints: commitRes.actualPoints,
    costCnyMicros: input.costCnyMicros,
    revenueCnyMicros: commitRes.revenueCnyMicros,
    overdraftDelta: commitRes.overdraftDelta,
    rateCardVersion,
    isOffPeak: false,
    lateCommitted: commitRes.lateCommitted,
    replayed: commitRes.replayed,
  };
}
```

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/types.ts（ModelBillingPort 增量升级）
import type { MeteringUsageInput, PricingMeterMode } from '@lingshu/shared';

export interface SubCallBillingContext {
  readonly mode: 'AGGREGATE_TO_PARENT';
  /** 父业务键（如 kb.ingest） */
  readonly parentBizKey: string;
  /** 父级 995 预冻结单 ID（用于对账归因） */
  readonly parentHoldId: string;
}

export interface ModelBillingPort {
  /** 一次返回活跃态、失败免扣策略与计价模式（LLM_TOKEN / FLAT_UNIT），供 BR-10 按形态估算 */
  getActiveMeterPolicy(meterKey: string): Promise<{
    readonly active: boolean;
    readonly freeOnFailure: boolean;
    readonly mode?: PricingMeterMode;
  }>;

  estimateAndHold(
    ctx: TenantContext,
    input: {
      readonly meterKey: string;
      readonly idempotencyKey: string;
      readonly estimatedUsage: MeteringUsageInput;
      readonly ttlSeconds?: number;
      readonly bizRefId?: string;
    },
  ): Promise<{ readonly holdId: string }>;

  settleCommit(
    ctx: TenantContext,
    input: {
      readonly holdId: string;
      readonly actualUsage: MeteringUsageInput;
    },
  ): Promise<{ readonly ledgerId?: string; readonly actualPoints: number; readonly costCnyMicros: number }>;

  releaseHold(
    ctx: TenantContext,
    input: {
      readonly holdId: string;
      readonly failureReason: string;
      readonly forceCancel: boolean;
    },
  ): Promise<void>;

  /** 978 新增：聚合子调用实算（纯读 985 ACTIVE 规则 + calculateUsageMetering，不触碰 995 账本） */
  calculateSubCallMetering(
    ctx: TenantContext,
    input: {
      readonly meterKey: string;
      readonly actualUsage: MeteringUsageInput;
    },
  ): Promise<{ readonly points: number; readonly costCnyMicros: number }>;

  calculatePlatformCost(input: {
    readonly meterKey: string;
    readonly actualUsage: MeteringUsageInput;
  }): Promise<{ readonly costCnyMicros: number } | null>;

  /** 978 新增：透传 985/995 长程任务 Hold 心跳续约 */
  renewHold(
    ctx: TenantContext,
    input: { readonly holdId: string; readonly extendSeconds: number; readonly maxLifetimeSeconds?: number },
  ): Promise<{ readonly renewed: boolean; readonly status: string }>;
}

/**
 * 978 新增：租户隔离的 COS 文件解析 Port（由 apps/api 复用 993 Storage 服务注入 PipelineDeps）
 * 强制以 ctx.tenantId 显式校验文件归属，杜绝跨租户 cosFileId 越权访问（IDOR）
 */
export interface ModelFileResolverPort {
  resolveFileForInference(
    ctx: TenantContext,
    fileId: FileId,
  ): Promise<{
    readonly signedUrl: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly fileName?: string;
  }>;
}
```

**审查要点**：
- `renewHoldImpl` 严禁在 `credit_accounts` 上加行锁，仅锁单条 `credit_holds` 行且必须带 `tenantId` 显式过滤，避免心跳续约阻塞同租户其他并发扣费；
- `AGGREGATE_TO_PARENT` 子调用绝对不调 `estimateAndHold` / `settleCommit`，但前置仍须通过 `getActiveMeterPolicy` 校验 `active === true`，防止未配价子模型在聚合任务中漏算成本；
- `packages/model-runtime` 既有 `chat` / `stream` / `jev` 调用 `billingPort` 处同步适配 `estimatedUsage` / `actualUsage` 包装对象，消除 `LLM_TOKEN` 硬编码。

---

## 模块四：多模态通用治理管线、套餐分档 `kb_ingest` 池与 BR-10 预扣（`packages/model-runtime`）

**涉及文件**：
- 修改：`packages/model-runtime/src/core/candidate-planner.ts`、`packages/model-runtime/src/domain/redactor.ts`、`packages/model-runtime/src/infra/redis-rate-limiter.ts`、`apps/api/src/plugins/auth-guard.ts`
- 新增：`packages/model-runtime/src/core/modality-pipeline.ts`

**设计示意（套餐分档并发解析与多模态治理管线）**：

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/core/candidate-planner.ts（增量函数）
import { DEFAULT_KB_INGEST_PLAN_CONCURRENCY, type PlanCode } from '@lingshu/shared';

/**
 * BR-07：按资源池与订阅套餐分档计算有效限流配置
 * 优先级（kb_ingest 池）：企业版定制权益覆写 > 路由策略 planConcurrencyJson[planCode] > 默认分档表
 */
export function resolveEffectiveRateLimits(
  ctx: TenantContext,
  profile: ModelRoutingProfileRow | null,
  pool: ModelResourcePool,
): RateLimitConfig {
  const baseConcurrency = profile?.tenantMaxConcurrency ?? 5;
  const rpmLimit = profile?.tenantRpmLimit ?? 60;
  const tpmLimit = profile?.tenantTpmLimit ?? 200_000;

  if (pool !== 'kb_ingest') {
    return { maxConcurrency: baseConcurrency, rpmLimit, tpmLimit };
  }

  const planCode: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
  // 企业版定制权益覆写优先（由 auth-guard / Worker 从 tenants.entitlements_snapshot 强类型透传）
  const customEnterpriseCap =
    planCode === 'ENTERPRISE' &&
    typeof ctx.entitlements?.kbIngestConcurrency === 'number' &&
    ctx.entitlements.kbIngestConcurrency >= 1
      ? ctx.entitlements.kbIngestConcurrency
      : undefined;

  const profilePlanCap = profile?.planConcurrencyJson?.[planCode];
  const maxConcurrency =
    customEnterpriseCap ??
    profilePlanCap ??
    DEFAULT_KB_INGEST_PLAN_CONCURRENCY[planCode] ??
    baseConcurrency;

  return { maxConcurrency, rpmLimit, tpmLimit };
}
// 同步加固 packages/model-runtime/src/infra/redis-rate-limiter.ts（Lua 脚本）：
// 将固定 EXPIRE concKey 300 升级为动态 TTL：
// local ttlSec = math.max(300, math.ceil((expireAtMs - nowMs) / 1000) + 60)
// redis.call('EXPIRE', concKey, ttlSec)
```

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/core/modality-pipeline.ts
export interface ModalityAttemptOutcome<T> {
  readonly data: T;
  readonly tokenUsage: NormalizedTokenUsage;
  /** FLAT_UNIT 计费时的实际物理量（如页数/次数/张数） */
  readonly flatUnits: number;
  readonly responseSummary: unknown;
}

/**
 * 978 多模态统一治理管线（供 embedding / rerank / ocr / moderation 共用）：
 * 1. 路由解析（按 requiredCapability 过滤候选 + Embedding 维度强校验 + 套餐分档 kb_ingest 限流）；
 * 2. 三轨计费分发：
 *    - 平台租户（tn_platform）→ COST_ONLY（不扣分、仅算真实采购成本）；
 *    - billingContext.mode === 'AGGREGATE_TO_PARENT' → AGGREGATED_SUB_CALL（零 Hold/Commit，实算 points + cost 挂 parentHoldId）；
 *    - 普通商家独立调用 → CREDIT_HOLD_COMMIT（按 meter.mode 构造 LLM_TOKEN 或 FLAT_UNIT 预扣 + 多退少补）；
 * 3. 长程心跳续约：若独立调用总预算 > 60s（如长文档 OCR / 大批量 Embedding），启动每 60s 一次的 renewHold Watchdog 并在 finally 清理；
 * 4. 异步非阻塞脱敏观测落库（记录 parent_biz_key / parent_hold_id / computed_points）。
 */
export async function executeModalityWithGovernance<T>(
  deps: PipelineDeps,
  params: {
    readonly ctx: TenantContext;
    readonly target: ModelTarget;
    readonly idempotencyKey: string;
    readonly requiredCapability: 'embedding' | 'rerank' | 'ocr' | 'moderation';
    readonly capabilityFamily: 'embedding.embed' | 'embedding.embedBatch' | 'rerank.rerank' | 'ocr.parse' | 'moderation.check';
    readonly billingContext?: SubCallBillingContext;
    readonly expectedEmbeddingDimensions?: number;
    readonly redactedRequestSummary: unknown;
    readonly estimateForMode: (
      meterMode: PricingMeterMode,
      candidate: ResolvedModelCandidate,
    ) => { readonly usage: MeteringUsageInput; readonly rateLimitEstimatedTokens: number };
    readonly signal?: AbortSignal;
    readonly executeAttempt: (
      candidate: ResolvedModelCandidate,
      attemptSignal: AbortSignal,
      reportPartialUsage: (partial: { tokenUsage: NormalizedTokenUsage; flatUnits: number }) => void,
    ) => Promise<ModalityAttemptOutcome<T>>;
  },
): Promise<{
  readonly data: T;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: {
    readonly billingMode: ModelBillingMode;
    readonly points: number;
    readonly costCnyMicros: number;
  };
}> {
  const startMs = Date.now();
  const invocationId = IdFactory.modelInvocation();
  const isPlatform = params.ctx.tenantId === PLATFORM_TENANT_ID;
  const isAggregated = !isPlatform && params.billingContext?.mode === 'AGGREGATE_TO_PARENT';
  const snapshot = await deps.configCache.getSnapshot();

  const plan = await resolveModalityCandidatePlan({
    ctx: params.ctx,
    target: params.target,
    requiredCapability: params.requiredCapability,
    expectedEmbeddingDimensions: params.expectedEmbeddingDimensions,
    snapshot,
    circuitBreaker: deps.circuitBreaker,
  });

  const firstEst = params.estimateForMode('LLM_TOKEN', plan.candidates[0]!);
  await deps.rateLimiter.acquireOrThrow({
    tenantId: params.ctx.tenantId,
    pool: plan.pool,
    invocationId,
    limits: plan.rateLimits,
    leaseTtlMs: Math.max(plan.totalTimeoutMs + 15_000, 60_000),
    estimatedTokens: firstEst.rateLimitEstimatedTokens,
  });

  let activeHold: { holdId: string; modelKey: string; freeOnFailure: boolean; meterMode: PricingMeterMode } | null = null;
  let renewTimer: ReturnType<typeof setInterval> | null = null;
  let lastAttemptPartialProgress: { tokenUsage: NormalizedTokenUsage; flatUnits: number } | null = null;
  let lastAttemptMeterMode: PricingMeterMode = 'LLM_TOKEN';
  let finalStatus: ModelInvocationStatus = 'FAILED';
  let lastErrorCode: string | null = null;
  let lastCandidate = plan.candidates[0]!;
  let thrownError: unknown = null;
  const attempts: ModelAttemptTrace[] = [];

  const hasPositiveProgress = (p: { tokenUsage: NormalizedTokenUsage; flatUnits: number } | null): boolean =>
    Boolean(
      p &&
        (p.flatUnits > 0 ||
          p.tokenUsage.inputUncachedTokens > 0 ||
          p.tokenUsage.inputCachedTokens > 0 ||
          p.tokenUsage.outputTokens > 0),
    );

  const stopRenewWatchdog = () => {
    if (renewTimer) {
      clearInterval(renewTimer);
      renewTimer = null;
    }
  };

  try {
    let lastError: AppError | null = null;
    const deadlineMs = Date.now() + plan.totalTimeoutMs;

    for (let idx = 0; idx < plan.candidates.length; idx++) {
      const candidate = plan.candidates[idx]!;
      lastCandidate = candidate;

      if (params.signal?.aborted) {
        finalStatus = 'ABORTED';
        lastErrorCode = 'MODEL_ABORTED';
        throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '模型调用已主动中止' });
      }
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < 500) {
        throw lastError ?? AppError.of({ code: 'MODEL_PROVIDER_UNAVAILABLE', httpStatus: 503, message: '超过总超时预算', retryable: true });
      }

      let resolvedMeterMode: PricingMeterMode = 'LLM_TOKEN';
      if (!isPlatform) {
        const policy = await deps.billingPort.getActiveMeterPolicy(candidate.modelKey);
        if (!policy.active || !policy.mode) {
          lastError = AppError.of({
            code: 'MODEL_METER_INACTIVE',
            httpStatus: 422,
            message: `模型 ${candidate.modelKey} 尚未配置生效计价规则`,
          });
          lastErrorCode = 'MODEL_METER_INACTIVE';
          attempts.push({ attempt: idx + 1, modelKey: candidate.modelKey, protocol: candidate.provider.protocol, status: 'SKIPPED_UNPRICED' });
          continue;
        }
        resolvedMeterMode = policy.mode;

        // 独立调用模式才执行 995 Hold；AGGREGATE_TO_PARENT 严禁再次 Hold
        if (!isAggregated) {
          if (activeHold && activeHold.modelKey !== candidate.modelKey) {
            stopRenewWatchdog();
            await deps.billingPort.releaseHold(params.ctx, {
              holdId: activeHold.holdId,
              failureReason: 'FALLBACK_MODEL_SWITCH',
              forceCancel: true,
            });
            activeHold = null;
          }
          if (!activeHold) {
            const est = params.estimateForMode(resolvedMeterMode, candidate);
            const held = await deps.billingPort.estimateAndHold(params.ctx, {
              meterKey: candidate.modelKey,
              idempotencyKey: `${params.idempotencyKey}:a${idx + 1}:${candidate.modelKey}`,
              estimatedUsage: est.usage,
              ttlSeconds: 180,
              bizRefId: invocationId,
            });
            activeHold = {
              holdId: held.holdId,
              modelKey: candidate.modelKey,
              freeOnFailure: policy.freeOnFailure,
              meterMode: resolvedMeterMode,
            };
            // BR-10：长程任务 Watchdog，每 60s 探活续约一次（不阻断主链路）
            if (plan.totalTimeoutMs > 60_000) {
              const holdIdToRenew = held.holdId;
              renewTimer = setInterval(() => {
                void deps.billingPort.renewHold(params.ctx, { holdId: holdIdToRenew, extendSeconds: 120 }).catch(() => undefined);
              }, 60_000);
              renewTimer.unref?.();
            }
          }
        }
      }

      const attemptStartMs = Date.now();
      const attemptBudgetMs = Math.min(candidate.mergedParams.attemptTimeoutMs, remainingMs);
      const attemptSignal = params.signal
        ? AbortSignal.any([params.signal, AbortSignal.timeout(attemptBudgetMs)])
        : AbortSignal.timeout(attemptBudgetMs);

      // 每次尝试独立追踪部分消耗，杜绝跨候选 Fallback 串账
      let attemptPartialProgress: { tokenUsage: NormalizedTokenUsage; flatUnits: number } | null = null;
      lastAttemptPartialProgress = null;
      lastAttemptMeterMode = resolvedMeterMode;

      try {
        const outcome = await params.executeAttempt(candidate, attemptSignal, (p) => {
          attemptPartialProgress = p;
          lastAttemptPartialProgress = p;
        });
        await deps.circuitBreaker.recordSuccess(candidate.modelKey);
        stopRenewWatchdog();

        const actualUsage: MeteringUsageInput =
          resolvedMeterMode === 'FLAT_UNIT'
            ? { mode: 'FLAT_UNIT', units: Math.max(1, outcome.flatUnits) }
            : {
                mode: 'LLM_TOKEN',
                inputUncachedTokens: outcome.tokenUsage.inputUncachedTokens,
                inputCachedTokens: outcome.tokenUsage.inputCachedTokens,
                cacheWriteTokens: outcome.tokenUsage.cacheWriteTokens,
                outputTokens: outcome.tokenUsage.outputTokens,
              };

        // 三轨结算分发
        let billingMode: ModelBillingMode;
        let chargedPoints = 0;
        let computedPoints: number | null = null;
        let costCnyMicros = 0;
        let costUnpriced = false;
        let ledgerId: string | null = null;
        const holdIdForLog = activeHold?.holdId ?? null;

        if (isPlatform) {
          billingMode = 'COST_ONLY';
          const costRes = await deps.billingPort.calculatePlatformCost({ meterKey: candidate.modelKey, actualUsage });
          costCnyMicros = costRes?.costCnyMicros ?? 0;
          costUnpriced = !costRes;
        } else if (isAggregated) {
          billingMode = 'AGGREGATED_SUB_CALL';
          const subRes = await deps.billingPort.calculateSubCallMetering(params.ctx, {
            meterKey: candidate.modelKey,
            actualUsage,
          });
          computedPoints = subRes.points;
          costCnyMicros = subRes.costCnyMicros;
        } else {
          billingMode = 'CREDIT_HOLD_COMMIT';
          const commitRes = await deps.billingPort.settleCommit(params.ctx, {
            holdId: activeHold!.holdId,
            actualUsage,
          });
          chargedPoints = commitRes.actualPoints;
          costCnyMicros = commitRes.costCnyMicros;
          ledgerId = commitRes.ledgerId ?? null;
          activeHold = null;
        }

        finalStatus = 'SUCCEEDED';
        const totalLatencyMs = Date.now() - startMs;
        attempts.push({ attempt: idx + 1, modelKey: candidate.modelKey, protocol: candidate.provider.protocol, status: 'SUCCEEDED', latencyMs: Date.now() - attemptStartMs });

        recordObservationSafely(deps.db, {
          id: invocationId,
          traceId: params.ctx.traceId,
          idempotencyKey: params.idempotencyKey,
          tenantId: params.ctx.tenantId,
          userId: params.ctx.userId,
          callMode: plan.callMode,
          profileKey: plan.profileKey,
          routingMode: plan.routingMode,
          resolvedTier: null,
          tierDecisionSource: plan.tierDecisionSource,
          capabilityFamily: params.capabilityFamily,
          resourcePool: plan.pool,
          providerId: candidate.provider.id,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          fallbackTraceJson: attempts,
          ...outcome.tokenUsage,
          totalLatencyMs,
          status: 'SUCCEEDED',
          billingMode,
          holdId: holdIdForLog,
          ledgerId,
          chargedPoints,
          computedPoints,
          parentBizKey: isAggregated ? params.billingContext!.parentBizKey : null,
          parentHoldId: isAggregated ? params.billingContext!.parentHoldId : null,
          costCnyMicros,
          costUnpriced,
          redactedRequestBody: redactPayload(params.redactedRequestSummary),
          redactedResponseBody: redactPayload(outcome.responseSummary),
        });

        return {
          data: outcome.data,
          meta: {
            invocationId,
            modelKey: candidate.modelKey,
            protocol: candidate.provider.protocol,
            usage: outcome.tokenUsage,
            latencyMs: totalLatencyMs,
            attempts,
          },
          billingSummary: {
            billingMode,
            points: isAggregated ? (computedPoints ?? 0) : chargedPoints,
            costCnyMicros,
          },
        };
      } catch (err) {
        const classified = classifyProviderError(err, params.signal);
        lastErrorCode = classified.code;
        if (classified.code === 'MODEL_ABORTED') finalStatus = 'ABORTED';
        attempts.push({
          attempt: idx + 1,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          status: 'FAILED',
          latencyMs: Date.now() - attemptStartMs,
          errorCode: classified.code,
          reason: classified.appError.message,
        });
        if (classified.countsAsCircuitFailure) {
          await deps.circuitBreaker.recordFailure(candidate.modelKey, plan.circuitPolicy);
        }
        lastError = classified.appError;
        // 关键不变量（BR-04 / AC-05）：若当前候选已产生真实部分消耗（如 embedBatch 已跑完 2/3 批），
        // 严禁静默释放旧 Hold 并切备候选，直接中止循环交由失败结算分支对该候选精准结算
        if (!classified.retryable || classified.code === 'MODEL_ABORTED' || hasPositiveProgress(attemptPartialProgress)) {
          throw classified.appError;
        }
      }
    }

    throw lastError ?? AppError.of({ code: 'MODEL_PROVIDER_UNAVAILABLE', httpStatus: 503, message: '当前无可用模型通道', retryable: true });
  } catch (err) {
    thrownError = err;
    // 在抛出前完成部分结算或 Hold 释放；若为 AGGREGATE_TO_PARENT 且产生部分消耗，
    // 将已实算的 partialBillingSummary 注入 AppError.detail，供父任务纳入 settleAggregatedCommit（账实 0 误差）
    const failureSettlement = await settlePartialOrReleaseOnFailure(deps, {
      ctx: params.ctx,
      invocationId,
      idempotencyKey: params.idempotencyKey,
      plan,
      capabilityFamily: params.capabilityFamily,
      lastCandidate,
      resolvedMeterMode: lastAttemptMeterMode,
      activeHold,
      isPlatform,
      isAggregated,
      billingContext: params.billingContext,
      partialProgress: lastAttemptPartialProgress,
      aborted: Boolean(params.signal?.aborted),
      finalStatus,
      lastErrorCode,
      attempts,
      startMs,
      redactedRequestSummary: params.redactedRequestSummary,
    });
    if (isAggregated && failureSettlement.points > 0 && err instanceof AppError) {
      throw AppError.of({
        code: err.code,
        httpStatus: err.httpStatus,
        message: err.message,
        retryable: err.retryable,
        detail: {
          ...(err.detail && typeof err.detail === 'object' ? err.detail : {}),
          partialBillingSummary: {
            invocationId,
            modelKey: lastCandidate.modelKey,
            capabilityFamily: params.capabilityFamily,
            points: failureSettlement.points,
            costCnyMicros: failureSettlement.costCnyMicros,
          },
        },
      });
    }
    throw err;
  } finally {
    stopRenewWatchdog();
    await deps.rateLimiter.release(params.ctx.tenantId, plan.pool, invocationId);
    void thrownError;
  }
}
```

**审查要点**：
- `renewTimer.unref?.()` 确保 Watchdog 定时器不会阻止 Node 进程优雅退出，且在成功返回或 `finally` 中必清；
- 聚合子调用即使中途失败，若 `partialProgress` 有已完成批次（如 `embedBatch` 已跑完 2/3 批后 Abort），`settlePartialOrReleaseOnFailure` 仍按已完成进度记录真实 `costCnyMicros` 与 `computedPoints`，确保财务不丢账。

---

## 模块五：四大能力原语与多路协议驱动（`packages/model-runtime`）

**涉及文件**：
- 新增：`packages/model-runtime/src/capabilities/embedding.ts`、`rerank.ts`、`ocr.ts`、`moderation.ts`
- 新增：`packages/model-runtime/src/protocols/embedding-driver.ts`、`rerank-driver.ts`、`ocr-driver.ts`、`moderation-driver.ts`

**设计示意（核心分支与不变量）**：

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/capabilities/embedding.ts（自动分批 + 维度红线 + L2 归一化）
export function l2Normalize(vec: readonly number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i]! * vec[i]!;
  if (sumSq === 0) return [...vec];
  const norm = Math.sqrt(sumSq);
  return vec.map((v) => v / norm);
}

/** 受控并发（默认 <= 3）分批执行，途中 Abort 立即中止未发批次并上报已完成批次累计 Token */
export async function executeEmbeddingBatches(input: {
  readonly driver: EmbeddingProtocolDriver;
  readonly candidate: ResolvedModelCandidate;
  readonly texts: readonly string[];
  readonly expectedDimensions: number;
  readonly normalizeL2: boolean;
  readonly signal: AbortSignal;
  readonly onBatchDone: (accUsage: NormalizedTokenUsage) => void;
}): Promise<{ readonly vectors: number[][]; readonly usage: NormalizedTokenUsage; readonly batchCount: number }> {
  const maxBatchSize = (input.candidate.configJson as Partial<EmbeddingModelConfig> | undefined)?.maxBatchSize ?? 32;
  const maxConcurrency = 3;
  const chunks: Array<{ readonly offset: number; readonly items: readonly string[] }> = [];
  for (let i = 0; i < input.texts.length; i += maxBatchSize) {
    chunks.push({ offset: i, items: input.texts.slice(i, i + maxBatchSize) });
  }

  const orderedVectors: number[][] = new Array(input.texts.length);
  let totalInputTokens = 0;
  let nextChunkIdx = 0;
  let firstError: unknown = null;
  // 局部早停控制器：任一 worker 命中维度不符或不可重试错误时立即中止其他并发 worker 与在途 HTTP 请求
  const localAc = new AbortController();
  const batchSignal = AbortSignal.any([input.signal, localAc.signal]);

  async function worker(): Promise<void> {
    while (nextChunkIdx < chunks.length) {
      if (firstError || batchSignal.aborted) return;
      const chunk = chunks[nextChunkIdx++]!;
      try {
        const res = await input.driver.embedMany({
          provider: input.candidate.provider,
          providerModelId: input.candidate.providerModelId,
          texts: chunk.items,
          dimensions: input.expectedDimensions,
          signal: batchSignal,
        });

        if (res.vectors.length !== chunk.items.length) {
          throw AppError.of({
            code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH',
            httpStatus: 502,
            message: `上游返回向量条数（${res.vectors.length}）与请求批次条数（${chunk.items.length}）不一致`,
          });
        }

        for (let j = 0; j < res.vectors.length; j++) {
          const vec = res.vectors[j]!;
          // BR-03：逐条维度强校验，不符立即抛错且绝不返回脏向量
          if (vec.length !== input.expectedDimensions) {
            throw AppError.of({
              code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH',
              httpStatus: 502,
              message: `模型 ${input.candidate.modelKey} 返回 ${vec.length} 维向量，与目标维度 ${input.expectedDimensions} 不符`,
            });
          }
          orderedVectors[chunk.offset + j] = input.normalizeL2 ? l2Normalize(vec) : [...vec];
        }

        totalInputTokens += res.inputTokens;
        input.onBatchDone({
          inputUncachedTokens: totalInputTokens,
          inputCachedTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        });
      } catch (err) {
        if (!firstError) {
          firstError = err;
          localAc.abort(err);
        }
        return;
      }
    }
  }

  const workerCount = Math.min(maxConcurrency, chunks.length);
  await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
  if (firstError) throw firstError;
  if (input.signal.aborted) {
    throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '向量化批次已中止' });
  }

  return {
    vectors: orderedVectors,
    usage: {
      inputUncachedTokens: totalInputTokens,
      inputCachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    },
    batchCount: chunks.length,
  };
}
```

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/protocols/ocr-driver.ts（三路驱动统一接口）
export interface OcrParseSource {
  /** 优先使用 993 COS 文件 ID 或短时签名 URL；受控小文件（如试跑 <= 5MB）允许 buffer */
  readonly cosFileId?: string;
  readonly signedUrl?: string;
  readonly buffer?: Uint8Array;
  readonly mimeType: string;
  readonly fileName?: string;
}

export interface OcrPageBlock {
  readonly pageNumber: number;
  readonly content: string;
  readonly tables?: readonly string[];
}

export interface OcrDriverOutput {
  readonly markdown: string;
  readonly pages: readonly OcrPageBlock[];
  readonly pageCount: number;
  readonly engineType: 'cloud_aliyun' | 'open_mineru' | 'open_paddleocr' | 'open_docling' | 'vlm_fallback';
  readonly tokenUsage: NormalizedTokenUsage;
}

export interface OcrProviderDriver {
  parse(input: {
    readonly provider: DecryptedProviderConfig;
    readonly providerModelId: string;
    readonly configJson?: ModelConfigJson | null;
    readonly source: OcrParseSource;
    readonly outputFormat: 'markdown' | 'plain_text' | 'structured_json';
    readonly pageRange?: { readonly start: number; readonly end: number };
    readonly signal: AbortSignal;
  }): Promise<OcrDriverOutput>;
}

/**
 * 协议分发路由与最小契约（首期全部使用 Node 24 原生 fetch + Bearer/CustomHeader 鉴权，零重型云 SDK）：
 * - 输入解析前置：当 source.cosFileId 存在时，必须先经 PipelineDeps.fileResolver.resolveFileForInference(ctx, fileId)
 *   按 ctx.tenantId 显式校验归属并换取短时只读 signedUrl 与 mimeType（严禁跨租户越权）。
 * - ocr_open_http（按 configJson.ocrEngineType 映射请求与响应）：
 *   1. open_mineru（MinerU API）：POST {baseUrl}/file_parse（multipart/form-data 传 file 或 JSON 传 url），
 *      从响应 data.md_content / md_content / results[].md_content 抽取全文与逐页 pages[]；
 *   2. open_paddleocr（PaddleOCR / PP-StructureV3）：POST {baseUrl}/layout-parsing（JSON 传 { file: signedUrl|base64, fileType }），
 *      从 result.layoutParsingResults[].markdown.text 按页聚合；
 *   3. open_docling（Docling Serve）：POST {baseUrl}/v1/convert/source（JSON 传 { http_sources: [{ url }] } 或 multipart），
 *      从 document.md_content 抽取全文 Markdown。
 * - ocr_cloud_aliyun：首期统一采用 HTTP Bearer / 自定义 Header 鉴权（对接百炼/兼容网关文档解析端点，不引入 AK/SK 原生 SDK）。
 * - openai_chat / openai_responses / anthropic_messages / google_gemini → VLM 视觉兜底驱动（复用 ProtocolExecutor.generateText + 结构化文档转 Markdown 提示词）。
 */
```

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/protocols/moderation-driver.ts（归一化三态、默认阈值与 Fail-Close）
export type ModerationDecision = 'pass' | 'review' | 'block';

/** 默认三态裁决阈值（万分比 bps，可按 policyProfile 覆写） */
export const MODERATION_DEFAULT_THRESHOLDS = {
  reviewBps: 4_000,
  blockBps: 8_000,
} as const;

export interface ModerationCategoryScore {
  readonly category: 'porn' | 'politics' | 'violence' | 'illegal' | 'qr_risk' | 'other';
  readonly label: string;
  readonly scoreBps: number; // 0..10000 整数
  readonly flagged: boolean;
}

export interface ModerationCheckResult {
  readonly decision: ModerationDecision;
  readonly categories: readonly ModerationCategoryScore[];
  readonly reasonSummary: string;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: {
    readonly billingMode: ModelBillingMode;
    readonly points: number;
    readonly costCnyMicros: number;
  };
}
// 约束：
// 1. 图片项传入 cosFileId 时，先经 PipelineDeps.fileResolver 按 ctx.tenantId 校验并换取短时 signedUrl；
// 2. moderation_cloud 首期统一采用 HTTP Bearer / 自定义 Header 鉴权（对接兼容云审核网关，不引入重型云原生 SDK）；
// 3. 决策映射：maxScoreBps >= blockBps → 'block'；>= reviewBps → 'review'；否则 'pass'；
// 4. 当所有候选审核通道均失败或熔断时，由 executeModalityWithGovernance 抛出 MODEL_PROVIDER_UNAVAILABLE / MODEL_CIRCUIT_OPEN，绝不静默返回 decision: 'pass'（BR-06 Fail-Close）。
```

---

## 模块六：管理端控制面校验、试跑端点与共享计价抽屉（`apps/api` & `apps/web-admin` & `scripts`）

**涉及文件**：
- 修改：`apps/api/src/modules/model-gateway/model-gateway.service.ts`、`model-gateway.routes.ts`
- 修改：`apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx`、`apps/web-admin/src/api/model-gateway-api.ts`、`apps/web-admin/src/pages/llm-gateway/{ProviderDetailDrawer.tsx,ModelAssetFormDrawer.tsx,ProvidersAndModelsTab.tsx,RoutingProfilesTab.tsx,RoutingProfileFormDrawer.tsx,ModelPlaygroundDrawer.tsx,OverviewTab.tsx,InvocationDetailDrawer.tsx}`
- 修改：`scripts/check-constraints.mjs`

**后端控制面增量校验规则（对齐 979 真实代码边界）**：
1. **`ProfileBodySchema` 与 `CreateModelBodySchema` 校验升级**：`ProfileBodySchema.defaultMaxOutputTokens` 下限放宽至 `min(0)`（仅当 `requiredCapabilities` 含 `chat`/`vision`/`reasoning` 时校验 `>= 64`）；`CreateModelBodySchema` 接收 `modelType` + `configJson`（通过 `parseModelConfigByType(modelType, configJson)` 按 Manifest 强校验，彻底消除顶层 `contextWindowTokens`/`maxOutputTokens` 校验冲突）。
2. **内网免密开源渠道支持**：`CreateProviderBodySchema` 对 `ocr_open_http` / `rerank_standard` 允许 `apiKey` 为空串（存空密文，掩码显示「无鉴权」），其余商业云协议仍保持 `min(4)`。
3. **`createModel` / `importVendorModels` 与 `updateModel` 不变量守卫**：`createModel` 与 `importVendorModels` 均按 `buildModelKey(provider.providerCode, slug, modelType)` 1:1 确定性生成 `modelKey`；`updateModel` 禁止修改 `modelType`，且修改 `capabilities` 或 `configJson` 时若模型正被 `ACTIVE` 策略引用，同步复检必需能力与 `validateEmbeddingProfileConstraints`。
4. **运行纵览 `getOverviewMetrics` 聚合归因口径**：`listMetricsWindowPlatform` 同步查询 `computedPoints`；KPI 与 `profileRanking` 同时返回 `totalDirectChargedPoints` 与 `totalAggregatedComputedPoints`（策略排行按 `chargedPoints + (computedPoints ?? 0)` 汇总并标注「含聚合归因积分」），消除“有成本无积分”假倒挂。
5. **前端抽屉关键修正**：`ProviderDetailDrawer.tsx` 补齐 `customHeaders` 键值对编辑；`ModelAssetFormDrawer.tsx` 先选「模型类型」（编辑态只读）并直接遍历 `MODEL_TYPE_MANIFEST[modelType].fields` 渲染 `@lingshu/ui` 表单控件（零类型 `if/else`）；`PricingMeterFormDrawer.tsx` 按 `MODEL_TYPE_MANIFEST[modelType]` 预选计价形态与单位、解除 `disabled={isEdit || isLockedModel}` 对 `mode` 下拉的锁定（改为 `disabled={isEdit}`）、为 `FLAT_UNIT` 开放可选关联模型资产下拉（支持清除回归手工填写）、按 `mode` 渲染 COPY-10 提示并将原位 `FLAT_UNIT` 单次进价留空防误存；`ModelPlaygroundDrawer.tsx` 文档上传与相似度/分值条严格复用 `@lingshu/ui` 既有 `FileUploader` 与 `Progress`。

**设计示意（Embedding 策略保存红线校验与 `PricingMeterFormDrawer` 智能预选）**：

```ts
// [设计示意 — 未落盘] apps/api/src/modules/model-gateway/model-gateway.service.ts（saveProfile 增量红线校验）
function validateEmbeddingProfileConstraints(input: {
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
    // COPY-04：维度不匹配强拦截
    if (!supported.includes(input.embeddingDimensions)) {
      throw AppError.validation({
        fixedChainJson: [
          `模型「${asset.displayName}」不支持 ${input.embeddingDimensions} 维输出，请更换模型或调整策略固定维度。`,
        ],
      });
    }

    // BR-03 / COPY-03：以 configJson.embeddingFamily ?? providerModelId 判定向量空间家族，默认禁止跨族混用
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
```

```ts
// [设计示意 — 未落盘] apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx（能力族智能预选）
export interface LockedModelPricingPreset {
  readonly modelKey: string;
  readonly displayName: string;
  readonly modelType: ModelType;
}

/** 按模型主类型 Manifest 推荐默认计量形态与计价单位（运营仍可手动切换） */
export function resolveRecommendedPricingPreset(modelType: ModelType): {
  readonly mode: PricingMeterMode;
  readonly unitName: string;
  readonly typeLabel: string;
} {
  const manifest = MODEL_TYPE_MANIFEST[modelType];
  return {
    mode: manifest.recommendedMeterMode,
    unitName: manifest.recommendedUnitName,
    typeLabel: manifest.label,
  };
}
```

```js
// [设计示意 — 未落盘] scripts/check-constraints.mjs（L3 防逃逸正则扩展）
const L3_FORBIDDEN_IMPORTS =
  /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])(?:ai|@ai-sdk\/[^'"]+|openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai|cohere-ai|@jina-ai\/[^'"]+)['"]/;
const L3_FORBIDDEN_ENDPOINTS =
  /https?:\/\/(?:api\.deepseek\.com|dashscope\.aliyuncs\.com|ark\.cn-beijing\.volces\.com|api\.moonshot\.cn|open\.bigmodel\.cn|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.jina\.ai|api\.cohere\.com|green-cip\.cn-[a-z0-9-]+\.aliyuncs\.com|tms\.tencentcloudapi\.com|ims\.tencentcloudapi\.com|ocr\.tencentcloudapi\.com)/i;
const L3_FORBIDDEN_DEPS =
  /^(?:ai|@ai-sdk\/.+|openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai|cohere-ai|@jina-ai\/.+)$/;
```

**审查要点**：
- `loadAllModelMetersMap()` 替代原 979 `loadAllLlmMetersMap()`（去掉 `mode: 'LLM_TOKEN'` 过滤），使 `FLAT_UNIT` 计价的 `rerank.*`/`ocr.*`/`mod.*` 模型在模型列表与路由策略保存校验中都能正确识别 `ACTIVE` 状态；
- `/playground/ocr` 接收受控小文件（≤ 5MB，限制 MIME 白名单 `image/jpeg`、`image/png`、`image/webp`、`application/pdf`），走 `PLATFORM_TENANT_ID` 且不落库原图/PDF Base64。
