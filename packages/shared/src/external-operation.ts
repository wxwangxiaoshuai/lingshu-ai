import { z } from 'zod';

/**
 * 外部调用 5 态公共恢复阶段（SSOT）：
 * - UNSUBMITTED：尚未发出不可逆外部请求（如本地占位/排队就绪）
 * - REJECTED：上游明确拒绝（未受理，可合法释冻与切备）
 * - ACCEPTED：上游已受理（已取得受理凭证，严禁盲目切备或自动释冻）
 * - UNKNOWN：受理结果未知（超时/5xx/断连/进程退出无回执，必须保留冻结转人工核对）
 * - COMPLETED：业务已完成终态（结算进度独立保存，最多一次有效结算）
 */
export const ExternalOperationPhaseSchema = z.enum([
  'UNSUBMITTED',
  'REJECTED',
  'ACCEPTED',
  'UNKNOWN',
  'COMPLETED',
]);
export type ExternalOperationPhase = z.infer<typeof ExternalOperationPhaseSchema>;

/** 外部调用三态错误分类（区分上游明确拒绝 / 上游结果未知 / 本地持久化故障） */
export const ExternalDispatchErrorCategorySchema = z.enum([
  'UPSTREAM_REJECTED',
  'UPSTREAM_UNKNOWN',
  'LOCAL_PERSISTENCE_FAILURE',
]);
export type ExternalDispatchErrorCategory = z.infer<typeof ExternalDispatchErrorCategorySchema>;

/** 外部操作独立结算状态（与业务终态解耦，防止结算成功后写终态失败导致双扣） */
export const ExternalSettlementStatusSchema = z.enum([
  'UNSETTLED',
  'COMMITTED',
  'RELEASED',
  'INTERRUPTED',
]);
export type ExternalSettlementStatus = z.infer<typeof ExternalSettlementStatusSchema>;

/** 跨业务域通用结算进度记录（不含具体领域成本字段） */
export interface ExternalOperationSettlement {
  readonly status: ExternalSettlementStatus;
  readonly ledgerId?: string | null;
  readonly chargedPoints?: number;
  readonly settledAt?: string;
}

/** 跨业务域泛型回执暂存信封（供 Redis 暂存箱在 PG 瞬断/崩溃后自动恢复） */
export interface ExternalOperationReceiptEnvelope<TPayload = Record<string, unknown>> {
  readonly operationId: string;
  readonly tenantId: string;
  readonly claimId: string;
  readonly attempt: number;
  readonly receiptRef: string;
  readonly payload: TPayload;
  readonly savedAt: string;
}

/** 仅允许在上游明确拒绝时切换备渠道重投 */
export function canFailoverAfterDispatch(category: ExternalDispatchErrorCategory): boolean {
  return category === 'UPSTREAM_REJECTED';
}

/** 自动化路径仅允许在未提交或明确拒绝阶段自动释放冻结 */
export function canAutoReleaseHold(phase: ExternalOperationPhase): boolean {
  return phase === 'UNSUBMITTED' || phase === 'REJECTED';
}

/** 核实凭证编号 SSOT（与 952 recovery.ts /^[\w:.-]{1,160}$/ 兼容，最短 3 字符） */
export const ExternalEvidenceRefSchema = z
  .string()
  .trim()
  .regex(/^[\w:.-]{3,160}$/, '核实凭证编号仅允许字母、数字及 _ : . -，长度 3~160');

/** 平台管理员对 UNKNOWN / 迟到成功异步作业的三态带证据裁决命令 SSOT */
export const ResolveUnknownDispatchCommandSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('ATTACH_RECEIPT'),
    vendorTaskId: z.string().trim().min(1).max(256),
    evidenceRef: ExternalEvidenceRefSchema,
    reason: z.string().trim().min(3).max(500),
  }),
  z.object({
    action: z.literal('CONFIRM_NOT_ACCEPTED'),
    evidenceRef: ExternalEvidenceRefSchema,
    reason: z.string().trim().min(3).max(500),
  }),
  z.object({
    action: z.literal('MANUAL_CLOSE'),
    evidenceRef: ExternalEvidenceRefSchema,
    reason: z.string().trim().min(3).max(500),
    releaseHold: z.boolean(),
  }),
]);
export type ResolveUnknownDispatchCommand = z.infer<typeof ResolveUnknownDispatchCommandSchema>;
