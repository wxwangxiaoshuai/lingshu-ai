import {
  AppError,
  IdFactory,
  type StoreId,
  type TenantContext,
  type TenantEntitlements,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { tenantRepository, userRepository, type TenantTx } from '@lingshu/db';

export interface ResolveBackgroundTenantContextInput {
  readonly tenantId: TenantId;
  readonly storeId?: StoreId | null;
  readonly preferredActorUserId?: UserId | null;
  readonly traceId?: TraceId;
}

/**
 * 通用后台任务租户上下文解析器（Feature 944 / Wave 4 复用）：
 * - 优先使用在职的 preferredActorUserId（如线索跟进人、托管任务创建人）；
 * - 若为空或已停用，则回落至租户在职 tenant_owner；
 * - 自动装载 tenants.entitlements_snapshot 注入 ctx.entitlements，消除伪造系统用户或漏传权益快照风险。
 */
export async function resolveBackgroundTenantContext(
  tx: TenantTx,
  input: ResolveBackgroundTenantContextInput,
): Promise<TenantContext> {
  const [tenant, members] = await Promise.all([
    tenantRepository.findById(tx, input.tenantId),
    userRepository.listByTenant(tx, input.tenantId),
  ]);
  if (!tenant) {
    throw AppError.of({
      code: 'TENANT_NOT_FOUND',
      httpStatus: 404,
      message: '目标租户不存在或已删除',
    });
  }

  const activeMembers = members.filter((m) => m.status === 'ACTIVE');
  const preferred = input.preferredActorUserId
    ? activeMembers.find((m) => m.id === input.preferredActorUserId)
    : undefined;
  const owner = activeMembers.find((m) => m.role === 'tenant_owner');
  const actor = preferred ?? owner ?? activeMembers[0];

  if (!actor) {
    throw AppError.of({
      code: 'AUTH_ACCOUNT_DISABLED',
      httpStatus: 403,
      message: '当前租户无可用在职账号，无法执行后台任务',
    });
  }

  const rawEnt = (tenant.entitlementsSnapshot ?? {}) as TenantEntitlements;
  return {
    traceId: input.traceId ?? IdFactory.trace(),
    tenantId: input.tenantId,
    storeId: input.storeId ?? (actor.storeId as StoreId | undefined) ?? undefined,
    userId: actor.id as UserId,
    role: actor.role,
    entitlements: rawEnt,
  };
}
