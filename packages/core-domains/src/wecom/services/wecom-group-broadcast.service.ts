import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  recoveryRepository,
  storeRepository,
  subscriptionRepository,
  wecomConnectionRepository,
  wecomGroupRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
  type WecomGroupBroadcastRow,
} from '@lingshu/db';
import type { DistributedLockPort, RedisHandle } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  IdFactory,
  RedisKeys,
  type AssetId,
  type Logger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
  type WecomGroupBroadcastDispatchId,
  type WecomGroupBroadcastId,
} from '@lingshu/shared';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import type { WecomHitlSyncPort } from '../nurture-ports.js';
import type { WecomAssetSearchPort, WecomGatewayPort, WecomModelPort } from '../ports.js';
import type { WecomComplianceGuardPort } from './wecom-compliance.helper.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';
import { assertWecomNurtureCreditOrThrow } from './wecom-credit-precheck.helper.js';

const MAX_CHATS_PER_BATCH = 200;
const RECEIPT_TTL_SEC = 24 * 3600;
const NUDGE_DELAY_MS = 4 * 3600 * 1000;
const NUDGE_COOLDOWN_SEC = 12 * 3600;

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

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code =
    (err as { code?: string; cause?: { code?: string } }).code ??
    (err as { cause?: { code?: string } }).cause?.code;
  return code === '23505';
}

/**
 * 客户群群发主单状态收敛（R2-P0-4 / INV-07）：
 * - 含 PENDING | UNKNOWN -> 保持 DISPATCHING 锁月配额；
 * - 含 DISPATCHED（待群主确认）-> 置 SENT，绝不秒变 COMPLETED；
 * - 全部脱离 PENDING | DISPATCHED | UNKNOWN 后：全失败 -> FAILED 并退月配额，部分失败 -> PARTIAL_FAILED，全成 -> COMPLETED。
 */
export async function finalizeGroupBroadcastStatusInTx(
  tx: TenantTx,
  tenantId: TenantId,
  broadcastId: WecomGroupBroadcastId,
  now: Date = new Date(),
): Promise<WecomGroupBroadcastRow | null> {
  const [bcast, dispatches, targets] = await Promise.all([
    wecomGroupRepository.lockBroadcastById(tx, tenantId, broadcastId),
    wecomGroupRepository.listDispatchesByBroadcast(tx, tenantId, broadcastId),
    wecomGroupRepository.listTargetsByBroadcast(tx, tenantId, broadcastId),
  ]);
  if (!bcast || bcast.status === 'CANCELLED') return bcast;

  const hasPendingOrUnknown = dispatches.some(
    (d) => d.dispatchStatus === 'PENDING' || d.dispatchStatus === 'UNKNOWN',
  );
  const hasDispatched = dispatches.some((d) => d.dispatchStatus === 'DISPATCHED');
  const deliveredGroups = targets.filter((t) => t.receiptStatus === 'DELIVERED').length;
  const failedGroups = targets.filter(
    (t) => t.receiptStatus === 'FAILED' || t.receiptStatus === 'REJECTED_DAILY_LIMIT',
  ).length;
  const confirmedOwners = dispatches.filter((d) => d.dispatchStatus === 'CONFIRMED').length;

  if (hasPendingOrUnknown) {
    return wecomGroupRepository.updateBroadcastRollup(tx, tenantId, broadcastId, {
      status: 'DISPATCHING',
      deliveredGroupCount: deliveredGroups,
      failedGroupCount: failedGroups,
      confirmedOwnerCount: confirmedOwners,
      lastReceiptSyncedAt: now,
    });
  }

  if (hasDispatched) {
    return wecomGroupRepository.updateBroadcastRollup(tx, tenantId, broadcastId, {
      status: 'SENT',
      deliveredGroupCount: deliveredGroups,
      failedGroupCount: failedGroups,
      confirmedOwnerCount: confirmedOwners,
      lastReceiptSyncedAt: now,
    });
  }

  const allFailed = dispatches.length > 0 && dispatches.every((d) => d.dispatchStatus === 'FAILED');
  const anyFailed =
    dispatches.some((d) => d.dispatchStatus === 'FAILED' || d.dispatchStatus === 'PARTIAL_FAILED') ||
    failedGroups > 0;
  const nextStatus = allFailed ? 'FAILED' : anyFailed ? 'PARTIAL_FAILED' : 'COMPLETED';

  return wecomGroupRepository.updateBroadcastRollup(tx, tenantId, broadcastId, {
    status: nextStatus,
    quotaConsumed: allFailed ? false : bcast.quotaConsumed,
    deliveredGroupCount: deliveredGroups,
    failedGroupCount: failedGroups,
    confirmedOwnerCount: confirmedOwners,
    lastReceiptSyncedAt: now,
  });
}

export interface WecomGroupBroadcastServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly creditQuery: CreditQueryPort;
  readonly meteringService: MeteringService;
  readonly modelPort: WecomModelPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly assetSearchPort: WecomAssetSearchPort;
  readonly hitlSyncPort?: WecomHitlSyncPort;
  readonly logger: Logger;
}

export function createWecomGroupBroadcastService(deps: WecomGroupBroadcastServiceDeps) {
  async function assertBroadcastEntitlement(ctx: TenantContext) {
    const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      subscriptionRepository.findByTenant(tx, ctx.tenantId),
    );
    const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
    if (ent.monthlyGroupBroadcastLimit <= 0) {
      throw AppError.of({
        code: 'WECOM_PLAN_REQUIRED',
        httpStatus: 403,
        message: '客户群精准合规群发需升级至全能增长小队或企业定制版',
        action: 'UPGRADE_PLAN',
      });
    }
    return ent;
  }

  async function dispatchBatchesOutsideLock(
    ctx: TenantContext,
    broadcastId: WecomGroupBroadcastId,
    input: {
      readonly connectionId: import('@lingshu/shared').WecomConnectionId;
      readonly contentText: string;
      readonly assetIds: readonly AssetId[];
      readonly storeId: StoreId | null;
    },
  ): Promise<void> {
    await deps.lock.withLock(
      { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:group-bcast-exec:${broadcastId}` }, ttlMs: 30_000 },
      async () => {
        const connCtx = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
        );
        if (!connCtx || connCtx.connection.id !== input.connectionId || !deps.gateway.addGroupMsgTemplate) {
          return;
        }

        // 先批量复核并上传可选 932 实拍图
        const imageMediaIds: string[] = [];
        if (input.assetIds.length > 0 && deps.assetSearchPort.resolveAssetsForWecomDispatch) {
          const resolvedAssets = await deps.assetSearchPort.resolveAssetsForWecomDispatch(
            ctx,
            ctx.tenantId,
            input.storeId,
            input.assetIds,
          );
          for (const asset of resolvedAssets) {
            const downloaded = await deps.assetSearchPort.downloadAssetBuffer(
              asset.storageKey,
              asset.providerCode,
              asset.mimeType,
            );
            const uploaded = await deps.gateway.uploadTempMedia(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
              type: 'image',
              buffer: downloaded.buffer,
              filename: downloaded.filename,
              tokenScope: 'app',
            });
            imageMediaIds.push(uploaded.mediaId);
          }
        }

        const dispatches = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomGroupRepository.listDispatchesByBroadcast(tx, ctx.tenantId, broadcastId),
        );
        const pendingBatches = dispatches.filter((d) => d.dispatchStatus === 'PENDING');

        // 逐批派发（有界并发 3）
        const CONCURRENCY = 3;
        for (let i = 0; i < pendingBatches.length; i += CONCURRENCY) {
          const slice = pendingBatches.slice(i, i + CONCURRENCY);
          await Promise.all(
            slice.map(async (batch) => {
              try {
                const res = await deps.gateway.addGroupMsgTemplate!(
                  ctx.tenantId,
                  connCtx.connection.id,
                  connCtx.creds,
                  {
                    sender: batch.ownerWecomUserId,
                    chatIdList: batch.chatIdsJson,
                    text: input.contentText,
                    imageMediaIds: imageMediaIds.length > 0 ? imageMediaIds : undefined,
                  },
                );
                // 写 24h 回执暂存箱
                await deps.redis
                  .set(
                    RedisKeys.externalOperationReceipt(ctx.tenantId, batch.id, batch.claimId),
                    JSON.stringify({ wecomMsgId: res.msgId, receivedAt: new Date().toISOString() }),
                    'EX',
                    RECEIPT_TTL_SEC,
                  )
                  .catch(() => undefined);

                const now = new Date();
                await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
                  await wecomGroupRepository.updateDispatch(tx, ctx.tenantId, batch.id, {
                    dispatchStatus: 'DISPATCHED',
                    wecomMsgId: res.msgId,
                    dispatchedAt: now,
                  });
                  await wecomGroupRepository.markGroupBroadcastSentTime(
                    tx,
                    ctx.tenantId,
                    connCtx.connection.id,
                    batch.chatIdsJson,
                    now,
                  );
                });
              } catch (err) {
                const isExplicitReject =
                  err instanceof AppError &&
                  (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 422 || !err.retryable);
                const now = new Date();
                await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
                  if (isExplicitReject) {
                    // 明确网关拒收：置 FAILED 并释放当日日 1 唯一索引槽位
                    await wecomGroupRepository.updateDispatch(tx, ctx.tenantId, batch.id, {
                      dispatchStatus: 'FAILED',
                      resolutionNote: err instanceof Error ? err.message.slice(0, 200) : '企微网关拒收',
                    });
                    await wecomGroupRepository.updateTargetsStatusByDispatch(
                      tx,
                      ctx.tenantId,
                      batch.id,
                      ['QUEUED'],
                      'FAILED',
                      { rejectReasonText: err instanceof Error ? err.message.slice(0, 120) : '企微网关拒收' },
                    );
                  } else {
                    // 真未知异常：保持目标 QUEUED 锁槽，批次置 UNKNOWN 登 952
                    await wecomGroupRepository.updateDispatch(tx, ctx.tenantId, batch.id, {
                      dispatchStatus: 'UNKNOWN',
                      resolutionNote: '企微受理超时或写库中断，待人工核实回执',
                    });
                    await recoveryRepository.discover(tx, ctx.tenantId, {
                      kind: 'WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN',
                      objectId: batch.id,
                      ownerId: ctx.userId ?? ('usr_system_wecom' as UserId),
                      deadline: new Date(now.getTime() + 24 * 3600_000),
                      evidenceRef: `wgbd:${batch.id}:DISCOVER`,
                    });
                  }
                });
              }
            }),
          );
        }

        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          finalizeGroupBroadcastStatusInTx(tx, ctx.tenantId, broadcastId, new Date()),
        );
      },
    );
  }

  return {
    async listBroadcasts(ctx: TenantContext) {
      assertPermission(ctx, 'lead.view');
      const storeId = ctx.role !== 'tenant_owner' ? (ctx.storeId ?? null) : null;
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomGroupRepository.listBroadcasts(tx, ctx.tenantId, { storeId, limit: 30 }),
      );
    },

    async getBroadcastDetail(ctx: TenantContext, broadcastId: WecomGroupBroadcastId) {
      assertPermission(ctx, 'lead.view');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const broadcast = await wecomGroupRepository.findBroadcastById(tx, ctx.tenantId, broadcastId);
        if (!broadcast) throw AppError.notFound('未找到指定客户群群发任务');
        if (ctx.role !== 'tenant_owner' && broadcast.storeId && ctx.storeId && broadcast.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权查看其他门店的客户群群发任务');
        }
        const [dispatches, targets] = await Promise.all([
          wecomGroupRepository.listDispatchesByBroadcast(tx, ctx.tenantId, broadcastId),
          wecomGroupRepository.listTargetsByBroadcast(tx, ctx.tenantId, broadcastId),
        ]);
        const cutoff72h = Date.now() - 72 * 3600_000;
        const receiptWindowExpired = dispatches.some(
          (d) => d.dispatchStatus === 'DISPATCHED' && d.dispatchedAt && d.dispatchedAt.getTime() < cutoff72h,
        );
        return { broadcast, dispatches, targets, receiptWindowExpired };
      });
    },

    /** 创建客户群精准群发草稿（支持手动或 AI 起草，过滤异常群与当日已锁槽群，100% 过 980） */
    async draftBroadcast(
      ctx: TenantContext,
      input: {
        readonly storeId?: StoreId | null;
        readonly title?: string;
        readonly chatIds: readonly string[];
        readonly contentText?: string;
        readonly topicPrompt?: string;
        readonly assetIds?: readonly AssetId[];
        readonly useAiDraft?: boolean;
        readonly triggerSource?: 'MANUAL' | 'WORKBENCH';
        readonly idempotencyKey: string;
      },
    ) {
      assertPermission(ctx, 'content.generate');
      const ent = await assertBroadcastEntitlement(ctx);
      const now = new Date();
      const monthKey = formatShanghaiMonthKey(now);
      const dateKey = formatShanghaiDateKey(now);
      const targetStoreId = ctx.role !== 'tenant_owner' ? (ctx.storeId ?? null) : (input.storeId ?? null);

      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomGroupRepository.findBroadcastByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
      );
      if (existing) return existing;

      // 最前置余额 >= 0 预检
      await assertWecomNurtureCreditOrThrow(deps.creditQuery, ctx, input.useAiDraft ? 2 : 0);

      const pre = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
        const usedMonth = await wecomGroupRepository.countMonthlyConsumedBroadcasts(tx, ctx.tenantId, monthKey);
        if (usedMonth >= ent.monthlyGroupBroadcastLimit) {
          throw AppError.of({
            code: 'WECOM_PLAN_REQUIRED',
            httpStatus: 403,
            message: `本月客户群精准群发次数已达上限（${usedMonth}/${ent.monthlyGroupBroadcastLimit}），请下月再试或升级套餐`,
            action: 'UPGRADE_PLAN',
          });
        }
        const uniqueChatIds = [...new Set(input.chatIds)];
        const [groups, lockedToday, storeRow] = await Promise.all([
          wecomGroupRepository.listByChatIds(tx, ctx.tenantId, conn.id, uniqueChatIds),
          wecomGroupRepository.listTodayLockedChatIds(tx, ctx.tenantId, dateKey, uniqueChatIds),
          targetStoreId ? storeRepository.findById(tx, ctx.tenantId, targetStoreId) : Promise.resolve(null),
        ]);

        const skipped: Record<string, number> = { DAILY_LIMIT: 0, ABNORMAL_STATUS: 0, CROSS_STORE: 0 };
        const eligibleGroups = [];
        for (const g of groups) {
          if (g.officialStatus !== 0 || g.dismissedAt) {
            skipped.ABNORMAL_STATUS = (skipped.ABNORMAL_STATUS ?? 0) + 1;
            continue;
          }
          if (targetStoreId && g.storeId && g.storeId !== targetStoreId) {
            skipped.CROSS_STORE = (skipped.CROSS_STORE ?? 0) + 1;
            continue;
          }
          if (lockedToday.has(g.chatId)) {
            skipped.DAILY_LIMIT = (skipped.DAILY_LIMIT ?? 0) + 1;
            continue;
          }
          eligibleGroups.push(g);
        }
        if (eligibleGroups.length === 0) {
          throw AppError.of({
            code: 'WECOM_GROUP_DAILY_LIMIT_EXCEEDED',
            httpStatus: 422,
            message: '所选客户群今日均已触达（每群每日限 1 次）或状态异常，暂无可发送目标群',
          });
        }
        return {
          conn,
          eligibleGroups,
          skipped,
          storeName: storeRow?.name ?? '门店',
        };
      });

      let finalTitle = input.title?.trim() || '客户群精选通知';
      let finalContent = input.contentText?.trim() || '';

      if (input.useAiDraft || !finalContent) {
        const hold = await deps.meteringService.estimateAndHold(ctx, {
          meterKey: 'wecom.group_broadcast_draft',
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: 2 },
          idempotencyKey: `gb-draft:${input.idempotencyKey}`,
          allowOverdraft: false,
        });
        let settled = false;
        try {
          const drafted = deps.modelPort.draftGroupWelcomeAndBroadcast
            ? await deps.modelPort.draftGroupWelcomeAndBroadcast(ctx, {
                kind: 'BROADCAST',
                storeName: pre.storeName,
                topicHint: input.topicPrompt || finalTitle,
                billingContext: {
                  mode: 'AGGREGATE_TO_PARENT',
                  parentBizKey: `gb-draft:${input.idempotencyKey}`,
                  parentHoldId: hold.holdId,
                },
              })
            : {
                title: finalTitle,
                contentText: `【${pre.storeName}通知】近期门店上新体验方案，有需要的老客户欢迎随时私信顾问预约体验时段。`,
                usage: { invocationId: 'gb_fallback', modelKey: 'chat.default', capabilityFamily: 'LLM', points: 1, costCnyMicros: 0 },
              };
          finalTitle = input.title?.trim() || drafted.title;
          finalContent = drafted.contentText;
          await deps.meteringService.settleAggregatedCommit(ctx, {
            holdId: hold.holdId,
            actualPoints: Math.max(1, drafted.usage.points),
            costCnyMicros: drafted.usage.costCnyMicros,
            breakdown: [drafted.usage],
            capOverdraftAtLimit: true,
          });
          settled = true;
        } catch (err) {
          if (!settled) {
            await deps.meteringService
              .releaseHold(ctx, { holdId: hold.holdId, failureReason: err instanceof AppError ? err.code : 'GROUP_BROADCAST_DRAFT_FAILED' })
              .catch(() => undefined);
          }
          throw err;
        }
      }

      // 100% 过 980 合规闸门
      const chk = await deps.complianceGuard.checkFields(ctx, {
        text: finalContent,
        channel: 'WECHAT_PRIVATE',
        scene: 'private_assist',
        aiDisclosureIncluded: true,
      });
      if (chk.decision === 'BLOCK') {
        throw AppError.complianceBlocked('群发文案触发合规拦截，请修改后再提交');
      }

      const ownerSet = new Set(pre.eligibleGroups.map((g) => g.ownerWecomUserId));
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomGroupRepository.createBroadcast(tx, ctx.tenantId, {
          connectionId: pre.conn.id,
          storeId: targetStoreId,
          title: finalTitle,
          triggerSource: input.triggerSource ?? 'MANUAL',
          contentText: finalContent,
          assetIdsJson: [...(input.assetIds ?? [])],
          targetChatIdsJson: pre.eligibleGroups.map((g) => g.chatId),
          skippedSummaryJson: pre.skipped,
          complianceStatus: chk.decision,
          status: 'PENDING_APPROVAL',
          totalGroupCount: pre.eligibleGroups.length,
          totalOwnerCount: ownerSet.size,
          createdByUserId: ctx.userId,
          idempotencyKey: input.idempotencyKey,
        }),
      );
    },

    async updateBroadcastDraft(
      ctx: TenantContext,
      broadcastId: WecomGroupBroadcastId,
      patch: { readonly title?: string; readonly contentText?: string; readonly assetIds?: readonly AssetId[] },
    ) {
      assertPermission(ctx, 'content.generate');
      let complianceStatus: 'PASS' | 'WARN' | 'BLOCK' | undefined;
      if (patch.contentText !== undefined) {
        const chk = await deps.complianceGuard.checkFields(ctx, {
          text: patch.contentText,
          channel: 'WECHAT_PRIVATE',
          scene: 'private_assist',
          aiDisclosureIncluded: true,
        });
        if (chk.decision === 'BLOCK') {
          throw AppError.complianceBlocked('群发文案触发合规拦截，请修改后再保存');
        }
        complianceStatus = chk.decision;
      }
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const bcast = await wecomGroupRepository.lockBroadcastById(tx, ctx.tenantId, broadcastId);
        if (!bcast) throw AppError.notFound('未找到指定客户群群发草稿');
        if (bcast.status !== 'DRAFT' && bcast.status !== 'PENDING_APPROVAL') {
          throw AppError.conflict('当前群发单状态不可修改');
        }
        if (ctx.role !== 'tenant_owner' && bcast.storeId && ctx.storeId && bcast.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权修改其他门店的群发草稿');
        }
        return wecomGroupRepository.updateBroadcastDraft(tx, ctx.tenantId, broadcastId, {
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.contentText !== undefined ? { contentText: patch.contentText } : {}),
          ...(patch.assetIds !== undefined ? { assetIdsJson: [...patch.assetIds] } : {}),
          ...(complianceStatus !== undefined ? { complianceStatus } : {}),
        });
      });
    },

    /** 审批并派发客户群群发（严格固定锁序 + 唯一日 1 锁 + 锁外拆批派发） */
    async approveAndDispatch(
      ctx: TenantContext,
      broadcastId: WecomGroupBroadcastId,
      input: {
        readonly decision: 'APPROVED' | 'REJECTED';
        readonly reason?: string;
        readonly idempotencyKey: string;
        readonly fromHitlResume?: boolean;
      },
    ) {
      assertPermission(ctx, 'content.publish');
      const ent = await assertBroadcastEntitlement(ctx);
      const now = new Date();
      const monthKey = formatShanghaiMonthKey(now);
      const dateKey = formatShanghaiDateKey(now);

      const preInfo = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomGroupRepository.findBroadcastById(tx, ctx.tenantId, broadcastId),
      );
      if (!preInfo) throw AppError.notFound('未找到指定客户群群发单');

      const runCore = async () =>
        deps.lock.withLock(
          { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:conn-write:${preInfo.connectionId}` }, ttlMs: 15_000 },
          async () => {
            try {
              return await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
                // 固定 PG 锁序：hitl_approvals -> wecom_connections -> wecom_group_broadcasts
                if (!input.fromHitlResume && preInfo.approvalId && deps.hitlSyncPort) {
                  const syncRes = await deps.hitlSyncPort.syncScrmDecisionInTx(tx, ctx, {
                    approvalId: preInfo.approvalId,
                    decision: input.decision,
                    reason: input.reason ?? null,
                    cardKind: 'wecom_group_broadcast_confirm',
                    decisionIdempotencyKey: input.idempotencyKey,
                    decidedAt: now,
                  });
                  if (syncRes.outcome === 'CONFLICT_TERMINAL') {
                    throw AppError.conflict('该审批单已在其他入口处理完毕，请刷新状态');
                  }
                }

                const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
                if (!conn || conn.id !== preInfo.connectionId) {
                  throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企微连接已变更或停用' });
                }
                const bcast = await wecomGroupRepository.lockBroadcastById(tx, ctx.tenantId, broadcastId);
                if (!bcast) throw AppError.notFound('未找到指定客户群群发单');
                if (ctx.role !== 'tenant_owner' && bcast.storeId && ctx.storeId && bcast.storeId !== ctx.storeId) {
                  throw AppError.forbidden('无权审批其他门店的群发任务');
                }
                if (bcast.status !== 'PENDING_APPROVAL' && bcast.status !== 'DRAFT') {
                  return { shouldDispatch: false as const, broadcast: bcast };
                }

                if (input.decision === 'REJECTED') {
                  const cancelled = await wecomGroupRepository.updateBroadcastRollup(tx, ctx.tenantId, broadcastId, {
                    status: 'CANCELLED',
                    approvedByUserId: ctx.userId,
                  });
                  return { shouldDispatch: false as const, broadcast: cancelled ?? bcast };
                }

                const usedMonth = await wecomGroupRepository.countMonthlyConsumedBroadcasts(tx, ctx.tenantId, monthKey);
                if (usedMonth >= ent.monthlyGroupBroadcastLimit) {
                  throw AppError.of({
                    code: 'WECOM_PLAN_REQUIRED',
                    httpStatus: 403,
                    message: `本月客户群精准群发次数已达上限（${usedMonth}/${ent.monthlyGroupBroadcastLimit}）`,
                    action: 'UPGRADE_PLAN',
                  });
                }

                const [groups, lockedToday] = await Promise.all([
                  wecomGroupRepository.listByChatIds(tx, ctx.tenantId, conn.id, bcast.targetChatIdsJson),
                  wecomGroupRepository.listTodayLockedChatIds(tx, ctx.tenantId, dateKey, bcast.targetChatIdsJson),
                ]);

                const validGroups = groups.filter(
                  (g) => g.officialStatus === 0 && !g.dismissedAt && !lockedToday.has(g.chatId),
                );
                if (validGroups.length === 0) {
                  throw AppError.of({
                    code: 'WECOM_GROUP_DAILY_LIMIT_EXCEEDED',
                    httpStatus: 422,
                    message: '目标客户群今日均已触发每群每日 1 次上限或状态异常，无可下发群',
                  });
                }

                // 按群主分组，每批 <= 200 个 chat_id
                const byOwner = new Map<string, typeof validGroups>();
                for (const g of validGroups) {
                  const arr = byOwner.get(g.ownerWecomUserId) ?? [];
                  arr.push(g);
                  byOwner.set(g.ownerWecomUserId, arr);
                }

                const dispatches: Array<{
                  readonly id: WecomGroupBroadcastDispatchId;
                  readonly broadcastId: WecomGroupBroadcastId;
                  readonly connectionId: typeof conn.id;
                  readonly ownerWecomUserId: string;
                  readonly ownerName: string;
                  readonly batchIndex: number;
                  readonly chatIdsJson: string[];
                  readonly claimId: string;
                }> = [];
                const targets: Array<{
                  readonly broadcastId: WecomGroupBroadcastId;
                  readonly dispatchId: WecomGroupBroadcastDispatchId;
                  readonly chatId: string;
                  readonly groupName: string;
                  readonly ownerWecomUserId: string;
                  readonly sentDateKey: string;
                }> = [];

                for (const [ownerUserId, ownerGroups] of byOwner.entries()) {
                  const ownerName = ownerGroups[0]?.ownerName || ownerUserId;
                  for (let idx = 0; idx < ownerGroups.length; idx += MAX_CHATS_PER_BATCH) {
                    const chunk = ownerGroups.slice(idx, idx + MAX_CHATS_PER_BATCH);
                    const dispatchId = IdFactory.wecomGroupBroadcastDispatch();
                    dispatches.push({
                      id: dispatchId,
                      broadcastId,
                      connectionId: conn.id,
                      ownerWecomUserId: ownerUserId,
                      ownerName,
                      batchIndex: Math.floor(idx / MAX_CHATS_PER_BATCH),
                      chatIdsJson: chunk.map((g) => g.chatId),
                      claimId: `clm_${dispatchId}`,
                    });
                    for (const g of chunk) {
                      targets.push({
                        broadcastId,
                        dispatchId,
                        chatId: g.chatId,
                        groupName: g.name,
                        ownerWecomUserId: ownerUserId,
                        sentDateKey: dateKey,
                      });
                    }
                  }
                }

                await wecomGroupRepository.createDispatchesAndTargetsBatch(tx, ctx.tenantId, dispatches, targets);
                const updated = await wecomGroupRepository.updateBroadcastRollup(tx, ctx.tenantId, broadcastId, {
                  status: 'DISPATCHING',
                  quotaConsumed: true,
                  quotaMonthKey: monthKey,
                  approvedByUserId: ctx.userId,
                  totalGroupCount: validGroups.length,
                  totalOwnerCount: byOwner.size,
                  dispatchedAt: now,
                });

                return {
                  shouldDispatch: true as const,
                  broadcast: updated ?? bcast,
                  dispatchPayload: {
                    connectionId: conn.id,
                    contentText: bcast.contentText,
                    assetIds: bcast.assetIdsJson,
                    storeId: bcast.storeId,
                  },
                };
              });
            } catch (err) {
              if (isPgUniqueViolation(err)) {
                throw AppError.of({
                  code: 'WECOM_GROUP_DAILY_LIMIT_EXCEEDED',
                  httpStatus: 409,
                  message: '存在客户群今日已被其他群发任务占用（每群每日限 1 次），请刷新目标群后重试',
                });
              }
              throw err;
            }
          },
        );

      const lockResult =
        !input.fromHitlResume && preInfo.approvalId
          ? await deps.lock.withLock(
              { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `hitl:decide:${preInfo.approvalId}` }, ttlMs: 15_000 },
              runCore,
            )
          : await runCore();

      if (lockResult.shouldDispatch) {
        await dispatchBatchesOutsideLock(ctx, broadcastId, lockResult.dispatchPayload);
        const latest = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomGroupRepository.findBroadcastById(tx, ctx.tenantId, broadcastId),
        );
        return latest ?? lockResult.broadcast;
      }
      return lockResult.broadcast;
    },

    /** 超 4 小时未确认群主一键轻催（受 allowStaffNudge 与 12h 冷却校验） */
    async nudgeUnconfirmedOwners(
      ctx: TenantContext,
      broadcastId: WecomGroupBroadcastId,
      dispatchId?: WecomGroupBroadcastDispatchId,
    ) {
      assertPermission(ctx, 'content.publish');
      const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, ctx.tenantId),
      );
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (!ent.allowStaffNudge) {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '员工超时轻催需升级至全能增长小队', action: 'UPGRADE_PLAN' });
      }

      const now = new Date();
      const { connCtx, bcast, targets } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const c = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        const b = await wecomGroupRepository.findBroadcastById(tx, ctx.tenantId, broadcastId);
        if (!c || !b) throw AppError.notFound('未找到指定客户群群发任务');
        const list = await wecomGroupRepository.listDispatchesByBroadcast(tx, ctx.tenantId, broadcastId);
        const filtered = list.filter((d) => {
          if (dispatchId && d.id !== dispatchId) return false;
          if (d.dispatchStatus !== 'DISPATCHED') return false;
          if (!d.dispatchedAt || now.getTime() - d.dispatchedAt.getTime() < NUDGE_DELAY_MS) return false;
          return true;
        });
        return { connCtx: c, bcast: b, targets: filtered };
      });

      let nudgedCount = 0;
      for (const d of targets) {
        const cdKey = RedisKeys.wecomNudgeCooldown(ctx.tenantId, broadcastId, d.ownerWecomUserId);
        const acquired = await deps.redis.set(cdKey, '1', 'EX', NUDGE_COOLDOWN_SEC, 'NX');
        if (!acquired) continue;
        await deps.gateway.sendAppMessage(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
          toWecomUserId: d.ownerWecomUserId,
          content: `【客户群群发待确认】「${bcast.title}」已推送至你的企微「客户群群发」待办（共 ${d.chatIdsJson.length} 个群），请在企微客户端点击确认发送。`,
        });
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomGroupRepository.updateDispatch(tx, ctx.tenantId, d.id, {
            lastNudgedAt: now,
            bumpNudgeCount: true,
          }),
        );
        nudgedCount += 1;
      }
      return { nudgedCount };
    },

    /**
     * 每 10 分钟客户群群发回执轮询与暂存箱补偿（R3-P1-7 / R4-P1-2）：
     * - 路 1（PENDING 不截断）：查 24h 暂存箱回补 wecomMsgId -> DISPATCHED（回填非空 dispatchedAt），超 5m 未命中 -> UNKNOWN 登 952；
     * - 路 2（DISPATCHED 限 72h 窗口）：按 (dispatched_at, id) 复合游标拉回执并收敛主单状态。
     */
    async pollReceiptsPlatform(opts?: { readonly now?: Date }) {
      const now = opts?.now ?? new Date();
      let recoveredPending = 0;
      let markedUnknown = 0;
      let polledDispatched = 0;

      // 路 1：PENDING 滞留恢复游标
      let pendingCursor: string | null = null;
      for (let page = 0; page < 20; page++) {
        const rows = await withPlatformAdminTransaction(deps.db, (tx) =>
          wecomGroupRepository.listPendingDispatchesCursorPlatform(tx, pendingCursor, 50),
        );
        if (rows.length === 0) break;
        for (const row of rows) {
          pendingCursor = row.id;
          const receiptKey = RedisKeys.externalOperationReceipt(row.tenantId, row.id, row.claimId);
          const rawReceipt = await deps.redis.get(receiptKey);
          if (rawReceipt) {
            const parsed = JSON.parse(rawReceipt) as { wecomMsgId?: string };
            if (parsed.wecomMsgId) {
              await withTenantTransaction(deps.db, row.tenantId, async (tx) => {
                await wecomGroupRepository.updateDispatch(tx, row.tenantId, row.id, {
                  dispatchStatus: 'DISPATCHED',
                  wecomMsgId: parsed.wecomMsgId,
                  dispatchedAt: now,
                });
                await finalizeGroupBroadcastStatusInTx(tx, row.tenantId, row.broadcastId, now);
              });
              recoveredPending += 1;
              continue;
            }
          }
          if (now.getTime() - row.createdAt.getTime() >= 5 * 60_000) {
            await withTenantTransaction(deps.db, row.tenantId, async (tx) => {
              await wecomGroupRepository.updateDispatch(tx, row.tenantId, row.id, {
                dispatchStatus: 'UNKNOWN',
                resolutionNote: '超过 5 分钟未命中回执暂存箱，转入异常核实',
              });
              await recoveryRepository.discover(tx, row.tenantId, {
                kind: 'WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN',
                objectId: row.id,
                ownerId: 'usr_system_wecom' as UserId,
                deadline: new Date(now.getTime() + 24 * 3600_000),
                evidenceRef: `wgbd:${row.id}:PENDING_TIMEOUT`,
              });
              await finalizeGroupBroadcastStatusInTx(tx, row.tenantId, row.broadcastId, now);
            });
            markedUnknown += 1;
          }
        }
        if (rows.length < 50) break;
      }

      // 路 2：DISPATCHED 回执轮询游标（强限 72h 窗口，首轮不拼复合比较）
      const since72h = new Date(now.getTime() - 72 * 3600_000);
      let dispatchedCursor: { readonly dispatchedAt: Date; readonly id: string } | null = null;
      for (let page = 0; page < 20; page++) {
        const rows = await withPlatformAdminTransaction(deps.db, (tx) =>
          wecomGroupRepository.listDispatchedForPollCursorPlatform(tx, since72h, dispatchedCursor, 50),
        );
        if (rows.length === 0) break;
        for (const row of rows) {
          dispatchedCursor = { dispatchedAt: row.dispatchedAt ?? now, id: row.id };
          if (!row.wecomMsgId || !deps.gateway.getGroupmsgTask) continue;
          const connCtx = await withTenantTransaction(deps.db, row.tenantId, (tx) =>
            deps.connectionService.getActiveConnectionWithCreds(tx, row.tenantId),
          );
          if (!connCtx || connCtx.connection.id !== row.connectionId) continue;

          try {
            const taskRes = await deps.gateway.getGroupmsgTask(row.tenantId, connCtx.connection.id, connCtx.creds, {
              msgid: row.wecomMsgId,
            });
            const ownerTask = taskRes.taskList.find((t) => t.wecomUserId === row.ownerWecomUserId);
            if (!ownerTask || ownerTask.status !== 2) continue;

            // 群主已在手机点确认，分页拉全量回执（单批最多 200 群，按 nextCursor 翻页）
            let sentCount = 0;
            let failedCount = 0;
            const allSendItems: Array<{ readonly externalUserId: string; readonly status: 0 | 1 | 2 | 3; readonly sendTime?: number }> = [];
            if (deps.gateway.getGroupmsgSendResult) {
              let sendCursor: string | undefined;
              for (let sendPage = 0; sendPage < 10; sendPage++) {
                const sendRes = await deps.gateway.getGroupmsgSendResult(row.tenantId, connCtx.connection.id, connCtx.creds, {
                  msgid: row.wecomMsgId,
                  userId: row.ownerWecomUserId,
                  cursor: sendCursor,
                  limit: 200,
                });
                allSendItems.push(...sendRes.sendList);
                if (!sendRes.nextCursor || sendRes.sendList.length === 0) break;
                sendCursor = sendRes.nextCursor;
              }
            }

            await withTenantTransaction(deps.db, row.tenantId, async (tx) => {
              if (allSendItems.length > 0) {
                for (const item of allSendItems) {
                  if (!item.externalUserId) continue;
                  if (item.status === 1) {
                    sentCount += 1;
                    await wecomGroupRepository.updateTargetByChatId(tx, row.tenantId, row.id, item.externalUserId, {
                      receiptStatus: 'DELIVERED',
                      sentAt: item.sendTime ? new Date(item.sendTime * 1000) : now,
                    });
                  } else if (item.status === 3) {
                    failedCount += 1;
                    await wecomGroupRepository.updateTargetByChatId(tx, row.tenantId, row.id, item.externalUserId, {
                      receiptStatus: 'REJECTED_DAILY_LIMIT',
                      rejectReasonText: '客户群今日已达企微每日 1 次群发上限',
                    });
                  } else if (item.status === 2) {
                    failedCount += 1;
                    await wecomGroupRepository.updateTargetByChatId(tx, row.tenantId, row.id, item.externalUserId, {
                      receiptStatus: 'FAILED',
                      rejectReasonText: '群状态异常或非群成员',
                    });
                  }
                }
              } else {
                sentCount = row.chatIdsJson.length;
                await wecomGroupRepository.updateTargetsStatusByDispatch(
                  tx,
                  row.tenantId,
                  row.id,
                  ['QUEUED'],
                  'DELIVERED',
                  { sentAt: now },
                );
              }
              await wecomGroupRepository.updateDispatch(tx, row.tenantId, row.id, {
                dispatchStatus: failedCount > 0 && sentCount === 0 ? 'FAILED' : failedCount > 0 ? 'PARTIAL_FAILED' : 'CONFIRMED',
                sentGroupCount: sentCount,
                failedGroupCount: failedCount,
                confirmedAt: now,
                lastSyncedAt: now,
              });
              await finalizeGroupBroadcastStatusInTx(tx, row.tenantId, row.broadcastId, now);
            });
            polledDispatched += 1;
          } catch (err) {
            deps.logger.warn({ err, tenantId: row.tenantId, dispatchId: row.id }, '轮询客户群群发回执异常');
          }
        }
        if (rows.length < 50) break;
      }

      return { recoveredPending, markedUnknown, polledDispatched };
    },
  };
}

export type WecomGroupBroadcastService = ReturnType<typeof createWecomGroupBroadcastService>;
