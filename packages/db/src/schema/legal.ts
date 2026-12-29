import { boolean, integer, jsonb, pgTable, text, timestamp, varchar } from 'drizzle-orm/pg-core';
import type {
  LegalBillingStage,
  LegalCompanyRiskLevel,
  LegalContractClause,
  LegalContractFinding,
  LegalContractReviewStatus,
  LegalContractType,
  LegalCoreElements,
  LegalDealStatus,
  LegalDisputeCaseType,
  LegalFileFormat,
  LegalMarketingChannel,
  LegalMarketingPlatform,
  LegalMarketingVerdict,
  LegalMeterKey,
  LegalOffPaperPitfall,
  LegalSourceFileItem,
  LegalStrictness,
  VerifiedLegalCitation,
} from '@lingshu/shared';

/** 1. 合同深度审查与协同改稿主表（零物理外键、强制多租户 RLS） */
export const legalContractReviews = pgTable('legal_contract_reviews', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  sourceChannel: varchar('source_channel', { length: 32 }).$type<'LEGAL_PAGE' | 'WORKBENCH'>().notNull().default('LEGAL_PAGE'),
  fileFormat: varchar('file_format', { length: 32 }).$type<LegalFileFormat>().notNull(),
  sourceFileIds: jsonb('source_file_ids').$type<LegalSourceFileItem[]>().notNull().default([]),
  title: varchar('title', { length: 200 }).notNull(),
  contractType: varchar('contract_type', { length: 32 }).$type<LegalContractType>().notNull().default('OTHER'),
  myPartyRole: varchar('my_party_role', { length: 120 }),
  counterpartyName: varchar('counterparty_name', { length: 200 }),
  isNaturalPerson: boolean('is_natural_person').notNull().default(false),
  strictness: varchar('strictness', { length: 32 }).$type<LegalStrictness>().notNull().default('BALANCED'),
  enabledChecklist: jsonb('enabled_checklist').$type<string[]>().notNull().default([]),
  customFocus: text('custom_focus'),
  status: varchar('status', { length: 40 }).$type<LegalContractReviewStatus>().notNull().default('QUICK_SCANNED'),
  currentStep: integer('current_step').notNull().default(0),
  dealStatus: varchar('deal_status', { length: 32 }).$type<LegalDealStatus>().notNull().default('REVIEWED'),
  billingStage: varchar('billing_stage', { length: 32 }).$type<LegalBillingStage>().notNull().default('NONE'),
  billingHoldId: text('billing_hold_id'),
  heldPoints: integer('held_points').notNull().default(0),
  qccStagePoints: integer('qcc_stage_points').notNull().default(0),
  chargedPoints: integer('charged_points').notNull().default(0),
  isTrialFree: boolean('is_trial_free').notNull().default(false),
  authorityDegraded: boolean('authority_degraded').notNull().default(false),
  companyCheckId: text('company_check_id'),
  counterpartyCandidates: jsonb('counterparty_candidates')
    .$type<Array<{ name: string; creditCode?: string; regStatus?: string; legalRep?: string }>>()
    .notNull()
    .default([]),
  awaitingConfirmUntil: timestamp('awaiting_confirm_until', { withTimezone: true }),
  coreElements: jsonb('core_elements').$type<LegalCoreElements>().notNull().default({}),
  offPaperPitfalls: jsonb('off_paper_pitfalls').$type<LegalOffPaperPitfall[]>().notNull().default([]),
  clauses: jsonb('clauses').$type<LegalContractClause[]>().notNull().default([]),
  findings: jsonb('findings').$type<LegalContractFinding[]>().notNull().default([]),
  citations: jsonb('citations').$type<VerifiedLegalCitation[]>().notNull().default([]),
  summary: text('summary'),
  errorMessage: text('error_message'),
  followupUsedCount: integer('followup_used_count').notNull().default(0),
  retryCompanyCount: integer('retry_company_count').notNull().default(0),
  cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 2. 合同终版防篡改语义比对表（固化 V1 文本快照，原件物理销毁后仍可完整查阅） */
export const legalContractDiffs = pgTable('legal_contract_diffs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  title: varchar('title', { length: 200 }).notNull(),
  v1SourceReviewId: text('v1_source_review_id'),
  v1SourceMode: varchar('v1_source_mode', { length: 32 })
    .$type<'UPLOAD' | 'CLEAN_SNAPSHOT' | 'ORIGINAL'>()
    .notNull()
    .default('UPLOAD'),
  v1FileIds: jsonb('v1_file_ids').$type<LegalSourceFileItem[]>().notNull().default([]),
  v1TextSnapshot: jsonb('v1_text_snapshot').$type<string[]>().notNull().default([]),
  v2FileIds: jsonb('v2_file_ids').$type<LegalSourceFileItem[]>().notNull().default([]),
  status: varchar('status', { length: 32 }).$type<'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED'>().notNull().default('QUEUED'),
  isSubstantivelySame: boolean('is_substantively_same').notNull().default(false),
  highRiskCount: integer('high_risk_count').notNull().default(0),
  diffItems: jsonb('diff_items')
    .$type<
      Array<{
        diffItemId: string;
        clauseRef: string;
        changeType: 'ADDED' | 'REMOVED' | 'MODIFIED';
        severity: 'HIGH' | 'MEDIUM' | 'LOW';
        v1Text: string;
        v2Text: string;
        impactSummary: string;
      }>
    >()
    .notNull()
    .default([]),
  summary: text('summary'),
  billingHoldId: text('billing_hold_id'),
  chargedPoints: integer('charged_points').notNull().default(0),
  isTrialFree: boolean('is_trial_free').notNull().default(false),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 3. 合作方工商与司法风控背调档案表（含同租户 24h 免费回看窗口） */
export const legalCompanyChecks = pgTable('legal_company_checks', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  companyName: varchar('company_name', { length: 200 }).notNull(),
  creditCode: varchar('credit_code', { length: 64 }),
  isNaturalPerson: boolean('is_natural_person').notNull().default(false),
  riskLevel: varchar('risk_level', { length: 32 }).$type<LegalCompanyRiskLevel>().notNull().default('UNVERIFIED'),
  trademarkChecked: boolean('trademark_checked').notNull().default(false),
  trademarkSummary: jsonb('trademark_summary').$type<{
    status: string;
    classMatched: boolean;
    holderMatchesCounterparty: boolean;
    notes?: string;
  } | null>(),
  riskSnapshot: jsonb('risk_snapshot').$type<Record<string, unknown>>().notNull().default({}),
  triggers: jsonb('triggers').$type<string[]>().notNull().default([]),
  suggestedTerms: jsonb('suggested_terms').$type<string[]>().notNull().default([]),
  degraded: boolean('degraded').notNull().default(false),
  chargedPoints: integer('charged_points').notNull().default(0),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  cacheFreeUntil: timestamp('cache_free_until', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 4. 营销图文与海报合规深审留痕表（贯通 /legal、931 追爆、934 GEO 与工作台） */
export const legalMarketingAudits = pgTable('legal_marketing_audits', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  createdBy: text('created_by').notNull(),
  sourceChannel: varchar('source_channel', { length: 32 }).$type<LegalMarketingChannel>().notNull().default('LEGAL_PAGE'),
  sourceRefId: text('source_ref_id'),
  platform: varchar('platform', { length: 32 }).$type<LegalMarketingPlatform>().notNull().default('DOUYIN'),
  inputText: text('input_text').notNull(),
  imageFileIds: jsonb('image_file_ids').$type<string[]>().notNull().default([]),
  verdict: varchar('verdict', { length: 24 }).$type<LegalMarketingVerdict>().notNull().default('PASS'),
  dfaHits: jsonb('dfa_hits').$type<Array<{ word: string; level: string; category?: string }>>().notNull().default([]),
  semanticFindings: jsonb('semantic_findings')
    .$type<
      Array<{
        findingId: string;
        quote: string;
        reason: string;
        severity: 'BLOCK' | 'WARN';
        citationKeys: string[];
        evidenceLevel: 'STATUTORY_VERIFIED' | 'PRACTICE_SUGGESTION';
      }>
    >()
    .notNull()
    .default([]),
  rewrites: jsonb('rewrites')
    .$type<{ safe: string; engaging: string }>()
    .notNull()
    .default({ safe: '', engaging: '' }),
  promoRules: text('promo_rules'),
  extractedAtomicWords: jsonb('extracted_atomic_words').$type<string[]>().notNull().default([]),
  pushedWords: jsonb('pushed_words').$type<string[]>().notNull().default([]),
  citations: jsonb('citations').$type<VerifiedLegalCitation[]>().notNull().default([]),
  authorityDegraded: boolean('authority_degraded').notNull().default(false),
  chargedPoints: integer('charged_points').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 5. 用工、客诉、催收与维权研判及落袋文书档案表 */
export const legalDisputeCases = pgTable('legal_dispute_cases', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  caseType: varchar('case_type', { length: 32 }).$type<LegalDisputeCaseType>().notNull(),
  title: varchar('title', { length: 200 }).notNull(),
  city: varchar('city', { length: 64 }),
  facts: jsonb('facts').$type<Record<string, unknown>>().notNull().default({}),
  playbookPayload: jsonb('playbook_payload').$type<{
    riskAssessment: string;
    costEstimate?: string;
    safeScripts: string[];
    evidenceChecklist: string[];
    forbiddenPhrases: string[];
    draftTitle?: string;
    draftBody?: string;
  }>().notNull(),
  citations: jsonb('citations').$type<VerifiedLegalCitation[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 6. TRIAL 套餐法务功能生命周期一次性体验配额表 */
export const legalTrialQuotas = pgTable('legal_trial_quotas', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  meterKey: varchar('meter_key', { length: 64 }).$type<LegalMeterKey>().notNull(),
  maxCount: integer('max_count').notNull(),
  usedCount: integer('used_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
