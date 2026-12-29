import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type {
  DashboardChartType,
  DashboardMetricToolId,
  DashboardPinId,
  DashboardQuerySpec,
  DashboardRange,
  TenantId,
  UserId,
} from '@lingshu/shared';

/**
 * 商家经营驾驶舱个人固定液态视角表（dashboard_pinned_views）
 * 强制约束：零物理外键 DDL、按 tenant_id + user_id 隔离、单人上限 3 张、0 积分实时刷新
 */
export const dashboardPinnedViews = pgTable(
  'dashboard_pinned_views',
  {
    /** 固定视角主键 Branded ID（dpv_前缀） */
    id: text('id').$type<DashboardPinId>().primaryKey(),
    /** 所属租户 ID（逻辑外键，RLS 隔离键） */
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    /** 所属操作人用户 ID（逻辑外键，个人维度隔离） */
    userId: text('user_id').$type<UserId>().notNull(),
    /** 卡片展示标题（1~40 字，支持用户重命名） */
    title: text('title').notNull(),
    /** 受控只读经营查询工具白名单标识 */
    toolId: text('tool_id').$type<DashboardMetricToolId>().notNull(),
    /** 展示视图形态（TREND/DISTRIBUTION/DONUT/TABLE/KPI） */
    chartType: text('chart_type').$type<DashboardChartType>().notNull(),
    /** 卡片自身默认时间窗（TODAY/7D/30D） */
    defaultRange: text('default_range').$type<DashboardRange>().notNull().default('7D'),
    /** 受控查询配方协议版本号（当前为 1） */
    specVersion: integer('spec_version').notNull().default(1),
    /** 结构化受控只读查询配方 JSON（严禁含自由 SQL） */
    querySpecJson: jsonb('query_spec_json').$type<DashboardQuerySpec>().notNull(),
    /** 个人固定区展示排序序号（0~2） */
    sortOrder: integer('sort_order').notNull().default(0),
    /** 创建时间（UTC） */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** 更新时间（UTC） */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    /** 软删除时间（UTC，空表示有效） */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_dpv_tenant_user_active')
      .on(t.tenantId, t.userId, t.sortOrder)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

export type DashboardPinnedViewRow = typeof dashboardPinnedViews.$inferSelect;
export type DashboardPinnedViewInsert = typeof dashboardPinnedViews.$inferInsert;
