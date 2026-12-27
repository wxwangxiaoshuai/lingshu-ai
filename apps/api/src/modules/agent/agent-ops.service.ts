import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentObservabilityRepository,
  agentRunRepository,
  agentSessionAdminRepository,
  auditRepository,
  storeRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  type AdminAgentSessionListFilter,
  type LingShuDb,
  type ObservabilityGranularity,
} from '@lingshu/db';
import {
  createAgentCircuitBreaker,
  createRedisAgentCoordinator,
  createSessionDatasetExportAdapter,
  createSessionReplayQueryAdapter,
  projectAdminTaskGraph,
  type CircuitBreakerState,
  type ForkSandboxRunResult,
  type SessionReplayTimeline,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_OBSERVABILITY_MAX_WINDOW_DAYS,
  AppError,
  OFFICIAL_AI_AGENT_CATALOG,
  PLATFORM_TENANT_ID,
  type AdminHandoffLineageItemDto,
  type AdminTaskGraphNodeDto,
  type AgentCircuitBreakerTarget,
  type AgentRunId,
  type AgentThreadId,
  type AgentThinkingMode,
  type AgentTurnId,
  type ForkEvidenceMode,
  type HandoffId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { AgentWorkerClient } from './agent-worker.client.js';

const MAX_OBS_WINDOW_MS = AGENT_OBSERVABILITY_MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000;

function resolveAgentName(code: string): string {
  const entry = OFFICIAL_AI_AGENT_CATALOG[code as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  return entry?.name ?? code;
}

export interface SessionReplayV2Dto extends SessionReplayTimeline {
  readonly sessionMeta: {
    readonly tenantName: string;
    readonly storeName: string | null;
    readonly agentName: string;
  };
  readonly taskGraphsByTurn: readonly AdminTaskGraphNodeDto[];
  readonly handoffs: readonly AdminHandoffLineageItemDto[];
  readonly traceIds: readonly string[];
}

export interface ActiveCircuitBreakerItemDto {
  readonly targetType: AgentCircuitBreakerTarget;
  readonly targetId: string;
  readonly targetName: string;
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly updatedAt: string | null;
}

/** 管理端 Agent 运维观测、会话检索、脱敏回放、Fork 沙箱、样本导出与紧急 Kill Switch 服务 */
export function createAgentOpsService(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly workerClient: AgentWorkerClient;
}) {
  const coordinator = createRedisAgentCoordinator(deps.redis);
  const circuitBreaker = createAgentCircuitBreaker(deps.redis);
  const replayQuery = createSessionReplayQueryAdapter({ db: deps.db, fileQueryPort: deps.fileQueryPort });
  const datasetExporter = createSessionDatasetExportAdapter({ db: deps.db });

  return {
    /** FR-10：管理端跨租户会话分页检索（强制时间窗 <= 30 天，批量补齐可读名称） */
    async listAdminSessions(filter: AdminAgentSessionListFilter) {
      const diffMs = filter.to.getTime() - filter.from.getTime();
      if (diffMs <= 0 || diffMs > MAX_OBS_WINDOW_MS) {
        throw AppError.validation({
          from: [`检索时间窗必须有效且不超过 ${AGENT_OBSERVABILITY_MAX_WINDOW_DAYS} 天`],
        });
      }
      return withPlatformAdminTransaction(deps.db, (tx) =>
        agentSessionAdminRepository.listAdminSessionsPlatform(tx, filter),
      );
    },

    /** FR-11：升级会话回放返回 SessionReplayV2Dto（TaskGraph + Handoff 血缘 + 证据 + 可读名称） */
    async getSessionReplay(
      adminCtx: TenantContext,
      tenantId: TenantId,
      sessionId: SessionId,
      turnId?: AgentTurnId,
    ): Promise<SessionReplayV2Dto> {
      const [timeline, raw] = await Promise.all([
        replayQuery.getReplayTimeline(tenantId, sessionId),
        replayQuery.getRawSnapshot(tenantId, sessionId),
      ]);

      const meta = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const tenant = await tenantRepository.findById(tx, tenantId);
        const store = raw.session.storeId
          ? await storeRepository.findById(tx as never, tenantId, raw.session.storeId as StoreId).catch(() => null)
          : null;
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.session.replay',
          targetType: 'agent_session',
          targetId: sessionId,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: { sourceTenantId: tenantId, turnId: turnId ?? null },
        });
        return {
          tenantName: tenant?.name ?? '未知租户',
          storeName: store?.name ?? null,
          agentName: resolveAgentName(raw.session.agentCode),
        };
      });

      const taskGraphsByTurn = projectAdminTaskGraph(
        {
          threads: raw.threads,
          turns: raw.turns,
          runs: raw.runs,
          ledgerEntries: raw.ledgerEntries,
          handoffs: raw.handoffs,
          approvals: raw.approvals,
        },
        { turnId },
      );

      const handoffs: AdminHandoffLineageItemDto[] = raw.handoffs.map((h) => ({
        handoffId: h.id as HandoffId,
        sourceSessionId: (h.sourceSessionId as SessionId | null) ?? null,
        targetSessionId: (h.targetSessionId as SessionId | null) ?? null,
        fromAgentCode: h.fromAgentCode,
        fromAgentName: resolveAgentName(h.fromAgentCode),
        toAgentCode: h.toAgentCode,
        toAgentName: resolveAgentName(h.toAgentCode),
        handoffType: h.handoffType,
        status: h.status,
        hopCount: h.hopCount,
        createdAt: h.createdAt.toISOString(),
        completedAt: h.completedAt ? h.completedAt.toISOString() : null,
      }));

      const traceIds = Array.from(
        new Set(
          [
            raw.session.rootTraceId,
            ...raw.runs.map((r) => r.traceId),
            ...raw.turns.map((t) => t.traceId),
          ].filter((v): v is string => Boolean(v)),
        ),
      );

      return {
        ...timeline,
        sessionMeta: meta,
        taskGraphsByTurn,
        handoffs,
        traceIds,
      };
    },

    async forkSessionSandbox(
      adminCtx: TenantContext,
      input: {
        readonly tenantId: TenantId;
        readonly sessionId: SessionId;
        readonly turnId?: AgentTurnId;
        readonly threadId?: AgentThreadId;
        readonly fromStepSeq?: number;
        readonly fromStepIndex?: number;
        readonly evidenceMode?: ForkEvidenceMode;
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
        turnId: input.turnId,
        threadId: input.threadId,
        fromStepSeq: input.fromStepSeq,
        fromStepIndex: input.fromStepIndex,
        evidenceMode: input.evidenceMode ?? 'PINNED_EVIDENCE',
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
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: {
            sourceTenantId: input.tenantId,
            fromStepSeq: input.fromStepSeq ?? null,
            fromStepIndex: input.fromStepIndex ?? null,
            evidenceMode: input.evidenceMode ?? 'PINNED_EVIDENCE',
            forkRunId: res.forkRunId,
            dryRunInterceptCount: res.dryRunIntercepts.length,
          },
        }),
      );
      return res;
    },

    /** FR-12：导出脱敏 JSONL 会话样本（100% 掩码高敏信息 + 写审计日志） */
    async exportSessionJsonl(adminCtx: TenantContext, tenantId: TenantId, sessionId: SessionId) {
      const exported = await datasetExporter.exportSessionJsonl({ tenantId, sessionId });
      await withPlatformAdminTransaction(deps.db, (tx) =>
        auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.session.export',
          targetType: 'agent_session',
          targetId: sessionId,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: { sourceTenantId: tenantId, lineCount: exported.lineCount },
        }),
      );
      return exported;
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
      const raw = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentObservabilityRepository.queryObservabilityPlatform(tx, filter),
      );
      return {
        ...raw,
        topAnomalies: {
          agents: raw.topAnomalies.agents.map((a) => ({
            ...a,
            agentName: resolveAgentName(a.agentCode),
          })),
          tools: raw.topAnomalies.tools,
        },
      };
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
          clientIp: adminCtx.clientIp ?? null,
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

    /** UI-03：列出当前 Redis 中已激活的熔断开关列表（补齐租户/员工可读名称） */
    async listActiveCircuitBreakers(): Promise<readonly ActiveCircuitBreakerItemDto[]> {
      const [tenantKeys, presetKeys] = await Promise.all([
        deps.redis.keys('ls:*:agent:cb'),
        deps.redis.keys('ls:sys:agent:cb:preset:*'),
      ]);
      const items: ActiveCircuitBreakerItemDto[] = [];
      for (const k of presetKeys) {
        const agentCode = k.slice('ls:sys:agent:cb:preset:'.length);
        const state = await circuitBreaker.getSwitch('AGENT_PRESET', agentCode);
        if (state?.enabled) {
          items.push({
            targetType: 'AGENT_PRESET',
            targetId: agentCode,
            targetName: resolveAgentName(agentCode),
            enabled: true,
            reason: state.reason ?? null,
            updatedAt: state.updatedAt ?? null,
          });
        }
      }
      const activeTenantIds: TenantId[] = [];
      const tenantStates = new Map<string, CircuitBreakerState>();
      for (const k of tenantKeys) {
        const parts = k.split(':');
        const tid = parts[1];
        if (!tid || tid === 'sys') continue;
        const state = await circuitBreaker.getSwitch('TENANT', tid);
        if (state?.enabled) {
          activeTenantIds.push(tid as TenantId);
          tenantStates.set(tid, state);
        }
      }
      if (activeTenantIds.length > 0) {
        const tenantNames = await withPlatformAdminTransaction(deps.db, async (tx) => {
          const map = new Map<string, string>();
          for (const tid of activeTenantIds) {
            const t = await tenantRepository.findById(tx, tid);
            if (t) map.set(tid, t.name);
          }
          return map;
        });
        for (const tid of activeTenantIds) {
          const state = tenantStates.get(tid)!;
          items.push({
            targetType: 'TENANT',
            targetId: tid,
            targetName: tenantNames.get(tid) ?? '未知租户',
            enabled: true,
            reason: state.reason ?? null,
            updatedAt: state.updatedAt ?? null,
          });
        }
      }
      return items;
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
          action: input.enabled ? 'admin.agent.circuit_breaker.enable' : 'admin.agent.circuit_breaker.disable',
          targetType: input.targetType === 'TENANT' ? 'tenant' : 'agent_preset',
          targetId: input.targetId,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: { enabled: input.enabled, reason: input.reason, ttlSeconds: input.ttlSeconds ?? null },
        }),
      );
      return state;
    },
  };
}

export type AgentOpsService = ReturnType<typeof createAgentOpsService>;
