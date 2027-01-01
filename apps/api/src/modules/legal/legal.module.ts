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
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import {
  createContractDiffService,
  createContractLedgerService,
  createContractReviewService,
  createCounterpartyRiskService,
  createLegalAuthorityService,
  createLegalPlaybookService,
  createLegalTemplateDraftService,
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
  readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>;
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
    meteringService: deps.meteringService,
    fetchImpl: deps.fetchImpl,
    logger: deps.logger,
  });

  const authorityService = createLegalAuthorityService({
    invoker: platformInvoker,
    kbFallback: deps.kbFallback,
    creditQuery: deps.creditQuery,
  });

  const counterpartyService = createCounterpartyRiskService({
    db: deps.db,
    invoker: platformInvoker,
    creditQuery: deps.creditQuery,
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
          const entityId = input.entityId || input.reviewId || 'unknown';
          const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_FILE_PURGE, input, {
            jobId: `legal_purge_${entityId}`,
          });
          return String(job.id ?? entityId);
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

  const playbookService = createLegalPlaybookService({ db: deps.db });

  const contractReviewService = createContractReviewService({
    db: deps.db,
    redis: deps.redis,
    authorityService,
    counterpartyService,
    creditQuery: deps.creditQuery,
    playbookQuery: playbookService,
    fileStorage: deps.fileStorage,
    llm: deps.llm,
    asyncJobs,
  });

  const ledgerService = createContractLedgerService({
    db: deps.db,
    redis: deps.redis,
    creditQuery: deps.creditQuery,
    fileStorage: deps.fileStorage,
    asyncJobs,
    llm: deps.llm,
  });

  const templateDraftService = createLegalTemplateDraftService({
    db: deps.db,
    redis: deps.redis,
    playbookQuery: playbookService,
    creditQuery: deps.creditQuery,
    fileStorage: deps.fileStorage,
    llm: deps.llm,
  });

  const contractDiffService = createContractDiffService({
    db: deps.db,
    creditQuery: deps.creditQuery,
    fileStorage: deps.fileStorage,
    llm: deps.llm,
    asyncJobs,
  });

  const marketingAuditService = createMarketingAuditService({
    db: deps.db,
    authorityService,
    compliancePort: deps.compliancePort,
    creditQuery: deps.creditQuery,
  });

  return {
    db: deps.db,
    platformInvoker,
    authorityService,
    counterpartyService,
    contractReviewService,
    contractDiffService,
    marketingAuditService,
    playbookService,
    ledgerService,
    templateDraftService,
  };
}

export type LegalApiModule = ReturnType<typeof createLegalApiModule>;
