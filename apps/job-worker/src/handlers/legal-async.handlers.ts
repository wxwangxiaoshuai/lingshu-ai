import type {
  FileId,
  LegalContractDiffId,
  LegalContractReviewId,
  Logger,
  TenantContext,
  TenantId,
  TraceId,
  UserId,
} from '@lingshu/shared';
import type {
  ContractDiffService,
  ContractReviewService,
  LegalFileStoragePort,
} from '@lingshu/core-domains/legal';

export interface LegalContractReviewJobPayload {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly role: TenantContext['role'];
  readonly traceId: TraceId;
  readonly reviewId: LegalContractReviewId;
  readonly enableCompanyCheck: boolean;
}

export interface LegalContractDiffJobPayload {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly role: TenantContext['role'];
  readonly traceId: TraceId;
  readonly diffId: LegalContractDiffId;
}

export interface LegalFilePurgeJobPayload {
  readonly tenantId: TenantId;
  readonly traceId: TraceId;
  /** 903 泛化主键（可为 LegalContractReviewId 或 LegalContractLedgerId） */
  readonly entityId?: string;
  /** 向后兼容存量在途消息字段 */
  readonly reviewId?: LegalContractReviewId;
  readonly fileIds: readonly FileId[];
}

export interface LegalAwaitingConfirmTimeoutJobPayload {
  readonly tenantId: TenantId;
  readonly traceId: TraceId;
  readonly reviewId: LegalContractReviewId;
}

/** 905 法务异步重负载队列处理器工厂（挂入 async_workload） */
export function createLegalAsyncHandlers(deps: {
  readonly contractReviewService: ContractReviewService;
  readonly contractDiffService: ContractDiffService;
  readonly fileStorage?: LegalFileStoragePort;
  readonly logger: Logger;
}) {
  return {
    async handleContractReview(payload: LegalContractReviewJobPayload): Promise<void> {
      const ctx: TenantContext = {
        tenantId: payload.tenantId,
        userId: payload.userId,
        role: payload.role,
        traceId: payload.traceId,
      };
      await deps.contractReviewService.executeReviewPipeline(ctx, payload.reviewId, {
        enableCompanyCheck: payload.enableCompanyCheck,
      });
    },

    async handleContractDiff(payload: LegalContractDiffJobPayload): Promise<void> {
      const ctx: TenantContext = {
        tenantId: payload.tenantId,
        userId: payload.userId,
        role: payload.role,
        traceId: payload.traceId,
      };
      await deps.contractDiffService.executeDiff(ctx, payload.diffId);
    },

    async handleFilePurge(payload: LegalFilePurgeJobPayload): Promise<void> {
      if (deps.fileStorage && payload.fileIds.length > 0) {
        await deps.fileStorage.purgeFiles(payload.tenantId, payload.fileIds);
      }
      const entityId = payload.entityId ?? payload.reviewId ?? 'unknown';
      deps.logger.info(
        { tenantId: payload.tenantId, traceId: payload.traceId, entityId, count: payload.fileIds.length },
        '已完成合同原件 COS 异步物理销毁',
      );
    },

    async handleAwaitingConfirmTimeout(payload: LegalAwaitingConfirmTimeoutJobPayload): Promise<void> {
      const ctx: TenantContext = {
        tenantId: payload.tenantId,
        userId: 'usr_system_credit' as UserId,
        role: 'tenant_owner',
        traceId: payload.traceId,
      };
      await deps.contractReviewService.handleAwaitingConfirmTimeout(ctx, payload.reviewId);
    },
  };
}
