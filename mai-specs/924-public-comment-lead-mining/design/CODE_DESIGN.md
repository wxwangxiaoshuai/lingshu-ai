# 公域评论区高意向线索挖掘与私域承接闭环 — 供评审的代码设计（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | Feature：924 | 代码基线：`main @ e6baba5`
>
> **验证状态声明**：以下全部代码片段均为**拟议代码骨架 / 设计示意（尚未写入生产源码，未编译或运行测试）**，用于评审模块职责、类型契约、状态不变量与关键风控/幂等分支。

---

## 1. 数据库 Schema 与索引设计

- **拟新增文件**：`packages/db/src/schema/comment-mining.ts`、`packages/db/migrations/0064_public_comment_lead_mining.sql`
- **评审重点**：零物理外键、强制 `tenant_id` + `FORCE RLS`、全中文 `COMMENT`、数据库级唯一去重指纹 `uq_comment_lead_items_tenant_fingerprint`。

```ts
// [拟议代码] packages/db/src/schema/comment-mining.ts
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  CommentActionStatus,
  CommentPlatform,
  CommentReplyMode,
  CommentScanMode,
  LeadIntentLevel,
  PlanCode,
} from '@lingshu/shared';

/** 1. 公域评论区巡检批次表（零物理外键，全中文 COMMENT 见迁移 0064） */
export const commentScanBatches = pgTable(
  'comment_scan_batches',
  {
    id: text('id').primaryKey(), // cmtb_ 前缀
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id').notNull(),
    mode: text('mode').$type<CommentScanMode>().notNull(),
    platform: text('platform').$type<CommentPlatform>().notNull(),
    workUrl: text('work_url'),
    workId: text('work_id'),
    workTitle: text('work_title').notNull().default('自家近期作品评论区'),
    workAuthorName: text('work_author_name'),
    desktopExecutionId: text('desktop_execution_id'), // 逻辑外键 -> desktop_executions.id
    routineId: text('routine_id'), // 逻辑外键 -> proactive_routines.id
    routineRunId: text('routine_run_id'), // 逻辑外键 -> proactive_routine_runs.id（946 同轮多账号终态汇总）
    triggerSource: text('trigger_source').$type<'MANUAL' | 'ROUTINE'>().notNull().default('MANUAL'),
    status: text('status').$type<'RUNNING' | 'COMPLETED' | 'PARTIAL_RISK' | 'FAILED'>().notNull().default('RUNNING'),
    quotaPlanCode: text('quota_plan_code').$type<PlanCode>().notNull(),
    totalScanned: integer('total_scanned').notNull().default(0),
    newDedupedCount: integer('new_deduped_count').notNull().default(0),
    highIntentCount: integer('high_intent_count').notNull().default(0),
    localHighCount: integer('local_high_count').notNull().default(0),
    mediumIntentCount: integer('medium_intent_count').notNull().default(0),
    lockedCount: integer('locked_count').notNull().default(0),
    riskCircuitOpen: boolean('risk_circuit_open').notNull().default(false),
    atmosphereSummary: text('atmosphere_summary'),
    hookSuggestion: text('hook_suggestion'),
    createdByUserId: text('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_comment_scan_batches_tenant_quota').on(t.tenantId, t.mode, t.triggerSource, t.createdAt),
    index('idx_comment_scan_batches_tenant_exec').on(t.tenantId, t.desktopExecutionId),
    index('idx_comment_scan_batches_tenant_routine').on(t.tenantId, t.routineId, t.createdAt),
    index('idx_comment_scan_batches_tenant_routine_run').on(t.tenantId, t.routineRunId),
  ],
);

/** 2. 公域评论线索明细与去重表（零物理外键） */
export const commentLeadItems = pgTable(
  'comment_lead_items',
  {
    id: text('id').primaryKey(), // cmti_ 前缀
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id').notNull(),
    batchId: text('batch_id').notNull(), // 逻辑外键 -> comment_scan_batches.id
    scanMode: text('scan_mode').$type<CommentScanMode>().notNull(),
    platform: text('platform').$type<CommentPlatform>().notNull(),
    workId: text('work_id').notNull(),
    workUrl: text('work_url').notNull(),
    workTitle: text('work_title').notNull(),
    externalCommentId: text('external_comment_id'),
    dedupFingerprint: text('dedup_fingerprint').notNull(),
    authorNickname: text('author_nickname').notNull(),
    authorNicknameNorm: text('author_nickname_norm').notNull(),
    authorProfileUrl: text('author_profile_url'),
    externalAccountId: text('external_account_id'),
    ipLocation: text('ip_location'),
    isLocalMatch: boolean('is_local_match').notNull().default(false),
    commentText: text('comment_text').notNull(),
    commentPublishedAt: timestamp('comment_published_at', { withTimezone: true }),
    likeCount: integer('like_count').notNull().default(0),
    replyCount: integer('reply_count').notNull().default(0),
    intentLevel: text('intent_level').$type<LeadIntentLevel>().notNull(),
    intentTagsJson: jsonb('intent_tags_json').$type<string[]>().notNull().default([]),
    publicReplyFriendly: text('public_reply_friendly'),
    publicReplyProfessional: text('public_reply_professional'),
    privateReplyScript: text('private_reply_script'),
    editedReplyText: text('edited_reply_text'),
    compliancePassed: boolean('compliance_passed').notNull().default(false),
    actionStatus: text('action_status').$type<CommentActionStatus>().notNull().default('PENDING'),
    repliedAt: timestamp('replied_at', { withTimezone: true }),
    leadId: text('lead_id'), // 逻辑外键 -> leads.id
    mergedWecomLeadId: text('merged_wecom_lead_id'), // 逻辑外键 -> leads.id（软归因合并目标）
    isLockedByPlan: boolean('is_locked_by_plan').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_comment_lead_items_tenant_fingerprint').on(t.tenantId, t.dedupFingerprint),
    index('idx_comment_lead_items_tenant_batch').on(t.tenantId, t.batchId, t.intentLevel, t.isLocalMatch),
    index('idx_comment_lead_items_soft_match').on(t.tenantId, t.actionStatus, t.repliedAt),
    index('idx_comment_lead_items_tenant_lead').on(t.tenantId, t.leadId),
  ],
);

/** 3. 租户评论挖掘偏好与 946 巡检槽位配置表（记录辅助定位风险知情确认与巡检账号列表） */
export const commentMiningPreferences = pgTable(
  'comment_mining_preferences',
  {
    id: text('id').primaryKey(), // cmtp_ 前缀
    tenantId: text('tenant_id').notNull(),
    replyMode: text('reply_mode').$type<CommentReplyMode>().notNull().default('LIGHT_COPY'),
    prefillRiskAckedAt: timestamp('prefill_risk_acked_at', { withTimezone: true }),
    prefillRiskAckedByUserId: text('prefill_risk_acked_by_user_id'),
    patrolSlotIdsJson: jsonb('patrol_slot_ids_json').$type<string[]>().notNull().default([]), // 946 绑定巡检槽位 ID 列表（PRO<=2 / ENTERPRISE<=10）
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_comment_mining_prefs_tenant').on(t.tenantId)],
);
```

---

## 2. 共享契约与 A2UI 防漂移登记

- **拟新增/修改文件**：`packages/shared/src/comment-mining.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/a2ui-catalog.ts`
- **评审重点**：`CommentLeadRadarCardPropsSchema` 严格收敛所有卡片形态（真实结果 / 行业演练 / 0 意向 / 套餐拦截），锁定条目仅返回脱敏摘要，绝不下发完整昵称与话术到前端。

```ts
// [拟议代码] packages/shared/src/comment-mining.ts（核心契约摘录）
import { z } from 'zod';
import { CommentLeadItemIdSchema, CommentScanBatchIdSchema, LeadIdSchema } from './ids.js';
import { LeadIntentLevelSchema } from './lead.js';
import { isSafeExternalHttpUrl } from './open-execution.js';

export const COMMENT_PLATFORMS = ['douyin', 'xiaohongshu', 'wechat_channels', 'zhihu'] as const;
export const CommentPlatformSchema = z.enum(COMMENT_PLATFORMS);
export type CommentPlatform = z.infer<typeof CommentPlatformSchema>;

export const COMMENT_SCAN_MODES = ['OWN_WORKS', 'TARGET_WORK'] as const;
export const CommentScanModeSchema = z.enum(COMMENT_SCAN_MODES);
export type CommentScanMode = z.infer<typeof CommentScanModeSchema>;

export const COMMENT_ACTION_STATUSES = ['PENDING', 'REPLIED', 'IGNORED'] as const;
export const CommentActionStatusSchema = z.enum(COMMENT_ACTION_STATUSES);
export type CommentActionStatus = z.infer<typeof CommentActionStatusSchema>;

export const COMMENT_REPLY_MODES = ['LIGHT_COPY', 'DESKTOP_PREFILL'] as const;
export const CommentReplyModeSchema = z.enum(COMMENT_REPLY_MODES);
export type CommentReplyMode = z.infer<typeof CommentReplyModeSchema>;

export const CommentLeadRadarItemSchema = z.object({
  itemId: CommentLeadItemIdSchema,
  authorNickname: z.string().min(1).max(80),
  ipLocation: z.string().max(40).nullable().optional(),
  isLocalMatch: z.boolean(),
  commentText: z.string().min(1).max(600),
  publishedAtLabel: z.string().max(40).optional(),
  intentLevel: LeadIntentLevelSchema,
  intentTags: z.array(z.string().max(24)).max(4),
  targetCommentUrl: z.string().refine(isSafeExternalHttpUrl),
  publicReplyFriendly: z.string().max(500).optional(),
  publicReplyProfessional: z.string().max(500).optional(),
  privateReplyScript: z.string().max(500).optional(),
  editedReplyText: z.string().max(500).nullable().optional(),
  compliancePassed: z.boolean(),
  actionStatus: CommentActionStatusSchema,
  leadId: LeadIdSchema.nullable().optional(),
  isLockedByPlan: z.boolean().default(false),
});

export const CommentLeadRadarCardPropsSchema = z
  .object({
    cardMode: z.enum(['REAL_RESULT', 'DEMO_DRILL', 'ZERO_INTENT', 'QUOTA_BLOCKED']),
    batchId: CommentScanBatchIdSchema.optional(),
    scanMode: CommentScanModeSchema,
    platform: CommentPlatformSchema,
    platformLabel: z.string().min(1).max(24),
    workTitle: z.string().min(1).max(200),
    workUrl: z.string().refine(isSafeExternalHttpUrl).optional(),
    totalScanned: z.number().int().nonnegative(),
    highIntentCount: z.number().int().nonnegative(),
    localHighCount: z.number().int().nonnegative(),
    showLocalFilter: z.boolean(),
    riskCircuitOpen: z.boolean().default(false),
    replyMode: CommentReplyModeSchema.default('LIGHT_COPY'),
    canTogglePrefill: z.boolean().default(false),
    lockedCount: z.number().int().nonnegative().default(0),
    atmosphereSummary: z.string().max(400).optional(),
    hookSuggestion: z.string().max(400).optional(),
    quotaBlockReasonZh: z.string().max(300).optional(),
    items: z.array(CommentLeadRadarItemSchema).max(60),
  })
  .strict();
export type CommentLeadRadarCardProps = z.infer<typeof CommentLeadRadarCardPropsSchema>;
```

---

## 3. 核心领域纯函数设计（零 I/O，100% 单元测试）

### 3.1 域名后缀白名单与平台边界校验

- **拟新增文件**：`packages/core-domains/src/comment-mining/domain/url-whitelist.ts`
- **评审重点**：使用 `new URL(rawUrl).hostname.toLowerCase()` 后缀精确匹配（防 `douyin.com.evil.com` 伪造），并对 `wechat_channels` 强制拒绝 `TARGET_WORK`。

```ts
// [拟议代码] packages/core-domains/src/comment-mining/domain/url-whitelist.ts
import type { CommentPlatform, CommentScanMode } from '@lingshu/shared';

const PLATFORM_ALLOWED_SUFFIXES: Readonly<Record<CommentPlatform, readonly string[]>> = {
  douyin: ['douyin.com', 'iesdouyin.com'],
  xiaohongshu: ['xiaohongshu.com', 'xhslink.com'],
  zhihu: ['zhihu.com'],
  wechat_channels: ['channels.weixin.qq.com'],
};

function matchesSuffix(hostname: string, suffix: string): boolean {
  return hostname === suffix || hostname.endsWith(`.${suffix}`);
}

export type CommentTargetValidationResult =
  | { readonly ok: true; readonly platform: CommentPlatform; readonly normalizedUrl: string | null }
  | { readonly ok: false; readonly code: 'WECHAT_CHANNELS_TARGET_UNSUPPORTED' | 'UNSUPPORTED_URL'; readonly messageZh: string };

export function validateCommentScanTarget(input: {
  readonly mode: CommentScanMode;
  readonly platform?: CommentPlatform;
  readonly workUrl?: string;
}): CommentTargetValidationResult {
  if (input.mode === 'OWN_WORKS' && !input.workUrl) {
    return { ok: true, platform: input.platform ?? 'douyin', normalizedUrl: null };
  }
  if (!input.workUrl) {
    return { ok: false, code: 'UNSUPPORTED_URL', messageZh: '请提供有效的抖音、小红书或知乎作品链接。' };
  }
  let parsed: URL;
  try {
    parsed = new URL(input.workUrl.trim());
  } catch {
    return { ok: false, code: 'UNSUPPORTED_URL', messageZh: '链接格式无效，仅支持抖音、小红书、知乎公开作品链接。' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, code: 'UNSUPPORTED_URL', messageZh: '仅支持 http 或 https 协议的作品链接。' };
  }
  const host = parsed.hostname.toLowerCase();
  const detected = (Object.keys(PLATFORM_ALLOWED_SUFFIXES) as CommentPlatform[]).find((p) =>
    PLATFORM_ALLOWED_SUFFIXES[p].some((s) => matchesSuffix(host, s)),
  );
  if (!detected) {
    return { ok: false, code: 'UNSUPPORTED_URL', messageZh: '该域名不在支持白名单内，仅支持抖音、小红书、知乎作品链接。' };
  }
  if (detected === 'wechat_channels' && input.mode === 'TARGET_WORK') {
    return {
      ok: false,
      code: 'WECHAT_CHANNELS_TARGET_UNSUPPORTED',
      messageZh:
        '微信视频号暂仅支持在创作者后台只读巡检自家作品评论，您可以让总管家直接扫描您最近发布的视频号作品。',
    };
  }
  return { ok: true, platform: detected, normalizedUrl: parsed.toString() };
}
```

### 3.2 四档套餐权益矩阵与配额裁决

- **拟新增文件**：`packages/core-domains/src/comment-mining/domain/quota.ts`
- **评审重点**：严格对齐 `BR-10` 全部数值、`TRIAL` 按体验期总计 vs 付费档按东八区自然日重置，以及 `TRIAL` 同行仅明文前 3 条。

```ts
// [拟议代码] packages/core-domains/src/comment-mining/domain/quota.ts
import type { CommentScanMode, PlanCode } from '@lingshu/shared';

export interface CommentPlanQuotaPolicy {
  readonly period: 'LIFETIME' | 'DAILY_CST';
  readonly ownWorksLimit: number;
  readonly ownWorksMaxComments: number;
  readonly targetWorkLimit: number;
  readonly targetWorkMaxComments: number;
  readonly targetWorkVisibleHighCap: number | null; // null 表示全量明文
  readonly allowDesktopPrefill: boolean;
  readonly allowProactivePatrol: boolean;
  readonly maxPatrolAccounts: number;
}

export const COMMENT_MINING_PLAN_QUOTAS: Readonly<Record<PlanCode, CommentPlanQuotaPolicy>> = {
  TRIAL: {
    period: 'LIFETIME',
    ownWorksLimit: 3,
    ownWorksMaxComments: 50,
    targetWorkLimit: 1,
    targetWorkMaxComments: 50,
    targetWorkVisibleHighCap: 3,
    allowDesktopPrefill: false,
    allowProactivePatrol: false,
    maxPatrolAccounts: 0,
  },
  LITE: {
    period: 'DAILY_CST',
    ownWorksLimit: 5,
    ownWorksMaxComments: 100,
    targetWorkLimit: 2,
    targetWorkMaxComments: 50,
    targetWorkVisibleHighCap: null,
    allowDesktopPrefill: true,
    allowProactivePatrol: false,
    maxPatrolAccounts: 0,
  },
  PRO: {
    period: 'DAILY_CST',
    ownWorksLimit: 20,
    ownWorksMaxComments: 200,
    targetWorkLimit: 10,
    targetWorkMaxComments: 200,
    targetWorkVisibleHighCap: null,
    allowDesktopPrefill: true,
    allowProactivePatrol: true,
    maxPatrolAccounts: 2,
  },
  ENTERPRISE: {
    period: 'DAILY_CST',
    ownWorksLimit: 50,
    ownWorksMaxComments: 300,
    targetWorkLimit: 30,
    targetWorkMaxComments: 300,
    targetWorkVisibleHighCap: null,
    allowDesktopPrefill: true,
    allowProactivePatrol: true,
    maxPatrolAccounts: 10,
  },
};

export function evaluateScanQuota(input: {
  readonly planCode: PlanCode;
  readonly mode: CommentScanMode;
  readonly usedCount: number;
}):
  | { readonly allowed: true; readonly maxComments: number; readonly visibleHighCap: number | null }
  | { readonly allowed: false; readonly reasonZh: string; readonly suggestUpgrade: boolean } {
  const policy = COMMENT_MINING_PLAN_QUOTAS[input.planCode];
  const limit = input.mode === 'OWN_WORKS' ? policy.ownWorksLimit : policy.targetWorkLimit;
  if (input.usedCount >= limit) {
    const scopeText = policy.period === 'LIFETIME' ? '体验期' : '今日';
    const modeText = input.mode === 'OWN_WORKS' ? '自家作品' : '同行爆款';
    return {
      allowed: false,
      suggestUpgrade: input.planCode !== 'ENTERPRISE',
      reasonZh: `${scopeText}${modeText}评论巡检次数已达上限（${limit} 次），${
        input.planCode === 'ENTERPRISE' ? '明日 00:00 自动重置' : '升级套餐可立即解锁更高额度'
      }。`,
    };
  }
  return {
    allowed: true,
    maxComments: input.mode === 'OWN_WORKS' ? policy.ownWorksMaxComments : policy.targetWorkMaxComments,
    visibleHighCap: input.mode === 'TARGET_WORK' ? policy.targetWorkVisibleHighCap : null,
  };
}
```

### 3.3 防吞评规则与 980 双重合规

- **拟新增文件**：`packages/core-domains/src/comment-mining/domain/anti-swallow.ts`
- **评审重点**：零外部依赖确定性拦截高危引流词（含大小写、空格插字与谐音），返回命中片段与安全替换文本，随后叠加 980 合规检查。

```ts
// [拟议代码] packages/core-domains/src/comment-mining/domain/anti-swallow.ts
export interface AntiSwallowRule {
  readonly pattern: RegExp;
  readonly label: string;
  readonly replacement: string;
}

export const ANTI_SWALLOW_RULES: readonly AntiSwallowRule[] = [
  { pattern: /(?:加\s*)?(?:微\s*信|v\s*信|vx|wx|威\s*信|加\s*v|加\s*我\s*微)/gi, label: '站外微信号引流词', replacement: '看主页置顶说明' },
  { pattern: /(?:留\s*个?\s*)?(?:手\s*机\s*号|电\s*话\s*号?|联\s*系\s*电\s*话)/gi, label: '公开索要手机号', replacement: '私信留个称呼' },
  { pattern: /1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}/g, label: '疑似手机号原文', replacement: '主页联系方式' },
  { pattern: /二\s*维\s*码|扫\s*码\s*加/gi, label: '二维码引流词', replacement: '主页指引' },
  { pattern: /私\s*聊\s*发\s*微|私\s*信\s*发\s*v/gi, label: '私聊导流高危词', replacement: '已私你详情' },
];

export function checkAndSanitizeAntiSwallow(text: string): {
  readonly passed: boolean;
  readonly hits: readonly string[];
  readonly sanitizedText: string;
} {
  const hits: string[] = [];
  let sanitized = text;
  for (const rule of ANTI_SWALLOW_RULES) {
    if (rule.pattern.test(sanitized)) {
      hits.push(rule.label);
      sanitized = sanitized.replace(rule.pattern, rule.replacement);
    }
    rule.pattern.lastIndex = 0;
  }
  return {
    passed: hits.length === 0,
    hits,
    sanitizedText: sanitized,
  };
}
```

### 3.4 幂等去重指纹与 7 天昵称软归因匹配

- **拟新增文件**：`packages/core-domains/src/comment-mining/domain/dedup.ts`、`packages/core-domains/src/comment-mining/domain/nickname-match.ts`

```ts
// [拟议代码] packages/core-domains/src/comment-mining/domain/nickname-match.ts
/** 去除 Emoji、空白与标点，保留中文/字母/数字供 7 天软归因匹配 */
export function normalizeNickname(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

export function computeNicknameSimilarity(aRaw: string, bRaw: string): number {
  const a = normalizeNickname(aRaw);
  const b = normalizeNickname(bRaw);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = (s: string) => {
    const map = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      map.set(g, (map.get(g) ?? 0) + 1);
    }
    return map;
  };
  const mapA = bigrams(a);
  const mapB = bigrams(b);
  let overlap = 0;
  for (const [g, countA] of mapA.entries()) {
    const countB = mapB.get(g) ?? 0;
    overlap += Math.min(countA, countB);
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}
```

---

## 4. 核心编排服务（预检最前置 + 异步结算发卡 + 944 契约扩展 + 15s 预填通道）

- **拟新增/修改文件**：
  - `packages/core-domains/src/comment-mining/services/comment-mining.service.ts`
  - `packages/core-domains/src/lead/ports.ts` & `lead-ingest.service.ts`（扩展 `initialStatus` 与 `appendTouchpointToLead`）
  - `apps/api/src/modules/desktop/desktop-wss-handlers.ts`（`comments.scan` 延迟 Turn 唤醒；`comments.prefill_reply` 发布 `RedisKeys.desktopExecDoneChannel`）
  - `apps/job-worker/src/handlers/comment-scan-settled.handler.ts`（结算落盘 + 925 D-03 写入 `a2ui/surface` + `signalTurn` + 946 `finalizeCommentPatrolRun`）
- **评审重点**：
  1. 严格执行 `域名/视频号边界 -> 门店冻结 -> 零设备冷启动判定(仅 MANUAL) -> 套餐频次预检(排除 FAILED) -> 余额只读预检(>=50点) -> DesktopSlotSelector(purpose='comment_scan') 选槽` 顺序（BR-04 / 修复 F-06）；
  2. 租户级短锁串行防并发穿透 `TRIAL`/日配额；
  3. 结算期事务外完成 AI 与 980 I/O（遵守 `01-architecture.md` 事务外 I/O 铁律），再入短事务落盘；
  4. 所有评论入 944 显式传 `autoHandoff: false`，缺失 `externalAccountId` 时用 `contactNote` 兜底（修复 F-02）；
  5. `TRIAL` 锁定态在 DTO 渲染与入池校验时结合租户**当前实时套餐**动态计算，升级后自动解锁，锁定态服务端置空话术并脱敏昵称（修复 F-07）。

```ts
// [拟议代码] packages/core-domains/src/comment-mining/services/comment-mining.service.ts（核心主干）
export async function precheckAndDispatchScan(
  deps: CommentMiningDeps,
  ctx: TenantContext,
  input: DispatchCommentScanInput,
): Promise<DispatchCommentScanResult> {
  // 1. 域名白名单与视频号平台边界校验
  const target = validateCommentScanTarget(input);
  if (!target.ok) {
    return { status: 'REJECTED', code: target.code, messageZh: target.messageZh };
  }

  // 2. 门店冻结检查 + 零设备冷启动判定（轻量只读，不选具体槽位）
  const slotSnapshot = await deps.slotSelector.listEnrichedSlots(ctx);
  if (slotSnapshot.storeFrozen) {
    return { status: 'REJECTED', code: 'STORE_FROZEN', messageZh: '当前门店已停用，无法发起评论区巡检' };
  }
  if (slotSnapshot.deviceCount === 0 && input.triggerSource === 'MANUAL') {
    return { status: 'COLD_START_DEMO', demoCard: await buildIndustryDemoCard(deps, ctx) };
  }

  // 3. 租户级短锁保护：套餐配额预检(排除 FAILED) + 积分只读余额预检(>=50) 严格先于选槽（BR-04）
  return deps.lock.withLock(
    `ls:${ctx.tenantId}:comment_mining:quota_lock`,
    5000,
    async () => {
      const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
      const policy = COMMENT_MINING_PLAN_QUOTAS[planCode];
      const usedCount = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        commentMiningRepository.countQuotaUsage(tx, ctx.tenantId, {
          mode: input.mode,
          sinceUtc: policy.period === 'LIFETIME' ? null : startOfChinaTodayUtc(),
          excludeStatuses: ['FAILED'],
        }),
      );
      const quota = evaluateScanQuota({ planCode, mode: input.mode, usedCount });
      if (!quota.allowed) {
        return {
          status: 'QUOTA_BLOCKED',
          reasonZh: quota.reasonZh,
          suggestUpgrade: quota.suggestUpgrade,
        };
      }

      const credit = await deps.creditQueryPort.getAvailablePoints(ctx.tenantId);
      if (credit.availablePoints < PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS) {
        return {
          status: 'INSUFFICIENT_CREDITS',
          availablePoints: credit.availablePoints,
          requiredMinPoints: PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS,
        };
      }

      // 4. 配额与余额均通过后再选槽，避免用户先修设备再被额度/余额二次打断
      const slotResult = await deps.slotSelector.selectSlot(ctx, {
        purpose: 'comment_scan',
        preferredPlatform: target.platform,
        explicitSlotId: input.slotId,
        allowOffline: input.triggerSource === 'ROUTINE',
      });
      if (!slotResult.matched) {
        return { status: 'REJECTED', code: slotResult.gapReason, messageZh: slotResult.messageZh };
      }

      // 5. 全部门禁通过，写入 RUNNING 批次并派发桌面端只读任务（0 额外工具费）
      const batchId = IdFactory.commentScanBatch();
      const maxComments = Math.min(input.maxComments ?? quota.maxComments, quota.maxComments);
      const dispatch = await deps.desktopDispatcher.dispatchCommentAction(ctx, {
        slotId: slotResult.slotId,
        actionCode: 'comments.scan',
        allowOffline: input.triggerSource === 'ROUTINE',
        args: {
          batchId,
          platform: target.platform,
          mode: input.mode,
          workUrl: target.normalizedUrl,
          maxComments,
        },
      });
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        commentMiningRepository.insertBatch(tx, ctx.tenantId, {
          id: batchId,
          storeId: slotResult.effectiveStoreId ?? ctx.storeId!,
          mode: input.mode,
          platform: target.platform,
          workUrl: target.normalizedUrl,
          desktopExecutionId: dispatch.desktopExecutionId,
          routineId: input.routineId ?? null,
          routineRunId: input.routineRunId ?? null,
          triggerSource: input.triggerSource,
          status: 'RUNNING',
          quotaPlanCode: planCode,
          createdByUserId: ctx.userId ?? null,
        }),
      );
      return { status: 'DISPATCHED', batchId, desktopExecutionId: dispatch.desktopExecutionId, slot: slotResult };
    },
  );
}
```

### 4.1 944 `LeadIngestPort` 扩展与 `comments.prefill_reply` 15s pubsub 通道示意

```ts
// [拟议代码] packages/core-domains/src/lead/ports.ts（增量扩展）
export interface AppendTouchpointToLeadInput {
  readonly leadId: LeadId;
  readonly idempotencyKey: string;
  readonly sourceChannel: 'SOCIAL_COMMENT';
  readonly attributionMode: 'SOFT';
  readonly sourceObjectType?: string | null;
  readonly sourceObjectId?: string | null;
  readonly sourceObjectName?: string | null;
  readonly intentTag?: string | null;
  readonly touchedAt?: Date;
  readonly metadata?: Record<string, unknown>;
}

// IngestLeadInput 新增：
// readonly initialStatus?: 'NEW' | 'CONTACTING';
// LeadIngestPort 新增：
// appendTouchpointToLead(tx: TenantTx, tenantId: TenantId, input: AppendTouchpointToLeadInput): Promise<{ readonly isIdempotentReplay: boolean; readonly touchpointId: string }>;
```

```ts
// [拟议代码] apps/api/src/modules/comment-mining/prefill-wait.ts（15s 同步等待零轮询）
export async function dispatchAndWaitPrefillReply(
  deps: PrefillWaitDeps,
  ctx: TenantContext,
  args: CommentsPrefillArgs & { readonly slotId: DesktopSlotId },
): Promise<{ readonly prefilled: boolean; readonly fallbackReasonZh?: string }> {
  const executionId = IdFactory.desktopExecution();
  const channel = RedisKeys.desktopExecDoneChannel(ctx.tenantId, executionId);
  const sub = deps.createPubSubClient();
  try {
    // 先订阅再下发 WSS，杜绝桌面端极速回包导致丢消息
    await sub.subscribe(channel);
    const waitPromise = new Promise<{ prefilled: boolean; fallbackReasonZh?: string }>((resolve) => {
      const timer = setTimeout(() => {
        resolve({ prefilled: false, fallbackReasonZh: '桌面端响应超时（15 秒），已自动复制话术供手动粘贴' });
      }, 15_000);
      sub.once('message', (_ch, raw) => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(raw) as { prefilled?: boolean; fallbackReasonZh?: string };
          resolve({ prefilled: Boolean(parsed.prefilled), fallbackReasonZh: parsed.fallbackReasonZh });
        } catch {
          resolve({ prefilled: false, fallbackReasonZh: '桌面端回执解析失败，已自动复制话术' });
        }
      });
    });
    await deps.desktopDispatcher.dispatchPrefillAction(ctx, { executionId, slotId: args.slotId, args });
    return await waitPromise;
  } finally {
    await sub.unsubscribe(channel).catch(() => undefined);
    sub.disconnect();
  }
}
```

---

## 5. 桌面端 Driver 安全边界设计

- **拟新增文件**：`apps/desktop-agent/src/drivers/comments-scan.driver.ts`、`apps/desktop-agent/src/drivers/comments-prefill-reply.driver.ts`
- **评审重点**：
  1. `comments.scan` 遇风控立即停手并返回已抓取样本（`riskCircuitOpen: true`），绝不抛错丢弃数据；
  2. `comments.prefill_reply` 代码物理不包含任何 submit/send 点击操作，失败安全返回 `prefilled: false` 触发前端轻路径回退。

```ts
// [拟议代码] apps/desktop-agent/src/drivers/comments-prefill-reply.driver.ts（安全边界核心）
import type { DesktopActionDriver } from './types.js';

export interface CommentsPrefillArgs {
  readonly platform: 'douyin' | 'xiaohongshu' | 'wechat_channels' | 'zhihu';
  readonly targetCommentUrl: string;
  readonly authorNickname: string;
  readonly commentSnippet: string;
  readonly replyText: string;
}

export interface CommentsPrefillOutput {
  readonly prefilled: boolean;
  readonly fallbackReasonZh?: string;
}

export const commentsPrefillReplyDriver: DesktopActionDriver<CommentsPrefillArgs, CommentsPrefillOutput> = {
  actionCode: 'comments.prefill_reply',
  scope: 'BROWSER_SLOT',
  async execute(ctx, args) {
    const page = ctx.page;
    if (!page || !page.fill) {
      return {
        summary: '当前桌面端页面上下文不可用，已回退为复制话术',
        data: { prefilled: false, fallbackReasonZh: '桌面端页面上下文不可用，已自动复制话术' },
        evidenceFileIds: [],
      };
    }
    try {
      await ctx.reportProgress('RUNNING', '正在打开评论页并定位目标评论');
      await page.goto(args.targetCommentUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      const located = await locateAndOpenReplyBox(page, args.platform, args.authorNickname, args.commentSnippet);
      if (!located.ok) {
        return {
          summary: '未能定位目标评论，已回退轻路径',
          data: { prefilled: false, fallbackReasonZh: located.reasonZh },
          evidenceFileIds: [],
        };
      }
      // 严守 BR-01 红线：仅填充草稿输入框，严禁存在任何发送按钮定位或点击调用
      await page.fill(located.inputSelector, args.replyText);
      return {
        summary: '已为您定位评论并填入草稿，请肉眼核对后手动点击发送',
        data: { prefilled: true },
        evidenceFileIds: [],
      };
    } catch {
      return {
        summary: '桌面端定位异常，已自动回退轻路径',
        data: { prefilled: false, fallbackReasonZh: '页面结构变化或网络波动，已自动复制话术供手动粘贴' },
        evidenceFileIds: [],
      };
    }
  },
};
```

---

## 6. 审查问题清单（已复核关闭状态）

1. **多租户与门店边界**：`comment_scan_batches` / `comment_lead_items` 所有查询全部经 `createTenantScope(tx, tenantId)` 或 `tenantWhere` 执行，`ENTERPRISE` 按 IP 属地分派门店时严格过滤当前 `tenant_id` 下 `status = 'ACTIVE'` 的非冻结门店。
2. **配额计次口径**：已明确落入主方案——`countQuotaUsage` 排除 `status = 'FAILED'`，保留 `RUNNING` / `COMPLETED` / `PARTIAL_RISK`；`job-worker` 定时回收超过 10 分钟未结算的 `RUNNING` 批次为 `FAILED`。
3. **A2UI 防漂移**：`CommentLeadRadarCard` 外链使用经 `isSafeExternalHttpUrl` 校验的原生 `<a target="_blank" rel="noopener noreferrer" aria-label={...}>` 并具备 `focus-visible` 焦点环，满足 U8 零 `window.open` 门禁；`LeadCenterPage.tsx` 顶栏视角胶囊全部使用 `@lingshu/ui` 原语封装。
4. **事务外 I/O**：`settleScanBatch` 中批量 AI 分级、话术生成与 980 合规检查全部在数据库事务之外完成，仅最终落盘 `comment_lead_items` 与更新批次状态进入短事务，无长事务风险。
