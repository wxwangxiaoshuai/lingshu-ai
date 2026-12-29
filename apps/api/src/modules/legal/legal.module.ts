import {
  ASYNC_WORKLOAD_JOB_NAMES,
  JOB_QUEUES,
  type Logger,
} from '@lingshu/shared';
import type { LingShuDb } from '@lingshu/db';
import type { BullMqQueueRegistry, RedisHandle } from '@lingshu/redis';
import {
  createPlatformConnectorInvoker,
  type CredentialVaultService,
  type ResilienceExecutor,
} from '@lingshu/capability-hub';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import {
  createContractDiffService,
  createContractReviewService,
  createCounterpartyRiskService,
  createLegalAuthorityService,
  createMarketingAuditService,
  type ComplianceDfaPort,
  type LegalAsyncJobPort,
  type LegalFileStoragePort,
  type LegalLlmPort,
  type LegalOfficialKbFallbackPort,
} from '@lingshu/core-domains/legal';

export interface LegalApiModuleDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly credentialVault: CredentialVaultService;
  readonly resilienceExecutor: ResilienceExecutor;
  readonly fetchImpl: typeof fetch;
  readonly meteringService?: MeteringService;
  readonly compliancePort?: ComplianceDfaPort;
  readonly fileStorage?: LegalFileStoragePort;
  readonly llm?: LegalLlmPort;
  readonly kbFallback?: LegalOfficialKbFallbackPort;
  readonly queueRegistry?: BullMqQueueRegistry;
  readonly logger: Logger;
}

/** 905 商家端法务合规核心模块顶层装配（遵循六边形依赖倒置，由顶层注入 PlatformConnectorInvoker） */
export function createLegalApiModule(deps: LegalApiModuleDeps) {
  const platformInvoker = createPlatformConnectorInvoker({
    db: deps.db,
    redis: deps.redis,
    credentialVault: deps.credentialVault,
    resilienceExecutor: deps.resilienceExecutor,
    fetchImpl: deps.fetchImpl,
    logger: deps.logger,
  });

  const authorityService = createLegalAuthorityService({
    invoker: platformInvoker,
    kbFallback: deps.kbFallback,
  });

  const counterpartyService = createCounterpartyRiskService({
    db: deps.db,
    invoker: platformInvoker,
    meteringService: deps.meteringService,
  });

  const asyncJobs: LegalAsyncJobPort | undefined = deps.queueRegistry
    ? {
        async enqueueContractReview(input) {
          const q = deps.queueRegistry!.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
          const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_REVIEW, input, {
            jobId: `legal_review_${input.reviewId}_${Date.now()}`,
          });
          return String(job.id ?? input.reviewId);
        },
        async enqueueContractDiff(input) {
          const q = deps.queueRegistry!.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
          const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_DIFF, input, {
            jobId: `legal_diff_${input.diffId}`,
          });
          return String(job.id ?? input.diffId);
        },
        async enqueueFilePurge(input) {
          const q = deps.queueRegistry!.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
          const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_FILE_PURGE, input, {
            jobId: `legal_purge_${input.reviewId}`,
          });
          return String(job.id ?? input.reviewId);
        },
        async enqueueAwaitingConfirmTimeout(input) {
          const q = deps.queueRegistry!.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
          const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_AWAITING_CONFIRM_TIMEOUT, input, {
            delay: input.delayMs,
            jobId: `legal_await_timeout_${input.reviewId}`,
          });
          return String(job.id ?? input.reviewId);
        },
      }
    : undefined;

  const contractReviewService = createContractReviewService({
    db: deps.db,
    redis: deps.redis,
    authorityService,
    counterpartyService,
    meteringService: deps.meteringService,
    fileStorage: deps.fileStorage,
    llm: deps.llm,
    asyncJobs,
  });

  const contractDiffService = createContractDiffService({
    db: deps.db,
    meteringService: deps.meteringService,
    fileStorage: deps.fileStorage,
    asyncJobs,
  });

  const marketingAuditService = createMarketingAuditService({
    db: deps.db,
    authorityService,
    compliancePort: deps.compliancePort,
    meteringService: deps.meteringService,
  });

  return {
    db: deps.db,
    platformInvoker,
    authorityService,
    counterpartyService,
    contractReviewService,
    contractDiffService,
    marketingAuditService,
  };
}

export type LegalApiModule = ReturnType<typeof createLegalApiModule>;
