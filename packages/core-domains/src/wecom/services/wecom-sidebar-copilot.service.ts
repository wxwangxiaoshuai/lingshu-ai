import { createHash } from 'node:crypto';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  legalDisputeCaseRepository,
  proactiveBroadcastRepository,
  storeRepository,
  userRepository,
  wecomConnectionRepository,
  wecomGroupRepository,
  wecomIdentityRepository,
  wecomNurtureSyncRepository,
  wecomSidebarRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { invalidateDashboardSnapshotCache, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  ASYNC_WORKLOAD_JOB_NAMES,
  getLeadSourceChannelLabel,
  IdFactory,
  JOB_QUEUES,
  LEGAL_COPY,
  RedisKeys,
  WECOM_COMPLAINT_SCENE_LABELS,
  type AssetId,
  type ComplianceAnnotationItem,
  type JobQueuePort,
  type LeadActivityId,
  type LeadId,
  type LeadIntentLevel,
  type LeadLostReason,
  type Logger,
  type ScrmSidebarAnalyticsDto,
  type SidebarAiAssistResultDto,
  type SidebarAssetItemDto,
  type SidebarBrandCardDto,
  type SidebarComplaintEscalateBody,
  type SidebarComplaintEscalateResultDto,
  type SidebarComplaintFirstAidBody,
  type SidebarComplaintFirstAidResultDto,
  type SidebarPresetCapsuleDto,
  type SidebarSingleBriefDto,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
  type WecomSidebarProgressAction,
} from '@lingshu/shared';
import { resolveLegalAlertRecipients } from '../../legal/domain/alert-recipient-router.js';
import { getLocalComplaintFallback } from '../domain/complaint-first-aid.js';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import type { LeadSidebarPort } from '../../lead/lead-sidebar.port.js';
import type { WecomAssetSearchPort, WecomGatewayPort, WecomKbSearchPort, WecomModelPort } from '../ports.js';
import { toComplianceAnnotations, type WecomComplianceGuardPort, type WecomComplianceHitItem } from './wecom-compliance.helper.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';
import { assertWecomNurtureCreditOrThrow, maskSensitiveText } from './wecom-credit-precheck.helper.js';
import type { createWecomIdentityService } from './wecom-identity.service.js';
import type { WecomPublicMediaService } from './wecom-public-media.service.js';
import {
  buildSidebarTenantContext,
  resolveSidebarCapsuleScopeKey,
  type WecomSidebarPrincipal,
} from './wecom-sidebar-auth.service.js';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_VIDEO_BYTES = 10 * 1024 * 1024;
const CAPSULE_CACHE_TTL_SEC = 10 * 60;
const THIRTY_DAYS_SEC = 30 * 86400;

function formatShanghaiDateKey(d: Date): string {
  const cst = new Date(d.getTime() + 8 * 3600_000);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const day = String(cst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatShanghaiMonthKey(d: Date): string {
  return formatShanghaiDateKey(d).slice(0, 7);
}

const DEFAULT_CAPSULES: readonly SidebarPresetCapsuleDto[] = [
  { key: 'price_value', label: '嫌贵/比价', promptHint: '客户觉得价格偏高或正在对比其他门店，请用价值拆解与体验保障温和回应' },
  { key: 'effect_trust', label: '担心效果', promptHint: '客户担心实际体验效果，请结合实拍案例与透明流程建立信任' },
  { key: 'book_visit', label: '约到店时间', promptHint: '顺势邀约客户确认方便到店的时段，给出两个具体时间选项' },
  { key: 'location_park', label: '问地址交通', promptHint: '清晰介绍门店位置、停车便利与到店接待流程' },
];

const WON_CAPSULES: readonly SidebarPresetCapsuleDto[] = [
  { key: 'after_care', label: '售后关怀', promptHint: '针对已成交客户做温和售后回访与使用注意事项提醒' },
  { key: 'referral_invite', label: '老客转介绍', promptHint: '自然邀请满意的老客户分享给有需要的朋友，语气克制不强推' },
  { key: 'repurchase_care', label: '复购/续费提醒', promptHint: '结合上次服务周期温和提醒下次保养或复购时机' },
];

export interface WecomBrandCardPort {
  getPublishedBrandCardForWecom(
    ctx: TenantContext,
    storeId: StoreId,
    publicBaseUrl?: string,
  ): Promise<{
    readonly published: boolean;
    readonly storeId: StoreId;
    readonly storeName: string;
    readonly title: string;
    readonly desc: string;
    readonly url: string;
    readonly picurl: string;
  } | null>;
}

export interface WecomSidebarCopilotServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly identityService: ReturnType<typeof createWecomIdentityService>;
  readonly leadSidebarPort: LeadSidebarPort;
  readonly creditQuery: CreditQueryPort;
  readonly meteringService: MeteringService;
  readonly modelPort: WecomModelPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly kbSearchPort?: WecomKbSearchPort;
  readonly assetSearchPort: WecomAssetSearchPort;
  readonly publicMediaService: WecomPublicMediaService;
  readonly brandCardPort?: WecomBrandCardPort;
  readonly jobQueue?: JobQueuePort;
  readonly defaultPublicMediaBaseUrl: string;
  readonly geoPublicBaseUrl?: string;
  readonly logger: Logger;
}

export function createWecomSidebarCopilotService(deps: WecomSidebarCopilotServiceDeps) {
  function resolvePublicMediaBaseUrl(sidebarDomain: string | null | undefined): string {
    if (sidebarDomain && sidebarDomain.trim()) {
      return `https://${sidebarDomain.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
    }
    return deps.defaultPublicMediaBaseUrl.replace(/\/+$/, '');
  }

  /** 校验外部联系人是否归属于当前员工（多跟进人并集 + 2.5s 网关兜底） */
  async function assertAndResolveContactOwnership(
    principal: WecomSidebarPrincipal,
    externalUserId: string,
  ) {
    const found = await withTenantTransaction(deps.db, principal.tenantId, async (tx) => {
      const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, principal.tenantId);
      if (!connCtx) {
        throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '企业微信连接未激活' });
      }
      const identity = await wecomIdentityRepository.findByContactExternalUserId(
        tx,
        principal.tenantId,
        connCtx.connection.id,
        externalUserId,
      );
      return { ...connCtx, identity };
    });

    const isOwner = principal.boundRole === 'tenant_owner';
    if (found.identity) {
      const followers = new Set<string>(found.identity.followWecomUserIdsJson ?? []);
      if (found.identity.followWecomUserId) followers.add(found.identity.followWecomUserId);
      if (isOwner || followers.has(principal.wecomUserId)) {
        return { conn: found.connection, creds: found.creds, identity: found.identity, remoteDetail: null };
      }
    }

    // 本地未命中跟进人：2.5s 限时调企微 getExternalContactDetail 兜底核验并回写
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2500);
    try {
      const detail = await deps.gateway.getExternalContactDetail(
        principal.tenantId,
        found.connection.id,
        found.creds,
        externalUserId,
        { signal: ac.signal },
      );
      const isFollower = detail.followUsers.some((u) => u.wecomUserId === principal.wecomUserId);
      if (!isOwner && !isFollower) {
        throw AppError.forbidden('当前客户非你的企微好友，暂不可查看或操作');
      }
      if (found.identity && isFollower) {
        const updated = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomIdentityRepository.upsertByUnionidOrExternalId(tx, principal.tenantId, {
            connectionId: found.connection.id,
            contactExternalUserId: externalUserId,
            unionid: detail.unionid,
            nickname: detail.nickname,
            avatarUrl: detail.avatar,
            followWecomUserId: principal.wecomUserId,
            isFriend: true,
          }),
        );
        return { conn: found.connection, creds: found.creds, identity: updated, remoteDetail: detail };
      }
      return { conn: found.connection, creds: found.creds, identity: found.identity, remoteDetail: detail };
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isOwner) {
        return { conn: found.connection, creds: found.creds, identity: found.identity, remoteDetail: null };
      }
      throw AppError.forbidden('无法核实该好友归属，请稍后在企微重试');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 未入池老客并发幂等建档（R3-P0-2）：
   * - 已分店成员强锁 resolvedStoreId；仅 isUnassignedMultiStore 或老板可传 pickedStoreId；
   * - 仅在调用入池链路时传入局部上下文 `{ ...sidebarCtx, storeId: targetStoreId }`，消除 assertLeadStoreAccess 403 死锁。
   */
  async function ensureLeadArchivedForExternalContact(
    principal: WecomSidebarPrincipal,
    sidebarCtx: TenantContext,
    input: { readonly externalUserId: string; readonly pickedStoreId?: StoreId | null },
  ): Promise<{ readonly leadId: LeadId; readonly created: boolean }> {
    const owned = await assertAndResolveContactOwnership(principal, input.externalUserId);
    if (owned.identity?.leadId) {
      return { leadId: owned.identity.leadId, created: false };
    }

    const targetStoreId =
      principal.storeScope.resolvedStoreId ??
      (principal.storeScope.isUnassignedMultiStore || principal.boundRole === 'tenant_owner'
        ? (input.pickedStoreId ?? null)
        : null);
    if (!targetStoreId) {
      throw AppError.validation({ storeId: ['请先选择归属门店后再建档'] });
    }

    await withTenantTransaction(deps.db, principal.tenantId, async (tx) => {
      const st = await storeRepository.findById(tx, principal.tenantId, targetStoreId);
      if (!st || st.deletedAt || st.status !== 'ACTIVE') {
        throw AppError.forbidden('所选门店不存在或已冻结，无法建档');
      }
      if (principal.storeScope.isUnassignedMultiStore) {
        await wecomConnectionRepository.updateMemberLastPickedStore(
          tx,
          principal.tenantId,
          principal.wecomMemberId,
          targetStoreId,
        );
      }
    });

    const ingestCtx: TenantContext = { ...sidebarCtx, storeId: targetStoreId };
    const result = await deps.lock.withLock(
      { target: { scope: 'tenant', tenantId: principal.tenantId, resource: `wecom:contact-ingest:${input.externalUserId}` }, ttlMs: 8_000 },
      async () => {
        const res = await deps.identityService.resolveAndIngestContact(ingestCtx, {
          connectionId: principal.connectionId,
          storeId: targetStoreId,
          contactExternalUserId: input.externalUserId,
          unionid: owned.remoteDetail?.unionid ?? owned.identity?.unionid,
          nickname: owned.remoteDetail?.nickname ?? owned.identity?.nickname ?? '微信好友',
          avatarUrl: owned.remoteDetail?.avatar ?? owned.identity?.avatarUrl,
          followWecomUserId: principal.wecomUserId,
          sourceChannel: 'WECOM_DIRECT',
          isFriend: true,
          idempotencyKey: `wecom:sidebar:archive:${principal.tenantId}:${input.externalUserId}`,
        });
        return { leadId: res.leadId, created: true };
      },
    );
    return result;
  }

  /**
   * 侧边栏 AI 零透支执行引擎（INV-04 / R2-P1-4）：
   * 最前置余额 >= 2 点 + LITE 20 次预检 + 成员频控 -> Hold(2, allowOverdraft:false) -> LLM+980
   * -> 先 PG 条件原子扣次 -> 再 settleAggregatedCommit -> commit 成功后发 PLG -> 异常释冻并精准补偿减次。
   */
  async function executeSidebarAiWithZeroOverdraft<T>(
    principal: WecomSidebarPrincipal,
    ctx: TenantContext,
    input: {
      readonly kind: 'REPLY' | 'POLISH' | 'NOTE' | 'COMPLAINT_AID';
      readonly idempotencyKey: string;
      readonly runLlmAndCompliance: (billingRef: {
        readonly mode: 'AGGREGATE_TO_PARENT';
        readonly parentBizKey: string;
        readonly parentHoldId: import('@lingshu/shared').HoldId;
      }) => Promise<{
        readonly result: T;
        readonly actualPoints: number;
        readonly costCnyMicros: number;
        readonly breakdown: ReadonlyArray<{
          readonly invocationId: string;
          readonly modelKey: string;
          readonly capabilityFamily: string;
          readonly points: number;
          readonly costCnyMicros: number;
        }>;
      }>;
    },
  ): Promise<{ readonly data: T; readonly quotaRemaining: number | null }> {
    const now = new Date();
    const monthKey = formatShanghaiMonthKey(now);
    const ent = getWecomPlanEntitlements(principal.planCode);
    const liteLimit = ent.monthlySidebarAiAssistLimit;

    // 成员频控（10次/分）
    const rlKey = RedisKeys.wecomSidebarMemberRateLimit(principal.tenantId, principal.wecomMemberId);
    const hits = await deps.redis.incr(rlKey);
    if (hits === 1) await deps.redis.expire(rlKey, 60);
    if (hits > 10) {
      throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 429, message: 'AI 助手调用过于频繁，请 1 分钟后再试', retryable: true });
    }

    // 最前置余额 >= 2 点只读预检（对齐 estimateAndHold(2)）
    await assertWecomNurtureCreditOrThrow(deps.creditQuery, ctx, 2);

    if (liteLimit !== null) {
      const currentUsed = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        wecomSidebarRepository.getMonthlyAiUsedCount(tx, principal.tenantId, monthKey),
      );
      if (currentUsed >= liteLimit) {
        throw AppError.of({
          code: 'WECOM_SIDEBAR_AI_QUOTA_EXCEEDED',
          httpStatus: 403,
          message: `本月全店 AI 助手体验次数已用完（${liteLimit}/${liteLimit}，含帮回、改写与帮记），请联系老板升级套餐。`,
          action: 'UPGRADE_PLAN',
        });
      }
    }

    const hold = await deps.meteringService.estimateAndHold(ctx, {
      meterKey: 'wecom.sidebar_ai_assist',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 2 },
      idempotencyKey: input.idempotencyKey,
      allowOverdraft: false,
    });

    let settled = false;
    let quotaIncremented = false;
    let usageRowId: import('@lingshu/shared').WecomSidebarAiUsageId | null = null;
    let usedAfterIncrement = 0;

    try {
      const executed = await input.runLlmAndCompliance({
        mode: 'AGGREGATE_TO_PARENT',
        parentBizKey: input.idempotencyKey,
        parentHoldId: hold.holdId,
      });

      let quotaRemaining: number | null = null;
      if (liteLimit !== null) {
        const row = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomSidebarRepository.incrementMonthlyAiUsageIfUnderLimit(tx, principal.tenantId, {
            monthKey,
            limit: liteLimit,
            kind: input.kind,
            now,
          }),
        );
        if (!row) {
          throw AppError.of({
            code: 'WECOM_SIDEBAR_AI_QUOTA_EXCEEDED',
            httpStatus: 403,
            message: `本月全店 AI 助手体验次数已用完（${liteLimit}/${liteLimit}），请联系老板升级套餐。`,
            action: 'UPGRADE_PLAN',
          });
        }
        quotaIncremented = true;
        usageRowId = row.id;
        usedAfterIncrement = row.usedCount;
        quotaRemaining = Math.max(0, liteLimit - row.usedCount);
      }

      await deps.meteringService.settleAggregatedCommit(ctx, {
        holdId: hold.holdId,
        actualPoints: Math.max(1, executed.actualPoints),
        costCnyMicros: executed.costCnyMicros,
        breakdown: executed.breakdown,
        capOverdraftAtLimit: true,
      });
      settled = true;

      // 仅在 commit 成功后触发 PLG 标记、946 站内播报与企微旁路战报（R2-P1-4）
      if (quotaIncremented && usageRowId && liteLimit !== null) {
        const milestone = await withTenantTransaction(deps.db, principal.tenantId, async (tx) => {
          const claimed = await wecomSidebarRepository.claimPlgMilestoneIfDue(tx, principal.tenantId, {
            usageRowId: usageRowId!,
            usedCount: usedAfterIncrement,
            limit: liteLimit,
            now,
          });
          if (claimed) {
            const owners = (await userRepository.listByTenant(tx, principal.tenantId)).filter(
              (u) => u.role === 'tenant_owner' && u.status === 'ACTIVE',
            );
            if (owners.length > 0) {
              await proactiveBroadcastRepository.insertMany(
                tx,
                principal.tenantId,
                owners.map((owner) => ({
                  userId: owner.id as import('@lingshu/shared').UserId,
                  broadcastKind: 'THRESHOLD_ALERT' as const,
                  title:
                    claimed === '100'
                      ? '企微侧边栏本月体验额度已用满，一线销冠刚需已跑通'
                      : `企微侧边栏体验额度已用 ${usedAfterIncrement}/${liteLimit}（80%）`,
                  cardPayload: {
                    broadcastKind: 'THRESHOLD_ALERT' as const,
                    title:
                      claimed === '100'
                        ? '企微侧边栏本月 20 次体验额度已用满'
                        : `企微侧边栏体验额度已使用 ${usedAfterIncrement}/${liteLimit}`,
                    timestampLabel: '刚刚',
                    tone: claimed === '100' ? ('warning' as const) : ('brand' as const),
                    summaryText:
                      claimed === '100'
                        ? '一线销售本月已高频使用 20 次 AI 销冠帮回与合规体检。升级至全能增长小队即可解锁不限次侧边栏 AI 与客户群精准群发。'
                        : '一线销售正在高频使用企微侧边栏 AI 帮回，即将达到轻量获客组每月 20 次体验上限，建议提前升级避免谈单中断。',
                    primaryNavPath: '/settings/billing',
                    primaryNavLabel: '去升级套餐',
                  },
                })),
              );
            }
          }
          return claimed;
        }).catch((err) => {
          deps.logger.warn({ err, traceId: ctx.traceId, tenantId: principal.tenantId }, 'PLG 站内播报写入失败（主请求已成功）');
          return null;
        });

        if (milestone && deps.jobQueue) {
          await deps.jobQueue
            .enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.WECOM_PLG_BOSS_NOTIFY,
              {
                traceId: ctx.traceId,
                tenantId: principal.tenantId,
                idempotencyKey: `wecom:plg:${principal.tenantId}:${monthKey}:${milestone}`,
                deliveryId: IdFactory.trace(),
                triggerSource: 'event',
                payload: { monthKey, milestone, usedCount: usedAfterIncrement, limit: liteLimit },
              },
              { attempts: 3 },
            )
            .catch((err) => deps.logger.warn({ err, traceId: ctx.traceId, tenantId: principal.tenantId }, 'PLG 企微战报旁路入队失败'));
        }
      }

      return { data: executed.result, quotaRemaining };
    } catch (err) {
      if (!settled) {
        const rel = await deps.meteringService
          .releaseHold(ctx, {
            holdId: hold.holdId,
            failureReason: err instanceof AppError ? err.code : 'SIDEBAR_AI_FAILED',
          })
          .catch(() => null);
        // 仅确认 RELEASED 后补偿减次（R2-P1-4）
        if (quotaIncremented && rel?.status === 'RELEASED') {
          await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
            wecomSidebarRepository.decrementMonthlyAiUsageCompensate(tx, principal.tenantId, {
              monthKey,
              kind: input.kind,
              now: new Date(),
            }),
          ).catch((compErr) => deps.logger.warn({ compErr, traceId: ctx.traceId, tenantId: principal.tenantId }, 'LITE 扣次补偿失败'));
        }
      }
      throw err;
    }
  }

  return {
    ensureLeadArchivedForExternalContact,

    /** GET /single-chat/brief：0 积分、零写 944 只读简报 */
    async getSingleChatBrief(
      principal: WecomSidebarPrincipal,
      externalUserId: string,
    ): Promise<SidebarSingleBriefDto> {
      const now = new Date();
      const dateKey = formatShanghaiDateKey(now);
      const monthKey = formatShanghaiMonthKey(now);
      const owned = await assertAndResolveContactOwnership(principal, externalUserId);
      const ent = getWecomPlanEntitlements(principal.planCode);

      // 按日去重记录 BRIEF_VIEW 防写放大
      const dedupKey = RedisKeys.wecomSidebarBriefViewDedup(principal.tenantId, principal.wecomMemberId, dateKey);
      const firstView = await deps.redis.set(dedupKey, '1', 'EX', 86400, 'NX');
      if (firstView) {
        await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomSidebarRepository.recordSidebarEvent(tx, principal.tenantId, {
            storeId: principal.storeScope.resolvedStoreId,
            wecomMemberId: principal.wecomMemberId,
            memberName: principal.memberName,
            eventKind: 'BRIEF_VIEW',
            leadId: owned.identity?.leadId ?? null,
            eventDateKey: dateKey,
            now,
          }),
        ).catch(() => undefined);
      }

      const [usedAi, corpTags, leadInfo] = await Promise.all([
        withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomSidebarRepository.getMonthlyAiUsedCount(tx, principal.tenantId, monthKey),
        ),
        withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomConnectionRepository.listCorpTags(tx, principal.tenantId, owned.conn.id),
        ),
        owned.identity?.leadId
          ? deps.leadSidebarPort.findLeadWithRecentActivities(principal.tenantId, owned.identity.leadId, 6)
          : Promise.resolve(null),
      ]);

      const tagNameMap = new Map(corpTags.map((t) => [t.wecomTagId, t.tagName]));
      const contactTags = (owned.identity?.corpTagIdsJson ?? []).map((id) => ({
        tagId: id,
        name: tagNameMap.get(id) ?? id,
      }));

      let storeName: string | null = null;
      const storeId = (leadInfo?.lead.storeId as StoreId | undefined) ?? principal.storeScope.resolvedStoreId;
      if (storeId) {
        const st = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          storeRepository.findById(tx, principal.tenantId, storeId),
        );
        storeName = st?.name ?? null;
      }

      const isWon = leadInfo?.lead.status === 'WON';
      const displayName =
        leadInfo?.lead.customerName || owned.identity?.nickname || owned.remoteDetail?.nickname || '微信好友';

      const briefLines: string[] = [];
      if (leadInfo) {
        const srcLabel = getLeadSourceChannelLabel(leadInfo.lead.firstTouchChannel);
        briefLines.push(
          `来源：${srcLabel}${leadInfo.lead.firstTouchIntentTag ? ` · 关注「${leadInfo.lead.firstTouchIntentTag}」` : ''}`,
        );
        if (leadInfo.lead.contactNote) {
          briefLines.push(`前情摘要：${leadInfo.lead.contactNote.slice(0, 80)}`);
        } else if (leadInfo.activities[0]) {
          briefLines.push(`最近动态：${leadInfo.activities[0].summary.slice(0, 80)}`);
        }
      }

      const isColdStart = briefLines.length === 0;
      const limit = ent.monthlySidebarAiAssistLimit;
      return {
        archived: Boolean(leadInfo),
        contact: {
          externalUserId,
          leadId: (leadInfo?.lead.id as LeadId | undefined) ?? null,
          displayName,
          avatarUrl: owned.identity?.avatarUrl ?? owned.remoteDetail?.avatar ?? null,
          sourceChannelLabel: leadInfo ? getLeadSourceChannelLabel(leadInfo.lead.firstTouchChannel) : null,
          storeId: storeId ?? null,
          storeName,
        },
        promisedOffer: leadInfo?.lead.promisedOffer ?? null,
        briefLines,
        isColdStart,
        defaultOpener: isColdStart
          ? `您好 ${displayName}，方便了解下您近期主要关注哪方面的体验或方案，我这边为您发实拍参考～`
          : null,
        recommendedConcern: leadInfo?.lead.lastTouchIntentTag ?? leadInfo?.lead.firstTouchIntentTag ?? null,
        presetCapsules: isWon ? WON_CAPSULES : DEFAULT_CAPSULES,
        stage: leadInfo?.lead.status ?? null,
        nextFollowUpAt: leadInfo?.lead.nextFollowUpAt?.toISOString() ?? null,
        intentLevel: leadInfo?.lead.intentLevel ?? null,
        dealAmountCents: leadInfo?.lead.dealAmountCents ?? null,
        corpTags: contactTags,
        lastUndoableAction: leadInfo?.lastUndoableAction ?? null,
        aiQuotaState: {
          limited: limit !== null,
          used: usedAi,
          limit,
          remaining: limit !== null ? Math.max(0, limit - usedAi) : null,
          canUpgradeHint: principal.boundRole === 'tenant_owner',
        },
        historyDetail: {
          recentActivities: (leadInfo?.activities ?? []).map((a) => ({
            id: a.id,
            summary: a.summary,
            actorName: a.actorName,
            createdAt: a.createdAt.toISOString(),
          })),
        },
      };
    },

    /** POST /single-chat/ai-assist：双模式（REPLY / POLISH），三态 10m 胶囊缓存 + 零透支 + 980 合规标注 */
    async runSingleChatAiAssist(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: {
        readonly externalUserId: string;
        readonly storeId?: StoreId;
        readonly mode: 'REPLY' | 'POLISH';
        readonly capsuleKey?: string;
        readonly customerMessage?: string;
        readonly draftText?: string;
        readonly idempotencyKey?: string;
      },
    ): Promise<SidebarAiAssistResultDto> {
      const ctx = buildSidebarTenantContext(principal, traceId);
      const brief = await this.getSingleChatBrief(principal, input.externalUserId);

      // 胶囊模式先查三态隔离 10 分钟缓存（0 扣次 0 积分 0 LLM）
      const scopeKey = resolveSidebarCapsuleScopeKey(principal);
      const stageKey = brief.stage ?? 'UNARCHIVED';
      const capsuleCacheKey =
        input.mode === 'REPLY' && input.capsuleKey
          ? RedisKeys.wecomSidebarCapsuleCache(principal.tenantId, scopeKey, input.externalUserId, input.capsuleKey, stageKey)
          : null;

      if (capsuleCacheKey) {
        const cachedRaw = await deps.redis.get(capsuleCacheKey);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as SidebarAiAssistResultDto;
          // 复核配套素材仍 ACTIVE+PASS，失效则剔除配图
          const sanitizedCandidates = await Promise.all(
            parsed.candidates.map(async (c) => {
              if (!c.matchedAsset || !deps.assetSearchPort.resolveAssetsForWecomDispatch) return c;
              try {
                await deps.assetSearchPort.resolveAssetsForWecomDispatch(
                  ctx,
                  principal.tenantId,
                  principal.storeScope.resolvedStoreId,
                  [c.matchedAsset.assetId],
                );
                return c;
              } catch {
                return { ...c, matchedAsset: null };
              }
            }),
          );
          return { ...parsed, cached: true, candidates: sanitizedCandidates };
        }
      }

      // 实质业务动作：若未入池则先 0 积分幂等建档
      if (!brief.archived) {
        await ensureLeadArchivedForExternalContact(principal, ctx, {
          externalUserId: input.externalUserId,
          pickedStoreId: input.storeId,
        });
      }

      const customerContext = [
        `客户：${brief.contact.displayName}`,
        brief.promisedOffer ? `已承诺福利：${brief.promisedOffer}` : '',
        ...brief.briefLines,
      ]
        .filter(Boolean)
        .join('；');

      const aiContentHash = createHash('sha256')
        .update(`${input.mode}:${input.capsuleKey ?? ''}:${input.customerMessage ?? ''}:${input.draftText ?? ''}`)
        .digest('hex')
        .slice(0, 16);
      const idemKey =
        input.idempotencyKey ??
        `sidebar:ai:${principal.tenantId}:${principal.wecomMemberId}:${input.externalUserId}:${aiContentHash}:${Math.floor(Date.now() / 10_000)}`;
      const exec = await executeSidebarAiWithZeroOverdraft(principal, ctx, {
        kind: input.mode === 'POLISH' ? 'POLISH' : 'REPLY',
        idempotencyKey: idemKey,
        runLlmAndCompliance: async (billingRef) => {
          let complianceHighlights: ComplianceAnnotationItem[] = [];
          let rawCandidates: ReadonlyArray<{ readonly styleLabel: string; readonly text: string }> = [];
          let usage = {
            invocationId: 'sidebar_fallback',
            modelKey: 'chat.fast',
            capabilityFamily: 'LLM',
            points: 1,
            costCnyMicros: 0,
          };

          if (input.mode === 'POLISH') {
            const draft = (input.draftText ?? '').trim();
            if (!draft) throw AppError.validation({ draftText: ['请输入需要体检润色的草稿'] });
            const origCheck = await deps.complianceGuard.checkFields(ctx, {
              text: draft,
              channel: 'WECHAT_PRIVATE',
              scene: 'private_assist',
              aiDisclosureIncluded: true,
            });
            const hits: WecomComplianceHitItem[] = origCheck.fields.flatMap((f) => f.hits ?? []);
            complianceHighlights = toComplianceAnnotations(hits);
            if (deps.modelPort.polishSidebarDraft) {
              const polished = await deps.modelPort.polishSidebarDraft(ctx, {
                draftText: draft,
                customerContext,
                billingContext: billingRef,
              });
              rawCandidates = polished.candidates;
              usage = polished.usage;
            } else {
              rawCandidates = [{ styleLabel: '合规润色版', text: draft }];
            }
          } else {
            const capsuleObj = brief.presetCapsules.find((c) => c.key === input.capsuleKey);
            const qText = (input.customerMessage ?? capsuleObj?.promptHint ?? '客户咨询门店体验与报价').trim();
            const kbSnippets = deps.kbSearchPort
              ? (await deps.kbSearchPort.search(ctx, { query: qText, storeId: principal.storeScope.resolvedStoreId ?? undefined, topK: 3 }))
                  .map((s) => `${s.title}：${s.content.slice(0, 200)}`)
              : [];
            if (deps.modelPort.generateSidebarReply) {
              const generated = await deps.modelPort.generateSidebarReply(ctx, {
                mode: 'SINGLE',
                customerContext,
                customerMessage: qText,
                capsuleHint: capsuleObj?.label,
                kbSnippets,
                billingContext: billingRef,
              });
              rawCandidates = generated.candidates;
              usage = generated.usage;
            } else {
              rawCandidates = [{ styleLabel: '推荐回复', text: '您好，这边先为您介绍下我们的透明体验方案，方便的话我发门店实拍给您参考。' }];
            }
          }

          // 全部生成候选 100% 过 980 合规闸门；改写仍未通过者严禁放回原文
          const checkedCandidates = [];
          for (const c of rawCandidates) {
            const chk = await deps.complianceGuard.checkFields(ctx, {
              text: c.text,
              channel: 'WECHAT_PRIVATE',
              scene: 'private_assist',
              aiDisclosureIncluded: true,
            });
            if (chk.decision === 'PASS') {
              checkedCandidates.push({ styleLabel: c.styleLabel, text: c.text, compliancePassed: true, matchedAsset: null });
            } else {
              const rw = await deps.complianceGuard.rewriteFields(ctx, {
                text: c.text,
                mode: 'auto',
                channel: 'WECHAT_PRIVATE',
              });
              if (rw.decision === 'PASS' && rw.rewrittenText) {
                checkedCandidates.push({
                  styleLabel: c.styleLabel,
                  text: rw.rewrittenText,
                  compliancePassed: true,
                  matchedAsset: null,
                });
              }
            }
          }
          if (checkedCandidates.length === 0) {
            throw AppError.complianceBlocked('生成的回复触发私域合规限制，请调整输入内容后重试');
          }

          return {
            result: {
              cached: false,
              candidates: checkedCandidates,
              ...(complianceHighlights.length > 0 ? { complianceHighlights } : {}),
            },
            actualPoints: usage.points,
            costCnyMicros: usage.costCnyMicros,
            breakdown: [usage],
          };
        },
      });

      const finalResult: SidebarAiAssistResultDto = {
        ...exec.data,
        quotaRemaining: exec.quotaRemaining,
      };
      if (capsuleCacheKey) {
        await deps.redis.set(capsuleCacheKey, JSON.stringify(finalResult), 'EX', CAPSULE_CACHE_TTL_SEC);
      }
      return finalResult;
    },

    /** 记录采纳事件供助攻战报与高采纳话术统计 */
    async recordAiAdopt(
      principal: WecomSidebarPrincipal,
      input: { readonly externalUserId: string; readonly mode: 'REPLY' | 'POLISH' | 'GROUP_REPLY'; readonly capsuleKey?: string },
    ) {
      const now = new Date();
      await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        wecomSidebarRepository.recordSidebarEvent(tx, principal.tenantId, {
          storeId: principal.storeScope.resolvedStoreId,
          wecomMemberId: principal.wecomMemberId,
          memberName: principal.memberName,
          eventKind: input.mode === 'POLISH' ? 'AI_POLISH_ADOPTED' : 'AI_REPLY_ADOPTED',
          capsuleKey: input.capsuleKey ?? null,
          eventDateKey: formatShanghaiDateKey(now),
          now,
        }),
      );
      return { ok: true };
    },

    /** GET /assets：0 积分，三态作用域检索 932 合规实拍图/视频 + 934 门店品牌名片（R3-P0-1） */
    async listSidebarAssets(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      query: { readonly q?: string; readonly limit?: number },
    ): Promise<{ readonly brandCard: SidebarBrandCardDto | null; readonly items: readonly SidebarAssetItemDto[] }> {
      if (!deps.assetSearchPort.searchSidebarAssets) {
        throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 503, message: '素材检索服务未配置' });
      }
      const ctx = buildSidebarTenantContext(principal, traceId);
      const conn = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        wecomConnectionRepository.findActiveByTenant(tx, principal.tenantId),
      );
      const baseUrl = resolvePublicMediaBaseUrl(conn?.sidebarDomain);

      // 三态 AssetRange：多店老板=undefined(全租户)、已分店=StoreId(本店+全局)、未分店协作者=null(仅全局)
      const range =
        principal.boundRole === 'tenant_owner' && !principal.storeScope.resolvedStoreId
          ? undefined
          : (principal.storeScope.resolvedStoreId ?? null);

      const rows = await deps.assetSearchPort.searchSidebarAssets(principal.tenantId, range, query);
      const items: SidebarAssetItemDto[] = rows.map((r) => {
        const imageTooLarge = r.mediaType === 'IMAGE' && r.fileSize > MAX_IMAGE_BYTES;
        const videoNeedsDegrade = r.mediaType === 'VIDEO' && (r.mimeType !== 'video/mp4' || r.fileSize > MAX_VIDEO_BYTES);
        const signed = deps.publicMediaService.signAssetUrls({
          tenantId: principal.tenantId,
          assetId: r.assetId as AssetId,
          baseUrl,
          ttlSeconds: 1800,
        });
        return {
          assetId: r.assetId as AssetId,
          title: r.title,
          mediaType: r.mediaType,
          mimeType: r.mimeType,
          fileSize: r.fileSize,
          thumbUrl: signed.coverProxyUrl,
          sendMode: imageTooLarge || videoNeedsDegrade ? 'news' : r.mediaType === 'VIDEO' ? 'video' : 'image',
          ...(imageTooLarge
            ? { degradedReason: '图片超过 2MB，发送时将自动转为高清图文预览卡' }
            : videoNeedsDegrade
              ? { degradedReason: '视频超 10MB 或格式受限，发送时将自动转为高清图文预览卡' }
              : {}),
        };
      });

      let brandCard: SidebarBrandCardDto | null = null;
      const cardStoreId = principal.storeScope.resolvedStoreId;
      if (cardStoreId && deps.brandCardPort) {
        const card = await deps.brandCardPort.getPublishedBrandCardForWecom(ctx, cardStoreId, deps.geoPublicBaseUrl);
        if (card) {
          brandCard = {
            published: card.published,
            title: card.title,
            desc: card.desc,
            url: card.url,
            picurl: card.picurl,
            storeId: card.storeId,
            storeName: card.storeName,
          };
        }
      }

      return { brandCard, items };
    },

    /** POST /media/prepare：非老板强锁 resolvedStoreId（R3-P0-1），≤2MB图/≤10MB MP4 走 60h media_id，其余降级 30 天 HMAC news 卡 */
    async prepareMedia(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: {
        readonly kind: 'ASSET' | 'BRAND_CARD';
        readonly assetId?: AssetId;
        readonly storeId?: StoreId;
      },
    ) {
      const ctx = buildSidebarTenantContext(principal, traceId);
      const now = new Date();
      // R3-P0-1：非老板强锁 principal.storeScope.resolvedStoreId，严禁信任请求体 body.storeId
      const effectiveStoreId =
        principal.boundRole === 'tenant_owner'
          ? (input.storeId ?? principal.storeScope.resolvedStoreId)
          : principal.storeScope.resolvedStoreId;

      if (input.kind === 'BRAND_CARD') {
        if (!effectiveStoreId || !deps.brandCardPort) {
          throw AppError.forbidden('当前账号未分配门店或品牌名片未发布，暂不可发送门店名片');
        }
        const card = await deps.brandCardPort.getPublishedBrandCardForWecom(ctx, effectiveStoreId, deps.geoPublicBaseUrl);
        if (!card || !card.published) {
          throw AppError.notFound('当前门店品牌名片尚未发布，请先在品牌名片页发布上线');
        }
        const sep = card.url.includes('?') ? '&' : '?';
        const trackedUrl = `${card.url}${sep}from=wecom_sidebar&member=${encodeURIComponent(principal.wecomMemberId)}`;
        await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomSidebarRepository.recordSidebarEvent(tx, principal.tenantId, {
            storeId: effectiveStoreId,
            wecomMemberId: principal.wecomMemberId,
            memberName: principal.memberName,
            eventKind: 'BRAND_CARD_SENT',
            eventDateKey: formatShanghaiDateKey(now),
            now,
          }),
        ).catch(() => undefined);
        return {
          sendMode: 'news' as const,
          newsPayload: {
            title: card.title,
            desc: card.desc,
            url: trackedUrl,
            picurl: card.picurl,
          },
        };
      }

      if (!input.assetId || !deps.assetSearchPort.resolveAssetsForWecomDispatch) {
        throw AppError.validation({ assetId: ['请选择要发送的合规素材'] });
      }
      const [resolved] = await deps.assetSearchPort.resolveAssetsForWecomDispatch(
        ctx,
        principal.tenantId,
        effectiveStoreId,
        [input.assetId],
      );
      if (!resolved) throw AppError.notFound('素材不存在或未通过合规体检');

      const connCtx = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        deps.connectionService.getActiveConnectionWithCreds(tx, principal.tenantId),
      );
      if (!connCtx) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '企微连接未激活' });

      const isVideo = resolved.mimeType.startsWith('video/');
      const imageTooLarge = !isVideo && resolved.fileSize > MAX_IMAGE_BYTES;
      const videoNeedsDegrade = isVideo && (resolved.mimeType !== 'video/mp4' || resolved.fileSize > MAX_VIDEO_BYTES);

      await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        wecomSidebarRepository.recordSidebarEvent(tx, principal.tenantId, {
          storeId: effectiveStoreId,
          wecomMemberId: principal.wecomMemberId,
          memberName: principal.memberName,
          eventKind: 'ASSET_SENT',
          eventDateKey: formatShanghaiDateKey(now),
          now,
        }),
      ).catch(() => undefined);

      if (imageTooLarge || videoNeedsDegrade) {
        const baseUrl = resolvePublicMediaBaseUrl(connCtx.connection.sidebarDomain);
        const signed = deps.publicMediaService.signAssetUrls({
          tenantId: principal.tenantId,
          assetId: resolved.assetId,
          baseUrl,
          ttlSeconds: THIRTY_DAYS_SEC,
        });
        return {
          sendMode: 'news' as const,
          newsPayload: {
            title: isVideo ? '门店实拍视频' : '门店高清实拍图',
            desc: isVideo ? '点击查看高清实拍视频' : '点击查看高清实拍原图',
            url: signed.previewPageUrl,
            picurl: signed.coverProxyUrl,
          },
          degradedReason: imageTooLarge
            ? '图片超过 2MB 企微上限，已自动转为图文预览卡发送'
            : '视频超 10MB 或格式受限，已自动转为图文预览卡发送',
        };
      }

      const cacheKey = RedisKeys.wecomTempMediaCache(principal.tenantId, connCtx.connection.id, resolved.assetId);
      const cachedMediaId = await deps.redis.get(cacheKey);
      if (cachedMediaId) {
        return { sendMode: isVideo ? ('video' as const) : ('image' as const), mediaId: cachedMediaId };
      }

      const downloaded = await deps.assetSearchPort.downloadAssetBuffer(
        resolved.storageKey,
        resolved.providerCode,
        resolved.mimeType,
      );
      const uploaded = await deps.gateway.uploadTempMedia(principal.tenantId, connCtx.connection.id, connCtx.creds, {
        type: isVideo ? 'video' : 'image',
        buffer: downloaded.buffer,
        filename: downloaded.filename,
        tokenScope: 'app',
      });
      await deps.redis.set(cacheKey, uploaded.mediaId, 'EX', 60 * 3600);
      return { sendMode: isVideo ? ('video' as const) : ('image' as const), mediaId: uploaded.mediaId };
    },

    /** POST /single-chat/progress：0 积分，自动入池 + 幂等回写 944 + 记录助攻事件 */
    async recordSingleChatProgress(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: {
        readonly externalUserId: string;
        readonly storeId?: StoreId;
        readonly action: WecomSidebarProgressAction;
        readonly nextFollowUpAt?: string | null;
        readonly dealAmountCents?: number;
        readonly lostReason?: LeadLostReason;
        readonly note?: string;
        readonly intentLevel?: LeadIntentLevel;
        readonly idempotencyKey: string;
      },
    ) {
      const ctx = buildSidebarTenantContext(principal, traceId);
      const now = new Date();
      const { leadId } = await ensureLeadArchivedForExternalContact(principal, ctx, {
        externalUserId: input.externalUserId,
        pickedStoreId: input.storeId,
      });

      const res = await deps.leadSidebarPort.mutateLeadFromSidebar(ctx, {
        leadId,
        actor: {
          actorType: principal.identityTrack === 'BOUND_USER' ? 'USER' : 'WECOM_MEMBER',
          actorId: principal.boundUserId ?? principal.wecomMemberId,
          actorName: principal.memberName,
          wecomUserId: principal.wecomUserId,
          wecomMemberId: principal.wecomMemberId,
        },
        action: input.action,
        nextFollowUpAt: input.nextFollowUpAt ? new Date(input.nextFollowUpAt) : null,
        dealAmountCents: input.dealAmountCents,
        lostReason: input.lostReason,
        note: input.note,
        intentLevel: input.intentLevel,
        idempotencyKey: input.idempotencyKey,
        now,
      });

      if (!res.deduplicated) {
        await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomSidebarRepository.recordSidebarEvent(tx, principal.tenantId, {
            storeId: (res.lead.storeId as StoreId | null) ?? principal.storeScope.resolvedStoreId,
            wecomMemberId: principal.wecomMemberId,
            memberName: principal.memberName,
            eventKind: 'CRM_PROGRESS',
            leadId,
            leadActivityId: res.activity.id as LeadActivityId,
            dealAmountCents:
              input.action === 'MARK_WON' || input.action === 'APPEND_DEAL_AMOUNT'
                ? (input.dealAmountCents ?? null)
                : null,
            eventDateKey: formatShanghaiDateKey(now),
            now,
          }),
        );
      }

      return {
        leadStatus: res.lead.status,
        intentLevel: res.lead.intentLevel,
        dealAmountCents: res.lead.dealAmountCents,
        nextFollowUpAt: res.lead.nextFollowUpAt?.toISOString() ?? null,
        lastUndoableAction: res.lastUndoableAction,
      };
    },

    /** POST /single-chat/progress/undo：5 分钟防乱序撤回 + onUndoneInTx 同事务冲销助攻额（R4-P2-3） */
    async undoSingleChatProgress(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: { readonly externalUserId: string; readonly activityId: LeadActivityId; readonly idempotencyKey: string },
    ) {
      const ctx = buildSidebarTenantContext(principal, traceId);
      const owned = await assertAndResolveContactOwnership(principal, input.externalUserId);
      if (!owned.identity?.leadId) throw AppError.notFound('该客户尚未建档，无可撤回记录');

      const res = await deps.leadSidebarPort.undoSidebarAction(ctx, {
        leadId: owned.identity.leadId,
        activityId: input.activityId,
        actor: {
          actorType: principal.identityTrack === 'BOUND_USER' ? 'USER' : 'WECOM_MEMBER',
          actorId: principal.boundUserId ?? principal.wecomMemberId,
          actorName: principal.memberName,
          wecomUserId: principal.wecomUserId,
          wecomMemberId: principal.wecomMemberId,
        },
        idempotencyKey: input.idempotencyKey,
        onUndoneInTx: async (tx: TenantTx, undoneActivityId: LeadActivityId, now: Date) => {
          await wecomSidebarRepository.markEventRevertedByActivityId(tx, principal.tenantId, undoneActivityId, now);
        },
      });
      return {
        restoredStatus: res.restoredStatus,
        dealAmountCents: res.dealAmountCents,
        lastUndoableAction: null,
      };
    },

    /** POST /single-chat/tags：同步增删企微企业标签 */
    async updateSingleChatTags(
      principal: WecomSidebarPrincipal,
      input: { readonly externalUserId: string; readonly addTagIds: readonly string[]; readonly removeTagIds: readonly string[] },
    ) {
      const owned = await assertAndResolveContactOwnership(principal, input.externalUserId);
      await deps.gateway.markExternalContactTag(principal.tenantId, owned.conn.id, owned.creds, {
        wecomUserId: principal.wecomUserId,
        externalUserId: input.externalUserId,
        addTagIds: input.addTagIds,
        removeTagIds: input.removeTagIds,
      });
      const current = new Set(owned.identity?.corpTagIdsJson ?? []);
      for (const id of input.addTagIds) current.add(id);
      for (const id of input.removeTagIds) current.delete(id);
      const nextTags = [...current];
      if (owned.identity) {
        await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
          wecomIdentityRepository.updateCorpTagIds(tx, principal.tenantId, owned.identity!.id, nextTags),
        );
      }
      return { corpTagIds: nextTags };
    },

    /** POST /single-chat/ai-note/extract：两步 AI 帮记第 1 步（余额 >= 2 + LITE 20 次先扣次后扣分，不写 944） */
    async extractSingleChatNote(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: { readonly externalUserId: string; readonly rawText: string; readonly idempotencyKey?: string },
    ) {
      const ctx = buildSidebarTenantContext(principal, traceId);
      const owned = await assertAndResolveContactOwnership(principal, input.externalUserId);
      const tags = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        wecomConnectionRepository.listCorpTags(tx, principal.tenantId, owned.conn.id),
      );
      const noteHash = createHash('sha256').update(input.rawText).digest('hex').slice(0, 16);
      const idemKey =
        input.idempotencyKey ??
        `sidebar:note:${principal.tenantId}:${principal.wecomMemberId}:${input.externalUserId}:${noteHash}:${Math.floor(Date.now() / 10_000)}`;
      const exec = await executeSidebarAiWithZeroOverdraft(principal, ctx, {
        kind: 'NOTE',
        idempotencyKey: idemKey,
        runLlmAndCompliance: async (billingRef) => {
          if (!deps.modelPort.extractSidebarNote) {
            return {
              result: {
                cleanedSummary: input.rawText.slice(0, 200),
                suggestedIntentLevel: undefined,
                suggestedNextFollowUpAt: null,
                suggestedTagIds: [] as string[],
              },
              actualPoints: 1,
              costCnyMicros: 0,
              breakdown: [{ invocationId: 'note_fallback', modelKey: 'chat.fast', capabilityFamily: 'LLM', points: 1, costCnyMicros: 0 }],
            };
          }
          const out = await deps.modelPort.extractSidebarNote(ctx, {
            rawText: input.rawText,
            candidateTags: tags.slice(0, 30).map((t) => ({ tagId: t.wecomTagId, tagName: t.tagName })),
            billingContext: billingRef,
          });
          const suggestedNextFollowUpAt =
            out.suggestedFollowUpHours && out.suggestedFollowUpHours > 0
              ? new Date(Date.now() + out.suggestedFollowUpHours * 3600_000).toISOString()
              : null;
          return {
            result: {
              cleanedSummary: out.cleanedSummary,
              suggestedIntentLevel: out.suggestedIntentLevel,
              suggestedNextFollowUpAt,
              suggestedTagIds: out.suggestedTagIds,
            },
            actualPoints: out.usage.points,
            costCnyMicros: out.usage.costCnyMicros,
            breakdown: [out.usage],
          };
        },
      });
      return { ...exec.data, quotaRemaining: exec.quotaRemaining };
    },

    /** POST /single-chat/ai-note/commit：两步 AI 帮记第 2 步（0 积分幂等落库 944 与标签） */
    async commitSingleChatNote(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: {
        readonly externalUserId: string;
        readonly storeId?: StoreId;
        readonly summary: string;
        readonly intentLevel?: LeadIntentLevel;
        readonly nextFollowUpAt?: string | null;
        readonly addTagIds?: readonly string[];
        readonly idempotencyKey: string;
      },
    ) {
      if (input.nextFollowUpAt) {
        await this.recordSingleChatProgress(principal, traceId, {
          externalUserId: input.externalUserId,
          storeId: input.storeId,
          action: 'SET_FOLLOW_UP',
          nextFollowUpAt: input.nextFollowUpAt,
          note: input.summary,
          idempotencyKey: `${input.idempotencyKey}:followup`,
        });
      }
      if (input.intentLevel) {
        await this.recordSingleChatProgress(principal, traceId, {
          externalUserId: input.externalUserId,
          storeId: input.storeId,
          action: 'SET_INTENT_LEVEL',
          intentLevel: input.intentLevel,
          note: input.summary,
          idempotencyKey: `${input.idempotencyKey}:intent`,
        });
      }
      if (input.addTagIds && input.addTagIds.length > 0) {
        await this.updateSingleChatTags(principal, {
          externalUserId: input.externalUserId,
          addTagIds: input.addTagIds,
          removeTagIds: [],
        }).catch(() => undefined);
      }
      return { ok: true };
    },

    /** GET /reminder/:leadId：预约到期落地页数据（强制校验当前员工/门店归属，杜绝 IDOR 水平越权） */
    async getReminderDetail(principal: WecomSidebarPrincipal, leadId: LeadId) {
      const info = await deps.leadSidebarPort.findLeadWithRecentActivities(principal.tenantId, leadId, 4);
      if (!info) throw AppError.notFound('未找到该预约跟进线索');
      if (principal.boundRole !== 'tenant_owner') {
        const followUpWecomUserId = info.lead.metadataJson?.sidebarFollowUpWecomUserId;
        const isAssignedOwner =
          typeof followUpWecomUserId === 'string' && followUpWecomUserId === principal.wecomUserId;
        if (!isAssignedOwner) {
          if (info.lead.wecomExternalUserId) {
            await assertAndResolveContactOwnership(principal, info.lead.wecomExternalUserId);
          } else {
            const isSameStore =
              principal.storeScope.resolvedStoreId !== null &&
              info.lead.storeId === principal.storeScope.resolvedStoreId;
            if (!isSameStore) {
              throw AppError.forbidden('无权查看其他门店或同事的预约跟进提醒');
            }
          }
        }
      }
      return {
        leadId,
        customerName: info.lead.customerName,
        externalUserId: info.lead.wecomExternalUserId,
        status: info.lead.status,
        intentLevel: info.lead.intentLevel,
        nextFollowUpAt: info.lead.nextFollowUpAt?.toISOString() ?? null,
        note: (info.lead.metadataJson?.sidebarFollowUpNote as string | undefined) ?? info.lead.contactNote ?? null,
        promisedOffer: info.lead.promisedOffer,
      };
    },

    /** GET /group-chat/overview：群聊视角概览 + 单次 SQL 高意向交集（严禁在群里直发私密信息） */
    async getGroupChatOverview(principal: WecomSidebarPrincipal, chatId: string) {
      const ent = getWecomPlanEntitlements(principal.planCode);
      const { group, extMembers, memberNameMap } = await withTenantTransaction(
        deps.db,
        principal.tenantId,
        async (tx) => {
          const g = await wecomGroupRepository.findGroupByChatId(tx, principal.tenantId, principal.connectionId, chatId);
          if (!g) throw AppError.notFound('尚未同步到该客户群信息，请稍后再试');
          const inGroup = await wecomGroupRepository.isActiveMemberInGroup(tx, principal.tenantId, chatId, principal.wecomUserId);
          const isSameStoreManager =
            principal.boundRole === 'store_manager' &&
            principal.storeScope.resolvedStoreId !== null &&
            g.storeId !== null &&
            g.storeId === principal.storeScope.resolvedStoreId;
          if (principal.boundRole !== 'tenant_owner' && !inGroup && !isSameStoreManager) {
            throw AppError.forbidden('仅本群成员或同门店管理者可查看该客户群视角');
          }
          const [extList, allStaff] = await Promise.all([
            wecomGroupRepository.listActiveGroupMembers(tx, principal.tenantId, chatId, 2),
            wecomConnectionRepository.listMembers(tx, principal.tenantId, principal.connectionId),
          ]);
          return {
            group: g,
            extMembers: extList,
            memberNameMap: new Map(allStaff.map((s) => [s.wecomUserId, s.name])),
          };
        },
      );

      const extIds = extMembers.map((m) => m.memberUserId);
      const highIntentRows = await deps.leadSidebarPort.batchFindHighIntentByExternalUserIds(principal.tenantId, extIds);
      const highIntentExtIds = highIntentRows
        .map((l) => l.wecomExternalUserId)
        .filter((x): x is string => Boolean(x));
      const idRows =
        highIntentExtIds.length > 0
          ? await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
              wecomIdentityRepository.findByContactExternalUserIds(tx, principal.tenantId, principal.connectionId, highIntentExtIds),
            )
          : [];
      const identities = new Map(
        idRows.filter((i) => Boolean(i.contactExternalUserId)).map((i) => [i.contactExternalUserId!, i]),
      );
      const daysSinceLastBroadcast = group.lastBroadcastAt
        ? Math.floor((Date.now() - group.lastBroadcastAt.getTime()) / 86400_000)
        : null;

      return {
        group: {
          chatId: group.chatId,
          name: group.name,
          memberCount: group.memberCount,
          capacity: 200,
          joins7d: group.joins7dCount,
          leaves7d: group.leaves7dCount,
          daysSinceLastBroadcast,
          healthStatus: group.healthStatus,
          ownerName: group.ownerName || memberNameMap.get(group.ownerWecomUserId) || group.ownerWecomUserId,
        },
        highIntentLeads: highIntentRows.map((l) => {
          const extId = l.wecomExternalUserId ?? '';
          const idRow = identities.get(extId);
          return {
            leadId: l.id as LeadId,
            externalUserId: extId,
            customerName: l.customerName,
            intentLevel: l.intentLevel,
            isFriend: Boolean(idRow?.isFriend),
            followMemberName: idRow?.followWecomUserId
              ? (memberNameMap.get(idRow.followWecomUserId) ?? idRow.followWecomUserId)
              : null,
            promisedOffer: l.promisedOffer,
            summaryLines: [
              l.firstTouchIntentTag ? `关注：${l.firstTouchIntentTag}` : null,
              l.contactNote ? l.contactNote.slice(0, 60) : null,
            ].filter((x): x is string => Boolean(x)),
            icebreakerCopy: `您好 ${l.customerName}，看到您也在我们门店服务群里，之前了解的${l.firstTouchIntentTag ?? '体验方案'}有需要我这边私聊发实拍细节给您～`,
          };
        }),
        canSubmitKbCandidate: ent.allowSidebarKbCandidate,
      };
    },

    /** POST /group-chat/ai-assist：公开群聊风格 AI 帮回 */
    async runGroupChatAiAssist(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: { readonly chatId: string; readonly questionText: string; readonly idempotencyKey?: string },
    ) {
      const ctx = buildSidebarTenantContext(principal, traceId);
      const overview = await this.getGroupChatOverview(principal, input.chatId);
      const qHash = createHash('sha256').update(input.questionText).digest('hex').slice(0, 16);
      const idemKey =
        input.idempotencyKey ??
        `sidebar:grp-ai:${principal.tenantId}:${principal.wecomMemberId}:${input.chatId}:${qHash}:${Math.floor(Date.now() / 10_000)}`;
      const exec = await executeSidebarAiWithZeroOverdraft(principal, ctx, {
        kind: 'REPLY',
        idempotencyKey: idemKey,
        runLlmAndCompliance: async (billingRef) => {
          const kbSnippets = deps.kbSearchPort
            ? (await deps.kbSearchPort.search(ctx, { query: input.questionText, storeId: principal.storeScope.resolvedStoreId ?? undefined, topK: 3 }))
                .map((s) => `${s.title}：${s.content.slice(0, 200)}`)
            : [];
          const generated = deps.modelPort.generateSidebarReply
            ? await deps.modelPort.generateSidebarReply(ctx, {
                mode: 'GROUP',
                customerContext: `客户群：${overview.group.name}`,
                customerMessage: input.questionText,
                kbSnippets,
                billingContext: billingRef,
              })
            : {
                candidates: [{ styleLabel: '公开群回复', text: '感谢群里提问～关于这个细节我们已整理了标准说明，有个性化需求也欢迎随时私信顾问详聊。' }],
                usage: { invocationId: 'grp_fallback', modelKey: 'chat.fast', capabilityFamily: 'LLM', points: 1, costCnyMicros: 0 },
              };

          const candidates = [];
          for (const c of generated.candidates) {
            const chk = await deps.complianceGuard.checkFields(ctx, {
              text: c.text,
              channel: 'WECHAT_PRIVATE',
              scene: 'private_assist',
              aiDisclosureIncluded: true,
            });
            if (chk.decision === 'PASS') {
              candidates.push({ styleLabel: c.styleLabel, text: c.text, compliancePassed: true });
            } else {
              const rw = await deps.complianceGuard.rewriteFields(ctx, {
                text: c.text,
                mode: 'auto',
                channel: 'WECHAT_PRIVATE',
              });
              if (rw.decision === 'PASS' && rw.rewrittenText) {
                candidates.push({ styleLabel: c.styleLabel, text: rw.rewrittenText, compliancePassed: true });
              }
            }
          }
          if (candidates.length === 0) {
            throw AppError.complianceBlocked('生成的群聊回复触发私域合规限制，请调整提问后重试');
          }
          return {
            result: { candidates },
            actualPoints: generated.usage.points,
            costCnyMicros: generated.usage.costCnyMicros,
            breakdown: [generated.usage],
          };
        },
      });
      return { candidates: exec.data.candidates, quotaRemaining: exec.quotaRemaining };
    },

    /** POST /group-chat/kb-candidate：PRO+ 权限，校验群归属后脱敏沉淀至 928 统一反哺池（严禁直写 976 正式库） */
    async submitGroupKbCandidate(
      principal: WecomSidebarPrincipal,
      input: { readonly chatId: string; readonly question: string; readonly answer: string; readonly idempotencyKey: string },
    ) {
      const ent = getWecomPlanEntitlements(principal.planCode);
      if (!ent.allowSidebarKbCandidate) {
        throw AppError.of({
          code: 'WECOM_PLAN_REQUIRED',
          httpStatus: 403,
          message: '当前套餐暂不支持侧边栏沉淀好问答，请升级至全能增长小队',
          action: 'UPGRADE_PLAN',
        });
      }
      // 强校验 chatId 归属并取群所属 storeId，杜绝伪造 chatId 或跨店可见
      const groupStoreId = await withTenantTransaction(deps.db, principal.tenantId, async (tx) => {
        const g = await wecomGroupRepository.findGroupByChatId(tx, principal.tenantId, principal.connectionId, input.chatId);
        if (!g) throw AppError.notFound('未找到指定的客户群');
        const inGroup = await wecomGroupRepository.isActiveMemberInGroup(tx, principal.tenantId, input.chatId, principal.wecomUserId);
        const isSameStoreManager =
          principal.boundRole === 'store_manager' &&
          principal.storeScope.resolvedStoreId !== null &&
          g.storeId !== null &&
          g.storeId === principal.storeScope.resolvedStoreId;
        if (principal.boundRole !== 'tenant_owner' && !inGroup && !isSameStoreManager) {
          throw AppError.forbidden('仅本群成员或同门店管理者可沉淀该群好问答');
        }
        return g.storeId;
      });
      const maskedQ = maskSensitiveText(input.question.trim());
      const maskedA = maskSensitiveText(input.answer.trim());
      const fp = createHash('sha256').update(`${input.idempotencyKey}:${maskedQ}`).digest('hex').slice(0, 32);

      const row = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        wecomNurtureSyncRepository.createSidebarQaCandidate(tx, principal.tenantId, {
          storeId: groupStoreId ?? principal.storeScope.resolvedStoreId,
          clusterFingerprint: fp,
          title: maskedQ.slice(0, 80),
          maskedSampleQuotes: [maskedQ.slice(0, 200)],
          suggestedTitle: maskedQ.slice(0, 100),
          suggestedContent: maskedA.slice(0, 1500),
          submittedByWecomMemberId: principal.wecomMemberId,
          submittedByName: principal.memberName,
        }),
      );
      return { insightId: row.id, status: row.status };
    },

    /** GET /api/v1/merchant/scrm/sidebar/analytics：/scrm 助攻指标条 + ENTERPRISE 跨门店汇总 */
    async getSidebarAnalytics(ctx: TenantContext, days = 30): Promise<ScrmSidebarAnalyticsDto> {
      const safeDays = days === 7 ? 7 : 30;
      const sinceDateKey = formatShanghaiDateKey(new Date(Date.now() - safeDays * 86400_000));
      const scopeStoreId = ctx.role !== 'tenant_owner' ? (ctx.storeId ?? null) : null;

      const { events, storeNameMap, allowCrossStore } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const [evRows, stores] = await Promise.all([
            wecomSidebarRepository.listEventsSinceDateKey(tx, ctx.tenantId, sinceDateKey, scopeStoreId),
            storeRepository.listByTenant(tx, ctx.tenantId),
          ]);
          const planCode = ctx.entitlements?.planCode ?? 'TRIAL';
          const ent = getWecomPlanEntitlements(planCode);
          return {
            events: evRows,
            storeNameMap: new Map(stores.map((s) => [s.id as StoreId, s.name])),
            allowCrossStore: ent.allowCrossStoreSidebarRanking && ctx.role === 'tenant_owner',
          };
        },
      );

      let adoptedReplyCount = 0;
      let assetSentCount = 0;
      let crmProgressCount = 0;
      let wonDealCount = 0;
      let wonDealAmountCents = 0;
      const capsuleCounts = new Map<string, number>();
      const storeStats = new Map<
        string,
        { storeId: StoreId | null; members: Set<string>; assistCount: number; adoptedCount: number; wonDealAmountCents: number }
      >();

      for (const e of events) {
        if (e.eventKind === 'AI_REPLY_ADOPTED' || e.eventKind === 'AI_POLISH_ADOPTED') {
          adoptedReplyCount += 1;
          if (e.capsuleKey) capsuleCounts.set(e.capsuleKey, (capsuleCounts.get(e.capsuleKey) ?? 0) + 1);
        } else if (e.eventKind === 'ASSET_SENT' || e.eventKind === 'BRAND_CARD_SENT') {
          assetSentCount += 1;
        } else if (e.eventKind === 'CRM_PROGRESS') {
          crmProgressCount += 1;
          if (e.dealAmountCents && e.dealAmountCents > 0) {
            wonDealCount += 1;
            wonDealAmountCents += e.dealAmountCents;
          }
        }

        if (allowCrossStore) {
          const key = e.storeId ?? '__GLOBAL__';
          const cur = storeStats.get(key) ?? {
            storeId: e.storeId,
            members: new Set<string>(),
            assistCount: 0,
            adoptedCount: 0,
            wonDealAmountCents: 0,
          };
          cur.members.add(e.wecomMemberId);
          cur.assistCount += 1;
          if (e.eventKind === 'AI_REPLY_ADOPTED' || e.eventKind === 'AI_POLISH_ADOPTED') cur.adoptedCount += 1;
          if (e.dealAmountCents && e.dealAmountCents > 0) cur.wonDealAmountCents += e.dealAmountCents;
          storeStats.set(key, cur);
        }
      }

      const capsuleLabelMap = new Map([...DEFAULT_CAPSULES, ...WON_CAPSULES].map((c) => [c.key, c.label]));
      return {
        days: safeDays,
        totalAssistCount: events.length,
        adoptedReplyCount,
        assetSentCount,
        crmProgressCount,
        wonDealCount,
        wonDealAmountCents,
        ...(allowCrossStore
          ? {
              crossStoreRanking: [...storeStats.values()]
                .map((s) => ({
                  storeId: s.storeId,
                  storeName: s.storeId ? (storeNameMap.get(s.storeId) ?? '门店') : '全品牌通用',
                  activeMemberCount: s.members.size,
                  assistCount: s.assistCount,
                  adoptedCount: s.adoptedCount,
                  wonDealAmountCents: s.wonDealAmountCents,
                }))
                .sort((a, b) => b.wonDealAmountCents - a.wonDealAmountCents || b.assistCount - a.assistCount),
              topAdoptedCapsules: [...capsuleCounts.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([capsuleKey, adoptCount]) => ({
                  capsuleKey,
                  label: capsuleLabelMap.get(capsuleKey) ?? capsuleKey,
                  adoptCount,
                })),
            }
          : {}),
      };
    },

    /** Feature 903：企微单聊侧边栏（340px）客诉急救（复用侧边栏日额度 + 8s AbortSignal 超时降级 + 980 合规闸门） */
    async runSingleChatComplaintFirstAid(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: SidebarComplaintFirstAidBody,
    ): Promise<SidebarComplaintFirstAidResultDto> {
      const ctx = buildSidebarTenantContext(principal, traceId);
      const brief = await this.getSingleChatBrief(principal, input.externalUserId);
      const fallback = getLocalComplaintFallback(input.scene);

      try {
        const exec = await executeSidebarAiWithZeroOverdraft(principal, ctx, {
          kind: 'COMPLAINT_AID',
          idempotencyKey:
            input.idempotencyKey ?? `sidebar:aid:${principal.tenantId}:${principal.wecomMemberId}:${Date.now()}`,
          runLlmAndCompliance: async (billingRef) => {
            const policySnippets = deps.kbSearchPort
              ? (
                  await deps.kbSearchPort
                    .search(ctx, {
                      query: '退费 售后 客诉 退款政策',
                      storeId: principal.storeScope.resolvedStoreId ?? undefined,
                      topK: 2,
                    })
                    .catch(() => [])
                ).map((s) => `${s.title}：${s.content.slice(0, 200)}`)
              : [];

            if (!deps.modelPort.generateComplaintFirstAid) {
              throw new Error('COMPLAINT_AID_MODEL_NOT_CONFIGURED');
            }

            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(new Error('COMPLAINT_AID_TIMEOUT')), 8_000);
            let generated;
            try {
              generated = await deps.modelPort.generateComplaintFirstAid(ctx, {
                scene: input.scene,
                customerMessage: input.customerMessage,
                customerContext: `客户：${brief.contact.displayName}；门店：${brief.contact.storeName ?? '默认门店'}；阶段：${brief.stage ?? '未建档'}；近况：${brief.briefLines.slice(0, 2).join('；')}`,
                policySnippets,
                billingContext: billingRef,
                signal: ac.signal,
              });
            } finally {
              clearTimeout(timer);
            }

            const candidateScripts =
              generated.safeScripts.length > 0 ? generated.safeScripts.slice(0, 2) : fallback.safeScripts;
            const safeScripts: Array<{ readonly styleLabel: string; readonly text: string; readonly compliancePassed: boolean }> = [];
            for (const [idx, script] of candidateScripts.entries()) {
              const chk = await deps.complianceGuard.checkFields(ctx, {
                text: script.text,
                channel: 'WECHAT_PRIVATE',
                scene: 'private_assist',
                aiDisclosureIncluded: true,
              });
              if (chk.decision === 'PASS') {
                safeScripts.push({ styleLabel: script.styleLabel, text: script.text, compliancePassed: true });
              } else {
                const rw = await deps.complianceGuard.rewriteFields(ctx, {
                  text: script.text,
                  mode: 'auto',
                  channel: 'WECHAT_PRIVATE',
                });
                const candidateText = rw.rewrittenText?.trim();
                const recheck = candidateText
                  ? await deps.complianceGuard.checkFields(ctx, {
                      text: candidateText,
                      channel: 'WECHAT_PRIVATE',
                      scene: 'private_assist',
                      aiDisclosureIncluded: true,
                    })
                  : null;
                safeScripts.push(
                  recheck?.decision === 'PASS' && candidateText
                    ? { styleLabel: script.styleLabel, text: candidateText, compliancePassed: true }
                    : { ...fallback.safeScripts[idx % fallback.safeScripts.length]!, compliancePassed: true },
                );
              }
            }

            return {
              result: {
                degraded: false,
                forbiddenPhrases:
                  generated.forbiddenPhrases.length > 0 ? generated.forbiddenPhrases.slice(0, 3) : fallback.forbiddenPhrases,
                safeScripts,
                evidenceTips:
                  generated.evidenceTips.length > 0 ? generated.evidenceTips.slice(0, 2) : fallback.evidenceTips,
                disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
              },
              actualPoints: generated.usage.points,
              costCnyMicros: generated.usage.costCnyMicros,
              breakdown: [generated.usage],
            };
          },
        });
        return { ...exec.data, quotaRemaining: exec.quotaRemaining };
      } catch (err) {
        if (
          err instanceof AppError &&
          ['WECOM_SIDEBAR_AI_QUOTA_EXCEEDED', 'BILLING_INSUFFICIENT_CREDITS', 'CREDIT_ACCOUNT_FROZEN'].includes(err.code)
        ) {
          throw err;
        }
        deps.logger.warn(
          { err, traceId, tenantId: principal.tenantId },
          '企微客诉急救模型超时/异常，已自动切换本地急救防线',
        );
        return {
          degraded: true,
          degradedNotice: LEGAL_COPY.SIDEBAR_DEGRADED_NOTICE,
          forbiddenPhrases: fallback.forbiddenPhrases,
          safeScripts: fallback.safeScripts,
          evidenceTips: fallback.evidenceTips,
          disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
          quotaRemaining: brief.aiQuotaState.remaining,
        };
      }
    },

    /** Feature 903：企微侧边栏高危客诉一键上报老板并留档（10m 防重 + 946 按门店投递 + 失效 908 缓存） */
    async escalateSingleChatComplaint(
      principal: WecomSidebarPrincipal,
      traceId: TraceId,
      input: SidebarComplaintEscalateBody,
    ): Promise<SidebarComplaintEscalateResultDto> {
      const brief = await this.getSingleChatBrief(principal, input.externalUserId);
      // 严禁非老板信任客户端请求体 input.storeId，防止篡改归属门店并越权通知他店店长
      const authoritativeStoreId = (brief.contact.storeId ?? principal.storeScope.resolvedStoreId ?? null) as StoreId | null;
      if (
        principal.boundRole !== 'tenant_owner' &&
        input.storeId &&
        input.storeId !== authoritativeStoreId
      ) {
        throw AppError.forbidden('当前账号仅可上报所属门店的客户客诉');
      }
      const targetStoreId = (
        principal.boundRole === 'tenant_owner'
          ? (input.storeId ?? authoritativeStoreId)
          : authoritativeStoreId
      ) as StoreId | null;

      const dedupKey = RedisKeys.legalComplaintEscalateDedup(principal.tenantId, input.externalUserId);
      const existingCaseId = await deps.redis.get(dedupKey).catch(() => null);
      if (existingCaseId) {
        return {
          caseId: existingCaseId,
          deduplicated: true,
          message: '该客户 10 分钟内已上报老板并留档，无需重复提交',
        };
      }

      const caseId = IdFactory.legalDisputeCase();
      const acquired = await deps.redis.set(dedupKey, caseId, 'EX', 600, 'NX').catch(() => 'OK');
      if (!acquired) {
        const hit = await deps.redis.get(dedupKey).catch(() => null);
        return {
          caseId: hit ?? caseId,
          deduplicated: true,
          message: '该客户 10 分钟内已上报老板并留档，无需重复提交',
        };
      }

      const fallback = getLocalComplaintFallback(input.scene);
      const sceneLabel = WECOM_COMPLAINT_SCENE_LABELS[input.scene];
      const customerName = brief.contact.displayName || '企微客户';
      const title = `企微一线高危客诉：${customerName}（${sceneLabel}）`;
      const payload = input.firstAidPayload;

      try {
        await withTenantTransaction(deps.db, principal.tenantId, async (tx) => {
          await legalDisputeCaseRepository.create(tx, principal.tenantId, {
            id: caseId,
            storeId: targetStoreId,
            createdBy: (principal.boundUserId ?? ('usr_wecom_sidebar' as UserId)) as UserId,
            caseType: 'COMPLAINT_12315',
            status: 'OPEN',
            sourceChannel: 'WECOM_SIDEBAR',
            customerName,
            externalUserId: input.externalUserId,
            title,
            facts: {
              scene: input.scene,
              sceneLabel,
              customerMessage: input.customerMessage,
              reportedByMemberName: principal.memberName,
              storeName: brief.contact.storeName,
            },
            playbookPayload: {
              riskAssessment: `一线员工 ${principal.memberName} 在企微单聊触发「${sceneLabel}」紧急上报，请尽快跟进处理并在电脑端生成和解协议或标记已处理。`,
              safeScripts: (payload?.safeScripts ?? fallback.safeScripts).map((s) => s.text),
              forbiddenPhrases: [...(payload?.forbiddenPhrases ?? fallback.forbiddenPhrases)],
              evidenceChecklist: [...(payload?.evidenceTips ?? fallback.evidenceTips)],
            },
            citations: [],
          });

          const users = await userRepository.listByTenant(tx, principal.tenantId);
          const recipients = resolveLegalAlertRecipients(
            users.map((u) => ({
              userId: u.id as UserId,
              role: u.role,
              storeId: (u.storeId as StoreId | null) ?? null,
              status: u.status,
            })),
            targetStoreId,
          );
          if (recipients.length > 0) {
            await proactiveBroadcastRepository.insertMany(
              tx,
              principal.tenantId,
              recipients.map((userId) => ({
                userId,
                broadcastKind: 'THRESHOLD_ALERT' as const,
                title,
                cardPayload: {
                  broadcastKind: 'THRESHOLD_ALERT' as const,
                  title,
                  timestampLabel: '紧急上报',
                  tone: 'danger' as const,
                  summaryText: `顾客「${customerName}」：${input.customerMessage.slice(0, 80)}`,
                  primaryNavPath: `/legal?tab=ledger&disputeId=${caseId}`,
                  primaryNavLabel: '查看客诉详情',
                },
              })),
            );
          }
        });
      } catch (err) {
        // DB 事务失败必须回滚删除防重锁，严禁锁死一线员工 10 分钟导致高危客诉静默丢失
        await deps.redis.del(dedupKey).catch(() => undefined);
        throw err;
      }

      await invalidateDashboardSnapshotCache(deps.redis, principal.tenantId).catch(() => undefined);
      deps.logger.info(
        { traceId, tenantId: principal.tenantId, caseId, storeId: targetStoreId },
        '企微侧边栏高危客诉已落库并推送老板/店长 946 播报',
      );
      return {
        caseId,
        deduplicated: false,
        message: LEGAL_COPY.SIDEBAR_ESCALATE_SUCCESS,
      };
    },
  };
}

export type WecomSidebarCopilotService = ReturnType<typeof createWecomSidebarCopilotService>;
