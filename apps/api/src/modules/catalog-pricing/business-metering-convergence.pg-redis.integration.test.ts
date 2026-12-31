import { afterAll, describe, expect, it } from 'vitest';
import {
  authRepository,
  createDbPool,
  tenantRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createGeoMeteringCreditAdapter } from '@lingshu/core-domains/geo';
import { createViralMeteringSettlementAdapter } from '@lingshu/core-domains/viral';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { requireTestEnv, assertTestPing } from '@lingshu/shared/test-env';
import { buildApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { seedCatalogAndPricing } from './catalog-pricing.seed.js';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  type BatchWalkSerialLock,
} from '../../../test/helpers/batch-walk-serial-lock.js';
import { withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

const PG_INT_ENV = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-123456',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

describe('业务域计量收口真机 PG + Redis 验证（Seed 归档 + GEO/追爆动态改价与平台承担）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let serial: BatchWalkSerialLock;
  const adminCtx = { traceId: IdFactory.trace(), actorId: IdFactory.user() };
  const tenantIds: TenantId[] = [];

  afterAll(async () => {
    try {
      if (dbHandle && tenantIds.length > 0) {
        const tables = [
          'credit_ledger_allocations',
          'credit_ledger',
          'credit_holds',
          'credit_buckets',
          'credit_accounts',
          'stores',
          'users',
        ];
        await withPlatformSql(dbHandle, async (query) => {
          for (const tid of tenantIds) {
            for (const table of tables) {
              await query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tid]);
            }
            await query('DELETE FROM tenants WHERE id = $1', [tid]);
          }
        });
      }
      if (redisHandle) {
        for (const tid of tenantIds) {
          await redisHandle.client.del(RedisKeys.creditAvail(tid));
        }
      }
    } finally {
      await serial?.release();
      await app?.close();
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it(
    'Seed 新增追爆三键并归档旧废弃键；GEO/追爆实时响应改价与 PLATFORM_ABSORBED 且清理无残留',
    async () => {
      const env = requireTestEnv({ database: true, redis: true });
      const logger = createLogger('test:metering-convergence', 'silent');
      serial = await acquireBatchWalkSerialLock(env.redisUrl!);
      dbHandle = createDbPool({ connectionString: env.databaseUrl!, applicationName: 'metering-conv-test', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: env.redisUrl!, logger, purpose: 'general' });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      app = await buildApp({ env: PG_INT_ENV, db: dbHandle, redis: redisHandle });

      const { pricingService, meteringService } = app.catalogPricingCenter!;
      await seedCatalogAndPricing(dbHandle.db, logger, {
        invalidateMeter: async (k) => {
          await redisHandle.client.del(RedisKeys.pricingMeter(k));
        },
      });

      // 1. 验证追爆三键已 ACTIVE，废弃双键已 ARCHIVED
      for (const k of ['viral.deconstruct', 'viral.draft_generate', 'viral.video_render']) {
        const meter = await pricingService.getActiveMeterByKey(k);
        expect(meter.status).toBe('ACTIVE');
      }
      await withPlatformSql(dbHandle, async (query) => {
        const archivedRows = await query<{ meter_key: string; status: string }>(
          "SELECT meter_key, status FROM pricing_meters WHERE meter_key IN ('llm.vision-rpa', 'media.video-remix') ORDER BY meter_key",
        );
        for (const row of archivedRows.rows) {
          expect(row.status).toBe('ARCHIVED');
        }
      });

      // 2. 创建临时测试租户并充值 1000 积分
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile: `137${String(Date.now()).slice(-8)}`,
        passwordHash: 'test-hash',
        companyName: `计量收口测试租户_${Date.now()}`,
        industry: 'general',
        displayName: '测试老板',
      });
      const tenantId = reg.tenant.id as TenantId;
      const userId = reg.user.id as import('@lingshu/shared').UserId;
      tenantIds.push(tenantId);
      await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
          status: 'ACTIVE',
          entitlementsSnapshot: { planCode: 'ENTERPRISE' },
        }),
      );
      const { creditService, creditQueryPort } = app.creditCenter;
      const getSpendable = async (c: TenantContext) =>
        (await creditQueryPort.getSpendableSummary(c)).spendableNetAvailablePoints;
      const ctx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId,
        userId,
        role: 'tenant_owner',
      };
      const grant = await creditService.grantCredits(ctx, {
        points: 1000,
        bucketCategory: 'TOPUP',
        priority: 30,
        unitValueMicros: 10_000,
        sourceDomain: 'test_metering_conv',
        sourceType: 'TOPUP',
        sourceRefId: `src_${tenantId}`,
        idempotencyKey: `grant_conv_${tenantId}`,
      });
      await grant.afterCommit();

      const targetKeys = ['geo.probe', 'viral.deconstruct', 'viral.video_render'] as const;
      const originalByKey = new Map<
        string,
        {
          meter_key: string;
          version: number;
          charge_config: Record<string, unknown>;
          cost_config: Record<string, unknown>;
          status: string;
        }
      >();
      await withPlatformSql(dbHandle, async (query) => {
        const snap = await query<{
          meter_key: string;
          version: number;
          charge_config: Record<string, unknown>;
          cost_config: Record<string, unknown>;
          status: string;
        }>(
          'SELECT meter_key, version, charge_config, cost_config, status FROM pricing_meters WHERE meter_key = ANY($1)',
          [targetKeys],
        );
        for (const row of snap.rows) originalByKey.set(row.meter_key, row);
      });

      try {
        const geoAdapter = createGeoMeteringCreditAdapter({ pricingService, meteringService });
        const viralAdapter = createViralMeteringSettlementAdapter({ pricingService, meteringService });

        // 3. geo.probe 动态改价 -> 12 积分/词
        const geoOrig = originalByKey.get('geo.probe')!;
        await pricingService.updateMeterAdmin(adminCtx, 'geo.probe', {
          expectedVersion: geoOrig.version,
          chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 12 },
          changeNote: '真机验证 geo.probe 动态改价',
        });
        expect(await geoAdapter.estimateCloudProbePoints!(ctx, 3)).toBe(36);
        const balBefore = await getSpendable(ctx);
        await geoAdapter.chargeCloudProbePoints(ctx, {
          keywordCount: 3,
          idempotencyKey: `geo_dyn_${tenantId}`,
        });
        expect(await getSpendable(ctx)).toBe(balBefore - 36);

        // 4. geo.probe 切换为 PLATFORM_ABSORBED -> 预估 0、不扣费
        const geoV2 = await pricingService.getActiveMeterByKey('geo.probe');
        await pricingService.updateMeterAdmin(adminCtx, 'geo.probe', {
          expectedVersion: geoV2.version,
          chargeConfig: { strategy: 'PLATFORM_ABSORBED' },
          changeNote: '真机验证 geo.probe 平台承担',
        });
        expect(await geoAdapter.estimateCloudProbePoints!(ctx, 3)).toBe(0);
        const balBeforeAbs = await getSpendable(ctx);
        await geoAdapter.chargeCloudProbePoints(ctx, {
          keywordCount: 3,
          idempotencyKey: `geo_abs_${tenantId}`,
        });
        expect(await getSpendable(ctx)).toBe(balBeforeAbs);

        // 5. viral.video_render 动态改价 -> 2 积分/单位；30 估算单位 = 60 积分（无双重乘算）
        const renderOrig = originalByKey.get('viral.video_render')!;
        await pricingService.updateMeterAdmin(adminCtx, 'viral.video_render', {
          expectedVersion: renderOrig.version,
          chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 2 },
          changeNote: '真机验证 viral.video_render 动态改价',
        });
        expect(
          await viralAdapter.estimatePoints!(ctx, { meterKey: 'viral.video_render', quantity: 30 }),
        ).toBe(60);
        const renderHold = await viralAdapter.reserveHold(ctx, {
          meterKey: 'viral.video_render',
          estimatedPoints: 60,
          quantity: 30,
          idempotencyKey: `vr_dyn_${tenantId}`,
        });
        expect(renderHold.holdId).toBeTruthy();
        expect(await getSpendable(ctx)).toBe(balBeforeAbs - 60);
        await viralAdapter.releaseHold(ctx, { holdId: renderHold.holdId!, reason: 'TEST_CLEANUP' });
        expect(await getSpendable(ctx)).toBe(balBeforeAbs);

        // 6. viral.deconstruct 切换 PLATFORM_ABSORBED -> 预估 0、跳过 Hold 返回 { holdId: null }
        const decOrig = originalByKey.get('viral.deconstruct')!;
        await pricingService.updateMeterAdmin(adminCtx, 'viral.deconstruct', {
          expectedVersion: decOrig.version,
          chargeConfig: { strategy: 'PLATFORM_ABSORBED' },
          changeNote: '真机验证 viral.deconstruct 平台承担',
        });
        expect(
          await viralAdapter.estimatePoints!(ctx, { meterKey: 'viral.deconstruct', quantity: 1 }),
        ).toBe(0);
        const absHold = await viralAdapter.reserveHold(ctx, {
          meterKey: 'viral.deconstruct',
          estimatedPoints: 0,
          quantity: 1,
          idempotencyKey: `vd_abs_${tenantId}`,
        });
        expect(absHold.holdId).toBeNull();
      } finally {
        await withPlatformSql(dbHandle, async (query) => {
          for (const key of targetKeys) {
            const orig = originalByKey.get(key);
            if (!orig) continue;
            await query('DELETE FROM pricing_meter_versions WHERE meter_key = $1 AND version > $2', [
              key,
              orig.version,
            ]);
            await query(
              'UPDATE pricing_meters SET version = $2, charge_config = $3::jsonb, cost_config = $4::jsonb, status = $5 WHERE meter_key = $1',
              [
                key,
                orig.version,
                JSON.stringify(orig.charge_config),
                JSON.stringify(orig.cost_config),
                orig.status,
              ],
            );
          }
        });
        for (const key of targetKeys) {
          await redisHandle.client.del(RedisKeys.pricingMeter(key));
        }
      }
    },
    BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  );
});
