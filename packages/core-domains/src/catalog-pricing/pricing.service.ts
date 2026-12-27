import { simulatePricingMargin, type MarginSimulationReport } from '@lingshu/billing';
import {
  AppError,
  getChargeConfigModeViolation,
  IdFactory,
  PagedResult,
  type CreatePricingMeterInput,
  type Logger,
  type PricingMeterEntity,
  type PricingMeterMode,
  type PricingMeterRuleSnapshot,
  type PricingMeterStatus,
  type PricingMeterVersionEntity,
  type SimulateMarginInput,
  type UpdatePricingMeterInput,
  type UpdatePricingMeterStatusInput,
} from '@lingshu/shared';
import type { LingShuDb } from '@lingshu/db';
import { appendCatalogAudit } from './catalog-audit.js';
import {
  toPricingMeterRuleSnapshot,
  type CatalogAdminContext,
  type CatalogPricingCachePort,
  type CatalogPricingStorePort,
} from './domain/catalog-pricing.types.js';

export interface PricingServiceDeps {
  readonly store: CatalogPricingStorePort;
  readonly cache: CatalogPricingCachePort;
  readonly logger: Logger;
  readonly db?: LingShuDb;
}

export type PricingService = ReturnType<typeof createPricingService>;

/**
 * 985 双轨计量计价规则管理与毛利试算服务：
 * - 管理端维护版本化规则与不可变快照，写后主动失效 Redis 平台缓存；
 * - 提供改价前高峰/低谷毛利试算与红线预警；
 * - 面向 MeteringService 提供低延迟 Redis 优先的生效规则读取。
 */
export function createPricingService(deps: PricingServiceDeps) {
  async function loadMeterCached(meterKey: string): Promise<PricingMeterEntity | null> {
    const cached = await deps.cache.getMeter(meterKey);
    if (cached) return cached;
    const found = await deps.store.findMeterByKey(meterKey);
    if (found) await deps.cache.setMeter(meterKey, found);
    return found;
  }

  return {
    async getActiveMeterByKey(meterKey: string): Promise<PricingMeterEntity> {
      const meter = await loadMeterCached(meterKey);
      if (!meter || meter.status !== 'ACTIVE') {
        throw AppError.of({
          code: 'PRICING_METER_NOT_FOUND',
          httpStatus: 404,
          message: `生效中的计量规则 ${meterKey} 不存在`,
        });
      }
      return meter;
    },

    async getMeterVersionSnapshot(meterKey: string, version: number): Promise<PricingMeterVersionEntity> {
      const ver = await deps.store.findMeterVersion(meterKey, version);
      if (!ver) {
        throw AppError.of({
          code: 'PRICING_VERSION_NOT_FOUND',
          httpStatus: 404,
          message: `计量规则 ${meterKey} 的版本 v${version} 快照不存在`,
        });
      }
      return ver;
    },

    async listMetersAdmin(filter: {
      readonly mode?: PricingMeterMode;
      readonly status?: PricingMeterStatus;
      readonly keyword?: string;
      readonly page: number;
      readonly pageSize: number;
    }): Promise<PagedResult<PricingMeterEntity>> {
      const res = await deps.store.listMetersPaged(filter);
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async getMeterAdmin(meterKey: string): Promise<PricingMeterEntity> {
      const meter = await deps.store.findMeterByKey(meterKey);
      if (!meter) {
        throw AppError.of({
          code: 'PRICING_METER_NOT_FOUND',
          httpStatus: 404,
          message: `计量规则 ${meterKey} 不存在`,
        });
      }
      return meter;
    },

    async createMeterAdmin(
      ctx: CatalogAdminContext,
      input: CreatePricingMeterInput,
    ): Promise<PricingMeterEntity> {
      const created = await deps.store.createMeterWithSnapshot({
        id: IdFactory.pricingMeter(),
        meterKey: input.meterKey,
        displayName: input.displayName,
        mode: input.mode,
        status: input.status,
        version: 1,
        costConfig: input.costConfig,
        chargeConfig: input.chargeConfig,
        freeOnFailure: input.freeOnFailure,
        planDiscountBps: input.planDiscountBps,
        updatedBy: ctx.actorId,
        changeNote: input.changeNote,
      });
      await deps.cache.invalidateMeter(created.meterKey);
      deps.logger.info(
        {
          traceId: ctx.traceId,
          actorId: ctx.actorId,
          meterKey: created.meterKey,
          version: created.version,
          status: created.status,
          changeNote: created.changeNote,
        },
        '管理端创建计量计价规则成功',
      );
      return created;
    },

    async updateMeterAdmin(
      ctx: CatalogAdminContext,
      meterKey: string,
      input: UpdatePricingMeterInput,
    ): Promise<PricingMeterEntity> {
      let fromVersion = 0;
      let beforeCharge: unknown;
      const updated = await deps.store.updateMeterWithSnapshot(meterKey, (current) => {
        beforeCharge = current.chargeConfig;
        if (input.costConfig && input.costConfig.mode !== current.mode) {
          throw AppError.validation({
            costConfig: [`costConfig.mode 必须与计量规则既有形态 ${current.mode} 保持一致`],
          });
        }
        const nextChargeConfig = input.chargeConfig ?? current.chargeConfig;
        const chargeViolation = getChargeConfigModeViolation(current.mode, nextChargeConfig);
        if (chargeViolation) {
          throw AppError.validation({ chargeConfig: [chargeViolation] }, chargeViolation);
        }
        fromVersion = current.version;
        return {
          next: {
            displayName: input.displayName ?? current.displayName,
            status: current.status,
            costConfig: input.costConfig ?? current.costConfig,
            chargeConfig: input.chargeConfig ?? current.chargeConfig,
            freeOnFailure: input.freeOnFailure ?? current.freeOnFailure,
            planDiscountBps: input.planDiscountBps ?? current.planDiscountBps,
            updatedBy: ctx.actorId,
            changeNote: input.changeNote,
          },
          changeNote: input.changeNote,
          actorId: ctx.actorId,
        };
      });
      await deps.cache.invalidateMeter(updated.meterKey);
      deps.logger.info(
        {
          traceId: ctx.traceId,
          actorId: ctx.actorId,
          meterKey: updated.meterKey,
          fromVersion,
          toVersion: updated.version,
          changeNote: updated.changeNote,
        },
        '管理端更新计量计价规则成功',
      );
      await appendCatalogAudit(deps.db, ctx, {
        action: 'pricing.meter.updated',
        targetType: 'pricing_meter',
        targetId: meterKey,
        beforeSnapshot: { meterKey, chargeConfig: beforeCharge },
        afterSnapshot: { meterKey, chargeConfig: updated.chargeConfig },
      });
      return updated;
    },

    async updateMeterStatusAdmin(
      ctx: CatalogAdminContext,
      meterKey: string,
      input: UpdatePricingMeterStatusInput,
    ): Promise<PricingMeterEntity> {
      let fromVersion = 0;
      let beforeStatus: string | undefined;
      const updated = await deps.store.updateMeterWithSnapshot(meterKey, (current) => {
        fromVersion = current.version;
        beforeStatus = current.status;
        return {
          next: {
            displayName: current.displayName,
            status: input.status,
            costConfig: current.costConfig,
            chargeConfig: current.chargeConfig,
            freeOnFailure: current.freeOnFailure,
            planDiscountBps: current.planDiscountBps,
            updatedBy: ctx.actorId,
            changeNote: input.changeNote,
          },
          changeNote: input.changeNote,
          actorId: ctx.actorId,
        };
      });
      await deps.cache.invalidateMeter(updated.meterKey);
      deps.logger.info(
        {
          traceId: ctx.traceId,
          actorId: ctx.actorId,
          meterKey: updated.meterKey,
          fromVersion,
          toVersion: updated.version,
          status: updated.status,
          changeNote: updated.changeNote,
        },
        '管理端切换计量计价规则状态成功',
      );
      await appendCatalogAudit(deps.db, ctx, {
        action: 'pricing.meter.status_changed',
        targetType: 'pricing_meter',
        targetId: meterKey,
        beforeSnapshot: { meterKey, status: beforeStatus },
        afterSnapshot: { meterKey, status: updated.status },
      });
      return updated;
    },

    async listMeterVersionsAdmin(
      meterKey: string,
      page: number,
      pageSize: number,
    ): Promise<PagedResult<PricingMeterVersionEntity>> {
      const res = await deps.store.listMeterVersionsPaged(meterKey, page, pageSize);
      return PagedResult.of(res.items, { page, pageSize, total: res.total });
    },

    async simulateMarginAdmin(input: SimulateMarginInput): Promise<MarginSimulationReport> {
      let rule: PricingMeterRuleSnapshot;
      if (input.draftRule) {
        if (input.draftRule.costConfig.mode !== input.draftRule.mode) {
          throw AppError.validation({ draftRule: ['draftRule.costConfig.mode 必须与 draftRule.mode 一致'] });
        }
        const chargeViolation = getChargeConfigModeViolation(
          input.draftRule.mode,
          input.draftRule.chargeConfig,
        );
        if (chargeViolation) {
          throw AppError.validation({ draftRule: [chargeViolation] }, chargeViolation);
        }
        rule = {
          meterKey: input.draftRule.meterKey,
          version: 0,
          mode: input.draftRule.mode,
          costConfig: input.draftRule.costConfig,
          chargeConfig: input.draftRule.chargeConfig,
          freeOnFailure: input.draftRule.freeOnFailure,
          planDiscountBps: input.draftRule.planDiscountBps,
        };
      } else {
        const existing = await deps.store.findMeterByKey(input.meterKey!);
        if (!existing) {
          throw AppError.of({
            code: 'PRICING_METER_NOT_FOUND',
            httpStatus: 404,
            message: `计量规则 ${input.meterKey} 不存在`,
          });
        }
        rule = toPricingMeterRuleSnapshot(existing);
      }

      return simulatePricingMargin({
        rule,
        sampleUsage: input.sampleUsage,
        revenuePerPointMicros: input.revenuePerPointMicros,
        minGrossMarginBps: input.minGrossMarginBps,
        planCode: input.planCode,
      });
    },
  };
}
