import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import {
  AppError,
  DASHBOARD_PIN_MAX_COUNT,
  IdFactory,
  type DashboardPinId,
  type DashboardQuerySpec,
  type DashboardRange,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { dashboardPinnedViews, type DashboardPinnedViewRow } from '../schema/dashboard.js';

export interface CreateDashboardPinRepoInput {
  readonly title: string;
  readonly querySpec: DashboardQuerySpec;
}

export interface UpdateDashboardPinRepoInput {
  readonly title?: string;
  readonly defaultRange?: DashboardRange;
  readonly sortOrder?: number;
}

/**
 * 商家经营驾驶舱个人 Pin 固定液态视角仓储
 * 硬约束：
 * - 所有方法显式必填 tenantId 与 userId，禁止隐式上下文取值
 * - 新增时通过事务级 pg_advisory_xact_lock 防止并发双击突破单用户 3 张上限
 */
export const dashboardPinRepository = {
  /** 查询当前租户下指定操作人的全部有效 Pin（按 sort_order, created_at 升序） */
  async listByUser(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
  ): Promise<DashboardPinnedViewRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        dashboardPinnedViews,
        eq(dashboardPinnedViews.userId, userId),
        isNull(dashboardPinnedViews.deletedAt),
      )
      .orderBy(asc(dashboardPinnedViews.sortOrder), asc(dashboardPinnedViews.createdAt));
  },

  /** 按 ID 查询当前租户下指定操作人的单条有效 Pin */
  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    pinId: DashboardPinId,
  ): Promise<DashboardPinnedViewRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.selectFrom(
      dashboardPinnedViews,
      eq(dashboardPinnedViews.id, pinId),
      eq(dashboardPinnedViews.userId, userId),
      isNull(dashboardPinnedViews.deletedAt),
    );
    return row ?? null;
  },

  /** 带事务级并发锁的新增 Pin，严格限制单租户单用户最多 3 张 */
  async createWithLimit(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    input: CreateDashboardPinRepoInput,
  ): Promise<DashboardPinnedViewRow> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${userId}:dashboard_pin`}))`,
    );

    const scope = createTenantScope(tx, tenantId);
    const existing = await scope.selectFrom(
      dashboardPinnedViews,
      eq(dashboardPinnedViews.userId, userId),
      isNull(dashboardPinnedViews.deletedAt),
    );

    if (existing.length >= DASHBOARD_PIN_MAX_COUNT) {
      throw AppError.of({
        code: 'DASHBOARD_PIN_LIMIT_REACHED',
        httpStatus: 409,
        message: `最多可固定 ${DASHBOARD_PIN_MAX_COUNT} 张常用视角，请先取消固定其中一张再添加`,
      });
    }

    const nextSortOrder = existing.length;
    const [created] = await tx
      .insert(dashboardPinnedViews)
      .values({
        id: IdFactory.dashboardPin(),
        tenantId,
        userId,
        title: input.title,
        toolId: input.querySpec.toolId,
        chartType: input.querySpec.chartType,
        defaultRange: input.querySpec.range,
        specVersion: input.querySpec.specVersion,
        querySpecJson: input.querySpec,
        sortOrder: nextSortOrder,
      })
      .returning();

    return created!;
  },

  /** 更新本人 Pin 的标题、默认时间窗或排序 */
  async updateById(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    pinId: DashboardPinId,
    patch: UpdateDashboardPinRepoInput,
  ): Promise<DashboardPinnedViewRow | null> {
    const existing = await dashboardPinRepository.findById(tx, tenantId, userId, pinId);
    if (!existing) return null;

    const nextSpec: DashboardQuerySpec = patch.defaultRange
      ? { ...existing.querySpecJson, range: patch.defaultRange }
      : existing.querySpecJson;

    const scope = createTenantScope(tx, tenantId);
    const [updated] = await scope
      .update(
        dashboardPinnedViews,
        {
          title: patch.title ?? existing.title,
          defaultRange: patch.defaultRange ?? existing.defaultRange,
          sortOrder: patch.sortOrder ?? existing.sortOrder,
          querySpecJson: nextSpec,
          updatedAt: new Date(),
        },
        eq(dashboardPinnedViews.id, pinId),
        eq(dashboardPinnedViews.userId, userId),
        isNull(dashboardPinnedViews.deletedAt),
      )
      .returning();

    return updated ?? null;
  },

  /** 幂等软删除本人 Pin */
  async softDeleteById(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    pinId: DashboardPinId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const updated = await scope
      .update(
        dashboardPinnedViews,
        { deletedAt: new Date(), updatedAt: new Date() },
        and(
          eq(dashboardPinnedViews.id, pinId),
          eq(dashboardPinnedViews.userId, userId),
          isNull(dashboardPinnedViews.deletedAt),
        )!,
      )
      .returning({ id: dashboardPinnedViews.id });

    return updated.length > 0;
  },
};
