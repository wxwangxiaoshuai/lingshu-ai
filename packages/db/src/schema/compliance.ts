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
import type {
  ComplianceChannel,
  ComplianceDictLayer,
  ComplianceMatchMode,
  ComplianceOwnerScope,
  ComplianceSeverity,
  RewriteCandidateSource,
  RewriteCandidateStatus,
  TenantIndustry,
} from '@lingshu/shared';

/**
 * 1. 合规词库主表（compliance_dictionaries）
 * 显式 owner_scope（PLATFORM / TENANT）+ 代码硬编码过滤 + PG FORCE RLS 双保险；零物理外键。
 */
export const complianceDictionaries = pgTable(
  'compliance_dictionaries',
  {
    id: text('id').primaryKey(),
    ownerScope: text('owner_scope').$type<ComplianceOwnerScope>().notNull(),
    tenantId: text('tenant_id'),
    layer: text('layer').$type<ComplianceDictLayer>().notNull(),
    code: text('code'),
    name: text('name').notNull(),
    industry: text('industry').$type<TenantIndustry>(),
    channel: text('channel').$type<ComplianceChannel>().notNull().default('GENERAL'),
    isActive: boolean('is_active').notNull().default(true),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_cdict_platform_code')
      .on(t.code)
      .where(sql`${t.ownerScope} = 'PLATFORM' AND ${t.deletedAt} IS NULL AND ${t.code} IS NOT NULL`),
    index('idx_cdict_tenant_layer').on(t.ownerScope, t.tenantId, t.layer),
  ],
);

/**
 * 2. 合规词条明细表（compliance_word_entries）
 * 冗余 owner_scope + tenant_id 支撑单表显式过滤与 FORCE RLS，免联表校验。
 */
export const complianceWordEntries = pgTable(
  'compliance_word_entries',
  {
    id: text('id').primaryKey(),
    dictionaryId: text('dictionary_id').notNull(),
    ownerScope: text('owner_scope').$type<ComplianceOwnerScope>().notNull(),
    tenantId: text('tenant_id'),
    word: text('word').notNull(),
    normalizedWord: text('normalized_word').notNull(),
    matchMode: text('match_mode').$type<ComplianceMatchMode>().notNull().default('CONTAINS'),
    safePhrases: jsonb('safe_phrases').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    severity: text('severity').$type<ComplianceSeverity>().notNull().default('BLOCK'),
    allowTenantWhitelist: boolean('allow_tenant_whitelist').notNull().default(false),
    category: text('category').notNull().default('广告法通用'),
    legalBasis: text('legal_basis').notNull().default('中华人民共和国广告法相关规定'),
    suggestedReplacement: text('suggested_replacement'),
    qualificationNote: text('qualification_note'),
    qualificationFileId: text('qualification_file_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_cword_dict_norm')
      .on(t.dictionaryId, t.normalizedWord)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_cword_scope_tenant_active').on(t.ownerScope, t.tenantId, t.isActive),
    index('idx_cword_dict_id').on(t.dictionaryId),
  ],
);

/**
 * 3. 租户合规策略配置表（compliance_tenant_policies，单租户 1:1）
 */
export const complianceTenantPolicies = pgTable(
  'compliance_tenant_policies',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    reachStartMinute: integer('reach_start_minute').notNull().default(510),
    reachEndMinute: integer('reach_end_minute').notNull().default(1200),
    updatedBy: text('updated_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_cpol_tenant_id').on(t.tenantId)],
);

/**
 * 4. 双层可进化静态改写候选表（compliance_rewrite_candidates）
 * 全部打分与采纳率统一使用整型万分比（0..10000 bps），禁止浮点数。
 */
export const complianceRewriteCandidates = pgTable(
  'compliance_rewrite_candidates',
  {
    id: text('id').primaryKey(),
    ownerScope: text('owner_scope').$type<ComplianceOwnerScope>().notNull(),
    tenantId: text('tenant_id'),
    normalizedWord: text('normalized_word').notNull(),
    candidateReplacement: text('candidate_replacement').notNull(),
    status: text('status').$type<RewriteCandidateStatus>().notNull().default('CANDIDATE'),
    source: text('source').$type<RewriteCandidateSource>().notNull().default('LLM_EVOLVED'),
    acceptedCount: integer('accepted_count').notNull().default(0),
    rejectedCount: integer('rejected_count').notNull().default(0),
    wilsonScoreBps: integer('wilson_score_bps').notNull().default(0),
    decisionConfidenceBps: integer('decision_confidence_bps'),
    decisionReason: text('decision_reason'),
    distinctTenantCount: integer('distinct_tenant_count').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_crwc_scope_tenant_status').on(t.ownerScope, t.tenantId, t.status),
    index('idx_crwc_norm_word').on(t.normalizedWord),
  ],
);

export type ComplianceDictionaryRow = typeof complianceDictionaries.$inferSelect;
export type ComplianceWordEntryRow = typeof complianceWordEntries.$inferSelect;
export type ComplianceTenantPolicyRow = typeof complianceTenantPolicies.$inferSelect;
export type ComplianceRewriteCandidateRow = typeof complianceRewriteCandidates.$inferSelect;
