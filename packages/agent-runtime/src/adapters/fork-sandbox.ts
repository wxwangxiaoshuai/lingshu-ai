import {
  IdFactory,
  PLATFORM_TENANT_ID,
  type AgentRunId,
  type AgentThinkingMode,
  type AgentTurnEndReason,
  type Logger,
  type SessionId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { createAgentRuntimeEngine } from '../core/engine.js';
import type { DryRunInterceptRecord } from '../core/hitl-types.js';
import type { CoreToolPlane } from '../core/tool-plane.js';
import type {
  ArchiveStorePort,
  AttachmentResolverPort,
  LingshuSessionEvent,
  LlmStreamPort,
  LoadedSessionArchive,
  OutputPipelineFactory,
  RunCoordinationPort,
  RunMetricsRecorderPort,
  StreamSinkPort,
} from '../core/types.js';
import type {
  MemorySlotPort,
  PresetResolverPort,
  SkillCatalogPort,
  TenantProfilePort,
} from '../ports/extension-ports.js';
import { redactSensitiveData, type SessionReplayQueryPort } from './session-replay.js';

/** 强制只读 ArchiveStorePort：saveSessionCheckpoint 为纯 no-op，100% 隔离生产 PG/COS 与 972 H-13 旧检查点清理 */
export function createReadOnlyForkArchiveStore(snapshot: LoadedSessionArchive): ArchiveStorePort {
  return {
    async loadSessionArchive() {
      return { ...snapshot, events: [...snapshot.events] };
    },
    async saveSessionCheckpoint(_ctx, input) {
      return { saved: false, nextVersion: input.expectedVersion };
    },
  };
}

/** 沙箱空指标记录器：严禁写入生产 agent_runs 表 */
export function createNoopMetricsRecorderPort(): RunMetricsRecorderPort {
  return {
    async completeRun() {},
  };
}

function createNoopCoordinationPort(): RunCoordinationPort {
  return {
    async isCancelled() {
      return false;
    },
    async getCancelReason() {
      return null;
    },
    async renewLockAndSlot() {
      return true;
    },
    async refreshStreamTtl() {},
  };
}

function createNoopStreamSink(): StreamSinkPort {
  return {
    async emitStepUpdate() {},
    async emitThinking() {},
    async emitText() {},
    async emitA2ui() {},
    async emitComplianceAnnotate() {},
  };
}

export interface ForkSandboxRunInput {
  readonly traceId: TraceId;
  readonly adminUserId: UserId;
  readonly sourceTenantId: TenantId;
  readonly sessionId: SessionId;
  readonly fromStepIndex: number;
  readonly presetVersion?: number;
  readonly thinkingMode?: AgentThinkingMode;
  readonly overrideUserText?: string;
}

export interface ForkSandboxRunResult {
  readonly forkRunId: AgentRunId;
  readonly status: 'COMPLETED' | 'ABORTED' | 'FAILED';
  readonly turnEndReason: AgentTurnEndReason;
  readonly finalText: string;
  readonly events: readonly LingshuSessionEvent[];
  readonly dryRunIntercepts: readonly DryRunInterceptRecord[];
  readonly usage: {
    readonly stepCount: number;
    readonly consumedCredits: number;
  };
}

/**
 * Dry-Run Fork 沙箱同步受控执行器（D5 / BR-10 / DR-14）：
 * - 从 COS 回放切片 events.slice(0, fromStepIndex)；
 * - 强制只读 ArchiveStorePort + NoopMetricsRecorderPort + dryRun=true + billingTenantId=PLATFORM_TENANT_ID；
 * - 绝不写商家 PG 表、绝不修改/删除生产 COS 检查点、绝不扣商家积分。
 */
export async function executeForkSandboxRun(
  deps: {
    readonly replayQuery: SessionReplayQueryPort;
    readonly llmPort: LlmStreamPort;
    readonly toolPlane: CoreToolPlane;
    readonly outputPipelineFactory: OutputPipelineFactory;
    readonly attachmentResolver: AttachmentResolverPort;
    readonly presetResolver: PresetResolverPort;
    readonly skillCatalog?: SkillCatalogPort;
    readonly memorySlot?: MemorySlotPort;
    readonly tenantProfile?: TenantProfilePort;
    readonly logger: Logger;
  },
  input: ForkSandboxRunInput,
): Promise<ForkSandboxRunResult> {
  const raw = await deps.replayQuery.getRawSnapshot(input.sourceTenantId, input.sessionId);
  const clampedSlice = Math.max(0, Math.min(raw.events.length, Math.trunc(input.fromStepIndex)));
  const slicedEvents = raw.events.slice(0, clampedSlice);

  const forkHeader = raw.header ?? {
    version: 4 as const,
    id: input.sessionId,
    createdAt: raw.session.createdAt.getTime(),
    isSeeded: false,
    agentPreset: raw.session.agentCode,
  };
  const archiveSnapshot: LoadedSessionArchive = {
    header: forkHeader,
    inheritedEventCount: raw.inheritedEventCount,
    events: [...slicedEvents],
    archiveVersion: raw.session.archiveVersion,
    archiveFileId: null,
  };

  const forkRunId = IdFactory.agentRun();
  const capturedEvents: LingshuSessionEvent[] = [];
  const dryRunIntercepts: DryRunInterceptRecord[] = [];

  const platformCtx: TenantContext = {
    traceId: input.traceId,
    tenantId: PLATFORM_TENANT_ID,
    userId: input.adminUserId,
    role: 'platform_admin',
  };

  const engine = createAgentRuntimeEngine({
    llmPort: deps.llmPort,
    archiveStore: createReadOnlyForkArchiveStore(archiveSnapshot),
    toolPlane: deps.toolPlane,
    outputPipelineFactory: deps.outputPipelineFactory,
    attachmentResolver: deps.attachmentResolver,
    coordination: createNoopCoordinationPort(),
    metricsRecorder: createNoopMetricsRecorderPort(),
    createStreamSink: createNoopStreamSink,
    presetResolver: deps.presetResolver,
    skillCatalog: deps.skillCatalog,
    memorySlot: deps.memorySlot,
    tenantProfile: deps.tenantProfile,
    plugins: [
      {
        name: 'fork-sandbox-collector',
        async beforeRun(ctx) {
          ctx.state.set('dryRunIntercepts', dryRunIntercepts);
        },
        async afterRun(ctx) {
          capturedEvents.push(...ctx.events.slice(slicedEvents.length));
        },
      },
    ],
    logger: deps.logger,
  });

  const abortCtrl = new AbortController();
  const timeout = setTimeout(() => abortCtrl.abort('RUN_TIMEOUT'), 60_000);
  try {
    const res = await engine.executeRun({
      ctx: platformCtx,
      sessionId: input.sessionId,
      runId: forkRunId,
      agentCode: raw.session.agentCode,
      presetVersion: input.presetVersion ?? raw.session.presetVersion ?? undefined,
      dryRun: true,
      skipLockCheck: true,
      publishToStream: false,
      userText: input.overrideUserText?.trim() || '请基于当前历史上下文继续复现下一步推理',
      policy: {
        thinkingMode: input.thinkingMode ?? 'AUTO',
        maxRunDurationMs: 60_000,
      },
      externalAbortSignal: abortCtrl.signal,
    });

    return {
      forkRunId,
      status: res.status,
      turnEndReason: res.turnEndReason,
      finalText: String(redactSensitiveData(res.finalText)),
      events: capturedEvents.map((e) => ({
        ...e,
        data: redactSensitiveData(e.data) as Record<string, unknown>,
      })),
      dryRunIntercepts: dryRunIntercepts.map((d) => ({
        ...d,
        args: redactSensitiveData(d.args),
      })),
      usage: {
        stepCount: res.stepCount,
        consumedCredits: res.consumedCredits,
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}
