import {
  createConnectorService,
  createCredentialVaultService,
  createOAuth21Service,
  createResilienceExecutor,
  createSsrfSafeFetch,
  resolveCredentialKeyRing,
  type ConnectorService,
  type CredentialVaultService,
  type OAuth21Service,
} from '@lingshu/capability-hub';
import { createRedisAgentCoordinator, type AuthResumeContext } from '@lingshu/agent-runtime';
import type { MeteringService, PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  RedisKeys,
  resolveHarnessRunPolicy,
  type Logger,
  type StoreId,
} from '@lingshu/shared';
import type { AgentWorkerClient } from '../agent/agent-worker.client.js';

export interface CapabilityModule {
  readonly connectorService: ConnectorService;
  readonly credentialVault: CredentialVaultService;
  readonly oauth21Service: OAuth21Service;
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
  const coordinator = createRedisAgentCoordinator(deps.redis);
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
    limits: {
      tenantMaxConnectors: Number(env.CAPABILITY_LIMIT_TENANT_CONNECTORS) || 100,
      userMaxConnectors: Number(env.CAPABILITY_LIMIT_USER_CONNECTORS) || 30,
      maxToolsPerConnector: Number(env.CAPABILITY_LIMIT_TOOLS_PER_CONNECTOR) || 100,
    },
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
      const payload = JSON.stringify({
        event: 'a2ui.surface',
        data: {
          version: '1.0',
          updateDataModel: {
            surfaceId: `sfc_${info.authRequestId}`,
            path: '/status',
            value: info.status,
          },
        },
      });
      await deps.redis
        .publish(RedisKeys.agentRunStreamNotify(info.tenantId, info.runId), payload)
        .catch(() => undefined);
    },
    async dispatchAuthResume(payload) {
      if (!deps.workerClient) return;
      const session = await withTenantTransaction(deps.db, payload.ctx.tenantId, (tx) =>
        agentSessionRepository.findById(tx, payload.ctx.tenantId, payload.sessionId),
      );
      if (!session) throw AppError.notFound('授权来源会话不存在');
      const policy = resolveHarnessRunPolicy({});
      const { ctx, sessionId } = payload;
      const storeId = (session.storeId ?? ctx.storeId ?? undefined) as StoreId | undefined;
      const idempotencyKey = `auth_resume:${payload.authRequestId}`;
      const authResumeContext: AuthResumeContext = {
        authRequestId: payload.authRequestId,
        connectorId: payload.connectorId,
        toolCallId: payload.toolCallId,
        toolName: payload.toolName,
        rawToolName: payload.rawToolName,
        toolArgs: payload.toolArgs,
        checkpointRef: payload.checkpointRef as AuthResumeContext['checkpointRef'],
      };
      // D4：OAuth 恢复切至 PG agent_turns 排队 + Wake 信号（零 HTTP 推送与零 Redis 排队）
      const receipt = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, ctx.tenantId, {
          sessionId,
          agentCode: payload.agentCode,
          presetVersion: session.presetVersion ?? null,
        });
        return agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
          sessionId,
          thread,
          triggeredBy: ctx.userId,
          actorRole: ctx.role,
          storeId: storeId ?? null,
          traceId: ctx.traceId,
          clientRequestId: idempotencyKey,
          content: '',
          fileIds: [],
          executionOptions: {
            thinkingMode: policy.thinkingMode,
            ...(ctx.entitlements ? { entitlements: ctx.entitlements } : {}),
            policy,
          },
          resumePayload: { authResumeContext },
        });
      });
      await coordinator.publishTurnWake(receipt.turnId).catch(() => {});
    },
  });

  return { connectorService, credentialVault, oauth21Service };
}
