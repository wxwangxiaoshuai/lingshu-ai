import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/** 桌面执行端设备主表（凭据零上云，长期密钥仅存 SHA-256 哈希） */
export const desktopDevices = pgTable(
  'desktop_devices',
  {
    id: text('id').primaryKey(), // ddev_ 前缀
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id'), // 逻辑外键 -> stores.id（零物理外键）
    deviceName: text('device_name').notNull(),
    platform: text('platform').notNull(), // 'macos' | 'windows'
    osVersion: text('os_version').notNull(),
    appVersion: text('app_version').notNull(),
    tokenHash: text('token_hash').notNull(), // SHA-256 十六进制哈希，零明文
    status: text('status').notNull().default('ACTIVE'), // 'ACTIVE' | 'REVOKED'
    paused: boolean('paused').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    boundByUserId: text('bound_by_user_id').notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedByUserId: text('revoked_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_desktop_devices_tenant_status').on(t.tenantId, t.status),
    index('idx_desktop_devices_tenant_store').on(t.tenantId, t.storeId),
  ],
);

/** 独立指纹浏览器账号槽位元信息表（凭据严格留本地，零上云） */
export const desktopSlots = pgTable(
  'desktop_slots',
  {
    id: text('id').primaryKey(), // dslot_ 前缀
    tenantId: text('tenant_id').notNull(),
    deviceId: text('device_id').notNull(), // 逻辑外键 -> desktop_devices.id
    storeId: text('store_id'),
    platform: text('platform').notNull(), // 'zhihu' | 'xiaohongshu' | 'douyin' | 'wechat_mp' | 'generic'
    accountLabel: text('account_label').notNull(),
    purpose: text('purpose').notNull().default('GENERAL'), // 'GENERAL' | 'CONTENT_PUBLISH' | 'GEO_PROBE'
    health: text('health').notNull().default('LOGIN_EXPIRED'), // 'READY' | 'BUSY' | 'LOGIN_EXPIRED' | 'NEED_HUMAN'
    lastHealthAt: timestamp('last_health_at', { withTimezone: true }),
    metadataVersion: integer('metadata_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_desktop_slots_tenant_device').on(t.tenantId, t.deviceId),
    index('idx_desktop_slots_tenant_route').on(t.tenantId, t.storeId, t.platform, t.purpose),
    index('idx_desktop_slots_tenant_health').on(t.tenantId, t.health),
  ],
);

/** 端侧任务执行与 24h 离线待领统一表 */
export const desktopExecutions = pgTable(
  'desktop_executions',
  {
    id: text('id').primaryKey(), // dexec_ 前缀
    tenantId: text('tenant_id').notNull(),
    deviceId: text('device_id').notNull(),
    slotId: text('slot_id'), // BROWSER_SLOT 必填；DEVICE_LOCAL 可空（预留）
    storeId: text('store_id'),
    turnId: text('turn_id'),
    ledgerEntryId: text('ledger_entry_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    actionScope: text('action_scope').notNull().default('BROWSER_SLOT'),
    actionCode: text('action_code').notNull(), // 'web.probe' | 'zhihu.article'
    dispatchMode: text('dispatch_mode').notNull(), // 'SYNC_REALTIME' | 'OFFLINE_DEFERRED'
    status: text('status').notNull(),
    taskTitle: text('task_title').notNull(),
    argsJson: jsonb('args_json').$type<Record<string, unknown>>().notNull(),
    resultJson: jsonb('result_json').$type<Record<string, unknown> | null>(),
    evidenceRefsJson: jsonb('evidence_refs_json').$type<Record<string, unknown> | null>(),
    humanVerifyMediaJson: jsonb('human_verify_media_json').$type<{
      kind: 'QR_CODE_IMAGE';
      cosKey: string;
      expiresAtIso: string;
      refreshable: boolean;
    } | null>(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    queuedExpiresAt: timestamp('queued_expires_at', { withTimezone: true }), // 阶段 1：24h 离线待领上限
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }), // DISPATCHING 30s 滞留兜底
    runningDeadlineAt: timestamp('running_deadline_at', { withTimezone: true }), // 阶段 2：仅 ack 后写入 15m 上限；NEED_HUMAN 置 null
    humanDeadlineAt: timestamp('human_deadline_at', { withTimezone: true }), // 人工接管 10m 上限
    ackedAt: timestamp('acked_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_desktop_executions_tenant_idem').on(t.tenantId, t.idempotencyKey),
    // 核心不变量 BR-04：单槽位同一时刻仅允许 1 条活跃任务（取代跨进程 Redis slot_lock）
    uniqueIndex('uq_desktop_executions_active_slot')
      .on(t.tenantId, t.slotId)
      .where(sql`${t.slotId} IS NOT NULL AND ${t.status} IN ('DISPATCHING', 'RUNNING', 'NEED_HUMAN')`),
    index('idx_desktop_executions_tenant_device_status').on(t.tenantId, t.deviceId, t.status),
    index('idx_desktop_executions_offline_sweep')
      .on(t.status, t.queuedExpiresAt, t.id)
      .where(sql`${t.status} = 'QUEUED_OFFLINE'`),
    index('idx_desktop_executions_dispatching_sweep')
      .on(t.status, t.dispatchedAt, t.id)
      .where(sql`${t.status} = 'DISPATCHING'`),
    index('idx_desktop_executions_running_sweep')
      .on(t.status, t.runningDeadlineAt, t.id)
      .where(sql`${t.status} = 'RUNNING'`),
    index('idx_desktop_executions_human_sweep')
      .on(t.status, t.humanDeadlineAt, t.id)
      .where(sql`${t.status} = 'NEED_HUMAN'`),
    index('idx_desktop_executions_tenant_ledger').on(t.tenantId, t.ledgerEntryId),
  ],
);

export type DesktopDeviceRow = typeof desktopDevices.$inferSelect;
export type DesktopSlotRow = typeof desktopSlots.$inferSelect;
export type DesktopExecutionRow = typeof desktopExecutions.$inferSelect;
