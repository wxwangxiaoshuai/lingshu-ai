import {
  AppError,
  IdFactory,
  assertPermission,
  hasAllPermissions,
  type AssetId,
  type DesktopSlotId,
  type PublishViralTaskBody,
  type ReconcileViralPublishBody,
  type StoreId,
  type TenantContext,
  type UserId,
  type ViralApprovalId,
  type ViralDraftId,
  type ViralPlatform,
  type ViralPublishItemId,
  type ViralTaskId,
} from '@lingshu/shared';
import { appendAuditFromContext, viralRepository, wecomChannelEntryRepository, withTenantTransaction, type TenantTx } from '@lingshu/db';
import { canTransitionPublishItem, deriveParentTaskStatus } from '../domain/publish-state-machine.js';
import { computeTargetSnapshotHash } from '../domain/snapshot-hash.js';
import type { ViralCoreDeps } from '../ports.js';

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  return e.code === '23505' || e.cause?.code === '23505';
}

function extractDraftAssetIds(storyboard: readonly Record<string, unknown>[]): AssetId[] {
  const ids: AssetId[] = [];
  for (const seg of storyboard) {
    if (typeof seg.assetId === 'string' && seg.assetId.startsWith('ast_')) {
      ids.push(seg.assetId as AssetId);
    }
  }
  return [...new Set(ids)];
}

/**
 * 931 审批、排期占位、TRIAL 体验 3 次锁、桌面 pre-submit-check 与保守防重发状态机编排服务
 * 严格落实：R2-P1-1 / R2-P1-2 / R2-P1-3 / R2-P1-4 / P0-4 / P0-5 / P0-6
 */
export function createViralPublishService(deps: ViralCoreDeps) {
  const now = () => deps.clock?.now() ?? new Date();

  async function syncParentTaskStatusInTx(tx: TenantTx, tenantId: TenantContext['tenantId'], taskId: ViralTaskId) {
    const items = await viralRepository.listPublishItemsByTask(tx, tenantId, taskId);
    const parentStatus = deriveParentTaskStatus(items.map((i) => i.status));
    await viralRepository.updateTask(tx, tenantId, taskId, { status: parentStatus });
  }

  /** P1-3 共享事务助手：系统上下文释放 932 活跃引用（防止失败/取消/核实未发后素材永锁无法删除） */
  async function releaseAssetReferencesInTx(
    tx: TenantTx,
    tenantId: TenantContext['tenantId'],
    itemId: ViralPublishItemId,
    draftId: ViralDraftId,
    keyPrefix: string,
  ): Promise<void> {
    const draft = await viralRepository.findDraftById(tx, tenantId, draftId);
    if (!draft) return;
    const assetIds = extractDraftAssetIds(draft.storyboardJson);
    if (assetIds.length === 0) return;
    await deps.assets.syncAssetReferencesSystemInTx(
      tx,
      tenantId,
      assetIds.map((assetId) => ({
        idempotencyKey: `${keyPrefix}:${itemId}:${assetId}:2`,
        assetId,
        refType: 'VIRAL_PUBLISH',
        refId: itemId,
        displayName: draft.title.slice(0, 60),
        active: false,
        sequence: 2,
      })),
    );
  }

  /** P1-3 共享事务助手：已发布后统一落盘 7 天冷却、944 归因规则与 24h 衰减回采排期（豁免撤权/冻结） */
  async function finalizePublishedEffectsInTx(
    tx: TenantTx,
    tenantId: TenantContext['tenantId'],
    item: NonNullable<Awaited<ReturnType<typeof viralRepository.findPublishItemById>>>,
    publishedAt: Date,
  ): Promise<void> {
    const itemId = item.id as ViralPublishItemId;
    await viralRepository.releaseAssetReservations(tx, tenantId, itemId, 'CONVERTED_COOLDOWN');
    await viralRepository.updateTrialLedgerStatus(tx, tenantId, itemId, 'CONSUMED');
    await releaseAssetReferencesInTx(tx, tenantId, itemId, item.draftId as ViralDraftId, 'vpub_done_rel');

    const draft = await viralRepository.findDraftById(tx, tenantId, item.draftId as ViralDraftId);
    if (!draft) return;
    const assetIds = extractDraftAssetIds(draft.storyboardJson);
    for (const assetId of assetIds) {
      await deps.assets.recordAssetUsageSystemInTx(tx, tenantId, {
        idempotencyKey: `vpub_use:${item.id}:${assetId}`,
        assetId,
        platform: item.platform,
        accountId: item.accountSlotId,
        publishedAt: publishedAt.toISOString(),
        parentIds: [],
      });
    }
    const hook = (draft.attributionHookJson ?? {}) as {
      type?: string;
      token?: string;
      wecomChannelEntryId?: import('@lingshu/shared').WecomChannelEntryId;
    };
    if (hook.wecomChannelEntryId) {
      // CHG-02 / P1-3：已绑定 930 专属暗号入口时，校验该入口处于启用态后直接复用既有 944 规则，杜绝 409 冲突
      const entry = await wecomChannelEntryRepository.findById(tx, tenantId, hook.wecomChannelEntryId);
      await viralRepository.updatePublishItem(tx, tenantId, itemId, {
        attributionSyncStatus: entry && entry.isEnabled ? 'SYNCED' : 'FAILED',
      });
    } else if (hook.token && hook.type && hook.type !== 'NONE') {
      try {
        await deps.leadRuleSync.upsertSoftAttributionRule(tx, tenantId, {
          storeId: item.storeId as StoreId,
          sourceChannel: 'VIRAL_CONTENT',
          sourceObjectId: draft.attributionSourceObjectId,
          sourceObjectName: draft.title,
          keywordCode: hook.type === 'SECRET_CODE' ? hook.token : undefined,
          wecomStateTag: hook.type === 'QRCODE' ? hook.token : undefined,
          pageParamToken: hook.type === 'PAGE_PARAM' ? hook.token : undefined,
        });
        await viralRepository.updatePublishItem(tx, tenantId, itemId, {
          attributionSyncStatus: 'SYNCED',
        });
      } catch {
        await viralRepository.updatePublishItem(tx, tenantId, itemId, {
          attributionSyncStatus: 'FAILED',
        });
      }
    }
  }

  /** P0-3：将 DISPATCHING 明细真实派发至 935 桌面端并回写 desktopExecutionId */
  async function dispatchInflightItemsBestEffort(
    tenantId: TenantContext['tenantId'],
    items: ReadonlyArray<{
      readonly item: NonNullable<Awaited<ReturnType<typeof viralRepository.insertPublishItem>>>;
      readonly draft: NonNullable<Awaited<ReturnType<typeof viralRepository.lockDraftForUpdate>>>;
    }>,
  ): Promise<void> {
    if (!deps.hands.dispatchPublishExecution) return;
    for (const { item, draft } of items) {
      if (item.status !== 'DISPATCHING') continue;
      try {
        const res = await deps.hands.dispatchPublishExecution(tenantId, {
          publishItemId: item.id as ViralPublishItemId,
          storeId: item.storeId as StoreId,
          platform: item.platform as ViralPlatform,
          contentFormat: draft.contentFormat,
          accountSlotId: item.accountSlotId as DesktopSlotId,
          authorizerUserId: item.authorizerUserId as UserId,
          title: draft.title,
          bodyText: draft.bodyText,
          hashtags: draft.hashtagsJson,
          videoFileId: draft.renderedVideoFileId ?? null,
          coverFileId: draft.renderedCoverFileId ?? null,
        });
        if (res.desktopExecutionId) {
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            viralRepository.updatePublishItem(tx, tenantId, item.id as ViralPublishItemId, {
              desktopExecutionId: res.desktopExecutionId,
              status: res.dispatched ? 'PUBLISHING' : 'DISPATCHING',
              stageStartedAt: now(),
            }),
          );
        }
      } catch {
        // 派发异常保留 DISPATCHING 状态，由定时维护或重试入口安全接管
      }
    }
  }

  async function reserveAndEnqueueInTx(
    tx: TenantTx,
    ctx: TenantContext,
    input: {
      readonly draft: NonNullable<Awaited<ReturnType<typeof viralRepository.lockDraftForUpdate>>>;
      readonly approvalId?: ViralApprovalId;
      readonly accountSlotId: DesktopSlotId;
      readonly scheduledAt: Date | null;
      readonly targetSnapshotHash: string;
      readonly authorizerUserId: UserId;
      readonly idempotencyKey: string;
      readonly batchSize: number;
    },
  ) {
    // 0. DB 级实时复核操作者 ACTIVE/双权限/门店与租户非冻结（R2-P1-4，覆盖空素材路径）
    await deps.actorVerifier.assertActorAndTenantActiveInTx(
      tx,
      ctx,
      input.draft.storeId as StoreId,
      ['content.publish', 'desktop.operate'],
    );

    // 1. 幂等重放
    const existing = await viralRepository.findPublishItemByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
    if (existing) return existing;

    // 2. 经 935 Port 校验 accountSlotId 归属 (tenantId, draft.storeId, draft.platform) 与授权（P0-5）
    const slotInfo = await deps.hands.assertSlotAuthorizedForPublish(tx, ctx.tenantId, {
      slotId: input.accountSlotId,
      storeId: input.draft.storeId as StoreId,
      platform: input.draft.platform,
      actorUserId: input.authorizerUserId,
    });

    // 3. 复核 980 合规硬闸门、跨平台差异化门禁与成片版本就绪（P0-6 / AC-29）
    if (input.draft.complianceStatus === 'BLOCKED') {
      throw AppError.of({ code: 'COMPLIANCE_BLOCKED', httpStatus: 422, message: '存在高危合规风险，禁止外发' });
    }
    if (input.draft.diffCheckStatus === 'BLOCKED') {
      throw AppError.conflict('跨平台内容差异不足，请先按提示调整', 'VIRAL_DIFF_CHECK_BLOCKED');
    }
    if (
      input.draft.contentFormat === 'LIGHT_VIDEO' &&
      input.draft.renderedForVersion !== input.draft.version
    ) {
      throw AppError.conflict('当前版本尚未完成视频合成，禁止发布旧成片');
    }

    // 4. 先建 publishItem 获取 publishItemId，再做 TRIAL 咨询锁预占（P1-2）
    const publishItem = await viralRepository.insertPublishItem(tx, ctx.tenantId, {
      id: IdFactory.viralPublishItem(),
      storeId: input.draft.storeId,
      taskId: input.draft.taskId,
      draftId: input.draft.id,
      draftVersion: input.draft.version,
      targetSnapshotHash: input.targetSnapshotHash,
      approvalId: input.approvalId ?? null,
      platform: input.draft.platform,
      accountSlotId: input.accountSlotId,
      accountDisplayName: slotInfo.accountDisplayName,
      authorizerUserId: input.authorizerUserId,
      scheduledAt: input.scheduledAt,
      status: input.scheduledAt ? 'SCHEDULED' : 'DISPATCHING',
      stageStartedAt: input.scheduledAt ? null : now(),
      idempotencyKey: input.idempotencyKey,
    });

    const ent = await deps.entitlements.resolve(tx, ctx.tenantId);
    if (ent.viral.trialManualPublishLimit !== null) {
      if (input.scheduledAt !== null || input.batchSize > 1 || !ent.viral.allowAutoMatrixSchedule && input.scheduledAt !== null) {
        throw AppError.forbidden('体验版仅支持单条手动确认发布，不支持自动矩阵或批量排期');
      }
      const currentNow = now();
      if (currentNow < ent.currentPeriodStart || currentNow >= ent.currentPeriodEnd) {
        throw AppError.forbidden('当前不在有效体验周期内');
      }
      await viralRepository.acquireTrialLock(tx, ctx.tenantId);
      const usage = await viralRepository.countTrialUsedInPeriod(
        tx,
        ctx.tenantId,
        ent.currentPeriodStart,
        ent.currentPeriodEnd,
      );
      if (usage.hasOverflowAnomaly || usage.used >= ent.viral.trialManualPublishLimit) {
        throw AppError.of({
          code: 'VIRAL_TRIAL_QUOTA_EXHAUSTED',
          httpStatus: 403,
          message: `体验版当前周期 ${ent.viral.trialManualPublishLimit} 次手动发布额度已用尽，请升级正式套餐`,
        });
      }
      await viralRepository.insertTrialLedger(tx, ctx.tenantId, {
        storeId: input.draft.storeId as StoreId,
        publishItemId: publishItem.id as ViralPublishItemId,
        periodStart: ent.currentPeriodStart,
        periodEnd: ent.currentPeriodEnd,
      });
    }

    // 5. 原子占位全部关联 932 素材（部分唯一索引 uq_viral_asset_reservations_active 防并发撞车）
    const assetIds = extractDraftAssetIds(input.draft.storyboardJson);
    try {
      await viralRepository.reserveAssetsAll(tx, ctx.tenantId, {
        storeId: input.draft.storeId as StoreId,
        publishItemId: publishItem.id as ViralPublishItemId,
        platform: input.draft.platform,
        accountSlotId: input.accountSlotId,
        assetIds,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw AppError.conflict('同账号存在冲突排期素材，请更换素材或调整排期', 'VIRAL_ASSET_RESERVATION_CONFLICT');
      }
      throw err;
    }

    // 6. 严格对齐 932 .strict() AssetReferenceSchema 登记活跃引用（P0-2）
    if (assetIds.length > 0) {
      await deps.assets.syncAssetReferencesInTx(
        tx,
        ctx.tenantId,
        ctx,
        assetIds.map((assetId) => ({
          idempotencyKey: `vpub_ref:${publishItem.id}:${assetId}:1`,
          assetId,
          refType: 'VIRAL_PUBLISH',
          refId: publishItem.id,
          displayName: input.draft.title.slice(0, 60),
          active: true,
          sequence: 1,
        })),
        { targetStoreId: input.draft.storeId as StoreId },
      );
    }

    await syncParentTaskStatusInTx(tx, ctx.tenantId, input.draft.taskId as ViralTaskId);
    return publishItem;
  }

  return {
    /**
     * POST /tasks/:id/publish：
     * - 具备 content.publish + desktop.operate：直接原子占位并入队发布；
     * - 仅具 content.generate（运营）：只读预检并创建独立 viral_approvals（不提前占素材或体验额度，R2-P1-2）。
     */
    async submitOrPublish(ctx: TenantContext, taskId: ViralTaskId, body: PublishViralTaskBody) {
      assertPermission(ctx, 'content.generate');
      const canDirectPublish = hasAllPermissions(ctx.role, ['content.publish', 'desktop.operate']);

      // P1-7：多目标矩阵发布按 draftId 字典序稳定排序，彻底杜绝并发反序锁草稿触发 PG 40P01 死锁
      const sortedTargets = [...body.targets].sort((a, b) => a.draftId.localeCompare(b.draftId));

      const txResult = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const task = await viralRepository.findTaskById(tx, ctx.tenantId, taskId);
        if (!task) throw AppError.notFound('追爆任务不存在');
        if (ctx.role !== 'tenant_owner' && task.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权操作其他门店任务');
        }

        if (!canDirectPublish) {
          await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, task.storeId as StoreId, ['content.generate']);
          // P1-9：运营送审阶段提前只读复核 TRIAL 限额与自动排期限制，避免审批后才撞额
          const ent = await deps.entitlements.resolve(tx, ctx.tenantId);
          if (ent.viral.trialManualPublishLimit !== null) {
            if (sortedTargets.length > 1 || sortedTargets.some((t) => Boolean(t.scheduledAt))) {
              throw AppError.forbidden('体验版仅支持单条手动确认发布，不支持自动矩阵或批量排期');
            }
            const usage = await viralRepository.countTrialUsedInPeriod(
              tx,
              ctx.tenantId,
              ent.currentPeriodStart,
              ent.currentPeriodEnd,
            );
            if (usage.hasOverflowAnomaly || usage.used >= ent.viral.trialManualPublishLimit) {
              throw AppError.of({
                code: 'VIRAL_TRIAL_QUOTA_EXHAUSTED',
                httpStatus: 403,
                message: `体验版当前周期 ${ent.viral.trialManualPublishLimit} 次手动发布额度已用尽，请升级正式套餐`,
              });
            }
          }
          const approvals = [];
          for (const target of sortedTargets) {
            const draft = await viralRepository.lockDraftForUpdate(tx, ctx.tenantId, target.draftId);
            if (!draft || draft.taskId !== taskId) throw AppError.notFound('追爆草稿不存在');
            if (draft.version !== target.expectedVersion || draft.contentSnapshotHash !== target.contentSnapshotHash) {
              throw AppError.conflict('草稿内容已变更，请刷新后重新送审');
            }
            if (draft.complianceStatus === 'BLOCKED') {
              throw AppError.of({ code: 'COMPLIANCE_BLOCKED', httpStatus: 422, message: '存在高危合规风险，无法送审' });
            }
            if (draft.diffCheckStatus === 'BLOCKED') {
              throw AppError.conflict('跨平台内容差异不足，无法送审', 'VIRAL_DIFF_CHECK_BLOCKED');
            }
            if (draft.contentFormat === 'LIGHT_VIDEO' && draft.renderedForVersion !== draft.version) {
              throw AppError.conflict('当前版本尚未完成视频合成，无法送审旧成片');
            }
            const scheduledAt = target.scheduledAt ? new Date(target.scheduledAt) : null;
            const targetHash = computeTargetSnapshotHash({
              contentSnapshotHash: draft.contentSnapshotHash,
              platform: draft.platform,
              accountSlotId: target.accountSlotId,
              scheduledAt,
            });
            const idemKey = `${body.idempotencyKey}:${target.draftId}:${target.accountSlotId}`;
            const existingApp = await viralRepository.findApprovalByIdempotencyKey(tx, ctx.tenantId, idemKey);
            if (existingApp) {
              approvals.push(existingApp);
              continue;
            }
            try {
              const created = await viralRepository.createApproval(tx, ctx.tenantId, {
                id: IdFactory.viralApproval(),
                storeId: draft.storeId,
                taskId,
                draftId: draft.id,
                draftVersion: draft.version,
                platform: draft.platform,
                accountSlotId: target.accountSlotId,
                scheduledAt,
                targetSnapshotHash: targetHash,
                requesterUserId: ctx.userId,
                status: 'PENDING',
                idempotencyKey: idemKey,
              });
              approvals.push(created);
            } catch (err) {
              if (isPgUniqueViolation(err)) {
                throw AppError.conflict('该草稿在目标账号已有待处理审批单，请勿重复送审');
              }
              throw err;
            }
          }
          await viralRepository.updateTask(tx, ctx.tenantId, taskId, { status: 'PENDING_APPROVAL' });
          return { mode: 'APPROVAL_REQUESTED' as const, approvals, publishItems: [], toDispatch: [] };
        }

        const publishItems = [];
        const toDispatch = [];
        for (const target of sortedTargets) {
          const draft = await viralRepository.lockDraftForUpdate(tx, ctx.tenantId, target.draftId);
          if (!draft || draft.taskId !== taskId) throw AppError.notFound('追爆草稿不存在');
          if (draft.version !== target.expectedVersion || draft.contentSnapshotHash !== target.contentSnapshotHash) {
            throw AppError.conflict('草稿内容已变更，请刷新后重新确认发布');
          }
          const scheduledAt = target.scheduledAt ? new Date(target.scheduledAt) : null;
          const targetHash = computeTargetSnapshotHash({
            contentSnapshotHash: draft.contentSnapshotHash,
            platform: draft.platform,
            accountSlotId: target.accountSlotId,
            scheduledAt,
          });
          const item = await reserveAndEnqueueInTx(tx, ctx, {
            draft,
            accountSlotId: target.accountSlotId,
            scheduledAt,
            targetSnapshotHash: targetHash,
            authorizerUserId: ctx.userId,
            idempotencyKey: `${body.idempotencyKey}:${target.draftId}:${target.accountSlotId}`,
            batchSize: sortedTargets.length,
          });
          publishItems.push(item);
          if (item.status === 'DISPATCHING') {
            toDispatch.push({ item, draft });
          }
        }
        return { mode: 'PUBLISHED_ENQUEUED' as const, approvals: [], publishItems, toDispatch };
      });

      if (txResult.toDispatch.length > 0) {
        await dispatchInflightItemsBestEffort(ctx.tenantId, txResult.toDispatch);
      }
      return {
        mode: txResult.mode,
        approvals: txResult.approvals,
        publishItems: txResult.publishItems,
      };
    },

    /**
     * POST /approvals/:approvalId/decide（兼被 agent-hitl.service.ts vapp_ 前缀统一路由）：
     * - 禁用 APPROVED_WITH_EDITS；
     * - 事务开头 DB 级实时鉴权（R2-P1-4）；
     * - 固定锁序：先锁 viral_drafts，再原子条件转出 viral_approvals（P0-4）。
     */
    async decideApproval(
      ctx: TenantContext,
      input: { readonly approvalId: ViralApprovalId; readonly decision: 'APPROVED' | 'REJECTED'; readonly note?: string },
    ) {
      assertPermission(ctx, 'content.publish');
      assertPermission(ctx, 'desktop.operate');

      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const approval = await viralRepository.findApprovalById(tx, ctx.tenantId, input.approvalId);
        if (!approval) throw AppError.notFound('追爆审批单不存在');
        if (ctx.role !== 'tenant_owner' && approval.storeId !== ctx.storeId) {
          throw AppError.forbidden('不可跨门店审批其他门店任务');
        }

        await deps.actorVerifier.assertActorAndTenantActiveInTx(
          tx,
          ctx,
          approval.storeId as StoreId,
          ['content.publish', 'desktop.operate'],
        );

        // 1. 固定锁序：先锁草稿，再原子转出审批单
        const draft = await viralRepository.lockDraftForUpdate(tx, ctx.tenantId, approval.draftId as ViralDraftId);
        if (!draft) throw AppError.notFound('关联草稿不存在');

        const transitioned = await viralRepository.transitionApprovalIfPending(tx, ctx.tenantId, approval.id as ViralApprovalId, {
          nextStatus: input.decision,
          decidedBy: ctx.userId,
          decisionNote: input.note ?? null,
        });
        if (!transitioned) {
          throw AppError.conflict('审批单已被处理或已失效，请刷新查看', 'VIRAL_APPROVAL_SUPERSEDED');
        }
        await appendAuditFromContext(tx, ctx, {
          tenantId: ctx.tenantId,
          action: 'viral.publish.decided',
          targetType: 'viral_approval',
          targetId: approval.id,
          afterSnapshot: { decision: input.decision, reason: input.note ?? null },
        });
        if (input.decision === 'REJECTED') {
          await viralRepository.updateTask(tx, ctx.tenantId, approval.taskId as ViralTaskId, { status: 'READY' });
          return { status: 'REJECTED' as const, dispatchItem: null };
        }

        // 2. 强验版本与 targetSnapshotHash（防改稿/换号后迟到批准复用旧快照）
        const currentTargetHash = computeTargetSnapshotHash({
          contentSnapshotHash: draft.contentSnapshotHash,
          platform: approval.platform,
          accountSlotId: approval.accountSlotId as DesktopSlotId,
          scheduledAt: approval.scheduledAt,
        });
        if (draft.version !== approval.draftVersion || currentTargetHash !== approval.targetSnapshotHash) {
          throw AppError.conflict('内容或发布目标已变更，原审批已失效', 'VIRAL_APPROVAL_SUPERSEDED');
        }

        const item = await reserveAndEnqueueInTx(tx, ctx, {
          draft,
          approvalId: approval.id as ViralApprovalId,
          accountSlotId: approval.accountSlotId as DesktopSlotId,
          scheduledAt: approval.scheduledAt,
          targetSnapshotHash: currentTargetHash,
          authorizerUserId: ctx.userId,
          idempotencyKey: `vapp_pub:${approval.id}`,
          batchSize: 1,
        });
        return {
          status: 'APPROVED' as const,
          publishItemId: item.id as ViralPublishItemId,
          dispatchItem: item.status === 'DISPATCHING' ? { item, draft } : null,
        };
      });

      if (txRes.dispatchItem) {
        await dispatchInflightItemsBestEffort(ctx.tenantId, [txRes.dispatchItem]);
      }
      return txRes.status === 'REJECTED'
        ? { status: 'REJECTED' as const }
        : { status: 'APPROVED' as const, publishItemId: txRes.publishItemId };
    },

    /** POST /desktop/pre-submit-check：桌面端点击最终发布按钮前同步复核（Fail-Closed，含 executionId + 授权人/租户/设备 DB 复核） */
    async preSubmitCheck(
      tenantId: TenantContext['tenantId'],
      input: { readonly desktopExecutionId: string; readonly publishItemId: ViralPublishItemId },
    ): Promise<{ readonly allowed: boolean; readonly reason?: string }> {
      return withTenantTransaction(deps.db, tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, tenantId, input.publishItemId);
        if (!item || item.status !== 'PUBLISHING') {
          return { allowed: false, reason: '发布任务状态已变更或已取消' };
        }
        // P0-6：强验 desktopExecutionId 绑定，防旧/伪造执行句柄越权通过提交前复核
        if (!item.desktopExecutionId || item.desktopExecutionId !== input.desktopExecutionId) {
          return { allowed: false, reason: '执行句柄不匹配，当前发布已失效' };
        }
        const draft = await viralRepository.findDraftById(tx, tenantId, item.draftId as ViralDraftId);
        if (!draft || draft.version !== item.draftVersion) {
          return { allowed: false, reason: '草稿已更新版本，当前发布已作废' };
        }
        const expectedHash = computeTargetSnapshotHash({
          contentSnapshotHash: draft.contentSnapshotHash,
          platform: item.platform as ViralPlatform,
          accountSlotId: item.accountSlotId as DesktopSlotId,
          scheduledAt: item.scheduledAt,
        });
        if (expectedHash !== item.targetSnapshotHash) {
          return { allowed: false, reason: '目标快照哈希不一致' };
        }
        if (draft.complianceStatus === 'BLOCKED' || draft.diffCheckStatus === 'BLOCKED') {
          return { allowed: false, reason: '合规或跨平台差异化检查未通过' };
        }
        try {
          // P0-6：DB 级实时复核授权人仍 ACTIVE + 双权限 + 租户非冻结 + 设备/槽位仍 ACTIVE
          if (deps.actorVerifier.assertAuthorizerActiveInTx) {
            await deps.actorVerifier.assertAuthorizerActiveInTx(
              tx,
              tenantId,
              item.authorizerUserId as UserId,
              item.storeId as StoreId,
              ['content.publish', 'desktop.operate'],
            );
          }
          await deps.hands.assertSlotAuthorizedForPublish(tx, tenantId, {
            slotId: item.accountSlotId as DesktopSlotId,
            storeId: item.storeId as StoreId,
            platform: item.platform as ViralPlatform,
            actorUserId: item.authorizerUserId as UserId,
          });
        } catch {
          return { allowed: false, reason: '授权人、租户状态或桌面账号授权已失效' };
        }
        await viralRepository.updatePublishItem(tx, tenantId, item.id as ViralPublishItemId, {
          submitAttempted: true,
        });
        return { allowed: true };
      });
    },

    /** 保守超时/断网/终态回执收敛（R2-P1-3：超时与断网一律保守转 NEEDS_RECONCILE，仅明确未发释放占用） */
    async settlePublishOutcome(
      tenantId: TenantContext['tenantId'],
      input: {
        readonly publishItemId: ViralPublishItemId;
        readonly outcome: 'PUBLISHED' | 'PRE_SUBMIT_ABORTED' | 'PLATFORM_REJECTED' | 'TIMEOUT_OR_DISCONNECTED';
        readonly publishedUrl?: string | null;
        readonly platformWorkId?: string | null;
        readonly evidenceFileIds?: readonly string[];
      },
    ) {
      return withTenantTransaction(deps.db, tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, tenantId, input.publishItemId);
        if (!item) return null;

        // 迟到旧失败绝不覆盖已发布终态（BR-09）
        if (item.status === 'PUBLISHED' && input.outcome !== 'PUBLISHED') {
          return item;
        }

        if (input.outcome === 'PUBLISHED') {
          const isDuplicateConflict =
            item.status === 'PUBLISHED' &&
            item.platformWorkId &&
            input.platformWorkId &&
            item.platformWorkId !== input.platformWorkId;
          const publishedAt = item.publishedAt ?? now();
          const nextCollectDueAt = new Date(publishedAt.getTime() + 24 * 3_600_000);
          const updated = await viralRepository.updatePublishItem(tx, tenantId, item.id as ViralPublishItemId, {
            status: 'PUBLISHED',
            publishedUrl: input.publishedUrl ?? item.publishedUrl,
            platformWorkId: input.platformWorkId ?? item.platformWorkId,
            evidenceFileIdsJson: input.evidenceFileIds ? [...input.evidenceFileIds] : item.evidenceFileIdsJson,
            duplicateEvidenceJson: isDuplicateConflict
              ? {
                  firstWorkId: item.platformWorkId,
                  secondWorkId: input.platformWorkId,
                  secondUrl: input.publishedUrl ?? null,
                  detectedAt: now().toISOString(),
                }
              : item.duplicateEvidenceJson,
            publishedAt,
            nextCollectWindow: item.nextCollectWindow ?? '24H',
            nextCollectDueAt: item.nextCollectDueAt ?? nextCollectDueAt,
          });
          await finalizePublishedEffectsInTx(tx, tenantId, item, publishedAt);
          await syncParentTaskStatusInTx(tx, tenantId, item.taskId as ViralTaskId);
          return updated;
        }

        if (input.outcome === 'TIMEOUT_OR_DISCONNECTED') {
          if (!canTransitionPublishItem(item.status, 'NEEDS_RECONCILE')) return item;
          const updated = await viralRepository.updatePublishItem(tx, tenantId, item.id as ViralPublishItemId, {
            status: 'NEEDS_RECONCILE',
            failureConfirmedUnsubmitted: false,
          });
          if (item.desktopExecutionId) {
            void deps.hands.cancelExecutionBestEffort(tenantId, item.desktopExecutionId, 'TIMEOUT_OR_DISCONNECTED');
          }
          await syncParentTaskStatusInTx(tx, tenantId, item.taskId as ViralTaskId);
          return updated;
        }

        // 仅明确提交前中止或平台拒发才置 FAILED(failureConfirmedUnsubmitted=true) 并释放占用
        if (!canTransitionPublishItem(item.status, 'FAILED')) return item;
        const updated = await viralRepository.updatePublishItem(tx, tenantId, item.id as ViralPublishItemId, {
          status: 'FAILED',
          failureConfirmedUnsubmitted: true,
        });
        await viralRepository.releaseAssetReservations(tx, tenantId, item.id as ViralPublishItemId, 'RELEASED');
        await viralRepository.updateTrialLedgerStatus(tx, tenantId, item.id as ViralPublishItemId, 'RELEASED');
        await releaseAssetReferencesInTx(tx, tenantId, item.id as ViralPublishItemId, item.draftId as ViralDraftId, 'vpub_fail_rel');
        await syncParentTaskStatusInTx(tx, tenantId, item.taskId as ViralTaskId);
        return updated;
      });
    },

    /** POST /publish-items/:itemId/reconcile：人工/自动核实防重发（仅提交前中止/拒发证据允许解锁，列表为空不可解锁） */
    async reconcilePublishItem(ctx: TenantContext, itemId: ViralPublishItemId, body: ReconcileViralPublishBody) {
      assertPermission(ctx, 'content.publish');
      assertPermission(ctx, 'desktop.operate');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, ctx.tenantId, itemId);
        if (!item) throw AppError.notFound('发布明细不存在');
        if (ctx.role !== 'tenant_owner' && item.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权核实其他门店发布任务');
        }
        await deps.actorVerifier.assertActorAndTenantActiveInTx(
          tx,
          ctx,
          item.storeId as StoreId,
          ['content.publish', 'desktop.operate'],
        );
        if (item.status !== 'NEEDS_RECONCILE') {
          throw AppError.conflict('当前状态无需核实');
        }
        const conclusion = body.conclusion ?? 'STILL_UNKNOWN';
        // AC-26：确认未发必须具备提交前中止或平台拒发证据，仅列表为空不足以解锁防重发保护
        if (
          conclusion === 'CONFIRMED_UNSUBMITTED' &&
          !body.evidenceRef?.preSubmitAbortProof &&
          !body.evidenceRef?.platformRejectProof
        ) {
          await viralRepository.insertReconcileAudit(tx, ctx.tenantId, {
            id: IdFactory.viralReconcileAudit(),
            storeId: item.storeId,
            publishItemId: item.id,
            operatorUserId: ctx.userId,
            conclusion: 'STILL_UNKNOWN',
            evidenceRefJson: { ...(body.evidenceRef ?? {}), note: '缺少明确提交前中止或拒发证据，维持防重发保护' },
          });
          return { status: 'NEEDS_RECONCILE' as const, unlocked: false };
        }

        await viralRepository.insertReconcileAudit(tx, ctx.tenantId, {
          id: IdFactory.viralReconcileAudit(),
          storeId: item.storeId,
          publishItemId: item.id,
          operatorUserId: ctx.userId,
          conclusion,
          evidenceRefJson: body.evidenceRef ?? {},
        });

        if (conclusion === 'CONFIRMED_PUBLISHED') {
          const publishedAt = item.publishedAt ?? now();
          const nextCollectDueAt = new Date(publishedAt.getTime() + 24 * 3_600_000);
          await viralRepository.updatePublishItem(tx, ctx.tenantId, itemId, {
            status: 'PUBLISHED',
            publishedUrl: body.evidenceRef?.publishedUrl ?? item.publishedUrl,
            platformWorkId: body.evidenceRef?.platformWorkId ?? item.platformWorkId,
            publishedAt,
            nextCollectWindow: item.nextCollectWindow ?? '24H',
            nextCollectDueAt: item.nextCollectDueAt ?? nextCollectDueAt,
          });
          // P1-3：核实已发同样落盘 932 7 天冷却、944 归因规则与 24h 回采排期
          await finalizePublishedEffectsInTx(tx, ctx.tenantId, item, publishedAt);
          await syncParentTaskStatusInTx(tx, ctx.tenantId, item.taskId as ViralTaskId);
          return { status: 'PUBLISHED' as const, unlocked: true };
        }
        if (conclusion === 'CONFIRMED_UNSUBMITTED') {
          await viralRepository.updatePublishItem(tx, ctx.tenantId, itemId, {
            status: 'FAILED',
            failureConfirmedUnsubmitted: true,
          });
          await viralRepository.releaseAssetReservations(tx, ctx.tenantId, itemId, 'RELEASED');
          await viralRepository.updateTrialLedgerStatus(tx, ctx.tenantId, itemId, 'RELEASED');
          // P1-3：核实未发释放 932 活跃引用
          await releaseAssetReferencesInTx(tx, ctx.tenantId, itemId, item.draftId as ViralDraftId, 'vpub_reconcile_rel');
          await syncParentTaskStatusInTx(tx, ctx.tenantId, item.taskId as ViralTaskId);
          return { status: 'FAILED' as const, unlocked: true };
        }
        return { status: 'NEEDS_RECONCILE' as const, unlocked: false };
      });
    },

    /** POST /publish-items/:itemId/cancel：仅允许取消尚未提交的 SCHEDULED 排期，禁止取消 NEEDS_RECONCILE */
    async cancelScheduledItem(ctx: TenantContext, itemId: ViralPublishItemId) {
      assertPermission(ctx, 'content.publish');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, ctx.tenantId, itemId);
        if (!item) throw AppError.notFound('发布明细不存在');
        if (ctx.role !== 'tenant_owner' && item.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权取消其他门店排期');
        }
        await deps.actorVerifier.assertActorAndTenantActiveInTx(
          tx,
          ctx,
          item.storeId as StoreId,
          ['content.publish'],
        );
        if (item.status !== 'SCHEDULED') {
          throw AppError.conflict('仅尚未提交的排期允许取消，待核实任务禁止取消解锁');
        }
        await viralRepository.updatePublishItem(tx, ctx.tenantId, itemId, { status: 'CANCELLED' });
        await viralRepository.releaseAssetReservations(tx, ctx.tenantId, itemId, 'RELEASED');
        await viralRepository.updateTrialLedgerStatus(tx, ctx.tenantId, itemId, 'RELEASED');
        // P1-3：取消排期同步释放 932 活跃引用
        await releaseAssetReferencesInTx(tx, ctx.tenantId, itemId, item.draftId as ViralDraftId, 'vpub_cancel_rel');
        await syncParentTaskStatusInTx(tx, ctx.tenantId, item.taskId as ViralTaskId);
        return { cancelled: true };
      });
    },

    /** POST /publish-items/:itemId/resume：下沉至 Service 补齐事务内 DB 实时撤权校验（R2-P1-3） */
    async resumeNeedHumanItem(ctx: TenantContext, itemId: ViralPublishItemId) {
      assertPermission(ctx, 'content.publish');
      assertPermission(ctx, 'desktop.operate');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, ctx.tenantId, itemId);
        if (!item) throw AppError.notFound('发布明细不存在');
        if (ctx.role !== 'tenant_owner' && item.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权恢复其他门店发布任务');
        }
        await deps.actorVerifier.assertActorAndTenantActiveInTx(
          tx,
          ctx,
          item.storeId as StoreId,
          ['content.publish', 'desktop.operate'],
        );
        if (item.status !== 'NEED_HUMAN') {
          throw AppError.conflict('当前发布明细未处于人工接管状态');
        }
        return viralRepository.updatePublishItem(tx, ctx.tenantId, itemId, {
          status: 'PUBLISHING',
          stageStartedAt: now(),
        });
      });
    },

    /** POST /publish-items/:itemId/archive-hide：下沉至 Service 补齐事务内 DB 实时撤权与终态守卫（R2-P1-3） */
    async archiveHideItem(ctx: TenantContext, itemId: ViralPublishItemId) {
      assertPermission(ctx, 'content.publish');
      assertPermission(ctx, 'desktop.operate');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, ctx.tenantId, itemId);
        if (!item) throw AppError.notFound('发布明细不存在');
        if (ctx.role !== 'tenant_owner' && item.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权归档其他门店发布明细');
        }
        await deps.actorVerifier.assertActorAndTenantActiveInTx(
          tx,
          ctx,
          item.storeId as StoreId,
          ['content.publish', 'desktop.operate'],
        );
        if (item.status !== 'PUBLISHED' && item.status !== 'FAILED' && item.status !== 'CANCELLED') {
          throw AppError.conflict('仅已发布、已取消或已确认失败的终态记录允许归档隐藏');
        }
        const updated = await viralRepository.updatePublishItem(tx, ctx.tenantId, itemId, { hiddenFromList: true });
        return { hidden: Boolean(updated) };
      });
    },

    /**
     * 定时排期到点派发（R2-P0-3）：
     * - 事务内复核授权人仍 ACTIVE/双权限 + 槽位仍授权，校验失败则安全置 FAILED 并释放占用；
     * - 校验通过后置 DISPATCHING 并派发至 935 桌面端、回写 desktopExecutionId。
     */
    async dispatchDueScheduledItem(tenantId: TenantContext['tenantId'], itemId: ViralPublishItemId) {
      const prepared = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, tenantId, itemId);
        if (!item || item.status !== 'SCHEDULED') return null;
        const draft = await viralRepository.lockDraftForUpdate(tx, tenantId, item.draftId as ViralDraftId);
        if (!draft) return null;
        try {
          if (deps.actorVerifier.assertAuthorizerActiveInTx) {
            await deps.actorVerifier.assertAuthorizerActiveInTx(
              tx,
              tenantId,
              item.authorizerUserId as UserId,
              item.storeId as StoreId,
              ['content.publish', 'desktop.operate'],
            );
          }
          await deps.hands.assertSlotAuthorizedForPublish(tx, tenantId, {
            slotId: item.accountSlotId as DesktopSlotId,
            storeId: item.storeId as StoreId,
            platform: item.platform,
            actorUserId: item.authorizerUserId as UserId,
          });
        } catch {
          // 授权人已撤权/租户冻结/槽位失效：提交前明确中止并释放占用
          await viralRepository.updatePublishItem(tx, tenantId, itemId, {
            status: 'FAILED',
            failureConfirmedUnsubmitted: true,
          });
          await viralRepository.releaseAssetReservations(tx, tenantId, itemId, 'RELEASED');
          await viralRepository.updateTrialLedgerStatus(tx, tenantId, itemId, 'RELEASED');
          await releaseAssetReferencesInTx(tx, tenantId, itemId, item.draftId as ViralDraftId, 'vpub_sched_abort');
          await syncParentTaskStatusInTx(tx, tenantId, item.taskId as ViralTaskId);
          return null;
        }
        const updated = await viralRepository.updatePublishItem(tx, tenantId, itemId, {
          status: 'DISPATCHING',
          stageStartedAt: now(),
        });
        return updated ? { item: updated, draft } : null;
      });
      if (prepared) {
        await dispatchInflightItemsBestEffort(tenantId, [prepared]);
      }
    },
  };
}
