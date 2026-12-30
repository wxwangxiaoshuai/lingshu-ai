import { PLAN_CATALOG } from '@lingshu/billing';
import {
  complianceTenantRepository,
  proactiveBroadcastRepository,
  proactiveRoutineRepository,
  storeRepository,
  subscriptionRepository,
  userRepository,
  withTenantTransaction,
  type LingShuDb,
  type ProactiveBroadcastItemRow,
  type ProactiveRoutineRow,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  PROACTIVE_ROUTINE_LIMITS,
  getRoutineKindByType,
  hasPermission,
  type CreateProactiveRoutineInput,
  type PlanCode,
  type ProactiveBroadcastItemDto,
  type ProactiveBroadcastItemId,
  type ProactiveBroadcastKind,
  type ProactiveBroadcastSummaryDto,
  type RoutineType,
  type ProactiveBriefProps,
  type ProactiveRoutineDto,
  type ProactiveRoutineId,
  type ProactiveRoutineRunDto,
  type ProactiveRoutineRunId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UpdateProactiveRoutineInput,
  type UserId,
} from '@lingshu/shared';
import type { ProactiveRoutineRevocationPort } from '../org/proactive-revocation.port.js';
import {
  DEFAULT_REACH_WINDOW,
  computeNextScheduledRunAt,
  evaluateReachWindow,
  formatMinuteHm,
  type ReachWindowMinutes,
} from './proactive-schedule.domain.js';
import {
  assertRoutineConfigConsistency,
  assertRoutineSoftLimits,
  buildPermissionPausedBroadcastPayload,
  canManageRoutine,
  canViewRoutine,
  isRoutineRevokedByMemberChange,
  toProactiveRoutineDto,
  validateAndNormalizeRoutineAccess,
} from './proactive-routine.policy.js';

export interface ProactiveCreditQueryPort {
  getAccountSummary(ctx: TenantContext): Promise<{
    readonly signedNetAvailablePoints: number;
    readonly monthlyGrantPoints?: number;
  }>;
}

/** 三端共享积分查询适配器：同时返回真实净可用能量点与当前订阅月赠基线（支撑 PERCENT_OF_GRANT 百分比预警） */
export function createProactiveCreditQueryAdapter(deps: {
  readonly db: LingShuDb;
  readonly creditQueryPort?: {
    getAccountSummary(ctx: TenantContext): Promise<{
      readonly availablePoints: number;
      readonly signedNetAvailablePoints?: number;
    }>;
  };
}): ProactiveCreditQueryPort {
  return {
    async getAccountSummary(ctx) {
      const [creditSummary, sub] = await Promise.all([
        deps.creditQueryPort
          ? deps.creditQueryPort.getAccountSummary(ctx)
          : Promise.resolve({ availablePoints: 0, signedNetAvailablePoints: 0 }),
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          subscriptionRepository.findByTenant(tx, ctx.tenantId),
        ),
      ]);
      const overrideVal = sub?.planSnapshot?.['monthlyGrantPoints'];
      const monthlyGrantPoints =
        typeof overrideVal === 'number' && Number.isInteger(overrideVal) && overrideVal >= 0
          ? overrideVal
          : sub
            ? PLAN_CATALOG[sub.planCode].monthlyGrantPoints
            : undefined;
      return {
        signedNetAvailablePoints:
          creditSummary.signedNetAvailablePoints ?? creditSummary.availablePoints,
        monthlyGrantPoints,
      };
    },
  };
}

export interface ProactiveRoutineServiceDeps {
  readonly db: LingShuDb;
  readonly creditQueryPort?: ProactiveCreditQueryPort;
}

export interface RoutineMutationResult {
  readonly routine: ProactiveRoutineDto;
  readonly adjustedQuietHint?: string;
}

/** 主动托管领域服务：双轨建管、权限剪枝、同类去重、播报收件箱与人事/门店同事务联动 */
/**
 * 主动托管任务创建/恢复时的商业化套餐门禁校验（SSOT 对齐 PLAN_CATALOG）：
 * 防止低档位绕过模块入口直接通过 /agent/routines 创建或恢复高阶自动巡检任务。
 */
function assertRoutinePlanEligibility(
  routineType: RoutineType,
  effectivePlan: PlanCode,
  actionVerb: '启用' | '恢复',
): void {
  const spec = PLAN_CATALOG[effectivePlan];
  if (routineType === 'PUBLIC_COMMENT_PATROL' && effectivePlan !== 'PRO' && effectivePlan !== 'ENTERPRISE') {
    throw AppError.forbidden(`每日自动公域评论巡检仅限全能增长小队或企业定制版使用，升级后即可${actionVerb}`);
  }
  if (routineType === 'MAP_DISTRICT_PATROL' && !spec.mapRadar.allowDistrictPatrolRoutine) {
    throw AppError.forbidden(`定期商圈门店竞品巡检仅限全能增长小队或企业定制版使用，升级后即可${actionVerb}`);
  }
  if (routineType === 'GEO_PERIODIC_PROBE' && !spec.geo.allowAutoRoutine) {
    throw AppError.forbidden(`AI 搜店周期自动巡检仅限全能增长小队或企业定制版使用，升级后即可${actionVerb}`);
  }
  if (routineType === 'WECOM_WAKEUP_SCAN' && !spec.wecom.allowAutoWakeupRoutine) {
    throw AppError.forbidden(`企微自动沉默唤醒巡检仅限全能增长小队或企业定制版使用，升级后即可${actionVerb}`);
  }
  if (routineType === 'WECOM_MOMENTS_SCHEDULE' && !spec.wecom.allowAutoMomentsSchedule) {
    throw AppError.forbidden(`企微朋友圈自动周排期仅限全能增长小队或企业定制版使用，升级后即可${actionVerb}`);
  }
  if (routineType === 'WECOM_GROUP_HEALTH_PATROL' && !spec.wecom.allowGroupHealthRoutine) {
    throw AppError.forbidden(`客户群健康自动巡检仅限全能增长小队或企业定制版使用，升级后即可${actionVerb}`);
  }
  if (routineType === 'WECOM_FEEDBACK_CLUSTER' && spec.wecom.feedbackInsightScope !== 'FULL_WITH_FEEDBACK') {
    throw AppError.forbidden(`私域盲区自动聚类复盘仅限全能增长小队或企业定制版使用，升级后即可${actionVerb}`);
  }
}

export function createProactiveRoutineService(deps: ProactiveRoutineServiceDeps) {
  async function getReachWindowInTx(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<ReachWindowMinutes> {
    const policy = await complianceTenantRepository.getTenantPolicy(tx, tenantId);
    if (!policy) return DEFAULT_REACH_WINDOW;
    return {
      startMinute: policy.reachStartMinute,
      endMinute: policy.reachEndMinute,
    };
  }

  async function loadLookupsInTx(tx: TenantTx, tenantId: TenantId) {
    const [stores, users] = await Promise.all([
      storeRepository.listByTenant(tx, tenantId),
      userRepository.listByTenant(tx, tenantId),
    ]);
    const activeStores = stores.filter((s) => s.status === 'ACTIVE');
    const storeNames = new Map<StoreId, string>(stores.map((s) => [s.id as StoreId, s.name]));
    const userNames = new Map<UserId, string>(users.map((u) => [u.id as UserId, u.displayName]));
    return {
      isSingleStore: activeStores.length <= 1,
      storeNames,
      userNames,
      stores,
      users,
    };
  }

  async function resolveAuthorizedRecipientsInTx(
    tx: TenantTx,
    tenantId: TenantId,
    routine: ProactiveRoutineRow,
  ): Promise<UserId[]> {
    const users = await userRepository.listByTenant(tx, tenantId);
    const activeUsers = users.filter((u) => u.status === 'ACTIVE');
    const needsBilling = routine.routineType === 'CREDIT_LOW_ALERT';
    const hasAccess = (u: (typeof activeUsers)[number]) =>
      !needsBilling || hasPermission(u.role, 'billing.view');

    if (routine.scope === 'USER' || routine.recipientPolicy === 'CREATOR_ONLY') {
      const owner = activeUsers.find((u) => u.id === routine.ownerUserId);
      return owner && hasAccess(owner) ? [owner.id as UserId] : [];
    }

    // SCOPE_MANAGERS
    return activeUsers
      .filter((u) => {
        if (!hasAccess(u)) return false;
        if (u.role === 'tenant_owner') return true;
        if (routine.scope === 'STORE' && u.role === 'store_manager') {
          return Boolean(routine.storeId && u.storeId === routine.storeId);
        }
        return false;
      })
      .map((u) => u.id as UserId);
  }

  async function fanoutBroadcastInTx(
    tx: TenantTx,
    tenantId: TenantId,
    recipientUserIds: readonly UserId[],
    payload: {
      readonly routineId?: ProactiveRoutineId | null;
      readonly runId?: ProactiveRoutineRunId | null;
      readonly broadcastKind: ProactiveBroadcastKind;
      readonly title: string;
      readonly cardPayload: ProactiveBriefProps;
    },
  ): Promise<ProactiveBroadcastItemId[]> {
    const uniqueUsers = Array.from(new Set(recipientUserIds));
    if (uniqueUsers.length === 0) return [];
    const safeTitle =
      payload.title.length <= 120 ? payload.title : `${payload.title.slice(0, 119)}…`;
    const rows = await proactiveBroadcastRepository.insertMany(
      tx,
      tenantId,
      uniqueUsers.map((userId) => ({
        userId,
        routineId: payload.routineId ?? null,
        runId: payload.runId ?? null,
        broadcastKind: payload.broadcastKind,
        title: safeTitle,
        cardPayload: payload.cardPayload,
      })),
    );
    return rows.map((r) => r.id);
  }

  async function deliverPermissionPausedNoticeInTx(
    tx: TenantTx,
    tenantId: TenantId,
    routine: ProactiveRoutineRow,
  ): Promise<void> {
    const now = new Date();
    const users = await userRepository.listByTenant(tx, tenantId);
    const activeOwners = users
      .filter((u) => u.status === 'ACTIVE' && u.role === 'tenant_owner')
      .map((u) => u.id as UserId);
    const activeOwnerUser = users.find((u) => u.id === routine.ownerUserId && u.status === 'ACTIVE');
    const targets = activeOwnerUser
      ? [...activeOwners, activeOwnerUser.id as UserId]
      : activeOwners;
    await fanoutBroadcastInTx(tx, tenantId, targets, {
      routineId: routine.id,
      broadcastKind: 'PERMISSION_PAUSED',
      title: `「${routine.name}」已因权限变更暂停`,
      cardPayload: buildPermissionPausedBroadcastPayload(routine, now),
    });
  }

  const revocationPort: ProactiveRoutineRevocationPort = {
    async revokeOnMemberChangeInTx(tx, tenantId, input) {
      const activeRoutines = await proactiveRoutineRepository.listActiveByOwner(
        tx,
        tenantId,
        input.userId,
      );
      let pausedCount = 0;
      const reason =
        input.changeKind === 'DISABLED'
          ? '创建人账号已停用'
          : input.changeKind === 'ROLE_CHANGED'
            ? '创建人角色权限已变更'
            : '创建人所属门店已变更';
      for (const r of activeRoutines) {
        if (!isRoutineRevokedByMemberChange(r, input)) continue;
        await proactiveRoutineRepository.markPausedPermissionRevoked(tx, tenantId, r.id, reason);
        await deliverPermissionPausedNoticeInTx(tx, tenantId, r);
        pausedCount += 1;
      }
      return { pausedCount };
    },

    async revokeOnStoreFrozenInTx(tx, tenantId, storeId) {
      const activeRoutines = await proactiveRoutineRepository.listActiveByStore(
        tx,
        tenantId,
        storeId,
      );
      let pausedCount = 0;
      for (const r of activeRoutines) {
        await proactiveRoutineRepository.markPausedPermissionRevoked(
          tx,
          tenantId,
          r.id,
          '目标门店已冻结',
        );
        await deliverPermissionPausedNoticeInTx(tx, tenantId, r);
        pausedCount += 1;
      }
      return { pausedCount };
    },
  };

  /** 调度执行前与恢复前二次校验创建人与门店状态（防异步窗口期越权） */
  async function verifyOwnerAndScopeInTx(
    tx: TenantTx,
    tenantId: TenantId,
    routine: ProactiveRoutineRow,
  ): Promise<
    | { readonly valid: true; readonly ownerCtx: TenantContext }
    | { readonly valid: false; readonly reason: string }
  > {
    const owner = await userRepository.findById(tx, tenantId, routine.ownerUserId);
    if (!owner || owner.status !== 'ACTIVE') {
      return { valid: false, reason: '创建人账号已停用或不存在' };
    }
    if (routine.routineType === 'CREDIT_LOW_ALERT' && !hasPermission(owner.role, 'billing.view')) {
      return { valid: false, reason: '创建人已不再具备财务查看权限' };
    }
    if (owner.role === 'store_operator' && routine.scope !== 'USER') {
      return { valid: false, reason: '创建人角色已降级，无权运行团队级托管任务' };
    }
    if (owner.role === 'store_manager' && routine.scope === 'TENANT') {
      return { valid: false, reason: '创建人无权运行全租户级托管任务' };
    }
    if (routine.scope === 'STORE' && routine.storeId) {
      const store = await storeRepository.findById(tx, tenantId, routine.storeId);
      if (!store || store.status !== 'ACTIVE') {
        return { valid: false, reason: '目标门店已冻结或停用' };
      }
      if (owner.role === 'store_manager' && owner.storeId !== routine.storeId) {
        return { valid: false, reason: '创建人已不再归属该门店' };
      }
    }
    const ownerCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId: (routine.storeId ?? (owner.storeId as StoreId | null) ?? undefined) as StoreId | undefined,
      userId: owner.id as UserId,
      role: owner.role,
    };
    return { valid: true, ownerCtx };
  }

  return {
    revocationPort,
    getReachWindowInTx,
    resolveAuthorizedRecipientsInTx,
    fanoutBroadcastInTx,
    deliverPermissionPausedNoticeInTx,
    verifyOwnerAndScopeInTx,

    async listRoutines(
      ctx: TenantContext,
      scopeFilter: 'ALL' | 'TEAM' | 'MINE' = 'ALL',
    ): Promise<{
      readonly items: ProactiveRoutineDto[];
      readonly isSingleStore: boolean;
      readonly reachWindow: { readonly startHm: string; readonly endHm: string };
    }> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [rows, lookups, reachWindow] = await Promise.all([
          proactiveRoutineRepository.listVisibleForUser(tx, ctx.tenantId, {
            userId: ctx.userId,
            managedStoreId: ctx.role === 'store_manager' ? (ctx.storeId ?? null) : null,
            isOwner: ctx.role === 'tenant_owner',
          }),
          loadLookupsInTx(tx, ctx.tenantId),
          getReachWindowInTx(tx, ctx.tenantId),
        ]);
        const filtered = rows.filter((r) => {
          if (scopeFilter === 'MINE') return r.scope === 'USER' && r.ownerUserId === ctx.userId;
          if (scopeFilter === 'TEAM') return r.scope !== 'USER';
          return true;
        });
        return {
          items: filtered.map((r) => toProactiveRoutineDto(r, ctx, lookups)),
          isSingleStore: lookups.isSingleStore,
          reachWindow: {
            startHm: formatMinuteHm(reachWindow.startMinute),
            endHm: formatMinuteHm(reachWindow.endMinute),
          },
        };
      });
    },

    async createRoutine(
      ctx: TenantContext,
      input: CreateProactiveRoutineInput,
    ): Promise<RoutineMutationResult> {
      const normalized = validateAndNormalizeRoutineAccess(ctx, {
        routineType: input.routineType,
        scope: input.scope,
        storeId: input.storeId,
        recipientPolicy: input.recipientPolicy,
      });
      assertRoutineConfigConsistency({
        routineType: input.routineType,
        scheduleConfig: input.scheduleConfig ?? null,
        thresholdConfig: input.thresholdConfig ?? null,
        instructionText: input.instructionText ?? null,
      });

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        // 统一商业化套餐门禁：按 PLAN_CATALOG 拦截不具备对应自动巡检权益的套餐
        const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
        const effectivePlan: PlanCode = sub?.planCode ?? ctx.entitlements?.planCode ?? 'TRIAL';
        assertRoutinePlanEligibility(input.routineType, effectivePlan, '启用');
        if (normalized.storeId) {
          const store = await storeRepository.findById(tx, ctx.tenantId, normalized.storeId);
          if (!store || store.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
          }
        }

        const [reachWindow, lookups] = await Promise.all([
          getReachWindowInTx(tx, ctx.tenantId),
          loadLookupsInTx(tx, ctx.tenantId),
        ]);

        const kind = getRoutineKindByType(input.routineType);
        if (kind === 'THRESHOLD') {
          const dup = await proactiveRoutineRepository.findDuplicateThresholdProbe(
            tx,
            ctx.tenantId,
            {
              routineType: input.routineType,
              scope: normalized.scope,
              storeId: normalized.storeId,
              ownerUserId: ctx.userId,
            },
          );
          if (dup && input.overwriteRoutineId !== dup.id) {
            throw AppError.of({
              code: 'ROUTINE_DUPLICATE_PROBE',
              httpStatus: 409,
              message: `当前范围已存在同类巡检「${dup.name}」，建议直接更新原配置以避免重复告警`,
              meta: { existingRoutine: toProactiveRoutineDto(dup, ctx, lookups) },
            });
          }
          if (dup && input.overwriteRoutineId === dup.id) {
            const updated = await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, dup.id, {
              name: input.name,
              recipientPolicy: normalized.recipientPolicy,
              thresholdConfig: input.thresholdConfig ?? null,
              status: 'ACTIVE',
              statusReason: null,
            });
            return { routine: toProactiveRoutineDto(updated ?? dup, ctx, lookups) };
          }
        }

        const [tenantCount, personalCount] = await Promise.all([
          proactiveRoutineRepository.countByTenant(tx, ctx.tenantId),
          normalized.scope === 'USER'
            ? proactiveRoutineRepository.countPersonalByUser(tx, ctx.tenantId, ctx.userId)
            : Promise.resolve(0),
        ]);
        assertRoutineSoftLimits({
          scope: normalized.scope,
          tenantCount,
          personalCount,
          planCode: ctx.entitlements?.planCode,
        });

        let scheduleConfig = input.scheduleConfig ?? null;
        let adjustedQuietHint: string | undefined;
        let nextRunAt: Date | null = null;
        if (kind === 'SCHEDULED' && scheduleConfig) {
          const check = evaluateReachWindow(scheduleConfig.timeHm, reachWindow);
          if (!check.inWindow) {
            scheduleConfig = { ...scheduleConfig, timeHm: check.adjustedTimeHm };
            adjustedQuietHint = `原定 ${check.originTimeHm} 超出租户触达时段（${check.windowStartHm}–${check.windowEndHm}），已自动调整为 ${check.adjustedTimeHm}。`;
          }
          nextRunAt = computeNextScheduledRunAt(scheduleConfig, new Date(), reachWindow);
        }

        const row = await proactiveRoutineRepository.insert(tx, ctx.tenantId, {
          scope: normalized.scope,
          storeId: normalized.storeId,
          ownerUserId: ctx.userId,
          recipientPolicy: normalized.recipientPolicy,
          kind,
          routineType: input.routineType,
          name: input.name,
          scheduleConfig,
          thresholdConfig: kind === 'THRESHOLD' ? (input.thresholdConfig ?? null) : null,
          instructionText: input.routineType === 'CUSTOM_ROUTINE' ? (input.instructionText ?? null) : null,
          nextRunAt,
        });
        return { routine: toProactiveRoutineDto(row, ctx, lookups), adjustedQuietHint };
      });
    },

    async updateRoutine(
      ctx: TenantContext,
      routineId: ProactiveRoutineId,
      input: UpdateProactiveRoutineInput,
    ): Promise<RoutineMutationResult> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await proactiveRoutineRepository.findById(tx, ctx.tenantId, routineId);
        if (!existing || existing.deletedAt) {
          throw AppError.of({ code: 'ROUTINE_NOT_FOUND', httpStatus: 404, message: '该托管任务已删除' });
        }
        if (!canManageRoutine(ctx, existing)) {
          throw AppError.forbidden('当前账号无权修改此主动托管任务');
        }

        const normalized = validateAndNormalizeRoutineAccess(ctx, {
          routineType: existing.routineType,
          scope: input.scope ?? existing.scope,
          storeId: input.storeId !== undefined ? input.storeId : existing.storeId,
          recipientPolicy: input.recipientPolicy ?? existing.recipientPolicy,
        });

        const nextSchedule =
          input.scheduleConfig !== undefined ? input.scheduleConfig : existing.scheduleConfigJson;
        const nextThreshold =
          input.thresholdConfig !== undefined ? input.thresholdConfig : existing.thresholdConfigJson;
        const nextInstruction =
          input.instructionText !== undefined ? input.instructionText : existing.instructionText;
        assertRoutineConfigConsistency({
          routineType: existing.routineType,
          scheduleConfig: nextSchedule,
          thresholdConfig: nextThreshold,
          instructionText: nextInstruction,
        });

        const [reachWindow, lookups] = await Promise.all([
          getReachWindowInTx(tx, ctx.tenantId),
          loadLookupsInTx(tx, ctx.tenantId),
        ]);

        let finalSchedule = nextSchedule;
        let adjustedQuietHint: string | undefined;
        let nextRunAt = existing.nextRunAt;
        if (existing.kind === 'SCHEDULED' && finalSchedule) {
          const check = evaluateReachWindow(finalSchedule.timeHm, reachWindow);
          if (!check.inWindow) {
            finalSchedule = { ...finalSchedule, timeHm: check.adjustedTimeHm };
            adjustedQuietHint = `原定 ${check.originTimeHm} 超出租户触达时段（${check.windowStartHm}–${check.windowEndHm}），已自动调整为 ${check.adjustedTimeHm}。`;
          }
          nextRunAt = computeNextScheduledRunAt(finalSchedule, new Date(), reachWindow);
        }

        const updated = await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, routineId, {
          name: input.name,
          scope: normalized.scope,
          storeId: normalized.storeId,
          recipientPolicy: normalized.recipientPolicy,
          scheduleConfig: finalSchedule,
          thresholdConfig: nextThreshold,
          instructionText: nextInstruction,
          nextRunAt,
        });
        return { routine: toProactiveRoutineDto(updated ?? existing, ctx, lookups), adjustedQuietHint };
      });
    },

    async pauseRoutine(
      ctx: TenantContext,
      routineId: ProactiveRoutineId,
      reason?: string,
    ): Promise<ProactiveRoutineDto> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await proactiveRoutineRepository.findById(tx, ctx.tenantId, routineId);
        if (!existing || existing.deletedAt) {
          throw AppError.of({ code: 'ROUTINE_NOT_FOUND', httpStatus: 404, message: '该托管任务已删除' });
        }
        if (!canManageRoutine(ctx, existing)) {
          throw AppError.forbidden('当前账号无权暂停此主动托管任务');
        }
        const lookups = await loadLookupsInTx(tx, ctx.tenantId);
        if (existing.status === 'PAUSED_MANUAL') {
          return toProactiveRoutineDto(existing, ctx, lookups);
        }
        const updated = await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, routineId, {
          status: 'PAUSED_MANUAL',
          statusReason: reason?.trim() ? reason.trim().slice(0, 200) : '用户手动暂停',
        });
        return toProactiveRoutineDto(updated ?? existing, ctx, lookups);
      });
    },

    async resumeRoutine(
      ctx: TenantContext,
      routineId: ProactiveRoutineId,
    ): Promise<ProactiveRoutineDto> {
      // 先在事务外按需检查余额（避免在事务内做外部只读查）
      const existingCheck = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        proactiveRoutineRepository.findById(tx, ctx.tenantId, routineId),
      );
      if (!existingCheck || existingCheck.deletedAt) {
        throw AppError.of({ code: 'ROUTINE_NOT_FOUND', httpStatus: 404, message: '该托管任务已删除' });
      }
      if (!canManageRoutine(ctx, existingCheck)) {
        throw AppError.forbidden('当前账号无权恢复此主动托管任务');
      }
      const isWecomNurtureRoutine =
        existingCheck.routineType === 'WECOM_WAKEUP_SCAN' ||
        existingCheck.routineType === 'WECOM_MOMENTS_SCHEDULE' ||
        existingCheck.routineType === 'WECOM_FEEDBACK_CLUSTER' ||
        existingCheck.routineType === 'WECOM_GROUP_HEALTH_PATROL';
      if (
        existingCheck.kind === 'SCHEDULED' &&
        existingCheck.status === 'PAUSED_INSUFFICIENT_CREDITS' &&
        !isWecomNurtureRoutine &&
        deps.creditQueryPort
      ) {
        const summary = await deps.creditQueryPort.getAccountSummary(ctx);
        if (summary.signedNetAvailablePoints < PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS) {
          throw AppError.insufficientCredits(
            `当前可用能量点（${summary.signedNetAvailablePoints}）仍低于最低准入门槛 ${PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS} 点，请先充值后再恢复任务`,
          );
        }
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await proactiveRoutineRepository.findById(tx, ctx.tenantId, routineId);
        if (!existing || existing.deletedAt) {
          throw AppError.of({ code: 'ROUTINE_NOT_FOUND', httpStatus: 404, message: '该托管任务已删除' });
        }
        // 恢复前复检创建人账号/角色权限与目标门店状态（避免失权任务恢复后下个窗口立刻再次暂停）
        const authCheck = await verifyOwnerAndScopeInTx(tx, ctx.tenantId, existing);
        if (!authCheck.valid) {
          throw AppError.forbidden(`暂无法恢复该托管任务：${authCheck.reason}`);
        }
        const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
        const effectivePlan: PlanCode = sub?.planCode ?? ctx.entitlements?.planCode ?? 'TRIAL';
        assertRoutinePlanEligibility(existing.routineType as RoutineType, effectivePlan, '恢复');
        const [reachWindow, lookups] = await Promise.all([
          getReachWindowInTx(tx, ctx.tenantId),
          loadLookupsInTx(tx, ctx.tenantId),
        ]);
        const nextRunAt =
          existing.kind === 'SCHEDULED' && existing.scheduleConfigJson
            ? computeNextScheduledRunAt(existing.scheduleConfigJson, new Date(), reachWindow)
            : null;
        // 仅清零连续失败/跳过计数，严禁伪造未运行任务的 lastRunAt/lastRunStatus
        await proactiveRoutineRepository.resetFailureCounters(tx, ctx.tenantId, routineId);
        const updated = await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, routineId, {
          status: 'ACTIVE',
          statusReason: null,
          nextRunAt,
        });
        return toProactiveRoutineDto(updated ?? existing, ctx, lookups);
      });
    },

    /** 系统级暂停指定类型的主动托管任务（无需人态上下文，供 928 降级/撤权联锁调用，P1-01） */
    async pauseRoutinesByTypesForSystem(
      tx: TenantTx,
      tenantId: TenantId,
      routineTypes: readonly RoutineType[],
      reason: string,
    ): Promise<number> {
      return proactiveRoutineRepository.pauseActiveByTypesInTx(tx, tenantId, routineTypes, reason);
    },

    async deleteRoutine(ctx: TenantContext, routineId: ProactiveRoutineId): Promise<void> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await proactiveRoutineRepository.findById(tx, ctx.tenantId, routineId);
        if (!existing || existing.deletedAt) {
          throw AppError.of({ code: 'ROUTINE_NOT_FOUND', httpStatus: 404, message: '该托管任务已删除' });
        }
        if (!canManageRoutine(ctx, existing)) {
          throw AppError.forbidden('当前账号无权删除此主动托管任务');
        }
        await proactiveRoutineRepository.softDelete(tx, ctx.tenantId, routineId);
      });
    },

    async listRoutineRuns(
      ctx: TenantContext,
      routineId: ProactiveRoutineId,
      limit = 5,
    ): Promise<ProactiveRoutineRunDto[]> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await proactiveRoutineRepository.findById(tx, ctx.tenantId, routineId);
        if (!existing || existing.deletedAt) {
          throw AppError.of({ code: 'ROUTINE_NOT_FOUND', httpStatus: 404, message: '该托管任务已删除' });
        }
        if (!canViewRoutine(ctx, existing)) {
          throw AppError.forbidden('当前账号无权查看该托管任务的执行记录');
        }
        const rows = await proactiveRoutineRepository.listRecentRuns(tx, ctx.tenantId, routineId, limit);
        return rows.map((r) => ({
          id: r.id,
          routineId: r.routineId,
          triggerMode: r.triggerMode,
          status: r.status,
          consumedPoints: r.consumedPoints,
          summaryText: r.summaryText,
          errorMessage: r.errorMessage,
          startedAt: r.startedAt.toISOString(),
          finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
        }));
      });
    },

    async getBroadcastSummary(ctx: TenantContext): Promise<ProactiveBroadcastSummaryDto> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [unreadCount, visibleRoutines, reachWindow] = await Promise.all([
          proactiveBroadcastRepository.countUnread(tx, ctx.tenantId, ctx.userId),
          proactiveRoutineRepository.listVisibleForUser(tx, ctx.tenantId, {
            userId: ctx.userId,
            managedStoreId: ctx.role === 'store_manager' ? (ctx.storeId ?? null) : null,
            isOwner: ctx.role === 'tenant_owner',
          }),
          getReachWindowInTx(tx, ctx.tenantId),
        ]);
        const activeRoutineCount = visibleRoutines.filter((r) => r.status === 'ACTIVE').length;
        const pausedAttentionCount = visibleRoutines.filter(
          (r) =>
            r.status === 'PAUSED_INSUFFICIENT_CREDITS' ||
            r.status === 'PAUSED_ERROR' ||
            r.status === 'PAUSED_PERMISSION_REVOKED',
        ).length;
        return {
          unreadCount,
          activeRoutineCount,
          pausedAttentionCount,
          reachWindow: {
            startHm: formatMinuteHm(reachWindow.startMinute),
            endHm: formatMinuteHm(reachWindow.endMinute),
          },
        };
      });
    },

    async listBroadcasts(
      ctx: TenantContext,
      opts: { readonly cursor?: string; readonly limit?: number },
    ): Promise<{ readonly items: ProactiveBroadcastItemDto[]; readonly nextCursor: string | null }> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const page = await proactiveBroadcastRepository.listFeedCursor(
          tx,
          ctx.tenantId,
          ctx.userId,
          opts,
        );
        return {
          items: page.items.map(toBroadcastDto),
          nextCursor: page.nextCursor,
        };
      });
    },

    async markBroadcastsRead(
      ctx: TenantContext,
      upToId?: ProactiveBroadcastItemId,
    ): Promise<{ readonly markedCount: number }> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const markedCount = await proactiveBroadcastRepository.markRead(
          tx,
          ctx.tenantId,
          ctx.userId,
          upToId,
        );
        return { markedCount };
      });
    },
  };
}

function toBroadcastDto(row: ProactiveBroadcastItemRow): ProactiveBroadcastItemDto {
  return {
    id: row.id,
    routineId: row.routineId,
    runId: row.runId,
    broadcastKind: row.broadcastKind,
    title: row.title,
    cardPayload: row.cardPayloadJson,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type ProactiveRoutineService = ReturnType<typeof createProactiveRoutineService>;
