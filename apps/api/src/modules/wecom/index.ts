import type { DistributedLockPort } from '@lingshu/redis';
import type { LingShuDb } from '@lingshu/db';
import type { JobQueuePort, Logger, PlanCode, TenantContext } from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import {
  createLeadAttributionRuleSyncService,
  type LeadIngestPort,
} from '@lingshu/core-domains/lead';
import {
  createWecomChannelEntryService,
  createWecomConnectionService,
  createWecomHandoffMuteService,
  createWecomIdentityService,
  createWecomMockGateway,
  createWecomProdGateway,
  createWecomRulesService,
  createWecomWelcomeService,
  type WecomComplianceTextChecker,
  type WecomTokenRedisPort,
} from '@lingshu/core-domains/wecom';

export { registerWecomWebhookRoutes } from './wecom-webhook.routes.js';
export { registerWecomScrmRoutes } from './wecom.routes.js';

export interface CreateWecomApiModuleDeps {
  readonly db: LingShuDb;
  readonly redis: WecomTokenRedisPort;
  readonly lock: DistributedLockPort;
  readonly jobQueue: JobQueuePort;
  readonly leadIngestPort: LeadIngestPort;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
  readonly complianceChecker?: WecomComplianceTextChecker;
  readonly logger: Logger;
  readonly adapterMode?: 'prod' | 'mock';
  readonly apiBaseUrl?: string;
}

/** 装配 apps/api 企微私域模块（按 WECOM_ADAPTER_MODE 切换 prod / mock 网关） */
export function createWecomApiModule(deps: CreateWecomApiModuleDeps) {
  const keyRing = resolveCredentialKeyRing(process.env);
  const mode = deps.adapterMode ?? (process.env.WECOM_ADAPTER_MODE === 'prod' ? 'prod' : 'mock');
  const mockHandle = mode === 'mock' ? createWecomMockGateway() : null;
  const gateway =
    mockHandle?.gateway ??
    createWecomProdGateway({
      redis: deps.redis,
      lock: deps.lock,
      logger: deps.logger,
      apiBaseUrl: deps.apiBaseUrl ?? process.env.WECOM_API_BASE_URL,
    });

  const connectionService = createWecomConnectionService({
    db: deps.db,
    gateway,
    keyRing,
    logger: deps.logger,
    getTenantPlanCode: deps.getTenantPlanCode,
  });
  const rulesService = createWecomRulesService({
    db: deps.db,
    lock: deps.lock,
    getTenantPlanCode: deps.getTenantPlanCode,
    complianceChecker: deps.complianceChecker,
  });
  const attributionRuleSync = createLeadAttributionRuleSyncService();
  const channelEntryService = createWecomChannelEntryService({
    db: deps.db,
    gateway,
    connectionService,
    attributionRuleSync,
    getTenantPlanCode: deps.getTenantPlanCode,
    complianceChecker: deps.complianceChecker,
  });
  const identityService = createWecomIdentityService({
    db: deps.db,
    leadIngestPort: deps.leadIngestPort,
    jobQueue: deps.jobQueue,
  });
  const welcomeService = createWecomWelcomeService({
    db: deps.db,
    gateway,
    connectionService,
    identityService,
    keyRing,
    logger: deps.logger,
  });
  const handoffMuteService = createWecomHandoffMuteService({
    db: deps.db,
    lock: deps.lock,
    gateway,
    connectionService,
    jobQueue: deps.jobQueue,
    logger: deps.logger,
  });

  return {
    keyRing,
    gateway,
    mockHandle,
    connectionService,
    rulesService,
    channelEntryService,
    identityService,
    welcomeService,
    handoffMuteService,
  };
}
