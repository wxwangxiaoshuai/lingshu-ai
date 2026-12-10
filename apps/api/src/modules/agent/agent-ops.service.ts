import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentObservabilityRepository,
  agentRunRepository,
  auditRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ObservabilityGranularity,
} from '@lingshu/db';
import {
  createAgentCircuitBreaker,
  createRedisAgentCoordinator,
  createSessionReplayQueryAdapter,
  type CircuitBreakerState,
  type ForkSandboxRunResult,
  type SessionReplayTimeline,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_OBSERVABILITY_MAX_WINDOW_DAYS,
  AppError,
  PLATFORM_TENANT_ID,
  type AgentCircuitBreakerTarget,
  type AgentRunId,
  type AgentThinkingMode,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { AgentWorkerClient } from './agent-worker.client.js';

const MAX_OBS_WINDOW_MS = AGENT_OBSERVABILITY_MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** 管理端 Agent 运维观测、脱敏回放、Fork 沙箱与紧急 Kill Switch 服务 */
export function createAgentOpsService(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly workerClient: AgentWorkerClient;
}) {
  const coordinator = createRedisAgentCoordinator(deps.redis);
  const circuitBreaker = createAgentCircuitBreaker(deps.redis);
  const replayQuery = createSessionReplayQueryAdapter({ db: deps.db, fileQueryPort: deps.fileQueryPort });

  return {
    async getSessionReplay(
      adminCtx: TenantContext,
      tenantId: TenantId,
      sessionId: SessionId,
    ): Promise<SessionReplayTimeline> {
      const timeline = await replayQuery.getReplayTimeline(tenantId, sessionId);
      await withPlatformAdminTransaction(deps.db, (tx) =>
        auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.session.replay',
          targetType: 'agent_session',
          targetId: sessionId,
          traceId: adminCtx.traceId,
          afterSnapshot: { sourceTenantId: tenantId },
        }),
      );
      return timeline;
    },

    async forkSessionSandbox(
      adminCtx: TenantContext,
      input: {
        readonly tenantId: TenantId;
        readonly sessionId: SessionId;
        readonly fromStepIndex: number;
        readonly presetVersion?: number;
        readonly thinkingMode?: AgentThinkingMode;
        readonly overrideUserText?: string;
      },
    ): Promise<ForkSandboxRunResult> {
      const res = await deps.workerClient.forkSandbox({
        traceId: adminCtx.traceId,
        adminUserId: adminCtx.userId,
        sourceTenantId: input.tenantId,
        sessionId: input.sessionId,
        fromStepIndex: input.fromStepIndex,
        presetVersion: input.presetVersion,
        thinkingMode: input.thinkingMode,
        overrideUserText: input.overrideUserText,
      });
      await withPlatformAdminTransaction(deps.db, (tx) =>
        auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.session.fork',
          targetType: 'agent_session',
          targetId: input.sessionId,
          traceId: adminCtx.traceId,
          afterSnapshot: {
            sourceTenantId: input.tenantId,
            fromStepIndex: input.fromStepIndex,
            forkRunId: res.forkRunId,
            dryRunInterceptCount: res.dryRunIntercepts.length,
          },
        }),
      );
      return res;
    },

    async queryObservability(filter: {
      readonly from: Date;
      readonly to: Date;
      readonly granularity: ObservabilityGranularity;
      readonly tenantId?: TenantId;
      readonly agentCode?: string;
      readonly presetVersion?: number;
      readonly storeId?: StoreId;
    }) {
      const diffMs = filter.to.getTime() - filter.from.getTime();
      if (diffMs <= 0 || diffMs > MAX_OBS_WINDOW_MS) {
        throw AppError.validation({
          from: [`观测时间窗必须有效且不超过 ${AGENT_OBSERVABILITY_MAX_WINDOW_DAYS} 天`],
        });
      }
      return withPlatformAdminTransaction(deps.db, (tx) =>
        agentObservabilityRepository.queryObservabilityPlatform(tx, filter),
      );
    },

    /** 紧急 Kill Switch（一级）：管理端单 Run 强停（ADMIN_KILLED） */
    async killRun(
      adminCtx: TenantContext,
      input: { readonly tenantId: TenantId; readonly runId: AgentRunId; readonly reason: string },
    ): Promise<{ readonly runId: AgentRunId; readonly status: string }> {
      const run = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentRunRepository.findByIdPlatform(tx, input.tenantId, input.runId),
      );
      if (!run) {
        throw AppError.of({ code: 'AGENT_RUN_NOT_FOUND', httpStatus: 404, message: '运行记录不存在' });
      }
      if (run.status === 'RUNNING') {
        await coordinator.requestAdminKill({
          tenantId: input.tenantId,
          sessionId: run.sessionId as SessionId,
          runId: input.runId,
        });
      }
      await withPlatformAdminTransaction(deps.db, (tx) =>
        auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.run.kill',
          targetType: 'agent_run',
          targetId: input.runId,
          traceId: adminCtx.traceId,
          afterSnapshot: { tenantId: input.tenantId, reason: input.reason },
        }),
      );
      return { runId: input.runId, status: run.status === 'RUNNING' ? 'KILLING' : run.status };
    },

    async getCircuitBreaker(
      targetType: AgentCircuitBreakerTarget,
      targetId: string,
    ): Promise<CircuitBreakerState | null> {
      return circuitBreaker.getSwitch(targetType, targetId);
    },

    async setCircuitBreaker(
      adminCtx: TenantContext,
      input: {
        readonly targetType: AgentCircuitBreakerTarget;
        readonly targetId: string;
        readonly enabled: boolean;
        readonly reason: string;
        readonly ttlSeconds?: number;
      },
    ): Promise<CircuitBreakerState> {
      const state = await circuitBreaker.setSwitch({
        ...input,
        updatedBy: adminCtx.userId,
      });
      await withPlatformAdminTransaction(deps.db, (tx) =>
        auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.circuit_breaker.set',
          targetType: input.targetType.toLowerCase(),
          targetId: input.targetId,
          traceId: adminCtx.traceId,
          afterSnapshot: { ...state },
        }),
      );
      return state;
    },
  };
}

export type AgentOpsService = ReturnType<typeof createAgentOpsService>;
