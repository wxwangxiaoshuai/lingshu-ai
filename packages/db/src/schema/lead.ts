import { bigint, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type {
  LeadActivityActorType,
  LeadActivityType,
  LeadAttributionMode,
  LeadAttributionRuleType,
  LeadHandoffDegradedCode,
  LeadHandoffState,
  LeadIntentLevel,
  LeadInvalidReason,
  LeadLostReason,
  LeadStatus,
} from '@lingshu/shared';

/** 1. 多租户统一线索池主表（leads，零物理外键） */
export const leads = pgTable('leads', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  customerName: text('customer_name').notNull(),
  phoneCiphertext: text('phone_ciphertext'),
  phoneMasked: text('phone_masked'),
  phoneHash: text('phone_hash'),
  wecomExternalUserId: text('wecom_external_user_id'),
  externalPlatform: text('external_platform'),
  externalAccountId: text('external_account_id'),
  contactNote: text('contact_note'),
  status: text('status').$type<LeadStatus>().notNull().default('NEW'),
  intentLevel: text('intent_level').$type<LeadIntentLevel>().notNull().default('B'),
  assigneeUserId: text('assignee_user_id'),
  firstTouchChannel: text('first_touch_channel').notNull(),
  firstTouchAttributionMode: text('first_touch_attribution_mode').$type<LeadAttributionMode>().notNull(),
  firstTouchObjectType: text('first_touch_object_type'),
  firstTouchObjectId: text('first_touch_object_id'),
  firstTouchObjectName: text('first_touch_object_name'),
  firstTouchEngine: text('first_touch_engine'),
  firstTouchIntentTag: text('first_touch_intent_tag'),
  firstTouchRuleId: text('first_touch_rule_id'),
  firstTouchAt: timestamp('first_touch_at', { withTimezone: true }).notNull().defaultNow(),
  lastTouchChannel: text('last_touch_channel').notNull(),
  lastTouchAttributionMode: text('last_touch_attribution_mode').$type<LeadAttributionMode>().notNull(),
  lastTouchObjectType: text('last_touch_object_type'),
  lastTouchObjectId: text('last_touch_object_id'),
  lastTouchObjectName: text('last_touch_object_name'),
  lastTouchEngine: text('last_touch_engine'),
  lastTouchIntentTag: text('last_touch_intent_tag'),
  promisedOffer: text('promised_offer'),
  touchpointCount: integer('touchpoint_count').notNull().default(1),
  lastTouchAt: timestamp('last_touch_at', { withTimezone: true }).notNull().defaultNow(),
  handoffState: text('handoff_state').$type<LeadHandoffState>().notNull().default('NONE'),
  latestHandoffId: text('latest_handoff_id'),
  handoffTargetAgentCode: text('handoff_target_agent_code'),
  handoffDegradedReason: text('handoff_degraded_reason'),
  handoffDegradedCode: text('handoff_degraded_code').$type<LeadHandoffDegradedCode | null>(),
  dealAmountCents: bigint('deal_amount_cents', { mode: 'number' }),
  dealCount: integer('deal_count').notNull().default(0),
  wonAt: timestamp('won_at', { withTimezone: true }),
  lostReason: text('lost_reason').$type<LeadLostReason | null>(),
  invalidReason: text('invalid_reason').$type<LeadInvalidReason | null>(),
  closeNote: text('close_note'),
  lastFollowedAt: timestamp('last_followed_at', { withTimezone: true }),
  nextFollowUpAt: timestamp('next_follow_up_at', { withTimezone: true }),
  slaAlertedAt: timestamp('sla_alerted_at', { withTimezone: true }),
  followupAlertedAt: timestamp('followup_alerted_at', { withTimezone: true }),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 2. 不可变触点明细表（lead_touchpoints，零物理外键） */
export const leadTouchpoints = pgTable('lead_touchpoints', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  leadId: text('lead_id').notNull(),
  storeId: text('store_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  sourceChannel: text('source_channel').notNull(),
  attributionMode: text('attribution_mode').$type<LeadAttributionMode>().notNull(),
  matchedRuleId: text('matched_rule_id'),
  rawCodeOrParam: text('raw_code_or_param'),
  sourceObjectType: text('source_object_type'),
  sourceObjectId: text('source_object_id'),
  sourceObjectName: text('source_object_name'),
  sourceEngine: text('source_engine'),
  intentTag: text('intent_tag'),
  promisedOffer: text('promised_offer'),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
  touchedAt: timestamp('touched_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 3. 不可变活动与成交/交接流水表（lead_activities，零物理外键） */
export const leadActivities = pgTable('lead_activities', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  leadId: text('lead_id').notNull(),
  activityType: text('activity_type').$type<LeadActivityType>().notNull(),
  actorType: text('actor_type').$type<LeadActivityActorType>().notNull(),
  actorId: text('actor_id').notNull(),
  actorName: text('actor_name').notNull(),
  fromStatus: text('from_status').$type<LeadStatus | null>(),
  toStatus: text('to_status').$type<LeadStatus | null>(),
  amountCents: bigint('amount_cents', { mode: 'number' }),
  handoffId: text('handoff_id'),
  summary: text('summary').notNull(),
  payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 4. 强/软归因规则表（lead_attribution_rules，零物理外键） */
export const leadAttributionRules = pgTable('lead_attribution_rules', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  name: text('name').notNull(),
  ruleType: text('rule_type').$type<LeadAttributionRuleType>().notNull(),
  matchValue: text('match_value').notNull(),
  targetChannel: text('target_channel').notNull(),
  sourceObjectType: text('source_object_type'),
  sourceObjectId: text('source_object_id'),
  sourceObjectName: text('source_object_name'),
  sourceEngine: text('source_engine'),
  defaultIntentTag: text('default_intent_tag'),
  defaultIntentLevel: text('default_intent_level').$type<LeadIntentLevel | null>(),
  defaultPromisedOffer: text('default_promised_offer'),
  defaultAgentCode: text('default_agent_code'),
  isEnabled: boolean('is_enabled').notNull().default(true),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 5. 自动交接路由与防漏单 SLA 配置表（lead_routing_configs，零物理外键） */
export const leadRoutingConfigs = pgTable('lead_routing_configs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  autoHandoffEnabled: boolean('auto_handoff_enabled').notNull().default(true),
  defaultAgentCode: text('default_agent_code'),
  highIntentSlaMinutes: integer('high_intent_sla_minutes').notNull().default(15),
  normalSlaMinutes: integer('normal_sla_minutes').notNull().default(120),
  updatedBy: text('updated_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type LeadRow = typeof leads.$inferSelect;
export type LeadInsert = typeof leads.$inferInsert;
export type LeadTouchpointRow = typeof leadTouchpoints.$inferSelect;
export type LeadActivityRow = typeof leadActivities.$inferSelect;
export type LeadAttributionRuleRow = typeof leadAttributionRules.$inferSelect;
export type LeadRoutingConfigRow = typeof leadRoutingConfigs.$inferSelect;
