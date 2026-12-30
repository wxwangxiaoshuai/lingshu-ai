import {
  createConnectorService,
  createConnectorTemplateService,
  createCredentialVaultService,
  createOAuth21Service,
  createPlatformConnectorInvoker,
  createResilienceExecutor,
  createSsrfSafeFetch,
  resolveCredentialKeyRing,
  type ConnectorService,
  type ConnectorTemplateService,
  type CredentialVaultService,
  type OAuth21Service,
  type PlatformConnectorInvoker,
  type ResilienceExecutor,
} from '@lingshu/capability-hub';
import type { MeteringService, PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  agentEventRepository,
  agentThreadRepository,
  tenantRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  PlanCodeSchema,
  RedisKeys,
  TenantIndustrySchema,
  type Logger,
  type PlanCode,
  type TenantId,
  type TenantIndustry,
} from '@lingshu/shared';
import type { AgentWorkerClient } from '../agent/agent-worker.client.js';

export interface CapabilityModule {
  readonly connectorService: ConnectorService;
  readonly connectorTemplateService: ConnectorTemplateService;
  readonly credentialVault: CredentialVaultService;
  readonly oauth21Service: OAuth21Service;
  readonly platformConnectorInvoker: PlatformConnectorInvoker;
  readonly resilienceExecutor: ResilienceExecutor;
  readonly fetchImpl: typeof fetch;
}

/** 组装 API 进程的能力中台模块（含 OAuth 回调实时 SSE 广播与 Auth Resume 跨实例派发） */
export function createCapabilityModule(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly pricingService?: PricingService;
  readonly meteringService?: MeteringService;
  readonly creditQueryPort?: CreditQueryPort;
  readonly workerClient?: AgentWorkerClient;
  readonly logger: Logger;
  readonly env?: NodeJS.ProcessEnv;
}): CapabilityModule {
  const env = deps.env ?? process.env;
  const allowLocalhostDev = env.CAPABILITY_ALLOW_LOCALHOST_DEV === 'true';
  const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev });
  const keyRing = resolveCredentialKeyRing(env);

  const credentialVault = createCredentialVaultService({
    db: deps.db,
    redis: deps.redis,
    keyRing,
    fetchImpl,
    logger: deps.logger,
  });
  const resilienceExecutor = createResilienceExecutor(deps.redis);
  const resolveTenantMeta = async (
    tenantId: TenantId,
  ): Promise<{ readonly industry: TenantIndustry | null; readonly planCode: PlanCode }> => {
    const tenant = await withTenantTransaction(deps.db, tenantId, (tx) =>
      tenantRepository.findById(tx, tenantId),
    ).catch(() => null);
    const parsedInd = TenantIndustrySchema.safeParse(tenant?.industry);
    const snap = tenant?.entitlementsSnapshot as { planCode?: unknown } | null | undefined;
    const parsedPlan = PlanCodeSchema.safeParse(snap?.planCode);
    return {
      industry: parsedInd.success ? parsedInd.data : null,
      planCode: parsedPlan.success ? parsedPlan.data : 'TRIAL',
    };
  };

  const connectorService = createConnectorService({
    db: deps.db,
    redis: deps.redis,
    credentialVault,
    resilienceExecutor,
    fetchImpl,
    allowLocalhostDev,
    pricingService: deps.pricingService,
    meteringService: deps.meteringService,
    creditQueryPort: deps.creditQueryPort,
    resolvePlanCode: async (tenantId) => (await resolveTenantMeta(tenantId)).planCode,
    limits: {
      tenantMaxConnectors: Number(env.CAPABILITY_LIMIT_TENANT_CONNECTORS) || 100,
      userMaxConnectors: Number(env.CAPABILITY_LIMIT_USER_CONNECTORS) || 30,
      maxToolsPerConnector: Number(env.CAPABILITY_LIMIT_TOOLS_PER_CONNECTOR) || 100,
    },
    logger: deps.logger,
  });

  const connectorTemplateService = createConnectorTemplateService({
    db: deps.db,
    redis: deps.redis,
    credentialVault,
    connectorService,
    fetchImpl,
    allowLocalhostDev,
    resolveTenantMeta,
    limits: {
      tenantMaxConnectors: Number(env.CAPABILITY_LIMIT_TENANT_CONNECTORS) || 100,
      userMaxConnectors: Number(env.CAPABILITY_LIMIT_USER_CONNECTORS) || 30,
      maxToolsPerConnector: Number(env.CAPABILITY_LIMIT_TOOLS_PER_CONNECTOR) || 100,
    },
    logger: deps.logger,
  });

  const platformConnectorInvoker = createPlatformConnectorInvoker({
    db: deps.db,
    redis: deps.redis,
    credentialVault,
    resilienceExecutor,
    meteringService: deps.meteringService,
    fetchImpl,
    logger: deps.logger,
  });

  const merchantCallbackUrl =
    env.CAPABILITY_OAUTH_MERCHANT_CALLBACK_URL?.trim() ||
    'http://localhost:5173/connectors/oauth/callback';
  const adminCallbackUrl =
    env.CAPABILITY_OAUTH_ADMIN_CALLBACK_URL?.trim() ||
    'http://localhost:5174/connectors/oauth/callback';

  const oauth21Service = createOAuth21Service({
    db: deps.db,
    redis: deps.redis,
    credentialVault,
    fetchImpl,
    merchantCallbackUrl,
    adminCallbackUrl,
    logger: deps.logger,
    async publishAuthCardStatus(info) {
      const committedSeq = await withTenantTransaction(deps.db, info.tenantId, async (tx) => {
        const thread = await agentThreadRepository.findPrimaryBySession(tx, info.tenantId, info.sessionId);
        if (!thread) return null;
        const seqs = await agentEventRepository.appendEventsAtomic(tx, info.tenantId, {
          sessionId: info.sessionId,
          threadId: thread.id as import('@lingshu/shared').AgentThreadId,
          turnId: null,
          runId: info.runId,
          events: [
            {
              eventType: 'card/state_updated',
              payloadJson: {
                cardKind: 'connector_auth',
                refId: info.authRequestId,
                status: info.status,
              },
              ignorable: true,
            },
          ],
        });
        return seqs[seqs.length - 1] ?? null;
      }).catch(() => null);

      if (committedSeq !== null) {
        await deps.redis
          .publish(RedisKeys.agentSessionCommittedChannel(info.tenantId, info.sessionId), String(committedSeq))
          .catch(() => undefined);
      }
    },
  });

  return {
    connectorService,
    connectorTemplateService,
    credentialVault,
    oauth21Service,
    platformConnectorInvoker,
    resilienceExecutor,
    fetchImpl,
  };
}
