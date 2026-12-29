import {
  AppError,
  type CreateDashboardPinBody,
  type DashboardPinDataQuery,
  type DashboardPinDto,
  type DashboardPinId,
  type DashboardPinWithDataDto,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type UpdateDashboardPinBody,
} from '@lingshu/shared';
import {
  dashboardAlertsRepository,
  dashboardPinRepository,
  withTenantTransaction,
  type DashboardPinnedViewRow,
  type LingShuDb,
} from '@lingshu/db';
import { formatDeterministicSummary } from './dashboard.constants.js';
import { executeControlledMetricTool } from './dashboard-metric-tools.js';

export interface DashboardPinServiceDeps {
  readonly db: LingShuDb;
  readonly now?: () => Date;
}

function toPinDto(row: DashboardPinnedViewRow): DashboardPinDto {
  return {
    id: row.id,
    title: row.title,
    toolId: row.toolId,
    chartType: row.chartType,
    defaultRange: row.defaultRange,
    specVersion: row.specVersion,
    querySpec: row.querySpecJson,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 创建驾驶舱个人 Pin 固定视角服务（上限 3 张、0 积分实时直查库刷新） */
export function createDashboardPinService(deps: DashboardPinServiceDeps) {
  const getNow = deps.now ?? (() => new Date());

  async function resolveAuthorizedStoreIds(ctx: TenantContext): Promise<StoreId[]> {
    const allStores = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      dashboardAlertsRepository.listActiveStores(tx, ctx.tenantId),
    );
    if (ctx.role === 'tenant_owner') return allStores.map((s) => s.id);
    return ctx.storeId ? allStores.filter((s) => s.id === ctx.storeId).map((s) => s.id) : [];
  }

  async function hydratePinWithData(
    ctx: TenantContext,
    row: DashboardPinnedViewRow,
    query: DashboardPinDataQuery,
  ): Promise<DashboardPinWithDataDto> {
    const planCode: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
    const authorizedStoreIds = await resolveAuthorizedStoreIds(ctx);
    const effectiveRange = query.range ?? row.defaultRange;
    const effectiveSpec = { ...row.querySpecJson, range: effectiveRange };

    const exec = await executeControlledMetricTool(
      deps.db,
      ctx,
      {
        planCode,
        authorizedStoreIds,
        selectedStoreId: query.storeId,
      },
      effectiveSpec,
      getNow(),
    );

    const base = {
      ...toPinDto(row),
      effectiveRange,
    };
    if (exec.status === 'DEGRADED') {
      return { ...base, status: 'DEGRADED', degradedReason: exec.degradedReason };
    }
    return {
      ...base,
      status: 'OK',
      summary: formatDeterministicSummary(effectiveSpec, exec.payload),
      payload: exec.payload,
    };
  }

  return {
    /** 固定新视角到当前用户个人驾驶舱（事务锁校验上限 3 张） */
    async createPin(
      ctx: TenantContext,
      input: CreateDashboardPinBody,
    ): Promise<DashboardPinWithDataDto> {
      const created = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        dashboardPinRepository.createWithLimit(tx, ctx.tenantId, ctx.userId, {
          title: input.title,
          querySpec: input.querySpec,
        }),
      );
      return hydratePinWithData(ctx, created, {});
    },

    /** 更新本人 Pin 的标题、默认周期或排序 */
    async updatePin(
      ctx: TenantContext,
      pinId: DashboardPinId,
      patch: UpdateDashboardPinBody,
    ): Promise<DashboardPinDto> {
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        dashboardPinRepository.updateById(tx, ctx.tenantId, ctx.userId, pinId, patch),
      );
      if (!updated) {
        throw AppError.of({
          code: 'DASHBOARD_PIN_NOT_FOUND',
          httpStatus: 404,
          message: '固定视角不存在或已被移除',
        });
      }
      return toPinDto(updated);
    },

    /** 幂等取消固定 */
    async deletePin(
      ctx: TenantContext,
      pinId: DashboardPinId,
    ): Promise<{ readonly deleted: boolean }> {
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        dashboardPinRepository.softDeleteById(tx, ctx.tenantId, ctx.userId, pinId),
      );
      return { deleted: true };
    },

    /** 0 积分、零 LLM 调用实时直查库刷新单张 Pin 卡片数据（含明细表供放大弹窗渲染） */
    async getPinData(
      ctx: TenantContext,
      pinId: DashboardPinId,
      query: DashboardPinDataQuery,
    ): Promise<DashboardPinWithDataDto> {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        dashboardPinRepository.findById(tx, ctx.tenantId, ctx.userId, pinId),
      );
      if (!row) {
        throw AppError.of({
          code: 'DASHBOARD_PIN_NOT_FOUND',
          httpStatus: 404,
          message: '固定视角不存在或已被移除',
        });
      }
      return hydratePinWithData(ctx, row, query);
    },
  };
}

export type DashboardPinService = ReturnType<typeof createDashboardPinService>;
