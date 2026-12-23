# Feature 930 供评审代码设计附录（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 有效需求来源：[PRD v1.4](../spec/PRD.md) | 风险分级：**L4**
> **声明**：本文档中的所有代码均为**设计示意（拟议代码 / 局部 diff）**，用于方案评审核查架构边界、并发/幂等/权限与不变量正确性，**尚未写入生产源码、未运行测试**。

---

## 1. 核心数据表 Schema 与索引设计（T1/T2 仓储目录规范）

- **拟新增文件**：
  - `packages/db/src/schema/wecom.ts`（拟议代码）
  - `packages/db/src/repositories/wecom-{connection,channel-entry,identity,session,message}.repository.ts`（全部 `wecom` 仓储落在 `@lingshu/db` 以满足 T1/T2 静态门禁，租户方法强制 `tx: TenantTx` + 必填 `tenantId: TenantId`，跨租户 `*Platform` 方法强制 `tx: PlatformTx`）
- **评审重点**：
  1. 严守零物理外键（无 `.references()` / `FOREIGN KEY`），所有逻辑外键均建索引；
  2. `wecom_connections` 同时建 `UNIQUE (corp_id)` 与 `UNIQUE (tenant_id)` 激活态部分唯一索引（P1-5），Webhook 反查仅返回最小列集；
  3. `wecom_contact_identities` 补齐 `(tenant_id, connection_id, kf_external_userid)` 与 `(tenant_id, connection_id, contact_external_userid)` 部分唯一索引（P1-2），配合 `ON CONFLICT DO UPDATE` 防 `23505`；
  4. `wecom_sessions` 静音扫描索引改为 `(muted_until, id) WHERE muted_until IS NOT NULL`（P1-7）；`wecom_messages` 增建未回复客户消息部分索引（P1-7）。

```ts
// 拟议代码：packages/db/src/schema/wecom.ts（核心表骨架，迁移 SQL 须为每表与每列补齐中文 COMMENT 与 RLS）
import { sql } from 'drizzle-orm';
import {
  boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  LeadId, StoreId, TenantId,
  WecomChannelEntryId, WecomConnectMode, WecomConnectionId,
  WecomContactIdentityId, WecomKfAccountId, WecomMessageId,
  WecomSessionHostState, WecomSessionId,
} from '@lingshu/shared';

export const wecomConnections = pgTable(
  'wecom_connections',
  {
    id: text('id').$type<WecomConnectionId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectMode: text('connect_mode').$type<WecomConnectMode>().notNull().default('SELF_BUILT'),
    corpId: text('corp_id').notNull(),
    corpName: text('corp_name').notNull(),
    agentId: integer('agent_id').notNull(),
    /** 经 @lingshu/shared credential-cipher AES-256-GCM 加密的 { corpSecret, callbackToken, encodingAesKey, kfSecret? } */
    encryptedCredentials: text('encrypted_credentials').notNull(),
    keyVersion: text('key_version').notNull(),
    status: text('status').$type<'ACTIVE' | 'DISCONNECTED' | 'ERROR'>().notNull().default('ACTIVE'),
    probeResultJson: jsonb('probe_result_json').$type<Record<string, unknown>>().notNull().default({}),
    configVersion: integer('config_version').notNull().default(1),
    tagPolicyJson: jsonb('tag_policy_json').$type<TagPolicy>().notNull(),
    welcomeTemplateText: text('welcome_template_text').notNull().default(''),
    customHandoffKeywordsJson: jsonb('custom_handoff_keywords_json').$type<string[]>().notNull().default([]),
    tagSyncWarning: text('tag_sync_warning'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // 免登录回调核心防线：激活态 corpId 全平台唯一，杜绝串租（INV-03）
    uniqueIndex('uq_wecom_connections_active_corp')
      .on(t.corpId)
      .where(sql`${t.status} = 'ACTIVE' AND ${t.deletedAt} IS NULL`),
    // 单租户单活防线：杜绝同租户并发双活连接（P1-5）
    uniqueIndex('uq_wecom_connections_active_tenant')
      .on(t.tenantId)
      .where(sql`${t.status} = 'ACTIVE' AND ${t.deletedAt} IS NULL`),
    index('idx_wecom_connections_tenant_status').on(t.tenantId, t.status),
  ],
);

export const wecomContactIdentities = pgTable(
  'wecom_contact_identities',
  {
    id: text('id').$type<WecomContactIdentityId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').notNull(),
    unionid: text('unionid'),
    kfExternalUserId: text('kf_external_userid'),
    contactExternalUserId: text('contact_external_userid'),
    nickname: text('nickname').notNull().default('微信客户'),
    avatarUrl: text('avatar_url'),
    followWecomUserId: text('follow_wecom_userid'),
    /** 逻辑外键 → leads.id（经 944 LeadIngestPort 返回，严禁直查 leads 表） */
    leadId: text('lead_id').$type<LeadId>(),
    /** 纯微信客服阶段已产出高意向但尚未加好友，待加好友按 unionid 合并时唤醒任务，布尔位仅用作 UI 投影，不作为去重依据 */
    pendingTagSync: boolean('pending_tag_sync').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_identity_tenant_unionid')
      .on(t.tenantId, t.connectionId, t.unionid)
      .where(sql`${t.unionid} IS NOT NULL`),
    uniqueIndex('uq_wecom_identity_tenant_kf_ext')
      .on(t.tenantId, t.connectionId, t.kfExternalUserId)
      .where(sql`${t.kfExternalUserId} IS NOT NULL`),
    uniqueIndex('uq_wecom_identity_tenant_contact_ext')
      .on(t.tenantId, t.connectionId, t.contactExternalUserId)
      .where(sql`${t.contactExternalUserId} IS NOT NULL`),
    index('idx_wecom_identity_tenant_lead').on(t.tenantId, t.leadId),
  ],
);

export const wecomSessions = pgTable(
  'wecom_sessions',
  {
    id: text('id').$type<WecomSessionId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').notNull(),
    sessionKind: text('session_kind').$type<'KF_CHAT' | 'CONTACT_WELCOME'>().notNull(),
    kfAccountId: text('kf_account_id').$type<WecomKfAccountId>(),
    channelEntryId: text('channel_entry_id').$type<WecomChannelEntryId>(),
    contactIdentityId: text('contact_identity_id').$type<WecomContactIdentityId>().notNull(),
    leadId: text('lead_id').$type<LeadId>(),
    storeId: text('store_id').$type<StoreId>().notNull(),
    hostState: text('host_state').$type<WecomSessionHostState>().notNull().default('AI_HOSTED'),
    officialServiceState: integer('official_service_state').notNull().default(1),
    officialSyncPending: boolean('official_sync_pending').notNull().default(false),
    assignedServicerWecomUserId: text('assigned_servicer_wecom_userid'),
    windowExpiresAt: timestamp('window_expires_at', { withTimezone: true }),
    windowSentCount: integer('window_sent_count').notNull().default(0),
    aiDisclosureSent: boolean('ai_disclosure_sent').notNull().default(false),
    mutedUntil: timestamp('muted_until', { withTimezone: true }),
    muteReason: text('mute_reason'),
    muteRemindSentAt: timestamp('mute_remind_sent_at', { withTimezone: true }),
    /** 每次静音/顺延/交回递增，用于防抖回查与并发乐观锁 */
    muteVersion: integer('mute_version').notNull().default(0),
    suggestedReplyText: text('suggested_reply_text'),
    lastMessagePreview: text('last_message_preview').notNull().default(''),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_sessions_kf_contact')
      .on(t.tenantId, t.kfAccountId, t.contactIdentityId)
      .where(sql`${t.sessionKind} = 'KF_CHAT'`),
    index('idx_wecom_sessions_tenant_state_last').on(t.tenantId, t.hostState, t.lastMessageAt),
    index('idx_wecom_sessions_tenant_store_last').on(t.tenantId, t.storeId, t.lastMessageAt),
    // 跨租户分页扫表友好索引（P1-7：前导列 muted_until + id 支撑稳定分页 LIMIT 100）
    index('idx_wecom_sessions_muted_until_id')
      .on(t.mutedUntil, t.id)
      .where(sql`${t.mutedUntil} IS NOT NULL`),
  ],
);

export const wecomMessages = pgTable(
  'wecom_messages',
  {
    id: text('id').$type<WecomMessageId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    sessionId: text('session_id').$type<WecomSessionId>().notNull(),
    wecomMsgId: text('wecom_msg_id'),
    /** 3=客户消息, 4=事件(enter_session), 5=员工原生回复, 99=灵枢AI或欢迎语系统发出 */
    origin: integer('origin').notNull(),
    direction: text('direction').$type<'INBOUND' | 'OUTBOUND' | 'SYSTEM'>().notNull(),
    msgType: text('msg_type').notNull(),
    contentText: text('content_text').notNull().default(''),
    mediaMetaJson: jsonb('media_meta_json').$type<Record<string, unknown>>(),
    aiCitationsJson: jsonb('ai_citations_json').$type<Array<{ kind: 'KB' | 'ASSET'; id: string; title: string }>>(),
    syncBadgesJson: jsonb('sync_badges_json').$type<string[]>(),
    repliedByDebounceSeq: integer('replied_by_debounce_seq'),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_messages_tenant_wecom_msgid')
      .on(t.tenantId, t.wecomMsgId)
      .where(sql`${t.wecomMsgId} IS NOT NULL`),
    index('idx_wecom_messages_tenant_session_sent').on(t.tenantId, t.sessionId, t.sentAt),
    // 未回复客户消息部分索引（P1-7：单批防抖快速拉取 LIMIT 10）
    index('idx_wecom_messages_unreplied_customer')
      .on(t.tenantId, t.sessionId, t.sentAt)
      .where(sql`${t.origin} = 3 AND ${t.repliedByDebounceSeq} IS NULL`),
  ],
);
```

---

## 2. 944 线索域端口扩展（CHG-04，P0-7 / P1-4 / P2-3）

- **修改文件**：
  - `packages/core-domains/src/lead/ports.ts`（局部 diff）
  - `packages/core-domains/src/lead/lead-attribution-rule-sync.service.ts`（补齐 `WECOM_PRIVATE` 映射、409 冲突抛错与 `defaultPromisedOffer` 透传）
- **新增文件**：`packages/core-domains/src/lead/lead-enrichment.service.ts`（拟议代码，零引入 `drizzle-orm`，严格复用 `@lingshu/db` `leadRepository`）
- **评审重点**：
  1. 严格遵守 T1/T2 静态门禁：不导入 `drizzle-orm`，调用 `leadRepository.findByIdForUpdate` / `updateEnrichment` / `createActivity`；
  2. 真实列对齐：`IdFactory.leadActivity()`、`activityType: 'NOTE'`、`actorId`、`actorName`、`summary` 全齐；
  3. 明确首期策略：终态跳过，意向单调只升不降（P2-3）。

```ts
// 局部 diff：packages/core-domains/src/lead/lead-attribution-rule-sync.service.ts（P1-4）
 function resolveSourceObjectType(sourceChannel: SoftAttributionSourceChannel): string {
   if (sourceChannel === 'GEO_PAGE') return 'GEO_ANCHOR_PAGE';
   if (sourceChannel === 'VIRAL_CONTENT') return 'VIRAL_WORK';
+  if (sourceChannel === 'WECOM_PRIVATE') return 'WECOM_CHANNEL_ENTRY';
   return 'GEO_SYNDICATE_CONTENT';
 }

 function resolveRuleNamePrefix(sourceChannel: SoftAttributionSourceChannel): string {
+  if (sourceChannel === 'WECOM_PRIVATE') return '企微私域 · ';
   return sourceChannel === 'VIRAL_CONTENT' ? '追爆归因 · ' : 'GEO 归因 · ';
 }
 // 冲突校验：
-if (params.sourceChannel === 'VIRAL_CONTENT') {
+if (params.sourceChannel === 'VIRAL_CONTENT' || params.sourceChannel === 'WECOM_PRIVATE') {
   throw AppError.conflict('归因标识已被其他作品或入口占用，请更换后重试', 'ATTRIBUTION_RULE_CONFLICT');
 }
 // 创建时缺省为 null；更新仅显式提交时覆盖，null 表示清空。
+const offerPatch = params.promisedOffer === undefined ? {} : { defaultPromisedOffer: params.promisedOffer };
```

```ts
// 拟议代码：packages/core-domains/src/lead/lead-enrichment.service.ts（零 drizzle-orm，复用 leadRepository）
import {
  IdFactory,
  type LeadIntentLevel,
  type LeadStatus,
  type TenantContext,
} from '@lingshu/shared';
import { leadRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { EnrichLeadFromAgentInput, EnrichLeadFromAgentResult, LeadEnrichmentPort } from './ports.js';

const TERMINAL_LEAD_STATUSES = new Set<LeadStatus>(['WON', 'LOST', 'INVALID']);
/** 首期策略（P2-3）：意向单调只升不降（A>B>C），避免 AI 误将人工或默认 B 级意向降级 */
const INTENT_RANK: Readonly<Record<LeadIntentLevel, number>> = { A: 3, B: 2, C: 1 };

export function createLeadEnrichmentService(db: LingShuDb): LeadEnrichmentPort {
  return {
    async enrichLeadFromAgent(
      ctx: TenantContext,
      input: EnrichLeadFromAgentInput,
    ): Promise<EnrichLeadFromAgentResult> {
      return withTenantTransaction(db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findByIdForUpdate(tx, ctx.tenantId, input.leadId);
        if (!lead) return { updated: false, skippedReason: 'NOT_FOUND' };
        if (TERMINAL_LEAD_STATUSES.has(lead.status)) {
          return { updated: false, skippedReason: 'TERMINAL_STATUS', effectiveIntentLevel: lead.intentLevel };
        }

        let nextIntentLevel = lead.intentLevel;
        if (input.intentLevel && INTENT_RANK[input.intentLevel] > INTENT_RANK[lead.intentLevel]) {
          nextIntentLevel = input.intentLevel;
        }

        const nextIntentTag = input.intentTag?.trim() || lead.lastTouchIntentTag;
        const nextFollowUpAt = input.nextFollowUpAt ?? lead.nextFollowUpAt;
        const changed =
          nextIntentLevel !== lead.intentLevel ||
          nextIntentTag !== lead.lastTouchIntentTag ||
          nextFollowUpAt?.getTime() !== lead.nextFollowUpAt?.getTime();

        if (!changed) {
          return { updated: false, skippedReason: 'NO_EFFECTIVE_CHANGE', effectiveIntentLevel: lead.intentLevel };
        }

        await leadRepository.updateById(tx, ctx.tenantId, input.leadId, {
          intentLevel: nextIntentLevel,
          lastTouchIntentTag: nextIntentTag,
          nextFollowUpAt,
        });

        await leadRepository.createActivity(tx, ctx.tenantId, {
          id: IdFactory.leadActivity(),
          leadId: input.leadId,
          activityType: 'NOTE',
          actorType: 'AGENT',
          actorId: 'agent:wecom_host',
          actorName: '私域 AI 接待助手',
          summary: input.summaryNote ?? `AI 私域接待更新线索意向为 ${nextIntentLevel}`,
          payloadJson: { source: 'wecom_kf', intentLevel: nextIntentLevel, intentTag: nextIntentTag },
        });

        return { updated: true, effectiveIntentLevel: nextIntentLevel };
      });
    },
  };
}
```

---

## 3. 双通道回调、3 秒防抖、`.amr` 沙箱与静音状态机骨架（P0-4 / P0-5 / P0-6 / P1-1 / P1-7 / P1-8）

- **拟新增文件**：
  - `packages/core-domains/src/wecom/services/wecom-kf-sync.service.ts`
  - `packages/core-domains/src/wecom/services/wecom-session-host.service.ts`
  - `packages/core-domains/src/wecom/services/wecom-handoff-mute.service.ts`
  - `packages/core-domains/src/wecom/services/wecom-audio-transcoder.ts`
- **评审重点**：
  1. `sync_msg` 显式 `autoRenew: true` + Redis 脏标记 `GETDEL` 补拉 + 页内按 `(send_time ASC, wecom_msg_id ASC)` 排序并先聚合 `origin=4/5` 再决定 `origin=3` 防抖（P0-6）；
  2. 首次调 956 多模态/LLM 前完成父 `MeteringService.estimateAndHold`（`meterKey: 'wecom.kf_reply'`），所有子调用挂 `AGGREGATE_TO_PARENT`（P1-1）；
  3. 每条 `kf/send_msg` 前短事务复核 `muteVersion` 与 `windowSentCount < 5`，主文本发前额外校验 Redis `currentSeq === expectedSeq`，主文本发出立即原子落库并标记 `replied_by_debounce_seq`，任务配置 `attempts: 1`（P0-5）；
  4. `sweepMuteExpiryBatch` 加系统锁 + `LIMIT 100` + 有界并发（5）+ 单会话短锁 + 版本冲突反向补偿切回 `3/2`（P0-4 / P1-7）；
  5. `ffmpeg` 补齐 `-protocol_whitelist file -threads 1 -max_alloc 134217728` 与 `killSignal: 'SIGKILL'`（P1-8）。

```ts
// 拟议代码：wecom-kf-sync.service.ts（acquire + autoRenew + 放锁后复检 dirtyKey 闭合 Lost Wakeup，P0-6 / R2-P1-1 / R2-P1-2）
export async function syncWecomKfMessages(
  deps: WecomKfSyncDeps,
  ctx: TenantContext,
  input: { readonly openKfId: string; readonly token: string },
): Promise<void> {
  const dirtyKey = RedisKeys.tenant(ctx.tenantId, 'wecom', `kf-sync-dirty:${input.openKfId}`);

  // 严格遵循 packages/redis/src/lock.ts：使用 acquire({ target })，避免 withLock 抢锁失败直接 throw 409
  const lease = await deps.lock.acquire({
    target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:kf-sync:${input.openKfId}` },
    ttlMs: 30_000,
    autoRenew: true,
    maxDurationMs: 120_000,
  });

  if (!lease) {
    // 抢锁失败不盲目退避，记录最新 token 交由持锁方补拉
    await deps.redis.set(dirtyKey, input.token, 'EX', 600);
    return;
  }

  try {
    let currentToken: string | null = input.token;
    while (currentToken) {
      let hasMore = true;
      while (hasMore) {
        await lease.checkpoint('remote');
        // 严格经 withTenantTransaction 传入 TenantTx（杜绝裸传 deps.db 触发租户守卫熔断）
        const kfAccount = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          deps.kfRepo.findByOpenKfId(tx, ctx.tenantId, input.openKfId),
        );
        if (!kfAccount) return;

        const page = await deps.gateway.syncKfMessages(ctx.tenantId, {
          openKfId: input.openKfId,
          cursor: kfAccount.syncCursor ?? undefined,
          token: currentToken,
        });

        const sorted = [...page.msgList].sort(
          (a, b) => a.sendTime - b.sendTime || a.msgId.localeCompare(b.msgId),
        );
        await processSyncedPageInTx(deps, ctx, kfAccount, sorted, page.nextCursor);
        hasMore = page.hasMore === 1;
      }
      currentToken = await deps.redis.getdel(dirtyKey);
    }
  } finally {
    await lease.release();
  }

  // 闭合 getdel → release 间的 Lost Wakeup 窗口：释放锁后再探一次 dirtyKey，非空则补投一次同步任务
  const tailToken = await deps.redis.get(dirtyKey);
  if (tailToken) {
    await deps.realtimeQueue.enqueue('wecom.kf_sync_msg', {
      tenantId: ctx.tenantId,
      openKfId: input.openKfId,
      token: tailToken,
    });
  }
}
```

```ts
// 拟议代码：wecom-session-host.service.ts（多模态入父 Hold + 逐条外发短事务校验，P0-5 / P1-1）
export async function handleDebouncedKfReply(
  deps: WecomSessionHostDeps,
  ctx: TenantContext,
  job: { readonly sessionId: WecomSessionId; readonly expectedSeq: number },
): Promise<void> {
  const debounceKey = RedisKeys.tenant(ctx.tenantId, 'wecom', `debounce:${job.sessionId}`);
  if (Number((await deps.redis.get(debounceKey)) ?? '0') !== job.expectedSeq) return;

  const snapshot = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const session = await deps.sessionRepo.lockById(tx, ctx.tenantId, job.sessionId);
    if (!session) return null;
    const isMuted = session.mutedUntil !== null && session.mutedUntil > deps.clock.now();
    if (session.hostState !== 'AI_HOSTED' || isMuted) return { blockedByMute: true as const };

    // 走未回复部分索引，单批上限 10 条
    const pendingMessages = await deps.messageRepo.listUnrepliedCustomerMessages(tx, ctx.tenantId, job.sessionId, 10);
    if (pendingMessages.length === 0) return null;
    return { blockedByMute: false as const, session, pendingMessages };
  });
  if (!snapshot || snapshot.blockedByMute) return;

  // 1. 0 积分前置：纯非支持类型降级 + 纯文本 L0/自定义词拦截 + 本地 ffmpeg 沙箱转码/图片 ≤5MB 校验
  const prep = await prepareInboundMediaAndCheckPlainL0(deps, ctx, snapshot);
  if (prep.action === 'FALLBACK_COPY_06') {
    await sendGuardedMessageBatch(deps, ctx, snapshot.session, job.expectedSeq, [{ msgType: 'text', text: COPY_06_FALLBACK }]);
    return;
  }
  if (prep.action === 'HANDOFF') {
    await deps.handoffMuteService.triggerHandoffToHuman(ctx, { sessionId: snapshot.session.id, reason: prep.reason, triggerSource: 'KEYWORD_L0' });
    return;
  }

  // 2. 首次调 956 模型前，统一经 MeteringService.estimateAndHold 预冻结父单（含冻结/订阅校验与 -50 透支）
  const entitlements = getWecomPlanEntitlements(snapshot.planCode);
  let hold: EstimateAndHoldResult;
  try {
    hold = await deps.meteringService.estimateAndHold(ctx, {
      meterKey: 'wecom.kf_reply',
      estimatedUsage: prep.estimatedUsage,
      idempotencyKey: `wecom:kf-reply:${snapshot.session.id}:${job.expectedSeq}`,
      allowOverdraft: entitlements.allowEmergencyOverdraft,
      overdraftLimitPoints: entitlements.emergencyOverdraftLimitPoints, // 50
      ttlSeconds: 180,
    });
  } catch (err) {
    // 余额触及 -50 / 账户冻结 / 非活跃订阅 → 不丢单，直接转人工
    await deps.handoffMuteService.triggerHandoffToHuman(ctx, {
      sessionId: snapshot.session.id,
      reason: '算力余额触及私域应急底线或账户受限，已转人工接管',
      triggerSource: 'CREDIT_EXHAUSTED',
    });
    return;
  }

  // 3. 所有 956 图片/ASR/LLM 子调用均挂 billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId: hold.holdId }
  const aiOut = await runMultimodalAndLlmWithAggregation(deps, ctx, snapshot, prep, hold);
  if (aiOut.handoffReason) {
    await deps.handoffMuteService.triggerHandoffToHuman(ctx, { sessionId: snapshot.session.id, reason: aiOut.handoffReason, triggerSource: 'AI_OR_COMPLIANCE' });
    await settleWecomAggregatedHold(deps, ctx, hold, aiOut.usageSummary);
    return;
  }

  // 4. 外发前防抢话与防双发门禁（P0-5）：
  //    a) 主文本发前复核 Redis currentSeq === expectedSeq（若 LLM 期间客户又补发新消息则放弃外发）
  //    b) 每条 kf/send_msg 前在短事务校验 hostState === 'AI_HOSTED' && !isMuted && muteVersion === snapshot.muteVersion && windowSentCount < 5
  //    c) 主文本成功发出后立即在短事务原子落库出站消息、window_sent_count += 1、ai_disclosure_sent = true、标记 replied_by_debounce_seq = expectedSeq
  //    d) 附发 932 实拍图（走 COS → media/upload）或顾问活码逐条 best-effort 发送；捕获发送超时 UNKNOWN 不抛出重试（队列 attempts: 1）
  await sendGuardedMessageBatch(deps, ctx, snapshot.session, job.expectedSeq, aiOut.outboundMessages);

  // 5. 978 聚合结算（透传 capOverdraftAtLimit: true 严守 -50 与第三会计恒等式）
  await settleWecomAggregatedHold(deps, ctx, hold, aiOut.usageSummary);

  // 主文本落库事务中已登记 WAIT_SETTLE，漏通知由扫描从结算流水恢复。
  await deps.actionJobs.releaseAfterSettlement(ctx.tenantId, snapshot.session.id, job.expectedSeq);
}
```

```ts
// 拟议代码：wecom-audio-transcoder.ts（.amr → .wav 完整沙箱参数，对齐 viral-video-render.handler.ts，P1-8）
export async function transcodeAmrToWavSafely(
  deps: { readonly ffmpegBin: string; readonly execFileFn: typeof execFile },
  input: { readonly amrBuffer: Buffer; readonly durationSeconds?: number },
): Promise<{ readonly ok: true; readonly wavBuffer: Buffer } | { readonly ok: false; readonly reason: string }> {
  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_DURATION_SEC = 60;
  const TIMEOUT_MS = 10_000;

  if (input.amrBuffer.byteLength > MAX_BYTES) return { ok: false, reason: 'AMR_SIZE_EXCEEDED' };
  if (input.durationSeconds !== undefined && input.durationSeconds > MAX_DURATION_SEC) {
    return { ok: false, reason: 'AMR_DURATION_EXCEEDED' };
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ls-wecom-amr-'));
  const inPath = path.join(tmpDir, 'in.amr');
  const outPath = path.join(tmpDir, 'out.wav');
  try {
    await writeFile(inPath, input.amrBuffer);
    await deps.execFileFn(
      deps.ffmpegBin,
      [
        '-y',
        '-protocol_whitelist', 'file',
        '-threads', '1',
        '-max_alloc', '134217728',
        '-i', inPath,
        '-ar', '16000',
        '-ac', '1',
        '-f', 'wav',
        outPath,
      ],
      { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' },
    );
    const wavBuffer = await readFile(outPath);
    return { ok: true, wavBuffer };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'FFMPEG_FAILED' };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
```

```ts
// 拟议代码：wecom-handoff-mute.service.ts（系统锁 autoRenew + PlatformTx/TenantTx 严格隔离 + 并发冲突反向补偿，P0-4 / R2-P1-1 / R2-P1-2）
export async function sweepMuteExpiryBatch(deps: WecomMuteSweepDeps, now: Date): Promise<void> {
  const sweepLease = await deps.lock.acquire({
    target: { scope: 'system', resource: 'wecom:mute-expiry-sweep' },
    ttlMs: 45_000,
    autoRenew: true,
    maxDurationMs: 120_000,
  });
  if (!sweepLease) return;

  try {
    // A. 到期前 15 分钟提醒（PlatformTx 分页 LIMIT 100 + 单条 try/catch 隔离）
    const remindTargets = await withPlatformAdminTransaction(deps.db, (tx) =>
      deps.sessionRepo.listPendingMuteRemindersPlatform(tx, now, 15 * 60_000, 100),
    );
    await runWithBoundedConcurrency(remindTargets, 5, async (item) => {
      try {
        const marked = await withTenantTransaction(deps.db, item.tenantId, (tx) =>
          deps.sessionRepo.markMuteRemindSentAtomically(tx, item.tenantId, item.id, item.muteVersion, now),
        );
        if (!marked) return;
        await deps.gateway.sendAppMessage(item.tenantId, {
          toWecomUserId: item.assignedServicerWecomUserId,
          content: formatCopy03(item.customerNickname),
        });
      } catch (err) {
        deps.logger.warn({ tenantId: item.tenantId, sessionId: item.id, err }, '静音到期提醒发送失败，单条隔离跳过');
      }
    });

    // B. 已到期恢复 AI 托管（PlatformTx LIMIT 100 + 有界并发 5 + 单会话短锁 + 版本冲突反向补偿）
    const expiredTargets = await withPlatformAdminTransaction(deps.db, (tx) =>
      deps.sessionRepo.listExpiredMutedSessionsPlatform(tx, now, 100),
    );
    await runWithBoundedConcurrency(expiredTargets, 5, async (item) => {
      try {
        const sessionLease = await deps.lock.acquire({
          target: { scope: 'tenant', tenantId: item.tenantId, resource: `wecom:session-state:${item.id}` },
          ttlMs: 10_000,
        });
        if (!sessionLease) return;

        try {
          // 调外部 trans(1) 前经 TenantTx 二次校验最新 muteVersion 与 mutedUntil <= now
          const fresh = await withTenantTransaction(deps.db, item.tenantId, (tx) =>
            deps.sessionRepo.findById(tx, item.tenantId, item.id),
          );
          if (!fresh || fresh.muteVersion !== item.muteVersion || !fresh.mutedUntil || fresh.mutedUntil > now) return;

          const transRes = await deps.gateway.transKfServiceState(item.tenantId, {
            openKfId: item.openKfId,
            externalUserId: item.kfExternalUserId,
            targetState: 1,
            timeoutMs: 5_000,
          });

          const outcome = await withTenantTransaction(deps.db, item.tenantId, async (tx) => {
            const nextHostState: WecomSessionHostState = transRes.officialState === 4 ? 'CLOSED' : 'AI_HOSTED';
            const updated = await deps.sessionRepo.applyMuteExpiryTransition(tx, item.tenantId, {
              sessionId: item.id,
              expectedMuteVersion: item.muteVersion,
              nextHostState,
              officialServiceState: transRes.officialState === 4 ? 4 : 1,
            });
            if (updated) return 'APPLIED' as const;

            // 命中版本冲突（并发 origin=5 顺延静音）：查最新态，若仍为人工态则置补偿标记反向切回 3/2
            const latest = await deps.sessionRepo.lockById(tx, item.tenantId, item.id);
            if (latest && (latest.hostState === 'HUMAN_ACTIVE' || latest.hostState === 'PENDING_HUMAN')) {
              await deps.sessionRepo.markOfficialSyncPending(tx, item.tenantId, item.id, true);
              return 'NEEDS_REVERSE_COMPENSATE' as const;
            }
            return 'CONFLICT_IGNORED' as const;
          });

          if (outcome === 'NEEDS_REVERSE_COMPENSATE') {
            await deps.asyncQueue.enqueue('wecom.service_state_retry', {
              tenantId: item.tenantId,
              sessionId: item.id,
            });
          }
        } finally {
          await sessionLease.release();
        }
      } catch (err) {
        deps.logger.warn({ tenantId: item.tenantId, sessionId: item.id, err }, '静音到期恢复单条失败，下轮扫描重试');
      }
    });
  } finally {
    await sweepLease.release();
  }
}
```

---

## 4. `-50` 应急透支尾差封顶（第三会计恒等式守恒）与 980 合规分流（P0-1 / P0-3）

- **修改文件**：
  - `packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts` & `metering.service.ts`（增加并透传 `capOverdraftAtLimit?: boolean`）
  - `packages/core-domains/src/credit/domain/credit.types.ts` & `credit-commit.service.ts`（局部 diff）
- **拟新增文件**：`packages/core-domains/src/wecom/services/wecom-compliance.helper.ts`（拟议代码）
- **评审重点**：
  1. 封顶时令 `chargedPoints = bucketDeductedSum + finalOverdraftDelta`，账本 `deltaPoints` 写 `-chargedPoints`，严格保证 `totalRemainingPoints - overdraftPoints === Σledger.deltaPoints`（每日 `credit.reconciliation` 0 异常），同时 `credit_holds.actual_points` 保持 `input.actualPoints` 确保幂等重放不冲突；
  2. 980 合规复检严格判定 `rewritten.decision === 'PASS' && Boolean(rewritten.rewrittenText)`；纯披露 `WARN` 须同时满足 `warnCount === 1 && blockCount === 0 && aiDisclosureCheck?.decision === 'WARN'`；后续轮次 `aiDisclosureIncluded` 传 `true`。

```ts
// 局部 diff：packages/core-domains/src/credit/credit-commit.service.ts（P0-1）
 // 在 planBucketDeductions(..., { mode: 'FORCE_COMMIT', currentOverdraftPoints: locked.overdraftPoints }) 之后：
-const nextBalance = locked.totalRemainingPoints - bucketDeductedSum;
-const nextOverdraft = locked.overdraftPoints + plan.overdraftDelta;
+let finalOverdraftDelta = plan.overdraftDelta;
+let platformAbsorbedPoints = 0;
+if (input.capOverdraftAtLimit && hold.allowOverdraft && plan.overdraftDelta > 0) {
+  const maxAdditionalOverdraft = Math.max(0, hold.overdraftLimitPoints - locked.overdraftPoints);
+  if (plan.overdraftDelta > maxAdditionalOverdraft) {
+    platformAbsorbedPoints = plan.overdraftDelta - maxAdditionalOverdraft;
+    finalOverdraftDelta = maxAdditionalOverdraft;
+  }
+}
+// 关键不变量：ledger.deltaPoints 必须严格等于 -(bucketDeductedSum + finalOverdraftDelta)
+const chargedPoints = bucketDeductedSum + finalOverdraftDelta;
+const nextBalance = locked.totalRemainingPoints - bucketDeductedSum;
+const nextOverdraft = locked.overdraftPoints + finalOverdraftDelta;
 const ledgerId = IdFactory.ledger();

 await deps.store.insertLedger(tx, {
   ...
-  deltaPoints: -input.actualPoints,
-  overdraftDelta: plan.overdraftDelta,
+  deltaPoints: -chargedPoints,
+  overdraftDelta: finalOverdraftDelta,
   balanceAfterPoints: nextBalance,
   overdraftAfterPoints: nextOverdraft,
   ...
   meta: {
     ...(input.meta ?? {}),
     lateCommitted: isLateCommit,
     estimatedPoints: hold.estimatedPoints,
+    ...(platformAbsorbedPoints > 0
+      ? { rawActualPoints: input.actualPoints, platformAbsorbedPoints }
+      : {}),
   },
 });
 // 同步修正首次返回体与告警日志中的 overdraftDelta（与 ledger 重放严格一致，P2-NEW-1）：
-overdraftDelta: plan.overdraftDelta,
+overdraftDelta: finalOverdraftDelta,
```

```ts
// 拟议代码：wecom-compliance.helper.ts（980 严格复检与纯披露 WARN 精确判定，P0-3）
export async function checkAndRewriteWecomReply(
  guard: ComplianceGuardService,
  ctx: TenantContext,
  input: {
    readonly draftText: string;
    readonly isFirstTurn: boolean;
    readonly aiDisclosureAlreadySent: boolean;
  },
): Promise<{ readonly action: 'SEND'; readonly finalText: string } | { readonly action: 'HANDOFF'; readonly reason: string }> {
  const candidate = input.isFirstTurn
    ? `${input.draftText}\n\n（本回复由门店 AI 助手实时解答，如需专属顾问服务可随时告知）`
    : input.draftText;

  // 首轮附披露或历史轮次已披露均传 aiDisclosureIncluded: true，避免非首轮写爆合规审计表
  const checkRes = await guard.checkFields(ctx, {
    text: candidate,
    channel: 'WECHAT_PRIVATE',
    scene: 'private_assist',
    aiDisclosureIncluded: input.isFirstTurn || input.aiDisclosureAlreadySent,
  });

  if (checkRes.decision === 'PASS') return { action: 'SEND', finalText: candidate };
  if (checkRes.decision === 'BLOCK') return { action: 'HANDOFF', reason: 'AI 回复命中合规高危拦截，已转人工' };

  // 仅当严格满足纯披露 WARN（不含任何内容规则或语义复核 WARN）时放行，其余一律改写或转人工
  const hasContentRuleWarn = checkRes.fields.some((f) => f.decision === 'WARN' || f.decision === 'BLOCK');
  const isPureDisclosureWarn =
    checkRes.decision === 'WARN' &&
    !hasContentRuleWarn &&
    checkRes.aiDisclosureCheck?.decision === 'WARN' &&
    checkRes.warnCount === 1 &&
    checkRes.blockCount === 0;
  if (isPureDisclosureWarn) {
    return { action: 'SEND', finalText: candidate };
  }

  // DFA 词条、反导流或语义复核命中 WARN → 走 980 auto 改写，复检严禁使用 rewritten.passed
  const rewritten = await guard.rewriteFields(ctx, {
    text: candidate,
    mode: 'auto',
    channel: 'WECHAT_PRIVATE',
  });
  if (rewritten.decision === 'PASS' && Boolean(rewritten.rewrittenText)) {
    return { action: 'SEND', finalText: rewritten.rewrittenText };
  }
  return { action: 'HANDOFF', reason: 'AI 回复合规改写后仍未通过严格复检，已转人工' };
}
```

---

## 5. `sys_wecom` A2UI 契约（P0-8 方案 A：`HITL_DECISION`）与多店权限守卫（P1-6）

- **拟新增文件**：`packages/shared/src/wecom.ts`（A2UI Props Schema 片段）
- **评审重点**：
  1. 3 个写工具统一接入 `system-pack-governance.ts` `HITL_DECISION` 审批流；两张写确认卡补齐完整执行入参 + `approvalId` + `canDecide` + `HitlApprovalResolvedStateSchema`（覆盖 4 态与刷新终态回放防复活）；
  2. `WecomDailyBriefCardPropsSchema.deepLinkPath` 使用 `z.string().refine(isAllowedMerchantPath)`（P2-1）；
  3. `assertWecomTenantConfigPermission` 叠加 `assertPermission` 且多店下将全部租户级配置写接口收口至 `tenant_owner`（P1-6）。

```ts
// 拟议代码：packages/shared/src/wecom.ts（P0-8 方案 A + P1-6 + P2-1）
export const WecomDailyBriefCardPropsSchema = z
  .object({
    dateLabel: z.string().min(1).max(32),
    aiHostedCount: z.number().int().nonnegative(),
    pendingHumanCount: z.number().int().nonnegative(),
    todayLeadsCount: z.number().int().nonnegative(),
    topHandoffReason: z.string().max(80).nullable(),
    deepLinkPath: z.string().refine(isAllowedMerchantPath, '必须为合法商家端站内路径'),
  })
  .strict();

export const WecomCodeConfirmCardPropsSchema = z
  .object({
    approvalId: z.string().startsWith('hitl_'),
    canDecide: z.boolean(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    name: z.string().min(1).max(60),
    entryType: z.enum(['CONTACT_WAY', 'KF_LINK']),
    storeId: StoreIdSchema,
    storeName: z.string().min(1).max(80),
    sourceChannel: z.string().min(1).max(40),
    kfAccountId: WecomKfAccountIdSchema.nullable(),
    servicerWecomUserIds: z.array(z.string().min(1).max(64)).max(20),
    targetServicerName: z.string().min(1).max(60),
    promisedOffer: z.string().max(120).nullable(),
    createdQrUrl: z.string().url().optional(),
    createdEntryUrl: z.string().url().optional(),
  })
  .strict();

export const WecomOpsConfirmCardPropsSchema = z
  .object({
    approvalId: z.string().startsWith('hitl_'),
    canDecide: z.boolean(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    opKind: z.enum(['ADD_HANDOFF_KEYWORD', 'HANDBACK_SESSION']),
    targetLabel: z.string().min(1).max(80),
    keyword: z.string().min(1).max(32).optional(),
    sessionId: WecomSessionIdSchema.optional(),
    storeId: StoreIdSchema.optional(),
    reasonSummary: z.string().min(1).max(120),
  })
  .strict();

/** 租户级企微配置写权限守卫（叠加标准 RBAC 权限 + 多店仅限 tenant_owner，P1-6） */
export function assertWecomTenantConfigPermission(ctx: {
  readonly role: UserRole;
  readonly activeStoreCount: number;

}): void {
  assertPermission(ctx.role, 'connector.manage');
  if (ctx.role !== 'tenant_owner' && !(ctx.activeStoreCount === 1 && ctx.role === 'store_manager')) {
    throw AppError.forbidden('多门店企业下，企业微信租户级连接与全局规则配置仅限企业老板操作');
  }
}
```

## v1.4 接待配置与异步任务增量（主方案 2.3.7）

`packages/shared` 统一提供输入 Schema、DTO、无 I/O 的模板与关键词函数。应用服务先校验角色与门店，再取版本快照；所有仓储操作显式传入 tenantId，联系人与任务不得跨连接查询。以下为设计伪码。

```ts
type TagPolicy = {
  groupIds: readonly string[]
  exclusiveGroupId: string | null
  overrides: readonly { storeId: StoreId; trigger: 'A' | 'B' | 'C' | 'HANDOFF' }[]
}
type OfferPatch = {
  expectedVersion: number
  idempotencyKey: string
  promisedOffer?: string | null
}

// 不让模板变量的值被再次解释为变量。没有福利时整句移除。
function renderWelcome(text: string, values: Readonly<Record<string, string>>, validEntry: boolean): string {
  if (!validEntry) return '您好，欢迎咨询！'
  const sentences = text.split(/(?<=[。！？\n])/u)
  return sentences.filter(part => [...part.matchAll(/\{(\w+)\}/gu)].every(m => Boolean(values[m[1]])))
    .join('').replace(/\{(customerName|sourceIntent|promisedOffer|storeName)\}/gu,
      (_, key: string) => values[key] ?? '').trim() || '您好，欢迎咨询！'
}

// 所有入口共用这一事务片段。外层完成校验与幂等结果回放。
async function commitEntry(tx: TenantTx, tenantId: TenantId, checked: CheckedEntry) {
  await connections.lockAndCheckVersion(tx, tenantId, checked.connectionId, checked.configVersion)
  await entries.checkScopeAndVersion(tx, tenantId, checked)
  const saved = await entries.updateReturning(tx, tenantId, checked)
  // 以合并后的行同步，不让漏传的 PATCH 字段清空已有福利。
  await syncAttributionRules(tx, tenantId, saved)
  await connections.bumpVersion(tx, tenantId, checked.connectionId)
  return saved
}

// 先按授权过滤并分组，每组调用一次。返回新增集合，绝不推导删除操作。
function additions(fixed: string[], ai: string[], existing: Set<string>, exclusive: boolean) {
  const candidates = [...new Set(exclusive && fixed.length ? fixed : [...fixed, ...ai])]
  if (exclusive && new Set([...existing, ...candidates]).size > 1) {
    return { status: 'CONFLICT', ids: [] } as const
  }
  return { status: 'READY', ids: candidates.filter(id => !existing.has(id)) } as const
}
```

- 配置重放以租户、连接、操作者、请求键和请求摘要绑定，先复核当前权限；同键异体拒绝。CAS 与结果记录同事务。模板校验器拒绝未知变量，渲染前补齐安全昵称与门店，来源缺失省略对应句。所有变量均按纯文本显示。
- WELCOME：READY → SENDING → SENT / UNKNOWN / FAILED，过期未发为 EXPIRED。INGEST：READY → RUNNING → DONE / RETRY / FAILED。TAG 支持 WAIT_FRIEND → READY → RUNNING → DONE / SKIPPED / RETRY / FAILED。所有更新比较 tenantId、connectionId、jobId、原状态和租约令牌，旧 worker 不得提交结果。任务表补充 lease_token、last_error_code 和来源事件引用索引，保留已脱敏回执，过期清理秘密字段。
- 同步标签先批量解析候选集合和关系，再按单关系串行外写，跨关系并发上限 5。相同来源任务重试不重跑意向抽取。`pending_tag_sync` 仅作读模型，真实状态由任务表归并。


### 审阅补充：保存校验与计费终态

- 在锁定连接并复核版本后，把新授权和各作用域规则合并为候选状态。对每个作用域、每个触发条件，若去重后同一指定互斥组超过一个 ID，拒绝并返回冲突范围。客户端提示不可代替服务端校验。
- ENRICH：WAIT_SETTLE → READY → HELD → INVOKING → RESULT_SAVED → SETTLED → DONE。仅 HELD 可 CAS 进入调用，INVOKING 失联为 UNKNOWN，不能退回 READY。复用 `wecom.lead_enrich` 同键非透支 Hold，先持久化结果再结算；重试从持久状态续作，禁止从 TAG 回到模型调用。
- WAIT_FRIEND 先按来源事件保留候选，关系确认后派生独立任务，INGEST 与扫描都做幂等唤醒。GatewayPort 读取真实跟进关系，不从单值 followWecomUserId 推断写权限。
