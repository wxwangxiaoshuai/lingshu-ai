import { eq, isNull } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import type { StoreId, TenantId } from '@lingshu/shared';
import { TENANT_TABLE_REGISTRY } from './client.js';
import { stores } from './schema/tenant.js';
import {
  assertTenantSqlIsolation,
  createTenantGuardLogger,
  tenantGuardStorage,
  TenantIsolationViolationError,
} from './tenant-guard.js';
import { tenantWhere } from './tenant-scope.js';

const TENANT_A = 'tn_alpha_001' as TenantId;
const TENANT_B = 'tn_beta_002' as TenantId;
const STORE_1 = 'st_001' as StoreId;

describe('租户表注册表自动推导（TENANT_TABLE_REGISTRY）', () => {
  it('自动识别强租户表、混合表、租户主表并排除纯平台配置表', () => {
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('stores')).toBe(true);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('orders')).toBe(true);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('storage_files')).toBe(true);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('credit_accounts')).toBe(true);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('model_invocation_logs')).toBe(true);

    expect(TENANT_TABLE_REGISTRY.mixedTenantTables.has('compliance_dictionaries')).toBe(true);
    expect(TENANT_TABLE_REGISTRY.mixedTenantTables.has('compliance_word_entries')).toBe(true);
    expect(TENANT_TABLE_REGISTRY.mixedTenantTables.has('compliance_rewrite_candidates')).toBe(true);

    expect(TENANT_TABLE_REGISTRY.tenantRootTables.has('tenants')).toBe(true);

    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('catalog_skus')).toBe(false);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('pricing_meters')).toBe(false);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('model_providers')).toBe(false);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('model_assets')).toBe(false);
    expect(TENANT_TABLE_REGISTRY.strictTenantTables.has('model_routing_profiles')).toBe(false);
  });
});

describe('运行时 SQL 租户隔离守卫（assertTenantSqlIsolation）', () => {
  const tenantCtx = { mode: 'tenant', tenantId: TENANT_A } as const;
  const platformCtx = { mode: 'platform' } as const;

  it('放行事务控制语句、set_config 及纯平台配置表查询', () => {
    expect(() =>
      assertTenantSqlIsolation(TENANT_TABLE_REGISTRY, tenantCtx, 'begin', []),
    ).not.toThrow();
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        "SELECT set_config('app.current_tenant_id', $1, true)",
        [TENANT_A],
      ),
    ).not.toThrow();
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'select "id", "sku_code" from "catalog_skus" where "status" = $1',
        ['ACTIVE'],
      ),
    ).not.toThrow();
  });

  it('放行带正确 WHERE tenant_id 与绑定参数的租户表读写', () => {
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'select "id", "name" from "stores" where ("stores"."tenant_id" = $1 and "stores"."id" = $2)',
        [TENANT_A, STORE_1],
      ),
    ).not.toThrow();

    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'update "stores" set "name" = $1 where ("stores"."tenant_id" = $2 and "stores"."id" = $3)',
        ['新门店名', TENANT_A, STORE_1],
      ),
    ).not.toThrow();

    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'insert into "stores" ("id", "tenant_id", "name") values ($1, $2, $3)',
        [STORE_1, TENANT_A, '门店A'],
      ),
    ).not.toThrow();
  });

  it('拦截漏写 WHERE tenant_id 的租户表 SELECT / UPDATE / DELETE', () => {
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'select "id", "name" from "stores" where "stores"."id" = $1',
        [STORE_1],
      ),
    ).toThrow(TenantIsolationViolationError);

    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'update "orders" set "payment_status" = $1 where "orders"."id" = $2',
        ['PAID', 'ord_001'],
      ),
    ).toThrow(TenantIsolationViolationError);

    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'delete from "storage_files" where "storage_files"."id" = $1',
        ['fil_001'],
      ),
    ).toThrow(TenantIsolationViolationError);
  });

  it('拦截跨租户参数伪造（WHERE tenant_id = 另一租户 或 INSERT 写入另一租户）', () => {
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'select "id" from "stores" where "stores"."tenant_id" = $1',
        [TENANT_B],
      ),
    ).toThrow(TenantIsolationViolationError);

    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'insert into "stores" ("id", "tenant_id", "name") values ($1, $2, $3)',
        [STORE_1, TENANT_B, '越权写入'],
      ),
    ).toThrow(TenantIsolationViolationError);
  });

  it('混合表允许租户只读平台全局行（tenant_id IS NULL），但严禁租户修改平台全局行', () => {
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'select "id", "word" from "compliance_word_entries" where "tenant_id" is null',
        [],
      ),
    ).not.toThrow();

    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'update "compliance_word_entries" set "deleted_at" = $1 where "tenant_id" is null',
        [new Date()],
      ),
    ).toThrow(TenantIsolationViolationError);
  });

  it('租户主表 tenants 必须按 WHERE id = currentTenantId 过滤', () => {
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'select "id", "name" from "tenants" where "tenants"."id" = $1',
        [TENANT_A],
      ),
    ).not.toThrow();

    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        tenantCtx,
        'select "id", "name" from "tenants" where "tenants"."status" = $1',
        ['ACTIVE'],
      ),
    ).toThrow(TenantIsolationViolationError);
  });

  it('平台管理员事务模式放行跨租户查询', () => {
    expect(() =>
      assertTenantSqlIsolation(
        TENANT_TABLE_REGISTRY,
        platformCtx,
        'select "id", "name" from "stores" limit $1',
        [50],
      ),
    ).not.toThrow();
  });

  it('createTenantGuardLogger 支持 enforce 熔断与 warn 告警模式', () => {
    const enforceLogger = createTenantGuardLogger({
      registry: TENANT_TABLE_REGISTRY,
      mode: 'enforce',
    });
    expect(() =>
      tenantGuardStorage.run(tenantCtx, () => {
        enforceLogger.logQuery('select "id" from "stores" where "id" = $1', [STORE_1]);
      }),
    ).toThrow(TenantIsolationViolationError);

    const warnFn = vi.fn();
    const warnLogger = createTenantGuardLogger({
      registry: TENANT_TABLE_REGISTRY,
      mode: 'warn',
      logger: { error: warnFn } as unknown as Parameters<typeof createTenantGuardLogger>[0]['logger'],
    });
    expect(() =>
      tenantGuardStorage.run(tenantCtx, () => {
        warnLogger.logQuery('select "id" from "stores" where "id" = $1', [STORE_1]);
      }),
    ).not.toThrow();
    expect(warnFn).toHaveBeenCalledTimes(1);
  });

  it('在租户事务内嵌套窄平台反查（mode: platform）不会误杀，且退出后恢复外层租户上下文', () => {
    const enforceLogger = createTenantGuardLogger({
      registry: TENANT_TABLE_REGISTRY,
      mode: 'enforce',
    });

    tenantGuardStorage.run(tenantCtx, () => {
      // 嵌套进入受控窄平台反查上下文：允许无 tenant_id 反查路由键
      expect(() =>
        tenantGuardStorage.run({ mode: 'platform' }, () => {
          enforceLogger.logQuery(
            'select "tenant_id", "order_id", "id" from "payment_transactions" where "out_trade_no" = $1 limit $2',
            ['OUT_001', 1],
          );
        }),
      ).not.toThrow();

      // 退出嵌套后，外层租户守卫仍然生效，漏写 tenant_id 继续熔断
      expect(() =>
        enforceLogger.logQuery('select "id" from "stores" where "id" = $1', [STORE_1]),
      ).toThrow(TenantIsolationViolationError);
    });
  });
});

describe('租户作用域查询助手（tenantWhere）', () => {
  it('自动生成包含 tenant_id 与业务条件的 AND SQL', () => {
    const dialect = new PgDialect();
    const cond = tenantWhere(stores, TENANT_A, eq(stores.id, STORE_1), isNull(stores.deletedAt));
    const { sql, params } = dialect.sqlToQuery(cond);
    expect(sql).toContain('"stores"."tenant_id" = $1');
    expect(sql).toContain('"stores"."id" = $2');
    expect(sql).toContain('"stores"."deleted_at" is null');
    expect(params).toEqual([TENANT_A, STORE_1]);
  });
});
