import { bigint, boolean, date, integer, jsonb, pgTable, text, timestamp, varchar } from 'drizzle-orm/pg-core';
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
  LegalDisputeSourceChannel,
  LegalDisputeStatus,
  LegalFileFormat,
  LegalLedgerNodeStatus,
  LegalLedgerNodeType,
  LegalLedgerSourceType,
  LegalLedgerStatus,
  LegalMarketingChannel,
  LegalMarketingPlatform,
  LegalMarketingVerdict,
  LegalOffPaperPitfall,
  LegalPlaybookSource,
  LegalSourceFileItem,
  LegalStrictness,
  LegalTemplateDraftMode,
  TemplateClauseBlock,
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

/** 5. 用工、客诉、催收与维权研判及落袋文书档案表（903 扩展状态与企微上报字段） */
export const legalDisputeCases = pgTable('legal_dispute_cases', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  caseType: varchar('case_type', { length: 32 }).$type<LegalDisputeCaseType>().notNull(),
  status: varchar('status', { length: 24 }).$type<LegalDisputeStatus>().notNull().default('OPEN'),
  sourceChannel: varchar('source_channel', { length: 32 }).$type<LegalDisputeSourceChannel>().notNull().default('WORKBENCH'),
  customerName: varchar('customer_name', { length: 120 }),
  externalUserId: varchar('external_user_id', { length: 128 }),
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
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: text('resolved_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 6. 合同履约台账主表（Feature 903，零物理外键） */
export const legalContractLedgers = pgTable('legal_contract_ledgers', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  sourceType: varchar('source_type', { length: 24 }).$type<LegalLedgerSourceType>().notNull().default('MANUAL'),
  sourceReviewId: text('source_review_id'),
  sourceDraftId: text('source_draft_id'),
  renewedFromLedgerId: text('renewed_from_ledger_id'),
  title: varchar('title', { length: 200 }).notNull(),
  contractType: varchar('contract_type', { length: 32 }).$type<LegalContractType>().notNull().default('OTHER'),
  counterpartyName: varchar('counterparty_name', { length: 200 }).notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }),
  amountText: varchar('amount_text', { length: 120 }),
  effectiveDate: date('effective_date'),
  expiryDate: date('expiry_date'),
  autoRenew: boolean('auto_renew').notNull().default(false),
  autoRenewNoticeDays: integer('auto_renew_notice_days'),
  status: varchar('status', { length: 24 }).$type<LegalLedgerStatus>().notNull().default('ACTIVE'),
  sourceFileIds: jsonb('source_file_ids').$type<string[]>().notNull().default([]),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 7. 合同履约关键期限节点表（Feature 903，内嵌 30/15/7 天幂等已发戳） */
export const legalLedgerNodes = pgTable('legal_ledger_nodes', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  ledgerId: text('ledger_id').notNull(),
  nodeType: varchar('node_type', { length: 32 }).$type<LegalLedgerNodeType>().notNull(),
  label: varchar('label', { length: 120 }).notNull(),
  dueDate: date('due_date').notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }),
  status: varchar('status', { length: 24 }).$type<LegalLedgerNodeStatus>().notNull().default('PENDING'),
  alertD30SentAt: timestamp('alert_d30_sent_at', { withTimezone: true }),
  alertD15SentAt: timestamp('alert_d15_sent_at', { withTimezone: true }),
  alertD7SentAt: timestamp('alert_d7_sent_at', { withTimezone: true }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: text('resolved_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 8. 15 套高频模板起草记录表（Feature 903） */
export const legalTemplateDrafts = pgTable('legal_template_drafts', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  templateCode: varchar('template_code', { length: 64 }).notNull(),
  title: varchar('title', { length: 200 }).notNull(),
  contractType: varchar('contract_type', { length: 32 }).$type<LegalContractType>().notNull().default('OTHER'),
  mode: varchar('mode', { length: 24 }).$type<LegalTemplateDraftMode>().notNull().default('STANDARD'),
  variablesJson: jsonb('variables_json').$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  specialRequirement: text('special_requirement'),
  renderedClausesJson: jsonb('rendered_clauses_json').$type<TemplateClauseBlock[]>().notNull().default([]),
  appliedPlaybookIds: jsonb('applied_playbook_ids').$type<string[]>().notNull().default([]),
  customSummary: text('custom_summary'),
  chargedPoints: integer('charged_points').notNull().default(0),
  linkedLedgerId: text('linked_ledger_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 9. 企业法务底线记忆表（Feature 903 Playbook） */
export const legalPlaybookRules = pgTable('legal_playbook_rules', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  presetCode: varchar('preset_code', { length: 64 }),
  title: varchar('title', { length: 120 }).notNull(),
  ruleText: text('rule_text').notNull(),
  paramValue: varchar('param_value', { length: 120 }),
  contractTypes: jsonb('contract_types').$type<string[]>().notNull().default(['ALL']),
  source: varchar('source', { length: 24 }).$type<LegalPlaybookSource>().notNull().default('MANUAL'),
  sourceReviewId: text('source_review_id'),
  enabled: boolean('enabled').notNull().default(true),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});
