import { z } from 'zod';
import { PlanCodeSchema } from './enums.js';
import { HITL_DEFAULT_TTL_MS } from './hitl-handoff.js';

/**
 * 统一报价与计费快照契约（SSOT）
 *
 * 区分三类定价模式，避免用 0 表达“未知估价”：
 * - FIXED_PRICE：固定价（quotedPoints >= 1，costCnyMicros >= 0），支持有效期内限时锁价直扣
 * - USAGE_ESTIMATE：预估价（quotedPoints >= 0，costCnyMicros >= 0），用于预检与保守预冻结
 * - DYNAMIC_USAGE：动态用量（quotedPoints / costCnyMicros 允许 null），仅锁定费率版本，终态按实耗结算
 */

export const BILLING_QUOTE_MODES = ['FIXED_PRICE', 'USAGE_ESTIMATE', 'DYNAMIC_USAGE'] as const;
export const BillingQuoteModeSchema = z.enum(BILLING_QUOTE_MODES);
export type BillingQuoteMode = z.infer<typeof BillingQuoteModeSchema>;

/** 临时雇佣固定价报价默认有效期（与审批单 TTL 对齐） */
export const TEMP_HIRE_QUOTE_TTL_MS = HITL_DEFAULT_TTL_MS;

/** 临时雇佣统一计量项编码 */
export const TEMP_HIRE_METER_KEY = 'agent.temp_hire' as const;

export const BillingQuoteSnapshotSchema = z
  .object({
    quoteVersion: z.literal(1),
    quoteId: z.string().min(8).max(64),
    meterKey: z.string().min(1).max(128),
    rateCardVersion: z.number().int().positive(),
    pricingMode: BillingQuoteModeSchema,
    quotedPoints: z.number().int().min(0).nullable(),
    costCnyMicros: z.number().int().min(0).nullable(),
    planCode: PlanCodeSchema.nullable(),
    usageBasis: z.record(z.unknown()).optional(),
    quotedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .superRefine((val, ctx) => {
    const quotedMs = Date.parse(val.quotedAt);
    const expiresMs = Date.parse(val.expiresAt);
    if (!Number.isFinite(quotedMs) || !Number.isFinite(expiresMs) || expiresMs <= quotedMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'expiresAt 必须严格晚于 quotedAt',
      });
    }
    if (val.pricingMode === 'FIXED_PRICE') {
      if (val.quotedPoints === null || val.quotedPoints <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['quotedPoints'],
          message: '固定价 quotedPoints 必须为正整数',
        });
      }
      if (val.costCnyMicros === null || val.costCnyMicros < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['costCnyMicros'],
          message: '固定价 costCnyMicros 必须为非负整数',
        });
      }
    }
    if (val.pricingMode === 'USAGE_ESTIMATE') {
      if (val.quotedPoints === null || val.costCnyMicros === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['quotedPoints'],
          message: '预估价必须提供非负 quotedPoints 与 costCnyMicros',
        });
      }
    }
  });

export type BillingQuoteSnapshot = z.infer<typeof BillingQuoteSnapshotSchema>;

/** 固定价锁价快照类型（收窄 quotedPoints / costCnyMicros 为非空整数） */
export type FixedPriceQuoteSnapshot = BillingQuoteSnapshot & {
  readonly pricingMode: 'FIXED_PRICE';
  readonly quotedPoints: number;
  readonly costCnyMicros: number;
};

export const BillingQuoteErrorCodes = {
  UNAVAILABLE: 'BILLING_QUOTE_UNAVAILABLE',
  MISSING: 'BILLING_QUOTE_MISSING',
  EXPIRED: 'BILLING_QUOTE_EXPIRED',
  INTEGRITY_FAILED: 'BILLING_QUOTE_INTEGRITY_FAILED',
  PLAN_POLICY_UNAVAILABLE: 'PLAN_POLICY_UNAVAILABLE',
} as const;
