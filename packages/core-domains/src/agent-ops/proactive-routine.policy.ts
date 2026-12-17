import {
  AppError,
  PROACTIVE_ROUTINE_LIMITS,
  formatChinaShortDateTime,
  formatRoutineRuleSummaryZh,
  getRoutineKindByType,
  hasPermission,
  type PlanCode,
  type ProactiveBriefProps,
  type ProactiveRoutineDto,
  type RoutineRecipientPolicy,
  type RoutineScope,
  type RoutineType,
  type StoreId,
  type SubscriptionStatus,
  type TenantContext,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import type { ProactiveRoutineRow } from '@lingshu/db';

/** 判断租户当前订阅状态是否允许执行主动托管任务与探针（强类型绑定 SubscriptionStatus SSOT） */
export function isSubscriptionUsable(
  sub: { readonly status: SubscriptionStatus } | null,
): boolean {
  if (!sub) return false;
  return (
    sub.status === 'ACTIVE' ||
    sub.status === 'TRIAL' ||
    sub.status === 'GRACE_PERIOD' ||
    sub.status === 'PENDING_DOWNGRADE'
  );
}

/** 套餐档位激活条数扩展钩子：本期默认放行，保留单租户/单人防滥用软上限 */
export function evaluatePlanRoutineQuota(
  _planCode: PlanCode | undefined,
  _activeCount: number,
): { readonly allowed: boolean; readonly reason?: string } {
  return { allowed: true };
}

/** 按角色与权限包校验并规范化作用域与接收人策略（BR-02） */
export function validateAndNormalizeRoutineAccess(
  ctx: TenantContext,
  input: {
    readonly routineType: RoutineType;
    readonly scope: RoutineScope;
    readonly storeId?: StoreId | null;
    readonly recipientPolicy: RoutineRecipientPolicy;
  },
): {
  readonly scope: RoutineScope;
  readonly storeId: StoreId | null;
  readonly recipientPolicy: RoutineRecipientPolicy;
} {
  if (input.routineType === 'CREDIT_LOW_ALERT' && !hasPermission(ctx.role, 'billing.view')) {
    throw AppError.forbidden(
      '积分余额预警需要财务查看权限，当前账号暂不支持配置。你可以配置个人视角的定时汇总或文案草稿任务。',
    );
  }

  if (ctx.role === 'store_operator') {
    if (input.scope !== 'USER') {
      throw AppError.forbidden('执行专员仅支持创建个人视角（仅本人）的主动托管任务');
    }
    return { scope: 'USER', storeId: null, recipientPolicy: 'CREATOR_ONLY' };
  }

  if (ctx.role === 'store_manager') {
    if (input.scope === 'TENANT') {
      throw AppError.forbidden('店长仅支持配置所属门店或个人视角的主动托管任务');
    }
    if (input.scope === 'STORE') {
      const targetStoreId = input.storeId ?? ctx.storeId ?? null;
      if (!targetStoreId) {
        throw AppError.validation({ storeId: ['门店级托管任务必须指定所属门店'] });
      }
      if (ctx.storeId && targetStoreId !== ctx.storeId) {
        throw AppError.forbidden('店长仅可管理本人所属门店的主动托管任务');
      }
      return {
        scope: 'STORE',
        storeId: targetStoreId,
        recipientPolicy: input.recipientPolicy,
      };
    }
    return { scope: 'USER', storeId: null, recipientPolicy: 'CREATOR_ONLY' };
  }

  // tenant_owner
  if (input.scope === 'STORE') {
    const targetStoreId = input.storeId ?? ctx.storeId ?? null;
    if (!targetStoreId) {
      throw AppError.validation({ storeId: ['门店级托管任务必须指定目标门店'] });
    }
    return { scope: 'STORE', storeId: targetStoreId, recipientPolicy: input.recipientPolicy };
  }
  if (input.scope === 'USER') {
    return { scope: 'USER', storeId: null, recipientPolicy: 'CREATOR_ONLY' };
  }
  return { scope: 'TENANT', storeId: null, recipientPolicy: input.recipientPolicy };
}

/** 校验当前用户是否可查看指定任务（USER 个人任务严格仅创建人本人可见，含老板不可越权） */
export function canViewRoutine(ctx: TenantContext, row: ProactiveRoutineRow): boolean {
  if (row.scope === 'USER') return row.ownerUserId === ctx.userId;
  if (ctx.role === 'tenant_owner') return true;
  if (ctx.role === 'store_manager' && row.scope === 'STORE') {
    return Boolean(ctx.storeId && row.storeId === ctx.storeId);
  }
  return false;
}

/** 校验当前用户是否可管理（编辑/启停/删除/试跑）指定任务（USER 个人任务仅创建人本人可管） */
export function canManageRoutine(ctx: TenantContext, row: ProactiveRoutineRow): boolean {
  if (row.scope === 'USER') return row.ownerUserId === ctx.userId;
  if (ctx.role === 'tenant_owner') return true;
  if (row.ownerUserId === ctx.userId) return true;
  if (ctx.role === 'store_manager' && row.scope === 'STORE') {
    return Boolean(ctx.storeId && row.storeId === ctx.storeId);
  }
  return false;
}

/** 校验租户与个人软上限 */
export function assertRoutineSoftLimits(params: {
  readonly scope: RoutineScope;
  readonly tenantCount: number;
  readonly personalCount: number;
  readonly planCode?: PlanCode;
}): void {
  const planCheck = evaluatePlanRoutineQuota(params.planCode, params.tenantCount);
  if (!planCheck.allowed) {
    throw AppError.of({
      code: 'ROUTINE_LIMIT_EXCEEDED',
      httpStatus: 403,
      message: planCheck.reason ?? '已达当前套餐主动托管任务数量上限',
    });
  }
  if (params.tenantCount >= PROACTIVE_ROUTINE_LIMITS.TENANT_SOFT_MAX) {
    throw AppError.of({
      code: 'ROUTINE_LIMIT_EXCEEDED',
      httpStatus: 403,
      message: `当前企业主动托管任务已达系统防滥用上限（${PROACTIVE_ROUTINE_LIMITS.TENANT_SOFT_MAX} 条），请先清理不再使用的任务`,
    });
  }
  if (
    params.scope === 'USER' &&
    params.personalCount >= PROACTIVE_ROUTINE_LIMITS.USER_SOFT_MAX
  ) {
    throw AppError.of({
      code: 'ROUTINE_LIMIT_EXCEEDED',
      httpStatus: 403,
      message: `个人主动托管任务已达上限（${PROACTIVE_ROUTINE_LIMITS.USER_SOFT_MAX} 条），请先清理不再使用的任务`,
    });
  }
}

/** 检查成员角色/门店变更后，某任务是否已失权 */
export function isRoutineRevokedByMemberChange(
  row: ProactiveRoutineRow,
  change: {
    readonly changeKind: 'DISABLED' | 'ROLE_CHANGED' | 'STORE_CHANGED';
    readonly newRole?: UserRole;
    readonly newStoreId?: StoreId | null;
  },
): boolean {
  if (change.changeKind === 'DISABLED') return true;
  if (change.changeKind === 'ROLE_CHANGED' && change.newRole) {
    if (row.routineType === 'CREDIT_LOW_ALERT' && !hasPermission(change.newRole, 'billing.view')) {
      return true;
    }
    if (change.newRole === 'store_operator' && row.scope !== 'USER') {
      return true;
    }
    if (change.newRole === 'store_manager' && row.scope === 'TENANT') {
      return true;
    }
  }
  // 独立叠加门店归属校验，不互斥于 ROLE_CHANGED（支持一次操作同时变更角色与所属门店）
  if (change.newStoreId !== undefined && row.scope === 'STORE') {
    if (row.storeId && row.storeId !== change.newStoreId) return true;
  }
  return false;
}

/** 构造权限变更自动暂停播报卡（COPY-11） */
export function buildPermissionPausedBroadcastPayload(
  routine: ProactiveRoutineRow,
  now: Date,
): ProactiveBriefProps {
  return {
    broadcastKind: 'PERMISSION_PAUSED',
    routineId: routine.id,
    routineType: routine.routineType,
    routineName: routine.name,
    title: `「${routine.name}」已因权限变更暂停`,
    timestampLabel: formatChinaShortDateTime(now),
    metaHint: '权限变更自动暂停',
    tone: 'warning',
    summaryText: `因成员权限或门店状态变更，「${routine.name}」已自动暂停。如需继续值守，请由有权管理者重新启用。`,
    allowResumeRoutine: true,
  };
}

/** 将数据库行转换为对外 DTO */
export function toProactiveRoutineDto(
  row: ProactiveRoutineRow,
  ctx: TenantContext,
  lookups?: {
    readonly storeNames?: ReadonlyMap<StoreId, string>;
    readonly userNames?: ReadonlyMap<UserId, string>;
  },
): ProactiveRoutineDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    scope: row.scope,
    storeId: row.storeId,
    storeName: row.storeId ? (lookups?.storeNames?.get(row.storeId) ?? null) : null,
    ownerUserId: row.ownerUserId,
    ownerName: lookups?.userNames?.get(row.ownerUserId) ?? null,
    recipientPolicy: row.recipientPolicy,
    kind: row.kind,
    routineType: row.routineType,
    name: row.name,
    scheduleConfig: row.scheduleConfigJson ?? null,
    thresholdConfig: row.thresholdConfigJson ?? null,
    instructionText: row.instructionText ?? null,
    status: row.status,
    statusReason: row.statusReason ?? null,
    consecutiveCreditSkips: row.consecutiveCreditSkips,
    consecutiveErrors: row.consecutiveErrors,
    nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
    lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
    lastRunStatus: row.lastRunStatus ?? null,
    lastTriggeredAt: row.lastTriggeredAt ? row.lastTriggeredAt.toISOString() : null,
    ruleSummaryZh: formatRoutineRuleSummaryZh({
      routineType: row.routineType,
      scheduleConfig: row.scheduleConfigJson ?? null,
      thresholdConfig: row.thresholdConfigJson ?? null,
    }),
    canManage: canManageRoutine(ctx, row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 校验并补齐不同大类的配置参数 */
export function assertRoutineConfigConsistency(input: {
  readonly routineType: RoutineType;
  readonly scheduleConfig?: ProactiveRoutineRow['scheduleConfigJson'];
  readonly thresholdConfig?: ProactiveRoutineRow['thresholdConfigJson'];
  readonly instructionText?: string | null;
}): void {
  const kind = getRoutineKindByType(input.routineType);
  if (kind === 'SCHEDULED') {
    if (!input.scheduleConfig) {
      throw AppError.validation({ scheduleConfig: ['周期例行任务必须配置执行频次与时间'] });
    }
    if (input.routineType === 'CUSTOM_ROUTINE' && !input.instructionText?.trim()) {
      throw AppError.validation({ instructionText: ['自定义周期指令必须填写执行指令内容'] });
    }
  } else if (!input.thresholdConfig) {
    throw AppError.validation({ thresholdConfig: ['阈值巡检任务必须配置触发阈值与冷却期'] });
  }
}
