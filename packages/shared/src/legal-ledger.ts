import { z } from 'zod';
import {
  FileIdSchema,
  LegalContractLedgerIdSchema,
  LegalContractReviewIdSchema,
  LegalDisputeCaseIdSchema,
  LegalLedgerNodeIdSchema,
  LegalTemplateDraftIdSchema,
  StoreIdSchema,
  type LegalContractLedgerId,
  type LegalContractReviewId,
  type LegalDisputeCaseId,
  type LegalLedgerNodeId,
  type LegalTemplateDraftId,
  type StoreId,
} from './ids.js';
import {
  LegalContractTypeSchema,
  LegalDisputeCaseTypeSchema,
  LegalDisputeSourceChannelSchema,
  LegalDisputeStatusSchema,
  LegalFileFormatSchema,
  type LegalContractType,
  type LegalDisputeCaseType,
  type LegalDisputeSourceChannel,
  type LegalDisputeStatus,
} from './legal.js';

/**
 * Feature 903：合同履约台账、4 类关键期限节点与 PC 端客诉研判弹窗 SSOT 契约
 */

/** 台账入账来源 */
export const LEGAL_LEDGER_SOURCE_TYPES = [
  'REVIEW_905',
  'TEMPLATE_903',
  'UPLOAD_AI',
  'MANUAL',
] as const;
export const LegalLedgerSourceTypeSchema = z.enum(LEGAL_LEDGER_SOURCE_TYPES);
export type LegalLedgerSourceType = z.infer<typeof LegalLedgerSourceTypeSchema>;

export const LEGAL_LEDGER_SOURCE_LABELS: Readonly<Record<LegalLedgerSourceType, string>> = {
  REVIEW_905: '905 审查转入',
  TEMPLATE_903: '模板起草转入',
  UPLOAD_AI: '历史合同提取',
  MANUAL: '手工录入',
};

/** 合同履约台账状态 */
export const LEGAL_LEDGER_STATUSES = [
  'ACTIVE',
  'EXPIRING_SOON',
  'PENDING_DATE',
  'RENEWED',
  'TERMINATED',
] as const;
export const LegalLedgerStatusSchema = z.enum(LEGAL_LEDGER_STATUSES);
export type LegalLedgerStatus = z.infer<typeof LegalLedgerStatusSchema>;

export const LEGAL_LEDGER_STATUS_LABELS: Readonly<Record<LegalLedgerStatus, string>> = {
  ACTIVE: '履约中',
  EXPIRING_SOON: '即将到期',
  PENDING_DATE: '待补充日期',
  RENEWED: '已续约',
  TERMINATED: '已终止/结清',
};

/** 4 类关键履约期限节点 */
export const LEGAL_LEDGER_NODE_TYPES = [
  'CONTRACT_EXPIRY',
  'AUTO_RENEW_NOTICE',
  'PAYMENT_DUE',
  'WARRANTY_OR_PROBATION',
] as const;
export const LegalLedgerNodeTypeSchema = z.enum(LEGAL_LEDGER_NODE_TYPES);
export type LegalLedgerNodeType = z.infer<typeof LegalLedgerNodeTypeSchema>;

export const LEGAL_LEDGER_NODE_TYPE_LABELS: Readonly<Record<LegalLedgerNodeType, string>> = {
  CONTRACT_EXPIRY: '合同到期',
  AUTO_RENEW_NOTICE: '自动续约解约通知截止',
  PAYMENT_DUE: '关键收付款节点',
  WARRANTY_OR_PROBATION: '质保/试用期届满',
};

/** 履约节点处理状态 */
export const LEGAL_LEDGER_NODE_STATUSES = ['PENDING', 'DONE', 'IGNORED'] as const;
export const LegalLedgerNodeStatusSchema = z.enum(LEGAL_LEDGER_NODE_STATUSES);
export type LegalLedgerNodeStatus = z.infer<typeof LegalLedgerNodeStatusSchema>;

/** 单合同履约节点硬上限 */
export const LEGAL_LEDGER_MAX_NODES = 12;

/** YYYY-MM-DD 自然日格式校验 */
const IsoDateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期须为 YYYY-MM-DD 格式');

/** 创建/更新台账节点入参 */
export const LegalLedgerNodeInputSchema = z.object({
  id: LegalLedgerNodeIdSchema.optional(),
  nodeType: LegalLedgerNodeTypeSchema,
  label: z.string().trim().min(1, '节点名称不能为空').max(120),
  dueDate: IsoDateOnlySchema,
  amountCents: z.number().int().nonnegative().nullable().optional(),
});
export type LegalLedgerNodeInput = z.infer<typeof LegalLedgerNodeInputSchema>;

/** 创建合同履约台账入参 */
export const CreateLegalLedgerBodySchema = z.object({
  sourceType: LegalLedgerSourceTypeSchema.default('MANUAL'),
  sourceReviewId: LegalContractReviewIdSchema.nullable().optional(),
  sourceDraftId: LegalTemplateDraftIdSchema.nullable().optional(),
  renewedFromLedgerId: LegalContractLedgerIdSchema.nullable().optional(),
  title: z.string().trim().min(1, '合同名称不能为空').max(200),
  contractType: LegalContractTypeSchema.default('OTHER'),
  counterpartyName: z.string().trim().min(1, '相对方名称不能为空').max(200),
  storeId: StoreIdSchema.nullable().optional(),
  amountCents: z.number().int().nonnegative().nullable().optional(),
  amountText: z.string().trim().max(120).nullable().optional(),
  effectiveDate: IsoDateOnlySchema.nullable().optional(),
  expiryDate: IsoDateOnlySchema.nullable().optional(),
  autoRenew: z.boolean().default(false),
  autoRenewNoticeDays: z.number().int().min(1).max(365).nullable().optional(),
  sourceFileIds: z.array(FileIdSchema).max(20).default([]),
  notes: z.string().trim().max(2000).nullable().optional(),
  nodes: z.array(LegalLedgerNodeInputSchema).max(LEGAL_LEDGER_MAX_NODES).default([]),
});
export type CreateLegalLedgerBody = z.infer<typeof CreateLegalLedgerBodySchema>;

/** 历史合同上传 AI 抽要素入参 */
export const ExtractLegalLedgerBodySchema = z.object({
  fileFormat: LegalFileFormatSchema,
  sourceFileIds: z.array(FileIdSchema).max(20).default([]),
  rawText: z.string().trim().max(200_000).optional(),
  storeId: StoreIdSchema.nullable().optional(),
});
export type ExtractLegalLedgerBody = z.infer<typeof ExtractLegalLedgerBodySchema>;

/** 更新合同履约台账入参（含标记已续约顺手创建新续约台账） */
export const UpdateLegalLedgerBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  contractType: LegalContractTypeSchema.optional(),
  counterpartyName: z.string().trim().min(1).max(200).optional(),
  storeId: StoreIdSchema.nullable().optional(),
  amountCents: z.number().int().nonnegative().nullable().optional(),
  amountText: z.string().trim().max(120).nullable().optional(),
  effectiveDate: IsoDateOnlySchema.nullable().optional(),
  expiryDate: IsoDateOnlySchema.nullable().optional(),
  autoRenew: z.boolean().optional(),
  autoRenewNoticeDays: z.number().int().min(1).max(365).nullable().optional(),
  status: LegalLedgerStatusSchema.optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  nodes: z.array(LegalLedgerNodeInputSchema).max(LEGAL_LEDGER_MAX_NODES).optional(),
  /** 标记为 RENEWED 时可选顺手创建的新续约台账起止日期 */
  createRenewedCopy: z
    .object({
      title: z.string().trim().min(1).max(200).optional(),
      effectiveDate: IsoDateOnlySchema.nullable().optional(),
      expiryDate: IsoDateOnlySchema.nullable().optional(),
      amountCents: z.number().int().nonnegative().nullable().optional(),
      amountText: z.string().trim().max(120).nullable().optional(),
      autoRenew: z.boolean().optional(),
      autoRenewNoticeDays: z.number().int().min(1).max(365).nullable().optional(),
    })
    .optional(),
});
export type UpdateLegalLedgerBody = z.infer<typeof UpdateLegalLedgerBodySchema>;

/** 节点消警入参 */
export const ResolveLegalLedgerNodeBodySchema = z.object({
  action: z.enum(['DONE', 'IGNORED']),
});
export type ResolveLegalLedgerNodeBody = z.infer<typeof ResolveLegalLedgerNodeBodySchema>;

/** 台账列表查询参数 */
export const ListLegalLedgersQuerySchema = z.object({
  status: LegalLedgerStatusSchema.optional(),
  storeId: StoreIdSchema.optional(),
  expiringOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((v) => v === true || v === 'true')
    .optional(),
  keyword: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListLegalLedgersQuery = z.infer<typeof ListLegalLedgersQuerySchema>;

/** 客诉研判标记已妥善处理入参 */
export const ResolveLegalDisputeBodySchema = z.object({
  resolutionNote: z.string().trim().max(1000).optional(),
});
export type ResolveLegalDisputeBody = z.infer<typeof ResolveLegalDisputeBodySchema>;

/** 履约节点 DTO */
export interface LegalLedgerNodeDto {
  readonly id: LegalLedgerNodeId;
  readonly ledgerId: LegalContractLedgerId;
  readonly nodeType: LegalLedgerNodeType;
  readonly label: string;
  readonly dueDate: string;
  readonly daysLeft: number;
  readonly amountCents: number | null;
  readonly status: LegalLedgerNodeStatus;
  readonly alertD30SentAt: string | null;
  readonly alertD15SentAt: string | null;
  readonly alertD7SentAt: string | null;
  readonly resolvedAt: string | null;
}

/** 合同履约台账 DTO */
export interface LegalContractLedgerDto {
  readonly id: LegalContractLedgerId;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly sourceType: LegalLedgerSourceType;
  readonly sourceReviewId: LegalContractReviewId | null;
  readonly sourceDraftId: LegalTemplateDraftId | null;
  readonly renewedFromLedgerId: LegalContractLedgerId | null;
  readonly title: string;
  readonly contractType: LegalContractType;
  readonly counterpartyName: string;
  readonly amountCents: number | null;
  readonly amountText: string | null;
  readonly effectiveDate: string | null;
  readonly expiryDate: string | null;
  readonly autoRenew: boolean;
  readonly autoRenewNoticeDays: number | null;
  readonly status: LegalLedgerStatus;
  readonly sourceFileIds: readonly string[];
  readonly notes: string | null;
  readonly nextNode: LegalLedgerNodeDto | null;
  readonly nodes: readonly LegalLedgerNodeDto[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 台账顶部 3 格摘要计数 */
export interface LegalLedgerSummaryCountsDto {
  readonly expiringSoonCount: number;
  readonly activeCount: number;
  readonly pendingDateCount: number;
}

/** 历史合同 AI 抽要素预填结果 */
export interface LegalLedgerExtractResultDto {
  readonly title: string;
  readonly contractType: LegalContractType;
  readonly counterpartyName: string;
  readonly amountCents: number | null;
  readonly amountText: string | null;
  readonly effectiveDate: string | null;
  readonly expiryDate: string | null;
  readonly autoRenew: boolean;
  readonly autoRenewNoticeDays: number | null;
  readonly suggestedNodes: readonly LegalLedgerNodeInput[];
  readonly chargedPoints: number;
  readonly degraded: boolean;
}

/** PC 端客诉急救与研判详情 Modal DTO */
export interface LegalDisputeDetailDto {
  readonly id: LegalDisputeCaseId;
  readonly caseType: LegalDisputeCaseType;
  readonly status: LegalDisputeStatus;
  readonly sourceChannel: LegalDisputeSourceChannel;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly customerName: string | null;
  readonly title: string;
  readonly city: string | null;
  readonly factSummary: string;
  readonly riskAssessment: string;
  readonly safeScripts: readonly string[];
  readonly forbiddenPhrases: readonly string[];
  readonly evidenceChecklist: readonly string[];
  readonly resolvedAt: string | null;
  readonly createdAt: string;
}
