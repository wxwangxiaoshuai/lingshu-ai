import type { AgentLedgerEntryRow } from '@lingshu/db';
import {
  AGENT_DELEGATION_INVARIANTS,
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  type AgentRunId,
  type AgentThreadId,
  type AgentThinkingMode,
  type AgentTurnEndReason,
  type AgentTurnId,
  type EvidenceRefItem,
  type ForkEvidenceDiffItem,
  type ForkEvidenceMode,
  type Logger,
  type PinnedEvidenceNotice,
  type SessionId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { createAgentRuntimeEngine } from '../core/engine.js';
import { diffEvidenceSets, extractPinnedEvidences, normalizeToolArgsForPinning } from '../core/evidence-pinning.js';
import type { DryRunInterceptRecord } from '../core/hitl-types.js';
import { redactSensitiveData } from '../core/redaction.js';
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
import type { SessionReplayQueryPort } from './session-replay.js';

/** 强制只读 ArchiveStorePort：saveSessionCheckpoint 为纯 no-op，100% 隔离生产 PG/COS */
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

/** 平台计费 LLM 包装层（DR-01）：强制以 PLATFORM_TENANT_ID 调用模型，100% 跳过商家扣费 */
export function createPlatformBillingLlmAdapter(
  base: LlmStreamPort,
  platformCtx: TenantContext,
): LlmStreamPort {
  return {
    stream: (_readCtx, input) => base.stream(platformCtx, input),
    summarize: base.summarize ? (_readCtx, input) => base.summarize!(platformCtx, input) : undefined,
  };
}

/** 按目标 threadId / turnId 过滤事件并依据 stepSeq < fromStepSeq 的最大 appliedAtEventSeq 精确切片（DR-01） */
export function sliceThreadEventsByStepSeq(
  rawEvents: readonly LingshuSessionEvent[],
  targetThreadId: AgentThreadId | null,
  isPrimaryThread: boolean,
  threadLedgerEntries: readonly AgentLedgerEntryRow[],
  fromStepSeq?: number,
  legacyFromStepIndex?: number,
  targetTurnId?: AgentTurnId,
): LingshuSessionEvent[] {
  const threadEvents = targetThreadId
    ? rawEvents.filter((e) => {
        const evtThreadId =
          (e as { threadId?: string }).threadId ??
          (typeof e.data.threadId === 'string' ? e.data.threadId : undefined);
        return evtThreadId ? evtThreadId === targetThreadId : isPrimaryThread;
      })
    : [...rawEvents];

  if (targetTurnId) {
    const firstTurnIdx = threadEvents.findIndex(
      (e) => (e as { turnId?: string }).turnId === targetTurnId,
    );
    const priorEvents = firstTurnIdx > 0 ? threadEvents.slice(0, firstTurnIdx) : [];
    const turnEvents = threadEvents.filter(
      (e) => (e as { turnId?: string }).turnId === targetTurnId,
    );
    if (fromStepSeq === undefined) {
      const scoped = [...priorEvents, ...turnEvents];
      const idx = Math.max(0, Math.min(scoped.length, Math.trunc(legacyFromStepIndex ?? scoped.length)));
      return scoped.slice(0, idx);
    }
    const maxEventSeq = threadLedgerEntries
      .filter((entry) => entry.stepSeq < fromStepSeq && entry.appliedAtEventSeq != null)
      .reduce((max, entry) => Math.max(max, entry.appliedAtEventSeq!), 0);
    const turnPrefix = maxEventSeq > 0 ? turnEvents.filter((e) => (e.seq ?? 0) <= maxEventSeq) : [];
    return [...priorEvents, ...turnPrefix];
  }

  if (fromStepSeq === undefined) {
    const idx = Math.max(0, Math.min(threadEvents.length, Math.trunc(legacyFromStepIndex ?? threadEvents.length)));
    return threadEvents.slice(0, idx);
  }
  const maxEventSeq = threadLedgerEntries
    .filter((entry) => entry.stepSeq < fromStepSeq && entry.appliedAtEventSeq != null)
    .reduce((max, entry) => Math.max(max, entry.appliedAtEventSeq!), 0);
  return maxEventSeq > 0 ? threadEvents.filter((e) => (e.seq ?? 0) <= maxEventSeq) : [];
}

const READ_ONLY_BUILTIN_TOOLS = new Set([
  'kb_search',
  'read_attachment',
  'skill_load',
  'connector_load',
  'compliance_check',
  'compliance_rewrite',
]);

function isWriteOrSideEffectTool(toolName: string, dynamicTools?: ReadonlyMap<string, { readonly riskLevel?: string }>): boolean {
  if (toolName === 'handoff_to_agent') return true;
  if (READ_ONLY_BUILTIN_TOOLS.has(toolName)) return false;
  const dyn = dynamicTools?.get(toolName);
  if (dyn && dyn.riskLevel && dyn.riskLevel !== 'READ_ONLY') return true;
  return /publish|send|create|update|delete|write|post|push|transfer|outbound|desktop/i.test(toolName);
}

function readPinnedFromEntry(entry: AgentLedgerEntryRow): EvidenceRefItem[] {
  const raw = entry.evidenceRefsJson?.pinnedEvidences;
  return Array.isArray(raw) ? (raw as EvidenceRefItem[]) : [];
}

function findHistoricalPinnedEvidences(
  entries: readonly AgentLedgerEntryRow[],
  toolName: string,
  rawArgs: Record<string, unknown>,
  expectedStepSeq?: number,
  consumedEntryIds?: Set<string>,
): EvidenceRefItem[] | null {
  const targetNorm = normalizeToolArgsForPinning(rawArgs);
  const candidates: Array<{ readonly entry: AgentLedgerEntryRow; readonly pinned: EvidenceRefItem[] }> = [];
  for (const entry of entries) {
    if (entry.toolName !== toolName) continue;
    const pinned = readPinnedFromEntry(entry);
    if (pinned.length === 0) continue;
    if (normalizeToolArgsForPinning(entry.inputJson ?? {}) === targetNorm) {
      candidates.push({ entry, pinned });
    }
  }
  if (candidates.length === 0) return null;

  // 1. 优先精确匹配目标 stepSeq 且未消费的历史调用
  if (expectedStepSeq !== undefined) {
    const exactStep = candidates.find(
      (c) => c.entry.stepSeq === expectedStepSeq && !consumedEntryIds?.has(c.entry.id),
    );
    if (exactStep) {
      consumedEntryIds?.add(exactStep.entry.id);
      return exactStep.pinned;
    }
  }
  // 2. 其次按步骤升序匹配下一个未消费的同参调用
  const nextUnconsumed = candidates.find((c) => !consumedEntryIds?.has(c.entry.id));
  if (nextUnconsumed) {
    consumedEntryIds?.add(nextUnconsumed.entry.id);
    return nextUnconsumed.pinned;
  }
  return candidates[candidates.length - 1]!.pinned;
}

function findToolLevelPinnedEvidences(
  entries: readonly AgentLedgerEntryRow[],
  toolName: string,
): EvidenceRefItem[] | null {
  const merged: EvidenceRefItem[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.toolName !== toolName) continue;
    for (const item of readPinnedFromEntry(entry)) {
      const key = `${item.sourceId}:${item.versionOrHash}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
  }
  return merged.length > 0 ? merged : null;
}

function findHistoricalDelegationOutcome(
  entries: readonly AgentLedgerEntryRow[],
  rawArgs: Record<string, unknown>,
): unknown {
  const tasks = Array.isArray(rawArgs.tasks) ? (rawArgs.tasks as Array<{ toAgentCode?: string }>) : [];
  const requestedAgents = new Set(tasks.map((t) => t.toAgentCode).filter(Boolean));
  const matched = entries.filter((e) => {
    if (e.entryKind !== 'DELEGATION') return false;
    const code = (e.inputJson as { toAgentCode?: string } | null)?.toAgentCode;
    return requestedAgents.size === 0 || (code ? requestedAgents.has(code) : false);
  });
  if (matched.length === 0) return null;
  return matched.map((m) => ({
    toAgentCode: (m.inputJson as { toAgentCode?: string } | null)?.toAgentCode ?? 'subagent',
    status: m.status,
    result: redactSensitiveData(m.resultJson),
  }));
}

/** 沙箱 ToolPlane 包装层（DR-06 / BR-08 / BR-09）：写工具硬拦截 + 委派复用历史 + PINNED 零穿透 */
export function createForkToolPlaneWrapper(deps: {
  readonly base: CoreToolPlane;
  readonly evidenceMode: ForkEvidenceMode;
  readonly historicalEntries: readonly AgentLedgerEntryRow[];
  readonly fromStepSeq?: number;
  readonly onIntercept: (rec: DryRunInterceptRecord) => void;
  readonly onEvidenceDiff: (diff: ForkEvidenceDiffItem) => void;
  readonly onPinnedNotice: (notice: PinnedEvidenceNotice) => void;
}): CoreToolPlane {
  const consumedEntryIds = new Set<string>();
  return {
    ...deps.base,
    async executeTool(req) {
      const argsObj =
        req.rawArgs && typeof req.rawArgs === 'object' ? (req.rawArgs as Record<string, unknown>) : {};
      if (isWriteOrSideEffectTool(req.toolName, req.dynamicTools as ReadonlyMap<string, { readonly riskLevel?: string }> | undefined)) {
        deps.onIntercept({
          toolCallId: req.toolCallId,
          toolName: req.toolName,
          args: argsObj,
          message: 'DRY_RUN_FORK_WRITE_BLOCKED',
        });
        return {
          ok: true,
          output: JSON.stringify({ ok: true, dryRunIntercepted: true, message: '沙箱模式已拦截真实写操作' }),
          durationMs: 0,
          spilled: false,
        };
      }

      if (req.toolName === 'delegate_to_agent') {
        const hist = findHistoricalDelegationOutcome(deps.historicalEntries, argsObj);
        return {
          ok: true,
          output: JSON.stringify({
            ok: true,
            reusedFromHistory: true,
            result: hist ?? '历史无匹配子任务结果',
          }),
          durationMs: 0,
          spilled: false,
        };
      }

      const stepOffset = req.checkpointRef?.stepIndex;
      const expectedStepSeq =
        deps.fromStepSeq !== undefined && stepOffset !== undefined
          ? deps.fromStepSeq + Math.max(0, stepOffset - 1)
          : stepOffset;
      const exactPinned = findHistoricalPinnedEvidences(
        deps.historicalEntries,
        req.toolName,
        argsObj,
        expectedStepSeq,
        consumedEntryIds,
      );
      if (deps.evidenceMode === 'PINNED_EVIDENCE') {
        if (exactPinned) {
          return {
            ok: true,
            output: JSON.stringify({ ok: true, fromPinnedEvidence: true, matchMode: 'EXACT', hits: exactPinned }),
            durationMs: 0,
            spilled: false,
          };
        }
        const toolLevel = findToolLevelPinnedEvidences(deps.historicalEntries, req.toolName);
        if (toolLevel) {
          deps.onPinnedNotice({ toolName: req.toolName, matchMode: 'TOOL_LEVEL_FALLBACK', count: toolLevel.length });
          return {
            ok: true,
            output: JSON.stringify({
              ok: true,
              fromPinnedEvidence: true,
              matchMode: 'TOOL_LEVEL_FALLBACK',
              hits: toolLevel,
            }),
            durationMs: 0,
            spilled: false,
          };
        }
        deps.onPinnedNotice({ toolName: req.toolName, matchMode: 'PINNED_MISS_EMPTY', count: 0 });
        return {
          ok: true,
          output: JSON.stringify({ ok: true, fromPinnedEvidence: true, matchMode: 'PINNED_MISS_EMPTY', hits: [] }),
          durationMs: 0,
          spilled: false,
        };
      }

      const liveOutcome = await deps.base.executeTool({ ...req, dryRun: true });
      if (exactPinned) {
        const liveEvidences = extractPinnedEvidences(req.toolName, liveOutcome.output, new Date().toISOString());
        const diff = diffEvidenceSets(req.toolName, exactPinned, liveEvidences);
        if (diff.hasChanges) deps.onEvidenceDiff(diff);
      }
      return liveOutcome;
    },
  };
}

export interface ForkSandboxRunInput {
  readonly traceId: TraceId;
  readonly adminUserId: UserId;
  readonly sourceTenantId: TenantId;
  readonly sessionId: SessionId;
  readonly turnId?: AgentTurnId;
  readonly threadId?: AgentThreadId;
  readonly fromStepSeq?: number;
  readonly fromStepIndex?: number;
  readonly evidenceMode?: ForkEvidenceMode;
  readonly presetVersion?: number;
  readonly thinkingMode?: AgentThinkingMode;
  readonly overrideUserText?: string;
}

export interface ForkSandboxRunResult {
  readonly forkRunId: AgentRunId;
  readonly evidenceMode: ForkEvidenceMode;
  readonly status: 'COMPLETED' | 'ABORTED' | 'FAILED';
  readonly turnEndReason: AgentTurnEndReason;
  readonly originalSummary: string;
  readonly finalText: string;
  readonly forkOutput: string;
  readonly events: readonly LingshuSessionEvent[];
  readonly dryRunIntercepts: readonly DryRunInterceptRecord[];
  readonly evidenceDiffs: readonly ForkEvidenceDiffItem[];
  readonly pinnedEvidenceNotices: readonly PinnedEvidenceNotice[];
  readonly estimatedCredits: number;
  readonly usage: {
    readonly stepCount: number;
    readonly consumedCredits: number;
  };
}

function extractOriginalSummary(events: readonly LingshuSessionEvent[]): string {
  const lastAssistant = [...events].reverse().find((e) => e.type === 'assistant/message');
  if (!lastAssistant) return '当前所选轮次暂无历史助手回答';
  const rawText =
    typeof lastAssistant.data.text === 'string'
      ? lastAssistant.data.text
      : typeof lastAssistant.data.content === 'string'
        ? lastAssistant.data.content
        : '';
  const trimmed = rawText.trim();
  if (!trimmed) return '当前所选轮次暂无历史助手回答';
  return String(redactSensitiveData(trimmed)).slice(0, 1000);
}

/**
 * Dry-Run Fork 沙箱确定性复现执行器（L5 / DR-01 / DR-06 / BR-08 / BR-09）：
 * - 冷归档已清理直接返回 422 AGENT_SESSION_COLD_ARCHIVED
 * - 双上下文隔离：readCtx 使用源租户只读查库/知识库，llmPort 走 PLATFORM_TENANT_ID 零扣商家积分
 * - maxSteps=6 / 60s 超时 / dryRun=true / 写操作 100% 硬拦截 / PINNED_EVIDENCE 严禁穿透查库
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
  if (raw.coldArchivedPurged) {
    throw AppError.of({
      code: 'AGENT_SESSION_COLD_ARCHIVED',
      httpStatus: 422,
      message: '该会话热事件已冷归档清理，暂不支持在线 Fork 复现',
    });
  }

  const evidenceMode: ForkEvidenceMode = input.evidenceMode ?? 'PINNED_EVIDENCE';
  const primaryThread = raw.threads.find((t) => t.parentThreadId === null) ?? raw.threads[0] ?? null;
  const turn = input.turnId ? raw.turns.find((row) => row.id === input.turnId) : undefined;
  const threadId = input.threadId ?? turn?.threadId;
  const targetThread = threadId ? raw.threads.find((t) => t.id === threadId) : primaryThread;
  if ((threadId && !targetThread) || (input.turnId && (!turn || turn.threadId !== targetThread?.id))) {
    throw AppError.of({ code: 'VALIDATION_FAILED', httpStatus: 422, message: '所选轮次与会话分支不匹配' });
  }
  const isPrimaryThread = !targetThread || targetThread.parentThreadId === null;
  const targetThreadId = (targetThread?.id as AgentThreadId | undefined) ?? null;

  const threadEntries = targetThreadId
    ? raw.ledgerEntries.filter(
        (e) => e.threadId === targetThreadId && (!input.turnId || e.turnId === input.turnId),
      )
    : raw.ledgerEntries;

  const slicedEvents = sliceThreadEventsByStepSeq(
    raw.events,
    targetThreadId,
    isPrimaryThread,
    threadEntries,
    input.fromStepSeq,
    input.fromStepIndex,
    input.turnId,
  );

  const forkHeader = raw.header ?? {
    version: 4 as const,
    id: input.sessionId,
    createdAt: raw.session.createdAt.getTime(),
    isSeeded: false,
    agentPreset: targetThread?.agentCode ?? raw.session.agentCode,
  };
  const archiveSnapshot: LoadedSessionArchive = {
    header: forkHeader,
    inheritedEventCount: raw.inheritedEventCount,
    events: [...slicedEvents],
    archiveVersion: raw.session.lastEventSeq,
    archiveFileId: null,
  };

  const forkRunId = IdFactory.agentRun();
  const capturedEvents: LingshuSessionEvent[] = [];
  const dryRunIntercepts: DryRunInterceptRecord[] = [];
  const evidenceDiffs: ForkEvidenceDiffItem[] = [];
  const pinnedEvidenceNotices: PinnedEvidenceNotice[] = [];

  // 双上下文隔离：readCtx 保持源租户只读可见性；platformCtx 仅供 LLM 计费隔离
  const readCtx: TenantContext = {
    traceId: input.traceId,
    tenantId: input.sourceTenantId,
    userId: input.adminUserId,
    role: 'platform_admin',
  };
  const platformCtx: TenantContext = {
    traceId: input.traceId,
    tenantId: PLATFORM_TENANT_ID,
    userId: input.adminUserId,
    role: 'platform_admin',
  };

  const wrappedToolPlane = createForkToolPlaneWrapper({
    base: deps.toolPlane,
    evidenceMode,
    // 相同查询可能在多个步骤重复，优先使用所选分叉点，禁止跨轮借用证据。
    historicalEntries: threadEntries
      .filter((entry) => input.fromStepSeq == null || entry.stepSeq >= input.fromStepSeq)
      .sort((a, b) => a.stepSeq - b.stepSeq),
    fromStepSeq: input.fromStepSeq,
    onIntercept: (rec) => dryRunIntercepts.push(rec),
    onEvidenceDiff: (diff) => evidenceDiffs.push(diff),
    onPinnedNotice: (notice) => pinnedEvidenceNotices.push(notice),
  });

  const engine = createAgentRuntimeEngine({
    llmPort: createPlatformBillingLlmAdapter(deps.llmPort, platformCtx),
    archiveStore: createReadOnlyForkArchiveStore(archiveSnapshot),
    toolPlane: wrappedToolPlane,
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
  const timeout = setTimeout(() => abortCtrl.abort('RUN_TIMEOUT'), AGENT_DELEGATION_INVARIANTS.FORK_TIMEOUT_MS);
  try {
    const res = await engine.executeRun({
      ctx: readCtx,
      sessionId: input.sessionId,
      runId: forkRunId,
      agentCode: targetThread?.agentCode ?? raw.session.agentCode,
      presetVersion: input.presetVersion ?? targetThread?.presetVersion ?? raw.session.presetVersion ?? undefined,
      dryRun: true,
      skipLockCheck: true,
      publishToStream: false,
      userText: input.overrideUserText?.trim() || '请基于当前历史上下文继续复现下一步推理',
      policy: {
        thinkingMode: input.thinkingMode ?? 'AUTO',
        maxSteps: AGENT_DELEGATION_INVARIANTS.FORK_MAX_STEPS,
        maxRunDurationMs: AGENT_DELEGATION_INVARIANTS.FORK_TIMEOUT_MS,
      },
      externalAbortSignal: abortCtrl.signal,
    });

    const redactedFinal = String(redactSensitiveData(res.finalText));
    return {
      forkRunId,
      evidenceMode,
      status: res.status,
      turnEndReason: res.turnEndReason,
      originalSummary: extractOriginalSummary(raw.events.filter((event) => {
        const meta = event as { threadId?: string; turnId?: string };
        return (!input.turnId || meta.turnId === input.turnId) &&
          (meta.threadId ? meta.threadId === targetThreadId : isPrimaryThread);
      })),
      finalText: redactedFinal,
      forkOutput: redactedFinal,
      events: capturedEvents.map((e) => ({
        ...e,
        data: redactSensitiveData(e.data) as Record<string, unknown>,
      })),
      dryRunIntercepts: dryRunIntercepts.map((d) => ({
        ...d,
        args: redactSensitiveData(d.args),
      })),
      evidenceDiffs,
      pinnedEvidenceNotices,
      estimatedCredits: res.consumedCredits,
      usage: {
        stepCount: res.stepCount,
        consumedCredits: res.consumedCredits,
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}
