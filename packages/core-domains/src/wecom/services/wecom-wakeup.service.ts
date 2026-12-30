import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  subscriptionRepository,
  wecomConnectionRepository,
  wecomNurtureRepository,
  wecomNurtureWriteRepository,
  withTenantTransaction,
  type LingShuDb,
  type WecomWakeupCampaignRow,
  type WecomWakeupDispatchRow,
} from '@lingshu/db';
import type { DistributedLockPort, RedisHandle } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  IdFactory,
  RedisKeys,
  type AssetId,
  type LeadIntentLevel,
  type Logger,
  type StoreId,
  type TenantContext,
  type WecomCampaignStatus,
  type WecomWakeupCampaignId,
  type WecomWakeupGroupSummary,
  type WecomWakeupTier,
} from '@lingshu/shared';
import { decryptCredentialPayload, type CredentialKeyRing } from '@lingshu/shared/credential-cipher';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import type { LeadNurtureQueryPort } from '../../lead/lead-nurture-query.port.js';
import type { WecomComplianceGuardPort } from './wecom-compliance.helper.js';
import type {
  WecomAssetSearchPort,
  WecomDecryptedCredentials,
  WecomGatewayPort,
  WecomHitlSyncPort,
  WecomHitlSyncTxResult,
  WecomModelPort,
} from '../ports.js';
import {
  assertWecomNurtureCreditOrThrow,
  evaluateFrequencyEligibility,
  formatDateInShanghai,
  formatYearMonthInShanghai,
  startOfMonthInShanghai,
} from './wecom-credit-precheck.helper.js';
import {
  assertWecomStoreScope,
  deleteExternalReceiptOutbox,
  finalizeCampaignStatusInTx,
  NUDGE_COOLDOWN_SEC,
  NUDGE_MIN_ELAPSED_MS,
  openWecomUnknownRecoveryCaseInTx,
  readExternalReceiptOutbox,
  resolveAndUploadWecomAssets,
  stageExternalReceiptOutbox,
  verifyConnectionAndStaffActiveReadOnly,
} from './wecom-nurture-dispatch.helper.js';

export interface WecomWakeupServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly keyRing: CredentialKeyRing;
  readonly creditQuery: CreditQueryPort;
  readonly meteringService: MeteringService;
  readonly modelPort: WecomModelPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly leadNurtureQuery: LeadNurtureQueryPort;
  readonly assetSearchPort?: WecomAssetSearchPort;
  readonly hitlSyncPort?: WecomHitlSyncPort;
  readonly logger: Logger;
  readonly clock?: () => Date;
  /** 仅用于集成测试故障注入：在企微受理后、本地落库前抛出错误验证 24h 暂存箱补偿 */
  readonly onAfterGatewayAcceptForTest?: (dispatchId: string, msgId: string) => void;
}

const TIER_DAYS: Record<WecomWakeupTier, number> = { D3: 3, D7: 7, D15: 15 };

export function createWecomWakeupService(deps: WecomWakeupServiceDeps) {
  const nowFn = () => deps.clock?.() ?? new Date();

  /** 0 积分沉默商机扫描与东八区防骚扰前置过滤 */
  async function scanSilentOpportunities(
    ctx: TenantContext,
    input: { readonly storeId?: StoreId | null; readonly tiers?: readonly WecomWakeupTier[]; readonly intentLevels?: readonly LeadIntentLevel[] },
  ) {
    const now = nowFn();
    const tiers = input.tiers && input.tiers.length > 0 ? input.tiers : (['D3', 'D7', 'D15'] as const);
    const minDays = Math.min(...tiers.map((t) => TIER_DAYS[t]));
    const silentBefore = new Date(now.getTime() - minDays * 24 * 3600 * 1000);
    const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : input.storeId;
    const rawLeads = await deps.leadNurtureQuery.listSilentWecomLeads(ctx, {
      storeId: effectiveStoreId,
      intentLevels: input.intentLevels,
      silentBefore,
      limit: 500,
    });

    const freqSince = new Date(
      Math.min(startOfMonthInShanghai(now).getTime(), now.getTime() - 3 * 24 * 3600 * 1000),
    );
    const { touchesByExt, identityByExt, activeMemberIds, conn } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const connRow = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
      const extIds = rawLeads.map((l) => l.wecomExternalUserId);
      const [touches, identities, members] = await Promise.all([
        wecomNurtureRepository.listRecentTouchesByExternalUserIds(tx, ctx.tenantId, extIds, freqSince),
        extIds.length > 0 && connRow
          ? wecomNurtureWriteRepository.listIdentitiesByExternalIds(tx, ctx.tenantId, connRow.id, extIds)
          : Promise.resolve([]),
        connRow ? wecomConnectionRepository.listMembers(tx, ctx.tenantId, connRow.id) : Promise.resolve([]),
      ]);
      const tMap = new Map<string, Array<{ sentMonthKey: string; sentDateKey: string; touchedAt: Date }>>();
      for (const t of touches) {
        const arr = tMap.get(t.externalUserId) ?? [];
        arr.push(t);
        tMap.set(t.externalUserId, arr);
      }
      return {
        touchesByExt: tMap,
        identityByExt: new Map(identities.map((i) => [i.contactExternalUserId!, i])),
        activeMemberIds: new Set(members.filter((m) => m.isActive).map((m) => m.wecomUserId)),
        conn: connRow,
      };
    });

    const skippedSummary: Record<string, number> = {
      DAILY_LIMIT: 0,
      MONTHLY_LIMIT: 0,
      COOLDOWN_3D: 0,
      DELETED_FRIEND: 0,
      STAFF_INACTIVE: 0,
    };
    const seenExt = new Set<string>();
    const eligible: Array<{
      readonly leadId: typeof rawLeads[number]['leadId'];
      readonly externalUserId: string;
      readonly wecomUserId: string;
      readonly bucketKey: string;
      readonly bucketLabel: string;
      readonly reasonBasis: string;
    }> = [];

    for (const lead of rawLeads) {
      if (seenExt.has(lead.wecomExternalUserId)) continue;
      seenExt.add(lead.wecomExternalUserId);
      const idRow = identityByExt.get(lead.wecomExternalUserId);
      // 强校验 isFriend 且未删好友，严禁缺行 fallback 误放行仅入群未加微成员（INV-06）
      if (!idRow || !idRow.isFriend || idRow.isDeletedByCustomer) {
        skippedSummary.DELETED_FRIEND = (skippedSummary.DELETED_FRIEND ?? 0) + 1;
        continue;
      }
      const wecomUserId = idRow?.followWecomUserId ?? [...activeMemberIds][0];
      if (!wecomUserId || (activeMemberIds.size > 0 && !activeMemberIds.has(wecomUserId))) {
        skippedSummary.STAFF_INACTIVE = (skippedSummary.STAFF_INACTIVE ?? 0) + 1;
        continue;
      }
      const freq = evaluateFrequencyEligibility(now, touchesByExt.get(lead.wecomExternalUserId) ?? []);
      if (!freq.eligible) {
        skippedSummary[freq.reason] = (skippedSummary[freq.reason] ?? 0) + 1;
        continue;
      }
      // 无对话存量老客降级按企微企业标签 + 沉默梯队分桶（BR-05）
      const daysSilent = Math.max(1, Math.floor((now.getTime() - lead.lastTouchAt.getTime()) / (24 * 3600 * 1000)));
      const tierLabel = daysSilent >= 15 ? '15天温情唤醒' : daysSilent >= 7 ? '7天破冰' : '3天热追';
      const concern = lead.intentTag?.trim() || (idRow?.corpTagIdsJson?.[0] ? `标签客群(${idRow.corpTagIdsJson[0]})` : tierLabel);
      eligible.push({
        leadId: lead.leadId,
        externalUserId: lead.wecomExternalUserId,
        wecomUserId,
        bucketKey: `grp_${concern.slice(0, 20)}`,
        bucketLabel: concern.slice(0, 40),
        reasonBasis: lead.intentTag ? `历史顾虑：${lead.intentTag}` : `存量标签与沉默时长：${tierLabel}`,
      });
    }

    return { conn, eligible, skippedSummary, totalSkipped: Object.values(skippedSummary).reduce((a, b) => a + b, 0) };
  }

  /** 起草沉默唤醒方案：余额 >= 0 最前置预检 -> <=5 互斥分组 -> 932 配图 -> 980 合规 -> 落库 PENDING_APPROVAL */
  async function draftCampaign(
    ctx: TenantContext,
    input: {
      readonly storeId?: StoreId | null;
      readonly tiers?: readonly WecomWakeupTier[];
      readonly intentLevels?: readonly LeadIntentLevel[];
      readonly title?: string;
      readonly triggerSource?: 'MANUAL' | 'ROUTINE' | 'WORKBENCH';
      readonly idempotencyKey: string;
    },
  ): Promise<WecomWakeupCampaignRow> {
    if (input.triggerSource !== 'ROUTINE') {
      assertPermission(ctx, 'content.generate');
    }
    if (input.storeId) {
      assertWecomStoreScope(ctx, input.storeId, '无权为其他门店起草沉默唤醒方案');
    }
    const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : (input.storeId ?? ctx.storeId ?? null);
    const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureRepository.findCampaignByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
    );
    if (existing) return existing;

    const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      subscriptionRepository.findByTenant(tx, ctx.tenantId),
    );
    const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
    if (ent.monthlyWakeupCampaignLimit <= 0) {
      throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '当前套餐不支持沉默唤醒，请升级套餐。', action: 'UPGRADE_PLAN' });
    }

    const scan = await scanSilentOpportunities(ctx, input);
    if (!scan.conn || scan.conn.status !== 'ACTIVE') {
      throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，请先检测连接。' });
    }
    if (scan.eligible.length === 0) {
      throw AppError.validation({ tiers: ['当前筛选条件下暂无可触达的沉默客户（均已触达上限或处于 3 天冷却窗）'] });
    }

    // 按桶聚合，严格上限 <= 5 组，超出并入第 5 组，且单客互斥
    const bucketMap = new Map<string, { label: string; reasonBasis: string; members: typeof scan.eligible }>();
    for (const item of scan.eligible) {
      let key = item.bucketKey;
      if (!bucketMap.has(key) && bucketMap.size >= 5) {
        key = [...bucketMap.keys()][4]!;
      }
      const bucket = bucketMap.get(key) ?? { label: item.bucketLabel, reasonBasis: item.reasonBasis, members: [] };
      bucket.members.push(item);
      bucketMap.set(key, bucket);
    }

    const estimatedPoints = Math.max(2, bucketMap.size * 2);
    // 最前置只读预检（余额 >= 0 且 ACTIVE，严禁透支，INV-03）
    await assertWecomNurtureCreditOrThrow(deps.creditQuery, ctx, estimatedPoints);

    const hold = await deps.meteringService.estimateAndHold(ctx, {
      meterKey: 'wecom.wakeup_draft',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPoints },
      idempotencyKey: `wwdraft:${input.idempotencyKey}`,
      allowOverdraft: false,
    });

    try {
      const targetStoreId = effectiveStoreId;
      const storeName = targetStoreId
        ? ((await withTenantTransaction(deps.db, ctx.tenantId, (tx) => storeRepository.findById(tx, ctx.tenantId, targetStoreId)))?.name ?? '门店')
        : '全门店';

      const bucketsInput = [...bucketMap.entries()].map(([groupKey, b]) => ({
        groupKey,
        label: b.label,
        reasonBasis: b.reasonBasis,
        customerCount: b.members.length,
      }));

      let generatedTexts = new Map<string, string>();
      let actualPoints = Math.max(1, bucketsInput.length);
      let costCnyMicros = bucketsInput.length * 6_000;
      const breakdown: Array<{
        readonly invocationId: string;
        readonly modelKey: string;
        readonly capabilityFamily: string;
        readonly points: number;
        readonly costCnyMicros: number;
      }> = [];

      if (deps.modelPort.draftWakeupGroups) {
        const res = await deps.modelPort.draftWakeupGroups(ctx, {
          storeName,
          buckets: bucketsInput,
          maxOutputTokens: 500,
          billingContext: {
            mode: 'AGGREGATE_TO_PARENT',
            parentBizKey: `wecom_wakeup_draft:${input.idempotencyKey}`,
            parentHoldId: hold.holdId,
          },
        });
        for (const g of res.groups) generatedTexts.set(g.groupKey, g.text);
        actualPoints = Math.max(1, res.usage.points);
        costCnyMicros = res.usage.costCnyMicros;
        breakdown.push(res.usage);
      }

      await deps.meteringService.settleAggregatedCommit(ctx, {
        holdId: hold.holdId,
        actualPoints,
        costCnyMicros,
        capOverdraftAtLimit: true,
        breakdown,
      });

      const recalledAssets =
        targetStoreId && deps.assetSearchPort
          ? await deps.assetSearchPort.searchStorePhotos(ctx, { storeId: targetStoreId, query: storeName, limit: 1 }).catch(() => [])
          : [];
      const defaultAssetIds: AssetId[] = recalledAssets[0] ? [recalledAssets[0].assetId] : [];

      const groups: WecomWakeupGroupSummary[] = [];
      const draftRecipients: Array<{ groupKey: string; leadId: typeof scan.eligible[number]['leadId']; externalUserId: string; wecomUserId: string }> = [];
      for (const [groupKey, b] of bucketMap.entries()) {
        const text =
          generatedTexts.get(groupKey) ??
          `您好，之前聊到您关注「${b.label}」，本周${storeName}刚好有到店体验名额，方便的话我把详情发您参考～`;
        const comp = await deps.complianceGuard.checkFields(ctx, {
          text,
          channel: 'WECHAT_PRIVATE',
          scene: 'private_assist',
          aiDisclosureIncluded: true,
        });
        if (comp.decision === 'BLOCK') {
          throw AppError.complianceBlocked(`话术分组「${b.label}」触发合规拦截，请调整后再试`);
        }
        groups.push({
          groupKey,
          label: b.label,
          reasonBasis: b.reasonBasis,
          text,
          assetIds: defaultAssetIds,
          customerCount: b.members.length,
          enabled: true,
        });
        for (const m of b.members) {
          draftRecipients.push({ groupKey, leadId: m.leadId, externalUserId: m.externalUserId, wecomUserId: m.wecomUserId });
        }
      }

      const now = nowFn();
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomNurtureWriteRepository.insertCampaign(tx, ctx.tenantId, {
          id: IdFactory.wecomWakeupCampaign(),
          tenantId: ctx.tenantId,
          connectionId: scan.conn!.id,
          storeId: targetStoreId,
          title: input.title?.trim() || `${formatDateInShanghai(now)} 沉默唤醒方案（${scan.eligible.length}人）`,
          triggerSource: input.triggerSource ?? 'MANUAL',
          tiersJson: [...(input.tiers ?? ['D3', 'D7', 'D15'])],
          intentLevelsJson: [...(input.intentLevels ?? ['A', 'B', 'C'])],
          status: 'PENDING_APPROVAL',
          eligibleCount: scan.eligible.length,
          skippedSummaryJson: scan.skippedSummary,
          groupsJson: groups,
          draftRecipientsJson: draftRecipients,
          createdByUserId: ctx.userId,
          idempotencyKey: input.idempotencyKey,
          createdAt: now,
          updatedAt: now,
        }),
      );
    } catch (err) {
      await deps.meteringService.releaseHold(ctx, { holdId: hold.holdId, failureReason: 'wakeup_draft_failed' }).catch(() => undefined);
      throw err;
    }
  }

  /** 行内微调分组开关、话术与实拍图（实时复过 980 合规） */
  async function updateCampaignDraft(
    ctx: TenantContext,
    campaignId: WecomWakeupCampaignId,
    input: {
      readonly title?: string;
      readonly groups: ReadonlyArray<{
        readonly groupKey: string;
        readonly enabled?: boolean;
        readonly text?: string;
        readonly assetIds?: readonly AssetId[];
      }>;
    },
  ): Promise<WecomWakeupCampaignRow> {
    assertPermission(ctx, 'content.generate');
    for (const g of input.groups) {
      if (g.text) {
        const comp = await deps.complianceGuard.checkFields(ctx, {
          text: g.text,
          channel: 'WECHAT_PRIVATE',
          scene: 'private_assist',
          aiDisclosureIncluded: true,
        });
        if (comp.decision === 'BLOCK') {
          throw AppError.complianceBlocked('微调话术包含违禁词，请修改后再保存。');
        }
      }
    }
    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const camp = await wecomNurtureRepository.lockCampaignForUpdate(tx, ctx.tenantId, campaignId);
      if (!camp) throw AppError.notFound('沉默唤醒方案不存在');
      assertWecomStoreScope(ctx, camp.storeId, '无权修改其他门店的沉默唤醒方案');
      if (camp.status !== 'DRAFT' && camp.status !== 'PENDING_APPROVAL') {
        throw AppError.conflict('仅草稿或待审批方案支持微调');
      }
      const patchByKey = new Map(input.groups.map((g) => [g.groupKey, g]));
      const nextGroups = camp.groupsJson.map((g) => {
        const p = patchByKey.get(g.groupKey);
        if (!p) return g;
        return {
          ...g,
          enabled: p.enabled ?? g.enabled,
          text: p.text ?? g.text,
          assetIds: p.assetIds ? [...p.assetIds] : g.assetIds,
        };
      });
      const updated = await wecomNurtureWriteRepository.updateCampaignFields(tx, ctx.tenantId, campaignId, {
        ...(input.title ? { title: input.title } : {}),
        groupsJson: nextGroups,
        updatedAt: nowFn(),
      });
      return updated!;
    });
  }

  /** L2 审批批准或驳回（固定分布式锁序 hitl:decide -> wecom:conn-write；短锁占配额，外调移出长锁，P0-5A） */
  async function decideCampaign(
    ctx: TenantContext,
    campaignId: WecomWakeupCampaignId,
    input: { readonly decision: 'APPROVED' | 'REJECTED'; readonly reason?: string; readonly idempotencyKey: string },
    opts?: { readonly fromHitlResume?: boolean },
  ): Promise<WecomWakeupCampaignRow> {
    assertPermission(ctx, 'content.publish');
    const preCamp = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureRepository.findCampaignById(tx, ctx.tenantId, campaignId),
    );
    if (!preCamp) throw AppError.notFound('沉默唤醒方案不存在');
    assertWecomStoreScope(ctx, preCamp.storeId, '无权审批其他门店的沉默唤醒方案');

    const now = nowFn();
    const monthKey = formatYearMonthInShanghai(now);
    const dateKey = formatDateInShanghai(now);
    const needHitlLock = Boolean(preCamp.approvalId) && opts?.fromHitlResume !== true;

    const runInConnLock = () =>
      deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:conn-write:${preCamp.connectionId}` },
          ttlMs: 15_000,
          autoRenew: true,
          maxDurationMs: 30_000,
        },
        async () =>
          withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            // PG 固定锁序 1/3：hitl_approvals
            let hitlSync: WecomHitlSyncTxResult | null = null;
            if (needHitlLock && preCamp.approvalId && deps.hitlSyncPort) {
              hitlSync = await deps.hitlSyncPort.syncScrmDecisionInTx(tx, ctx, {
                approvalId: preCamp.approvalId,
                cardKind: 'wecom_wakeup_confirm',
                decision: input.decision,
                reason: input.reason ?? null,
                decisionIdempotencyKey: `scrm-decide:${input.idempotencyKey}`,
                decidedAt: now,
              });
              if (hitlSync.outcome === 'CONFLICT_TERMINAL') {
                if (hitlSync.latestStatus !== 'APPROVED') {
                  await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, [preCamp.approvalId], now);
                }
                return { conflict: true as const, latestStatus: hitlSync.latestStatus };
              }
            }

            // PG 固定锁序 2/3：wecom_connections
            const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
            // PG 固定锁序 3/3：wecom_wakeup_campaigns
            const camp = await wecomNurtureRepository.lockCampaignForUpdate(tx, ctx.tenantId, campaignId);
            if (!camp) throw AppError.notFound('沉默唤醒方案不存在');
            assertWecomStoreScope(ctx, camp.storeId, '无权审批其他门店的沉默唤醒方案');

            if (input.decision === 'REJECTED') {
              if (camp.status !== 'PENDING_APPROVAL' && camp.status !== 'DRAFT') {
                return { alreadyHandled: true as const, camp, hitlSync };
              }
              const cancelled = await wecomNurtureWriteRepository.updateCampaignFields(tx, ctx.tenantId, campaignId, {
                status: 'CANCELLED',
                updatedAt: now,
              });
              return { alreadyHandled: true as const, camp: cancelled!, hitlSync };
            }

            if (camp.status !== 'PENDING_APPROVAL') {
              return { alreadyHandled: true as const, camp, hitlSync };
            }
            if (!conn || conn.id !== camp.connectionId || conn.status !== 'ACTIVE') {
              throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，已暂停新任务下发。' });
            }
            if (camp.storeId) {
              const store = await storeRepository.findById(tx, ctx.tenantId, camp.storeId);
              if (!store || store.deletedAt || store.status === 'FROZEN') {
                throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '目标门店已冻结，已暂停新任务下发。' });
              }
            }

            const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
            const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
            const usedCount = await wecomNurtureRepository.countMonthlyWakeupQuotaUsed(tx, ctx.tenantId, monthKey);
            if (usedCount >= ent.monthlyWakeupCampaignLimit) {
              throw AppError.of({
                code: 'PLAN_QUOTA_EXCEEDED',
                httpStatus: 403,
                message: '本月沉默唤醒配额已用完，请升级套餐。',
                action: 'UPGRADE_PLAN',
              });
            }

            const enabledGroupMap = new Map(camp.groupsJson.filter((g) => g.enabled !== false).map((g) => [g.groupKey, g]));
            const members = await wecomConnectionRepository.listMembers(tx, ctx.tenantId, conn.id);
            const memberNameMap = new Map(members.map((m) => [m.wecomUserId, m.name]));

            // 审批锁内二次频控与实时线索状态/好友关系过滤（P1-03 + 927 INV-06）
            const freqSince = new Date(
              Math.min(startOfMonthInShanghai(now).getTime(), now.getTime() - 3 * 24 * 3600 * 1000),
            );
            const candidateRecipients = camp.draftRecipientsJson.filter((r) => enabledGroupMap.has(r.groupKey));
            const candidateExts = candidateRecipients.map((r) => r.externalUserId);
            const candidateLeadIds = candidateRecipients.map((r) => r.leadId);
            const [recentTouches, leadStatusMap, identityRows] = await Promise.all([
              wecomNurtureRepository.listRecentTouchesByExternalUserIds(tx, ctx.tenantId, candidateExts, freqSince),
              deps.leadNurtureQuery.listLeadStatusesInTx(tx, ctx.tenantId, candidateLeadIds),
              wecomNurtureWriteRepository.listIdentitiesByExternalIds(tx, ctx.tenantId, conn.id, candidateExts),
            ]);
            const identityMap = new Map(identityRows.map((i) => [i.contactExternalUserId!, i]));
            const touchesByExt = new Map<string, Array<{ sentMonthKey: string; sentDateKey: string; touchedAt: Date }>>();
            for (const t of recentTouches) {
              const arr = touchesByExt.get(t.externalUserId) ?? [];
              arr.push(t);
              touchesByExt.set(t.externalUserId, arr);
            }

            const dispatchBuckets = new Map<
              string,
              { groupKey: string; wecomUserId: string; recipients: typeof camp.draftRecipientsJson }
            >();
            const dedupExt = new Set<string>();
            for (const r of camp.draftRecipientsJson) {
              if (!enabledGroupMap.has(r.groupKey) || dedupExt.has(r.externalUserId)) continue;
              const liveLead = leadStatusMap.get(r.leadId);
              if (!liveLead || ['WON', 'LOST', 'INVALID'].includes(liveLead.status)) continue;
              if (liveLead.lastFollowedAt && liveLead.lastFollowedAt.getTime() > camp.createdAt.getTime()) continue;
              const liveId = identityMap.get(r.externalUserId);
              if (!liveId || !liveId.isFriend || liveId.isDeletedByCustomer) continue;
              const freq = evaluateFrequencyEligibility(now, touchesByExt.get(r.externalUserId) ?? []);
              if (!freq.eligible) continue;
              dedupExt.add(r.externalUserId);
              const dKey = `${r.groupKey}::${r.wecomUserId}`;
              const bucket = dispatchBuckets.get(dKey) ?? { groupKey: r.groupKey, wecomUserId: r.wecomUserId, recipients: [] };
              bucket.recipients.push(r);
              dispatchBuckets.set(dKey, bucket);
            }
            if (dispatchBuckets.size === 0) {
              throw AppError.validation({ groups: ['所有目标客户均已触发防骚扰上限，无可下发名单'] });
            }

            const staffDispatches: Array<{
              readonly dispatchId: WecomWakeupDispatchRow['id'];
              readonly claimId: string;
              readonly groupKey: string;
              readonly wecomUserId: string;
              readonly text: string;
              readonly assetIds: readonly AssetId[];
              readonly externalUserIds: readonly string[];
            }> = [];

            const uniqueStaff = new Set<string>();
            for (const bucket of dispatchBuckets.values()) {
              const group = enabledGroupMap.get(bucket.groupKey)!;
              const dispatchId = IdFactory.wecomWakeupDispatch();
              const claimId = `clm_${dispatchId}`;
              uniqueStaff.add(bucket.wecomUserId);
              await wecomNurtureWriteRepository.insertDispatch(tx, ctx.tenantId, {
                id: dispatchId,
                tenantId: ctx.tenantId,
                campaignId: camp.id,
                connectionId: conn.id,
                groupKey: bucket.groupKey,
                wecomUserId: bucket.wecomUserId,
                staffName: memberNameMap.get(bucket.wecomUserId) ?? bucket.wecomUserId,
                claimId,
                targetCount: bucket.recipients.length,
                dispatchStatus: 'PENDING',
                createdAt: now,
                updatedAt: now,
              });
              await wecomNurtureWriteRepository.insertRecipientsBatch(
                tx,
                ctx.tenantId,
                bucket.recipients.map((r) => ({
                  id: IdFactory.wecomWakeupRecipient(),
                  tenantId: ctx.tenantId,
                  campaignId: camp.id,
                  dispatchId,
                  groupKey: bucket.groupKey,
                  leadId: r.leadId,
                  externalUserId: r.externalUserId,
                  wecomUserId: bucket.wecomUserId,
                  sentMonthKey: monthKey,
                  sentDateKey: dateKey,
                  receiptStatus: 'QUEUED' as const,
                  touchedAt: now,
                  createdAt: now,
                  updatedAt: now,
                })),
              );
              staffDispatches.push({
                dispatchId,
                claimId,
                groupKey: bucket.groupKey,
                wecomUserId: bucket.wecomUserId,
                text: group.text,
                assetIds: group.assetIds,
                externalUserIds: bucket.recipients.map((r) => r.externalUserId),
              });
            }

            await wecomNurtureWriteRepository.updateCampaignFields(tx, ctx.tenantId, camp.id, {
              status: 'DISPATCHING',
              quotaConsumed: true,
              quotaMonthKey: monthKey,
              totalStaffCount: uniqueStaff.size,
              approvedByUserId: ctx.userId,
              dispatchedAt: now,
              draftRecipientsJson: [],
              updatedAt: now,
            });

            const creds = decryptCredentialPayload<WecomDecryptedCredentials>(conn.encryptedCredentials, deps.keyRing);
            const allAssetIds = [...new Set(staffDispatches.flatMap((d) => d.assetIds))];
            return {
              alreadyHandled: false as const,
              connectionId: conn.id,
              storeId: camp.storeId,
              creds,
              allAssetIds,
              staffDispatches,
              hitlSync,
            };
          }),
      );

    const prepared = needHitlLock
      ? await deps.lock.withLock(
          {
            target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `hitl:decide:${preCamp.approvalId!}` },
            ttlMs: 15_000,
            autoRenew: true,
            waitTimeoutMs: 3_000,
          },
          runInConnLock,
        )
      : await runInConnLock();

    if ('conflict' in prepared) {
      throw AppError.of({
        code: 'HITL_APPROVAL_ALREADY_DECIDED',
        httpStatus: 409,
        message:
          prepared.latestStatus === 'APPROVED'
            ? '该唤醒方案已由工作台批准下发，请刷新查看进度'
            : '该唤醒方案关联的工作台审批单已驳回、过期或作废，已自动取消草稿',
      });
    }

    if (prepared.hitlSync && 'afterCommit' in prepared.hitlSync && prepared.hitlSync.afterCommit && deps.hitlSyncPort) {
      await deps.hitlSyncPort.publishAfterCommit(ctx, prepared.hitlSync.afterCommit);
    }
    if (prepared.alreadyHandled) return prepared.camp;

    // Step 2: 外调移出连接长锁，改持任务级托管锁（autoRenew: true）
    return deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:wakeup-exec:${campaignId}` },
        ttlMs: 30_000,
        autoRenew: true,
        maxDurationMs: 120_000,
      },
      async (handle) => {
        let mediaIdMap: Map<AssetId, string>;
        try {
          mediaIdMap = await resolveAndUploadWecomAssets(
            deps,
            ctx,
            prepared.connectionId,
            prepared.creds,
            prepared.storeId,
            prepared.allAssetIds,
          );
        } catch (err) {
          // 932 素材变 BLOCKED 或失效：全批置 FAILED 并释放配额
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            for (const item of prepared.staffDispatches) {
              await wecomNurtureRepository.markDispatchAndRecipientsStatusInTx(tx, ctx.tenantId, item.dispatchId, 'FAILED', 'FAILED', '素材未通过合规复核');
            }
            await finalizeCampaignStatusInTx(tx, ctx.tenantId, campaignId);
          });
          throw err;
        }

        const chunkSize = 3;
        for (let idx = 0; idx < prepared.staffDispatches.length; idx += chunkSize) {
          const batch = prepared.staffDispatches.slice(idx, idx + chunkSize);
          await handle.checkpoint('remote');
          const activeState = await verifyConnectionAndStaffActiveReadOnly(
            deps.db,
            ctx.tenantId,
            prepared.connectionId,
            prepared.storeId,
            batch.map((b) => b.wecomUserId),
          );
          if (!activeState.connectionActive) {
            // P1-R5：撤权时将当前 batch 起全部剩余未执行 dispatches 与 recipients 一并置 FAILED
            const remaining = prepared.staffDispatches.slice(idx);
            await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
              for (const rem of remaining) {
                await wecomNurtureRepository.markDispatchAndRecipientsStatusInTx(
                  tx,
                  ctx.tenantId,
                  rem.dispatchId,
                  'FAILED',
                  'FAILED',
                  'WECOM_CONNECTION_INACTIVE',
                );
              }
            });
            break;
          }

          await Promise.all(
            batch.map(async (item) => {
              if (!activeState.activeUserIds.has(item.wecomUserId)) {
                await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                  wecomNurtureRepository.markDispatchAndRecipientsStatusInTx(tx, ctx.tenantId, item.dispatchId, 'STAFF_RESIGNED', 'FAILED', '成员已离职或无权限'),
                );
                return;
              }
              let res: { readonly msgId: string };
              try {
                if (!deps.gateway.addMsgTemplate) {
                  throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 501, message: '未实现企业群发接口' });
                }
                res = await deps.gateway.addMsgTemplate(ctx.tenantId, prepared.connectionId, prepared.creds, {
                  senderWecomUserId: item.wecomUserId,
                  externalUserIds: item.externalUserIds,
                  text: item.text,
                  attachments: item.assetIds.map((aid) => ({ msgtype: 'image' as const, image: { media_id: mediaIdMap.get(aid)! } })),
                });
              } catch (err) {
                await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                  wecomNurtureRepository.markDispatchAndRecipientsStatusInTx(
                    tx,
                    ctx.tenantId,
                    item.dispatchId,
                    'FAILED',
                    'FAILED',
                    err instanceof Error ? err.message : '外发失败',
                  ),
                );
                return;
              }

              // P0-03：企微已受理返回 msgId，后续写库/暂存箱失败绝不进入外层 catch 误标 FAILED
              try {
                deps.onAfterGatewayAcceptForTest?.(item.dispatchId, res.msgId);
                await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                  wecomNurtureWriteRepository.updateDispatchFields(tx, ctx.tenantId, item.dispatchId, {
                    wecomMsgId: res.msgId,
                    dispatchStatus: 'DISPATCHED',
                    dispatchedAt: nowFn(),
                    updatedAt: nowFn(),
                  }),
                );
              } catch (dbErr) {
                await stageExternalReceiptOutbox(deps.redis, ctx.tenantId, item.dispatchId, item.claimId, { wecomMsgId: res.msgId }).catch((outboxErr) => {
                  deps.logger.error({ tenantId: ctx.tenantId, dispatchId: item.dispatchId, err: outboxErr }, 'failed to stage wakeup receipt outbox');
                });
                deps.logger.error({ tenantId: ctx.tenantId, dispatchId: item.dispatchId, err: dbErr }, 'wakeup receipt staged to 24h outbox');
              }
            }),
          );
        }

        const finalized = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          finalizeCampaignStatusInTx(tx, ctx.tenantId, campaignId),
        );
        return finalized!;
      },
    );
  }

  /** 0 积分轻催超 4h 未确认员工（单员工 12h 冷却防刷屏，BR-06） */
  async function nudgeUnconfirmedStaff(
    ctx: TenantContext,
    campaignId: WecomWakeupCampaignId,
  ): Promise<{ readonly nudgedCount: number; readonly skippedCooldownCount: number }> {
    assertPermission(ctx, 'content.publish');
    const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      subscriptionRepository.findByTenant(tx, ctx.tenantId),
    );
    const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
    if (!ent.allowStaffNudge) {
      throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '员工超时轻催需全能增长小队及以上套餐。', action: 'UPGRADE_PLAN' });
    }
    const { camp, dispatches, creds } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const c = await wecomNurtureRepository.findCampaignById(tx, ctx.tenantId, campaignId);
      if (!c) throw AppError.notFound('沉默唤醒方案不存在');
      assertWecomStoreScope(ctx, c.storeId, '无权轻催其他门店的沉默唤醒任务');
      const conn = await wecomConnectionRepository.findById(tx, ctx.tenantId, c.connectionId);
      if (!conn || conn.status !== 'ACTIVE') {
        throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效' });
      }
      const list = await wecomNurtureRepository.listDispatchesByCampaign(tx, ctx.tenantId, campaignId);
      const dec = decryptCredentialPayload<WecomDecryptedCredentials>(conn.encryptedCredentials, deps.keyRing);
      return { camp: c, dispatches: list, creds: dec };
    });

    const now = nowFn();
    let nudgedCount = 0;
    let skippedCooldownCount = 0;
    for (const d of dispatches) {
      if (d.dispatchStatus !== 'DISPATCHED' || !d.dispatchedAt) continue;
      if (now.getTime() - d.dispatchedAt.getTime() < NUDGE_MIN_ELAPSED_MS) continue;
      const cdKey = RedisKeys.wecomNudgeCooldown(ctx.tenantId, campaignId, d.wecomUserId);
      const ok = await deps.redis.set(cdKey, '1', 'EX', NUDGE_COOLDOWN_SEC, 'NX');
      if (!ok) {
        skippedCooldownCount += 1;
        continue;
      }
      await deps.gateway.sendAppMessage(ctx.tenantId, camp.connectionId, creds, {
        toWecomUserId: d.wecomUserId,
        content: `【待确认提醒】您有一条「${camp.title}」企业群发任务等待在手机企微确认发送（覆盖 ${d.targetCount} 位客户），点一下即可送达。`,
      });
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomNurtureWriteRepository.updateDispatchFields(tx, ctx.tenantId, d.id, {
          lastNudgedAt: now,
          nudgeCount: d.nudgeCount + 1,
          updatedAt: now,
        }),
      );
      nudgedCount += 1;
    }
    return { nudgedCount, skippedCooldownCount };
  }

  /** 滞留 PENDING dispatch 补偿恢复（先非阻塞检查执行锁互斥；命中 24h 暂存箱幂等回补；超 5m 真无回执置 UNKNOWN + 登记 952，P0-04 / P1-R4） */
  async function recoverStuckDispatch(
    ctx: TenantContext,
    dispatch: { readonly id: WecomWakeupDispatchRow['id']; readonly campaignId: WecomWakeupCampaignId; readonly claimId: string; readonly updatedAt: Date },
  ): Promise<'BACKFILLED' | 'MARKED_UNKNOWN' | 'WAITING'> {
    try {
      return await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:wakeup-exec:${dispatch.campaignId}` },
          ttlMs: 10_000,
          waitTimeoutMs: 0,
        },
        async () => {
          const outbox = await readExternalReceiptOutbox<{ wecomMsgId: string }>(deps.redis, ctx.tenantId, dispatch.id, dispatch.claimId);
          if (outbox?.wecomMsgId) {
            const outcome = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
              // 拿锁后行锁重读 DB 最新态，防止在途外发刚完成落库被旧快照覆写（TOCTOU，P1-R2-02）
              const latest = await wecomNurtureWriteRepository.lockDispatchForUpdate(tx, ctx.tenantId, dispatch.id);
              if (!latest || latest.dispatchStatus !== 'PENDING') return 'WAITING' as const;
              await wecomNurtureWriteRepository.updateDispatchFields(tx, ctx.tenantId, dispatch.id, {
                wecomMsgId: outbox.wecomMsgId,
                dispatchStatus: 'DISPATCHED',
                dispatchedAt: nowFn(),
                updatedAt: nowFn(),
              });
              await finalizeCampaignStatusInTx(tx, ctx.tenantId, dispatch.campaignId);
              return 'BACKFILLED' as const;
            });
            if (outcome === 'BACKFILLED') {
              await deleteExternalReceiptOutbox(deps.redis, ctx.tenantId, dispatch.id, dispatch.claimId);
            }
            return outcome;
          }
          if (nowFn().getTime() - dispatch.updatedAt.getTime() > 5 * 60 * 1000) {
            return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
              const latest = await wecomNurtureWriteRepository.lockDispatchForUpdate(tx, ctx.tenantId, dispatch.id);
              if (!latest || latest.dispatchStatus !== 'PENDING') return 'WAITING' as const;
              if (nowFn().getTime() - latest.updatedAt.getTime() <= 5 * 60 * 1000) return 'WAITING' as const;
              await wecomNurtureWriteRepository.updateDispatchFields(tx, ctx.tenantId, dispatch.id, {
                dispatchStatus: 'UNKNOWN',
                updatedAt: nowFn(),
              });
              await openWecomUnknownRecoveryCaseInTx(tx, ctx.tenantId, 'WECOM_WAKEUP_DISPATCH_UNKNOWN', dispatch.id);
              await finalizeCampaignStatusInTx(tx, ctx.tenantId, dispatch.campaignId);
              return 'MARKED_UNKNOWN' as const;
            });
          }
          return 'WAITING' as const;
        },
      );
    } catch {
      return 'WAITING';
    }
  }

  /** 回采单条 dispatch 官方回执（支持 nextCursor 翻页 + 按状态分桶批量 UPDATE 消除 N+1）并更新 72h 归因与 /crm 时间轴 */
  async function pollDispatchReceipt(ctx: TenantContext, dispatchId: WecomWakeupDispatchRow['id']): Promise<void> {
    if (!deps.gateway.getGroupmsgTask || !deps.gateway.getGroupmsgSendResult) return;
    const loaded = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const d = await wecomNurtureWriteRepository.findDispatchById(tx, ctx.tenantId, dispatchId);
      if (!d || !d.wecomMsgId) return null;
      const conn = await wecomConnectionRepository.findById(tx, ctx.tenantId, d.connectionId);
      if (!conn || conn.status !== 'ACTIVE') return null;
      const creds = decryptCredentialPayload<WecomDecryptedCredentials>(conn.encryptedCredentials, deps.keyRing);
      const recipients = await wecomNurtureWriteRepository.listRecipientsByDispatch(tx, ctx.tenantId, d.id);
      return { d, creds, recipients };
    });
    if (!loaded) return;

    const taskRes = await deps.gateway.getGroupmsgTask(ctx.tenantId, loaded.d.connectionId, loaded.creds, { msgid: loaded.d.wecomMsgId! });
    const staffTask = taskRes.taskList.find((t) => t.wecomUserId === loaded.d.wecomUserId);
    const confirmed = staffTask?.status === 2;
    const allSendList: Array<{ readonly externalUserId: string; readonly status: number }> = [];
    if (confirmed) {
      let cursor: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const pageRes = await deps.gateway.getGroupmsgSendResult(ctx.tenantId, loaded.d.connectionId, loaded.creds, {
          msgid: loaded.d.wecomMsgId!,
          userId: loaded.d.wecomUserId,
          ...(cursor ? { cursor } : {}),
        });
        allSendList.push(...pageRes.sendList);
        if (!pageRes.nextCursor || pageRes.sendList.length === 0) break;
        cursor = pageRes.nextCursor;
      }
    }

    const now = nowFn();
    const newlyDeliveredLeads: Array<{ leadId: typeof loaded.recipients[number]['leadId']; extId: string }> = [];
    const deliveredIds: Array<typeof loaded.recipients[number]['id']> = [];
    const notFriendIds: Array<typeof loaded.recipients[number]['id']> = [];
    const monthlyLimitIds: Array<typeof loaded.recipients[number]['id']> = [];
    const deletedFriendExtIds: string[] = [];

    const rcptByExt = new Map(loaded.recipients.map((r) => [r.externalUserId, r]));
    for (const s of allSendList) {
      const r = rcptByExt.get(s.externalUserId);
      if (!r) continue;
      if (s.status === 1) {
        deliveredIds.push(r.id);
        if (r.receiptStatus !== 'DELIVERED') newlyDeliveredLeads.push({ leadId: r.leadId, extId: r.externalUserId });
      } else if (s.status === 2) {
        notFriendIds.push(r.id);
        deletedFriendExtIds.push(s.externalUserId);
      } else if (s.status === 3) {
        monthlyLimitIds.push(r.id);
      }
    }
    const sentCount = deliveredIds.length;
    const rejectedCount = notFriendIds.length + monthlyLimitIds.length;

    await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      if (deliveredIds.length > 0) {
        await wecomNurtureWriteRepository.updateRecipientsStatusBatch(tx, ctx.tenantId, deliveredIds, 'DELIVERED', undefined, now);
      }
      if (notFriendIds.length > 0) {
        await wecomNurtureWriteRepository.updateRecipientsStatusBatch(
          tx,
          ctx.tenantId,
          notFriendIds,
          'REJECTED_NOT_FRIEND',
          '客户已删除好友',
          now,
        );
      }
      if (monthlyLimitIds.length > 0) {
        await wecomNurtureWriteRepository.updateRecipientsStatusBatch(
          tx,
          ctx.tenantId,
          monthlyLimitIds,
          'REJECTED_MONTHLY_LIMIT',
          '客户本月已达企微群发接收上限',
          now,
        );
      }
      if (deletedFriendExtIds.length > 0) {
        await wecomNurtureWriteRepository.markIdentitiesDeletedByCustomer(
          tx,
          ctx.tenantId,
          loaded.d.connectionId,
          deletedFriendExtIds,
          true,
          now,
        );
      }
      await wecomNurtureWriteRepository.updateDispatchFields(tx, ctx.tenantId, loaded.d.id, {
        dispatchStatus: confirmed ? (rejectedCount > 0 ? 'PARTIAL_REJECTED' : 'CONFIRMED') : 'DISPATCHED',
        sentCount,
        rejectedCount,
        confirmedAt: confirmed ? loaded.d.confirmedAt ?? now : loaded.d.confirmedAt,
        lastSyncedAt: now,
        updatedAt: now,
      });
    });

    if (newlyDeliveredLeads.length > 0) {
      await deps.leadNurtureQuery.appendNurtureActivitiesBatch(
        ctx,
        newlyDeliveredLeads.map((l) => ({
          leadId: l.leadId,
          activityType: 'WECOM_WAKEUP_SENT',
          actorType: 'SYSTEM',
          actorId: 'usr_system_wecom',
          actorName: '企微沉默唤醒',
          summary: '已通过企微企业群发向客户送达沉默唤醒消息',
          payloadJson: { campaignId: loaded.d.campaignId, dispatchId: loaded.d.id },
        })),
      );
    }
  }

  async function listCampaigns(ctx: TenantContext, filter: { readonly storeId?: StoreId; readonly status?: WecomCampaignStatus }) {
    assertPermission(ctx, 'lead.view');
    const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : filter.storeId;
    return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureRepository.listCampaigns(tx, ctx.tenantId, {
        ...filter,
        ...(effectiveStoreId ? { storeId: effectiveStoreId } : {}),
      }),
    );
  }

  async function getCampaignDetail(ctx: TenantContext, campaignId: WecomWakeupCampaignId) {
    assertPermission(ctx, 'lead.view');
    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const campaign = await wecomNurtureRepository.findCampaignById(tx, ctx.tenantId, campaignId);
      if (!campaign) throw AppError.notFound('沉默唤醒方案不存在');
      if (ctx.role !== 'tenant_owner' && ctx.storeId && campaign.storeId && campaign.storeId !== ctx.storeId) {
        throw AppError.forbidden('无权查看其他门店的沉默唤醒方案');
      }
      const [dispatches, recipients] = await Promise.all([
        wecomNurtureRepository.listDispatchesByCampaign(tx, ctx.tenantId, campaignId),
        wecomNurtureRepository.listRecipientsByCampaign(tx, ctx.tenantId, campaignId),
      ]);
      return { campaign, dispatches, recipients };
    });
  }

  return {
    scanSilentOpportunities,
    draftCampaign,
    updateCampaignDraft,
    decideCampaign,
    nudgeUnconfirmedStaff,
    recoverStuckDispatch,
    pollDispatchReceipt,
    listCampaigns,
    getCampaignDetail,
  };
}
