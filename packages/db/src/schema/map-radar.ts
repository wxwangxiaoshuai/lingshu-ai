import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  MapCompetitorRadarItem,
  MapDesktopEnhancementStatus,
  MapOwnPoiItem,
  MapProspectItem,
  MapProspectStats,
  MapProviderCode,
  MapRadarTriggerSource,
} from '@lingshu/shared';

/**
 * 923 地图拓客全闭环（B2B 官方地图找客与 C 端门店 POI 竞品雷达）表定义
 * 硬约束：严禁物理外键 DDL，所有逻辑外键显式建索引，全中文注释与数据库 COMMENT
 */

/** 地图拓客配额账本表（含 reserved_count 原子预占，防同租户并发穿透与零白扣） */
export const mapQuotaLedgers = pgTable(
  'map_quota_ledgers',
  {
    /** 配额账本主键（mmq_ 前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 周期键：体验版为 TRIAL_LIFETIME，正式版为东八区 YYYY-MM */
    periodKey: text('period_key').notNull(),
    /** 当前在途预占次数（执行成功转入 usedCount，失败或 0 结果释放） */
    reservedCount: integer('reserved_count').notNull().default(0),
    /** 已消耗有效检索/体检次数（上游失败或 0 结果不计入） */
    usedCount: integer('used_count').notNull().default(0),
    /** 企业版单租户月度配额定制覆写（NULL 表示按套餐默认） */
    customLimitOverride: integer('custom_limit_override'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_map_quota_ledgers_tenant_period').on(t.tenantId, t.periodKey)],
);

/** B2B 地图找客批次快照表 */
export const mapProspectBatches = pgTable(
  'map_prospect_batches',
  {
    /** 地图找客批次主键（msb_ 前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 归属门店 ID（逻辑外键，多店场景按属地分派） */
    storeId: text('store_id'),
    /** 发起操作人用户 ID（逻辑外键） */
    createdByUserId: text('created_by_user_id').notNull(),
    /** 检索城市名称 */
    city: text('city').notNull(),
    /** 商圈或中心点可读名称 */
    districtLabel: text('district_label').notNull(),
    /** 行业/业态检索关键词 */
    industryKeyword: text('industry_keyword').notNull(),
    /** 检索半径（米） */
    radiusMeters: integer('radius_meters').notNull(),
    /** 检索中心纬度（GCJ-02 归一化） */
    centerLat: doublePrecision('center_lat'),
    /** 检索中心经度（GCJ-02 归一化） */
    centerLng: doublePrecision('center_lng'),
    /** 实际命中的图商编码 */
    providerCode: text('provider_code').$type<MapProviderCode>().notNull(),
    /** 是否命中平台 24h 脱敏网格缓存 */
    cacheHit: boolean('cache_hit').notNull().default(false),
    /** 自动生成的扫街批次可读标签 */
    batchTag: text('batch_tag').notNull(),
    /** 清洗统计 JSON */
    statsJson: jsonb('stats_json').$type<MapProspectStats>().notNull(),
    /** 清洗后候选商户明细数组 */
    itemsJson: jsonb('items_json').$type<MapProspectItem[]>().notNull(),
    /** 已幂等入 944 线索池的商户指纹数组 */
    importedPoiKeysJson: jsonb('imported_poi_keys_json').$type<string[]>().notNull().default([]),
    /** 最近一次批量入 944 时间 */
    importedAt: timestamp('imported_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_map_prospect_batches_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_map_prospect_batches_tenant_store').on(t.tenantId, t.storeId, t.createdAt),
  ],
);

/** C 端门店 POI 体检与商圈竞品雷达历史快照表 */
export const mapPoiRadarSnapshots = pgTable(
  'map_poi_radar_snapshots',
  {
    /** 门店 POI 竞品雷达快照主键（mpr_ 前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 被体检门店 ID（逻辑外键） */
    storeId: text('store_id').notNull(),
    /** 触发来源：CHAT / GEO_PANEL / PROACTIVE_ROUTINE */
    triggerSource: text('trigger_source').$type<MapRadarTriggerSource>().notNull(),
    /** 实际生效半径（3000 或自动扩圈 5000） */
    actualRadiusMeters: integer('actual_radius_meters').notNull(),
    /** 是否因 3km 竞品不足 3 家自动扩圈至 5km */
    expandedTo5km: boolean('expanded_to_5km').notNull().default(false),
    /** 是否已完成桌面端大众点评/抖音公开评价增强 */
    desktopEnhanced: boolean('desktop_enhanced').notNull().default(false),
    /** 桌面端异步增强状态：NONE / PENDING / COMPLETED / DEGRADED */
    enhancementStatus: text('enhancement_status')
      .$type<MapDesktopEnhancementStatus>()
      .notNull()
      .default('NONE'),
    /** 关联的异步桌面端 poi.reviews.scan 执行任务 ID */
    desktopExecutionId: text('desktop_execution_id'),
    /** 发起该快照的工作台会话 ID（用于异步回执追加 card/state_updated） */
    sourceSessionId: text('source_session_id'),
    /** 发起该快照的 A2UI 卡片 Surface ID */
    sourceSurfaceId: text('source_surface_id'),
    /** 自家门店 POI 一致性健康分（0-100） */
    healthScore: integer('health_score').notNull(),
    /** 4 平台核查摘要与官方认领 3 步指引快照 */
    ownPoiSummaryJson: jsonb('own_poi_summary_json').$type<MapOwnPoiItem[]>().notNull(),
    /** 商圈 Top 竞品清单（含口碑软肋与反杀卖点） */
    competitorsJson: jsonb('competitors_json').$type<MapCompetitorRadarItem[]>().notNull(),
    /** AI 提炼的竞品差评软肋与合规反杀卖点扁平摘要（用于 946 巡检异动对比） */
    painPointsJson: jsonb('pain_points_json')
      .$type<Array<{ competitorName: string; weakness: string; counterAngle: string }>>()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_map_poi_radar_snapshots_tenant_store_created').on(t.tenantId, t.storeId, t.createdAt),
    index('idx_map_poi_radar_snapshots_desktop_exec').on(t.tenantId, t.desktopExecutionId),
  ],
);

export type MapQuotaLedgerRow = typeof mapQuotaLedgers.$inferSelect;
export type MapProspectBatchRow = typeof mapProspectBatches.$inferSelect;
export type MapPoiRadarSnapshotRow = typeof mapPoiRadarSnapshots.$inferSelect;
