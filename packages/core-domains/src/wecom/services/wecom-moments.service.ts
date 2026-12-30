import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  subscriptionRepository,
  wecomConnectionRepository,
  wecomNurtureRepository,
  wecomNurtureWriteRepository,
  withTenantTransaction,
  type LingShuDb,
  type WecomMomentsTaskRow,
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
  type WecomCampaignStatus,
  type WecomMomentsRhythm,
  type WecomMomentsTaskId,
} from '@lingshu/shared';
import { decryptCredentialPayload, type CredentialKeyRing } from '@lingshu/shared/credential-cipher';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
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
  addDaysInShanghai,
  assertWecomNurtureCreditOrThrow,
  formatDateInShanghai,
  formatYearMonthInShanghai,
} from './wecom-credit-precheck.helper.js';
import {
  assertWecomStoreScope,
  deleteExternalReceiptOutbox,
  NUDGE_COOLDOWN_SEC,
  NUDGE_MIN_ELAPSED_MS,
  openWecomUnknownRecoveryCaseInTx,
  readExternalReceiptOutbox,
  resolveAndUploadWecomAssets,
  stageExternalReceiptOutbox,
  verifyConnectionAndStaffActiveReadOnly,
} from './wecom-nurture-dispatch.helper.js';

export interface WecomMomentsServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly keyRing: CredentialKeyRing;
  readonly creditQuery: CreditQueryPort;
  readonly meteringService: MeteringService;
  readonly modelPort: WecomModelPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly assetSearchPort?: WecomAssetSearchPort;
  readonly viralHooksPort?: {
    listTopConvertingHooks(ctx: TenantContext, input: { readonly storeId?: StoreId | null; readonly limit?: number }): Promise<readonly { readonly title: string; readonly summary: string }[]>;
  };
  readonly hitlSyncPort?: WecomHitlSyncPort;
  readonly logger: Logger;
  readonly clock?: () => Date;
  readonly onAfterGatewayAcceptForTest?: (taskId: string, jobId: string) => void;
}

const WEEKLY_RHYTHMS: readonly WecomMomentsRhythm[] = ['DAILY_LIFE', 'CASE_QA', 'LIGHT_OFFER'];

export function createWecomMomentsService(deps: WecomMomentsServiceDeps) {
  const nowFn = () => deps.clock?.() ?? new Date();

  /** 起草单条或一周朋友圈排期：余额 >= 0 最前置预检 -> 931/932 联动 -> 980 合规 -> 落库 PENDING_APPROVAL */
  async function draftMoments(
    ctx: TenantContext,
    input: {
      readonly storeId?: StoreId | null;
      readonly mode: 'SINGLE' | 'WEEKLY';
      readonly rhythm?: WecomMomentsRhythm;
      readonly scheduledDate?: string;
      readonly targetWecomUserIds?: readonly string[];
      readonly visibleTagIds?: readonly string[];
      readonly triggerSource?: 'MANUAL' | 'ROUTINE' | 'WORKBENCH';
      readonly idempotencyKey: string;
    },
  ): Promise<WecomMomentsTaskRow[]> {
    if (input.triggerSource !== 'ROUTINE') {
      assertPermission(ctx, 'content.generate');
    }
    if (input.storeId) {
      assertWecomStoreScope(ctx, input.storeId, '无权为其他门店起草朋友圈任务');
    }
    // P1-05：入口前置幂等短路，重放时直接返回已有朋友圈任务，避免二次调 LLM 产生真实成本
    const existingDrafts = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureRepository.listMomentsTasksByDraftKey(tx, ctx.tenantId, {
        mode: input.mode,
        idempotencyKey: input.idempotencyKey,
      }),
    );
    if (existingDrafts.length > 0) {
      return existingDrafts;
    }

    const { ent, conn, targetStoreId, storeName, staffIds } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
      const e = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (e.monthlyMomentsTaskLimit <= 0) {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '当前套餐不支持合规朋友圈养熟，请升级套餐。', action: 'UPGRADE_PLAN' });
      }
      if (input.mode === 'WEEKLY' && !e.allowAutoMomentsSchedule) {
        throw AppError.of({
          code: 'WECOM_PLAN_REQUIRED',
          httpStatus: 403,
          message: '朋友圈一周自动排期仅限全能增长小队或企业定制版使用，请升级套餐。',
          action: 'UPGRADE_PLAN',
        });
      }
      const c = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
      if (!c || c.status !== 'ACTIVE') {
        throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，请先检测连接。' });
      }
      const stores = await storeRepository.listActiveByTenant(tx, ctx.tenantId);
      const sid = (
        ctx.role !== 'tenant_owner' && ctx.storeId
          ? ctx.storeId
          : (input.storeId ?? ctx.storeId ?? stores[0]?.id ?? null)
      ) as StoreId | null;
      const store = sid ? stores.find((s) => s.id === sid) : undefined;
      const members = await wecomConnectionRepository.listMembers(tx, ctx.tenantId, c.id);
      const scopedMembers = members.filter((m) => m.isActive && (!sid || !m.storeId || m.storeId === sid));
      const ids =
        input.targetWecomUserIds && input.targetWecomUserIds.length > 0
          ? [...input.targetWecomUserIds]
          : scopedMembers.map((m) => m.wecomUserId);
      return { ent: e, conn: c, targetStoreId: sid, storeName: store?.name ?? '门店', staffIds: ids };
    });

    if (staffIds.length === 0) {
      throw AppError.validation({ targetWecomUserIds: ['当前门店暂无在职已授权企微员工'] });
    }

    const baseDate = input.scheduledDate ?? formatDateInShanghai(nowFn());
    const planItems =
      input.mode === 'WEEKLY'
        ? WEEKLY_RHYTHMS.map((r, idx) => ({ scheduledDate: addDaysInShanghai(baseDate, idx * 2), rhythm: r }))
        : [{ scheduledDate: baseDate, rhythm: input.rhythm ?? 'DAILY_LIFE' }];

    const estimatedPoints = Math.max(2, planItems.length * 2);
    await assertWecomNurtureCreditOrThrow(deps.creditQuery, ctx, estimatedPoints);

    const hold = await deps.meteringService.estimateAndHold(ctx, {
      meterKey: 'wecom.moments_draft',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPoints },
      idempotencyKey: `wmdraft:${input.idempotencyKey}`,
      allowOverdraft: false,
    });

    try {
      const hooks = deps.viralHooksPort
        ? (await deps.viralHooksPort.listTopConvertingHooks(ctx, { storeId: targetStoreId, limit: 3 }).catch(() => [])).map((h) => h.title)
        : [];
      const recalledAssets =
        targetStoreId && deps.assetSearchPort
          ? await deps.assetSearchPort.searchStorePhotos(ctx, { storeId: targetStoreId, query: storeName, limit: 4 }).catch(() => [])
          : [];
      const defaultAssetIds: AssetId[] = recalledAssets.map((a) => a.assetId);

      let posts: Array<{ scheduledDate: string; rhythm: WecomMomentsRhythm; contentText: string }>;
      let actualPoints = Math.max(1, planItems.length);
      let costCnyMicros = planItems.length * 6_000;
      const breakdown: Array<{
        readonly invocationId: string;
        readonly modelKey: string;
        readonly capabilityFamily: string;
        readonly points: number;
        readonly costCnyMicros: number;
      }> = [];

      if (deps.modelPort.draftMomentsPosts) {
        const res = await deps.modelPort.draftMomentsPosts(ctx, {
          storeName,
          items: planItems,
          hooks,
          maxOutputTokens: 600,
          billingContext: {
            mode: 'AGGREGATE_TO_PARENT',
            parentBizKey: `wecom_moments_draft:${input.idempotencyKey}`,
            parentHoldId: hold.holdId,
          },
        });
        posts = [...res.posts];
        actualPoints = Math.max(1, res.usage.points);
        costCnyMicros = res.usage.costCnyMicros;
        breakdown.push(res.usage);
      } else {
        posts = planItems.map((p) => ({
          scheduledDate: p.scheduledDate,
          rhythm: p.rhythm,
          contentText: `${storeName}真实实拍分享：${hooks[0] ?? '用心做好每一次到店体验'}，欢迎私信预约体验。`,
        }));
      }

      await deps.meteringService.settleAggregatedCommit(ctx, {
        holdId: hold.holdId,
        actualPoints,
        costCnyMicros,
        capOverdraftAtLimit: true,
        breakdown,
      });

      const createdTasks: WecomMomentsTaskRow[] = [];
      const batchKey = input.mode === 'WEEKLY' ? `wmbatch_${input.idempotencyKey}` : null;
      const now = nowFn();
      for (let i = 0; i < posts.length; i += 1) {
        const post = posts[i]!;
        const comp = await deps.complianceGuard.checkFields(ctx, {
          text: post.contentText,
          channel: 'WECHAT_PRIVATE',
          scene: 'private_assist',
          aiDisclosureIncluded: true,
        });
        if (comp.decision === 'BLOCK') {
          throw AppError.complianceBlocked('朋友圈文案包含违禁词，请修改后再试。');
        }
        const task = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomNurtureWriteRepository.insertMomentsTaskIdempotent(tx, ctx.tenantId, {
            id: IdFactory.wecomMomentsTask(),
            tenantId: ctx.tenantId,
            connectionId: conn.id,
            storeId: targetStoreId,
            batchKey,
            triggerSource: input.triggerSource ?? 'MANUAL',
            rhythm: post.rhythm,
            scheduledDate: post.scheduledDate,
            contentText: post.contentText,
            assetIdsJson: defaultAssetIds,
            targetWecomUserIdsJson: staffIds,
            visibleTagIdsJson: [...(input.visibleTagIds ?? [])],
            complianceStatus: comp.decision,
            complianceSummary: '已通过合规检查',
            status: 'PENDING_APPROVAL',
            totalStaffCount: staffIds.length,
            createdByUserId: ctx.userId,
            idempotencyKey: `${input.idempotencyKey}:${i}`,
            createdAt: now,
            updatedAt: now,
          }),
        );
        if (task) createdTasks.push(task);
      }
      void ent;
      return createdTasks;
    } catch (err) {
      await deps.meteringService.releaseHold(ctx, { holdId: hold.holdId, failureReason: 'moments_draft_failed' }).catch(() => undefined);
      throw err;
    }
  }

  /** 行内微调朋友圈文案、图片、排期日期（含顺延次日）与执行员工 */
  async function updateMomentsTask(
    ctx: TenantContext,
    taskId: WecomMomentsTaskId,
    input: {
      readonly contentText?: string;
      readonly assetIds?: readonly AssetId[];
      readonly scheduledDate?: string;
      readonly targetWecomUserIds?: readonly string[];
      readonly visibleTagIds?: readonly string[];
    },
  ): Promise<WecomMomentsTaskRow> {
    assertPermission(ctx, 'content.generate');
    if (input.contentText) {
      const comp = await deps.complianceGuard.checkFields(ctx, {
        text: input.contentText,
        channel: 'WECHAT_PRIVATE',
        scene: 'private_assist',
        aiDisclosureIncluded: true,
      });
      if (comp.decision === 'BLOCK') {
        throw AppError.complianceBlocked('微调文案包含违禁词，请修改后再保存。');
      }
    }
    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const task = await wecomNurtureRepository.lockMomentsTaskForUpdate(tx, ctx.tenantId, taskId);
      if (!task) throw AppError.notFound('朋友圈任务不存在');
      assertWecomStoreScope(ctx, task.storeId, '无权修改其他门店的朋友圈任务');
      if (task.status !== 'DRAFT' && task.status !== 'PENDING_APPROVAL') {
        throw AppError.conflict('仅草稿或待审批朋友圈支持微调');
      }
      const updated = await wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, taskId, {
        ...(input.contentText !== undefined ? { contentText: input.contentText } : {}),
        ...(input.assetIds !== undefined ? { assetIdsJson: [...input.assetIds] } : {}),
        ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
        ...(input.targetWecomUserIds !== undefined
          ? { targetWecomUserIdsJson: [...input.targetWecomUserIds], totalStaffCount: input.targetWecomUserIds.length }
          : {}),
        ...(input.visibleTagIds !== undefined ? { visibleTagIdsJson: [...input.visibleTagIds] } : {}),
        updatedAt: nowFn(),
      });
      return updated!;
    });
  }

  /** L2 审批下发或驳回：按东八区实际下发日校验员工日限 3 条 + 固定锁序 + 932 实时复核 + 24h 暂存箱 */
  async function decideMomentsTask(
    ctx: TenantContext,
    taskId: WecomMomentsTaskId,
    input: { readonly decision: 'APPROVED' | 'REJECTED'; readonly reason?: string; readonly idempotencyKey: string },
    opts?: { readonly fromHitlResume?: boolean },
  ): Promise<WecomMomentsTaskRow> {
    assertPermission(ctx, 'content.publish');
    const preTask = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureRepository.findMomentsTaskById(tx, ctx.tenantId, taskId),
    );
    if (!preTask) throw AppError.notFound('朋友圈任务不存在');
    assertWecomStoreScope(ctx, preTask.storeId, '无权审批其他门店的朋友圈任务');

    const now = nowFn();
    const dispatchedDateKey = formatDateInShanghai(now);
    const monthKey = formatYearMonthInShanghai(now);
    const needHitlLock = Boolean(preTask.approvalId) && opts?.fromHitlResume !== true;

    const runInConnLock = () =>
      deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:conn-write:${preTask.connectionId}` },
          ttlMs: 15_000,
          autoRenew: true,
          maxDurationMs: 30_000,
        },
        async () =>
          withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            let hitlSync: WecomHitlSyncTxResult | null = null;
            if (needHitlLock && preTask.approvalId && deps.hitlSyncPort) {
              hitlSync = await deps.hitlSyncPort.syncScrmDecisionInTx(tx, ctx, {
                approvalId: preTask.approvalId,
                cardKind: 'wecom_moments_confirm',
                decision: input.decision,
                reason: input.reason ?? null,
                decisionIdempotencyKey: `scrm-decide:${input.idempotencyKey}`,
                decidedAt: now,
              });
              if (hitlSync.outcome === 'CONFLICT_TERMINAL') {
                if (hitlSync.latestStatus !== 'APPROVED') {
                  await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, [preTask.approvalId], now);
                }
                return { conflict: true as const, latestStatus: hitlSync.latestStatus };
              }
            }

            const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
            const task = await wecomNurtureRepository.lockMomentsTaskForUpdate(tx, ctx.tenantId, taskId);
            if (!task) throw AppError.notFound('朋友圈任务不存在');
            assertWecomStoreScope(ctx, task.storeId, '无权审批其他门店的朋友圈任务');

            if (input.decision === 'REJECTED') {
              if (task.status !== 'PENDING_APPROVAL' && task.status !== 'DRAFT') {
                return { alreadyHandled: true as const, task, hitlSync };
              }
              const cancelled = await wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, taskId, {
                status: 'CANCELLED',
                updatedAt: now,
              });
              return { alreadyHandled: true as const, task: cancelled!, hitlSync };
            }

            if (task.status !== 'PENDING_APPROVAL') {
              return { alreadyHandled: true as const, task, hitlSync };
            }
            if (!conn || conn.id !== task.connectionId || conn.status !== 'ACTIVE') {
              throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，已暂停新任务下发。' });
            }
            if (task.storeId) {
              const store = await storeRepository.findById(tx, ctx.tenantId, task.storeId);
              if (!store || store.deletedAt || store.status === 'FROZEN') {
                throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '当前门店已冻结，已暂停新任务下发。' });
              }
            }

            const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
            const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
            const usedMonthly = await wecomNurtureRepository.countMonthlyMomentsQuotaUsed(tx, ctx.tenantId, monthKey);
            if (usedMonthly >= ent.monthlyMomentsTaskLimit) {
              throw AppError.of({ code: 'PLAN_QUOTA_EXCEEDED', httpStatus: 403, message: '本月朋友圈配额已用完，请升级套餐。', action: 'UPGRADE_PLAN' });
            }

            // 按东八区实际下发日校验每位员工官方日限 3 条（P1-03 / BR-07）
            const members = await wecomConnectionRepository.listMembers(tx, ctx.tenantId, conn.id);
            const memberNameMap = new Map(members.map((m) => [m.wecomUserId, m.name]));
            const activeTasksToday = await wecomNurtureRepository.listActiveMomentsByDispatchedDateInTx(
              tx,
              ctx.tenantId,
              dispatchedDateKey,
            );
            const countByStaff = new Map<string, number>();
            for (const t of activeTasksToday) {
              for (const uid of t.targetWecomUserIdsJson) {
                countByStaff.set(uid, (countByStaff.get(uid) ?? 0) + 1);
              }
            }
            const exceededNames = task.targetWecomUserIdsJson
              .filter((uid) => (countByStaff.get(uid) ?? 0) >= 3)
              .map((uid) => memberNameMap.get(uid) ?? uid);
            if (exceededNames.length > 0) {
              throw AppError.of({
                code: 'WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED',
                httpStatus: 409,
                message: `${exceededNames.join('、')} 等员工今日已达企微朋友圈 3 条上限，建议顺延至明日发送。`,
                meta: { exceededStaffNames: exceededNames, suggestedNextDate: addDaysInShanghai(dispatchedDateKey, 1) },
              });
            }

            const claimId = `clm_${task.id}`;
            await wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, task.id, {
              status: 'DISPATCHING',
              dispatchedDateKey,
              claimId,
              quotaConsumed: true,
              quotaMonthKey: monthKey,
              approvedByUserId: ctx.userId,
              dispatchedAt: now,
              updatedAt: now,
            });

            const creds = decryptCredentialPayload<WecomDecryptedCredentials>(conn.encryptedCredentials, deps.keyRing);
            return {
              alreadyHandled: false as const,
              task,
              claimId,
              creds,
              hitlSync,
            };
          }),
      );

    const prepared = needHitlLock
      ? await deps.lock.withLock(
          {
            target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `hitl:decide:${preTask.approvalId!}` },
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
            ? '该朋友圈任务已由工作台批准下发，请刷新查看进度'
            : '该朋友圈任务关联的工作台审批单已驳回、过期或作废，已自动取消草稿',
      });
    }

    if (prepared.hitlSync && 'afterCommit' in prepared.hitlSync && prepared.hitlSync.afterCommit && deps.hitlSyncPort) {
      await deps.hitlSyncPort.publishAfterCommit(ctx, prepared.hitlSync.afterCommit);
    }
    if (prepared.alreadyHandled) return prepared.task;

    // Step 2: 释放连接锁后在任务级锁内做 932 实时媒体复核与官方外调
    return deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:moments-exec:${taskId}` },
        ttlMs: 30_000,
        autoRenew: true,
        maxDurationMs: 120_000,
      },
      async () => {
        const activeState = await verifyConnectionAndStaffActiveReadOnly(
          deps.db,
          ctx.tenantId,
          prepared.task.connectionId,
          prepared.task.storeId,
          prepared.task.targetWecomUserIdsJson,
        );
        if (!activeState.connectionActive || activeState.activeUserIds.size === 0) {
          return (await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, taskId, {
              status: 'FAILED',
              quotaConsumed: false,
              updatedAt: nowFn(),
            }),
          ))!;
        }

        let mediaIdMap: Map<AssetId, string>;
        try {
          mediaIdMap = await resolveAndUploadWecomAssets(
            deps,
            ctx,
            prepared.task.connectionId,
            prepared.creds,
            prepared.task.storeId,
            prepared.task.assetIdsJson,
          );
        } catch (err) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, taskId, {
              status: 'FAILED',
              quotaConsumed: false,
              updatedAt: nowFn(),
            }),
          );
          throw err;
        }

        let res: { readonly jobId: string };
        try {
          if (!deps.gateway.addMomentTask) {
            throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 501, message: '未实现企微朋友圈下发接口' });
          }
          res = await deps.gateway.addMomentTask(ctx.tenantId, prepared.task.connectionId, prepared.creds, {
            text: prepared.task.contentText,
            attachments: prepared.task.assetIdsJson.map((aid) => ({ msgtype: 'image' as const, image: { media_id: mediaIdMap.get(aid)! } })),
            visibleRange: {
              senderUserIds: [...activeState.activeUserIds],
              externalTagIds: prepared.task.visibleTagIdsJson,
            },
          });
        } catch (err) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, taskId, {
              status: 'FAILED',
              quotaConsumed: false,
              updatedAt: nowFn(),
            }),
          );
          throw err;
        }

        // P0-03：企微已受理返回 jobId，后续写库失败绝不回滚配额或标 FAILED，仅落 24h 暂存箱并返回内存快照待补偿
        try {
          deps.onAfterGatewayAcceptForTest?.(taskId, res.jobId);
          return (await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, taskId, {
              wecomJobId: res.jobId,
              status: 'SENT',
              updatedAt: nowFn(),
            }),
          ))!;
        } catch (dbErr) {
          await stageExternalReceiptOutbox(deps.redis, ctx.tenantId, taskId, prepared.claimId, { wecomJobId: res.jobId }).catch((outboxErr) => {
            deps.logger.error({ tenantId: ctx.tenantId, taskId, err: outboxErr }, 'failed to stage moments receipt outbox');
          });
          deps.logger.error({ tenantId: ctx.tenantId, taskId, err: dbErr }, 'moments receipt staged to 24h outbox');
          return {
            ...prepared.task,
            status: 'DISPATCHING',
            claimId: prepared.claimId,
            wecomJobId: res.jobId,
            quotaConsumed: true,
            quotaMonthKey: monthKey,
            dispatchedDateKey,
          };
        }
      },
    );
  }

  /** 滞留 DISPATCHING 朋友圈任务补偿恢复（先非阻塞检查执行锁互斥；命中 24h 暂存箱幂等回补；超 5m 置 UNKNOWN + 登记 952） */
  async function recoverStuckMomentsTask(
    ctx: TenantContext,
    task: { readonly id: WecomMomentsTaskId; readonly claimId: string | null; readonly updatedAt: Date },
  ): Promise<'BACKFILLED' | 'MARKED_UNKNOWN' | 'WAITING'> {
    try {
      return await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:moments-exec:${task.id}` },
          ttlMs: 10_000,
          waitTimeoutMs: 0,
        },
        async () => {
          if (task.claimId) {
            const outbox = await readExternalReceiptOutbox<{ wecomJobId: string }>(deps.redis, ctx.tenantId, task.id, task.claimId);
            if (outbox?.wecomJobId) {
              const outcome = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
                // 拿锁后行锁重读 DB 最新态，防止在途外发刚完成落库被旧快照覆写（TOCTOU，P1-R2-02）
                const latest = await wecomNurtureRepository.lockMomentsTaskForUpdate(tx, ctx.tenantId, task.id);
                if (!latest || latest.status !== 'DISPATCHING') return 'WAITING' as const;
                await wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, task.id, {
                  wecomJobId: outbox.wecomJobId,
                  status: 'SENT',
                  updatedAt: nowFn(),
                });
                return 'BACKFILLED' as const;
              });
              if (outcome === 'BACKFILLED') {
                await deleteExternalReceiptOutbox(deps.redis, ctx.tenantId, task.id, task.claimId);
              }
              return outcome;
            }
          }
          if (nowFn().getTime() - task.updatedAt.getTime() > 5 * 60 * 1000) {
            return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
              const latest = await wecomNurtureRepository.lockMomentsTaskForUpdate(tx, ctx.tenantId, task.id);
              if (!latest || latest.status !== 'DISPATCHING') return 'WAITING' as const;
              if (nowFn().getTime() - latest.updatedAt.getTime() <= 5 * 60 * 1000) return 'WAITING' as const;
              await wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, task.id, {
                status: 'UNKNOWN',
                updatedAt: nowFn(),
              });
              await openWecomUnknownRecoveryCaseInTx(tx, ctx.tenantId, 'WECOM_MOMENTS_DISPATCH_UNKNOWN', task.id);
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

  /** 0 积分轻催超 4h 未发表朋友圈员工（12h 冷却） */
  async function nudgeUnpublishedStaff(ctx: TenantContext, taskId: WecomMomentsTaskId) {
    assertPermission(ctx, 'content.publish');
    const { task, creds } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (!ent.allowStaffNudge) {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '员工超时轻催需全能增长小队及以上套餐。', action: 'UPGRADE_PLAN' });
      }
      const t = await wecomNurtureRepository.findMomentsTaskById(tx, ctx.tenantId, taskId);
      if (!t) throw AppError.notFound('朋友圈任务不存在');
      assertWecomStoreScope(ctx, t.storeId, '无权轻催其他门店的朋友圈任务');
      const conn = await wecomConnectionRepository.findById(tx, ctx.tenantId, t.connectionId);
      if (!conn || conn.status !== 'ACTIVE') {
        throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效' });
      }
      return { task: t, creds: decryptCredentialPayload<WecomDecryptedCredentials>(conn.encryptedCredentials, deps.keyRing) };
    });
    const now = nowFn();
    if (!task.dispatchedAt || now.getTime() - task.dispatchedAt.getTime() < NUDGE_MIN_ELAPSED_MS) {
      return { nudgedCount: 0, skippedCooldownCount: 0 };
    }
    const publishedSet = new Set(task.staffResultsJson.filter((s) => s.published).map((s) => s.wecomUserId));
    let nudgedCount = 0;
    let skippedCooldownCount = 0;
    for (const uid of task.targetWecomUserIdsJson) {
      if (publishedSet.has(uid)) continue;
      const cdKey = RedisKeys.wecomNudgeCooldown(ctx.tenantId, taskId, uid);
      const ok = await deps.redis.set(cdKey, '1', 'EX', NUDGE_COOLDOWN_SEC, 'NX');
      if (!ok) {
        skippedCooldownCount += 1;
        continue;
      }
      await deps.gateway.sendAppMessage(ctx.tenantId, task.connectionId, creds, {
        toWecomUserId: uid,
        content: `【朋友圈待发表提醒】您有一条排期 ${task.scheduledDate} 的企微朋友圈等待手机端确认发表，点一下即可发布。`,
      });
      nudgedCount += 1;
    }
    return { nudgedCount, skippedCooldownCount };
  }

  /** 回采朋友圈发表回执 */
  async function pollMomentsReceipt(ctx: TenantContext, taskId: WecomMomentsTaskId): Promise<void> {
    if (!deps.gateway.getMomentTaskResult || !deps.gateway.getMomentSendResult) return;
    const loaded = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const t = await wecomNurtureRepository.findMomentsTaskById(tx, ctx.tenantId, taskId);
      if (!t || (!t.wecomJobId && !t.wecomMomentId)) return null;
      const conn = await wecomConnectionRepository.findById(tx, ctx.tenantId, t.connectionId);
      if (!conn || conn.status !== 'ACTIVE') return null;
      const members = await wecomConnectionRepository.listMembers(tx, ctx.tenantId, conn.id);
      return {
        t,
        creds: decryptCredentialPayload<WecomDecryptedCredentials>(conn.encryptedCredentials, deps.keyRing),
        memberNameMap: new Map(members.map((m) => [m.wecomUserId, m.name])),
      };
    });
    if (!loaded) return;

    let momentId = loaded.t.wecomMomentId;
    if (!momentId && loaded.t.wecomJobId) {
      const taskRes = await deps.gateway.getMomentTaskResult(ctx.tenantId, loaded.t.connectionId, loaded.creds, {
        jobId: loaded.t.wecomJobId,
      });
      if (taskRes.status === 3 && taskRes.momentId) momentId = taskRes.momentId;
    }
    if (!momentId) return;

    const sendRes = await deps.gateway.getMomentSendResult(ctx.tenantId, loaded.t.connectionId, loaded.creds, { momentId });
    const staffResults = sendRes.sendList.map((s) => ({
      wecomUserId: s.wecomUserId,
      staffName: loaded.memberNameMap.get(s.wecomUserId) ?? s.wecomUserId,
      published: s.publishStatus === 1,
      visibleCustomerCount: s.visibleCustomerCount ?? 0,
    }));
    const publishedStaffCount = staffResults.filter((s) => s.published).length;
    const visibleCustomerCount = staffResults.reduce((acc, s) => acc + s.visibleCustomerCount, 0);
    const now = nowFn();
    await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureWriteRepository.updateMomentsTaskFields(tx, ctx.tenantId, taskId, {
        wecomMomentId: momentId,
        publishedStaffCount,
        visibleCustomerCount,
        staffResultsJson: staffResults,
        lastReceiptSyncedAt: now,
        updatedAt: now,
      }),
    );
  }

  async function listTasks(ctx: TenantContext, filter: { readonly storeId?: StoreId; readonly status?: WecomCampaignStatus }) {
    assertPermission(ctx, 'lead.view');
    const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : filter.storeId;
    return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureRepository.listMomentsTasks(tx, ctx.tenantId, {
        ...filter,
        ...(effectiveStoreId ? { storeId: effectiveStoreId } : {}),
      }),
    );
  }

  return {
    draftMoments,
    updateMomentsTask,
    decideMomentsTask,
    recoverStuckMomentsTask,
    nudgeUnpublishedStaff,
    pollMomentsReceipt,
    listTasks,
  };
}
