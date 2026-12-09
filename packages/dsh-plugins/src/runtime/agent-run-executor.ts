import { Context } from '@deepseek-ai/cordis';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentRunRepository,
  agentSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { ChatMessage, ChatToolCall, ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  resolveHarnessRunPolicy,
  type AgentAbortTiming,
  type AgentRunId,
  type AgentTurnEndReason,
  type FileId,
  type HandoffPacket,
  type HarnessRunPolicyInput,
  type Logger,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { RedisAgentCoordinator } from '../coordination/redis-agent-coordinator.js';
import { compactHistoryIfNeeded } from '../context/compaction.js';
import { assembleFiveLayerMessages, formatShanghaiNowIso } from '../context/five-layer-assembler.js';
import { createDualChannelOutputPipeline, type StreamEmitter } from '../output/dual-channel-output.js';
import {
  projectHistoryToChatMessages,
  type LingshuSessionEvent,
} from '../persistence/session-archive-codec.js';
import type { SessionPgCosStore } from '../persistence/session-pg-cos.js';
import { HarnessGuardTracker } from '../plugins/harness-guard.js';
import { createRunTenantScope } from '../plugins/tenant-context.plugin.js';
import {
  createDefaultPresetResolverPort,
  createNoopMemorySlotPort,
  createNoopSkillCatalogPort,
  DEFAULT_PLATFORM_BASELINE_PROMPT,
  type AgentSessionLauncherPort,
  type MemorySlotPort,
  type PresetResolverPort,
  type SkillCatalogPort,
} from '../ports/extension-ports.js';
import type { ToolPlane } from '../tools/tool-plane.js';
import { buildImmediateSessionTitle, scheduleAsyncSemanticTitle } from './async-title.js';

export interface ExecuteAgentRunInput {
  readonly ctx: TenantContext;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly agentCode?: string;
  readonly userText: string;
  readonly fileIds?: readonly FileId[];
  readonly policy?: HarnessRunPolicyInput;
  readonly streamTtlSeconds?: number;
  readonly streamMaxLen?: number;
  readonly publishToStream?: boolean;
  readonly skipLockCheck?: boolean;
  readonly externalAbortSignal?: AbortSignal;
  readonly handoffPacket?: HandoffPacket;
}

export interface ExecuteAgentRunResult {
  readonly runId: AgentRunId;
  readonly sessionId: SessionId;
  readonly status: 'COMPLETED' | 'ABORTED' | 'FAILED';
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
  readonly finalText: string;
  readonly consumedCredits: number;
  readonly stepCount: number;
  readonly stablePrefixHash: string;
}

export interface AgentRunExecutorDeps {
  readonly rootCtx?: Context;
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
  readonly complianceGuard: ComplianceGuardService;
  readonly fileQueryPort: FileQueryPort;
  readonly sessionStore: SessionPgCosStore;
  readonly coordinator: RedisAgentCoordinator;
  readonly toolPlane: ToolPlane;
  readonly presetResolver?: PresetResolverPort;
  readonly skillCatalog?: SkillCatalogPort;
  readonly memorySlot?: MemorySlotPort;
  readonly logger: Logger;
}

function createNoopStreamEmitter(): StreamEmitter {
  return {
    async emitThinking() {},
    async emitText() {},
    async emitA2ui() {},
    async emitComplianceAnnotate() {},
  };
}

/** 提取脱敏交接简报事件负载（不落盘原始敏感聊天记录） */
function buildHandoffSeedEventData(packet: HandoffPacket): Record<string, unknown> {
  return {
    handoffId: packet.handoffId,
    type: packet.type,
    rootTraceId: packet.rootTraceId,
    hopCount: packet.hopCount,
    fromAgentCode: packet.routing.fromAgentCode,
    toAgentCode: packet.routing.toAgentCode,
    priority: packet.routing.priority,
    goal: packet.brief.goal,
    factsSummary: packet.brief.factsSummary,
    constraints: packet.brief.constraints,
    expectedDeliverable: packet.brief.expectedDeliverable,
    ...(packet.refs.leadIds?.length ? { leadIds: packet.refs.leadIds } : {}),
  };
}

/** 构造注入首轮模型输入的脱敏交接简报前缀 */
function formatHandoffSeedPrefix(packet: HandoffPacket): string {
  const lines = [
    `[跨员工交接简报 handoffId=${packet.handoffId} from=${packet.routing.fromAgentCode} to=${packet.routing.toAgentCode}]`,
    `目标：${packet.brief.goal}`,
    `事实摘要：${packet.brief.factsSummary}`,
    `期望产出：${packet.brief.expectedDeliverable}`,
  ];
  if (packet.brief.constraints.length > 0) {
    lines.push(`约束条件：${packet.brief.constraints.join('；')}`);
  }
  if (packet.refs.leadIds?.length) {
    lines.push(`关联线索：${packet.refs.leadIds.join(', ')}`);
  }
  return lines.join('\n');
}

/**
 * 核心 DSH Agent Run 执行器：
 * 1. 基于 Cordis + @deepseek-ai/dsh-scope 派生单 Run 多租户隔离作用域；
 * 2. 5 层 Cache-Friendly 上下文装配 + 2 级 Compaction；
 * 3. 多步 LLM Stream + Tool Plane 治理循环 + 4 重 Harness Guard 熔断；
 * 4. 步骤级 COS 检查点归档 + 双通道合规输出 + 4 维观测指标落库 + 首轮异步语义标题。
 */
export function createAgentRunExecutor(deps: AgentRunExecutorDeps) {
  const rootCtx = deps.rootCtx ?? new Context();
  const presetResolver = deps.presetResolver ?? createDefaultPresetResolverPort();
  const skillCatalog = deps.skillCatalog ?? createNoopSkillCatalogPort();
  const memorySlot = deps.memorySlot ?? createNoopMemorySlotPort();

  async function resolveAttachments(ctx: TenantContext, fileIds: readonly FileId[]) {
    const userImages: Array<{ imageUrl: string; mimeType: string }> = [];
    const documentAttachments: Array<{ fileId: string; fileName: string; mimeType: string }> = [];
    for (const fid of fileIds) {
      const info = await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fid);
      if (info.mimeType.startsWith('image/')) {
        const signed = await deps.fileQueryPort.getSignedReadUrl(ctx.tenantId, fid, 300);
        userImages.push({ imageUrl: signed.url, mimeType: info.mimeType });
      } else {
        documentAttachments.push({
          fileId: info.fileId,
          fileName: info.originalFileName,
          mimeType: info.mimeType,
        });
      }
    }
    return { userImages, documentAttachments };
  }

  async function executeRun(input: ExecuteAgentRunInput): Promise<ExecuteAgentRunResult> {
    const startedAtMs = Date.now();
    const policy = resolveHarnessRunPolicy(input.policy);
    const agentCode = input.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
    const streamTtl = input.streamTtlSeconds ?? 900;
    const streamMaxLen = input.streamMaxLen ?? 2000;
    const publishToStream = input.publishToStream ?? true;

    const scopeBinding = createRunTenantScope(rootCtx, {
      tenantContext: input.ctx,
      runId: input.runId,
      policy,
      parentSignal: input.externalAbortSignal,
    });
    const guard = new HarnessGuardTracker(policy);

    // 整轮超时定时器（受系统硬天花板钳制）
    const runTimeoutTimer = setTimeout(() => {
      scopeBinding.abortController.abort('RUN_TIMEOUT');
    }, policy.maxRunDurationMs);

    // Watchdog 每 10s 续期写锁、并发槽、Stream TTL 并轮询 Cancel Key 兜底
    let userAbortRequested = false;
    const isUserAborted = () =>
      userAbortRequested || scopeBinding.abortController.signal.reason === 'USER_ABORTED';
    const watchdogTimer = setInterval(() => {
      void (async () => {
        try {
          if (await deps.coordinator.isCancelled(input.ctx.tenantId, input.runId)) {
            userAbortRequested = true;
            scopeBinding.abortController.abort('USER_ABORTED');
            return;
          }
          if (!input.skipLockCheck) {
            await deps.coordinator.renewLockAndSlot({
              tenantId: input.ctx.tenantId,
              sessionId: input.sessionId,
              runId: input.runId,
            });
          }
          if (publishToStream) {
            await deps.coordinator.refreshStreamTtl(input.ctx.tenantId, input.runId, streamTtl);
          }
        } catch (err) {
          deps.logger.warn(
            { err, traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, runId: input.runId },
            'Agent Run Watchdog 续期/取消检查异常',
          );
        }
      })();
    }, AGENT_KERNEL_INVARIANTS.SESSION_LOCK_RENEW_INTERVAL_MS);

    const emitStream = async (
      event:
        | { readonly event: 'step.update'; readonly data: { step: string; status: 'running' | 'done'; summary?: string } }
        | { readonly event: 'thinking.delta'; readonly data: { delta: string } }
        | { readonly event: 'text.delta'; readonly data: { delta: string } }
        | { readonly event: 'a2ui.surface'; readonly data: unknown }
        | { readonly event: 'compliance.annotate'; readonly data: unknown },
    ) => {
      if (!publishToStream) return;
      await deps.coordinator.appendStreamEvent({
        tenantId: input.ctx.tenantId,
        runId: input.runId,
        event,
        maxLen: streamMaxLen,
        ttlSeconds: streamTtl,
      });
    };

    const emitter: StreamEmitter = publishToStream
      ? {
          emitThinking: (delta) => emitStream({ event: 'thinking.delta', data: { delta } }),
          emitText: (delta) => emitStream({ event: 'text.delta', data: { delta } }),
          emitA2ui: (message) => emitStream({ event: 'a2ui.surface', data: message }),
          emitComplianceAnnotate: (annotations) =>
            emitStream({ event: 'compliance.annotate', data: { annotations } }),
        }
      : createNoopStreamEmitter();

    let ttftMs: number | null = null;
    let firstStepMs: number | null = null;
    let toolCallCount = 0;
    let toolSuccessCount = 0;
    let toolErrorCount = 0;
    let toolTotalMs = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheHitTokens = 0;
    let turnEndReason: AgentTurnEndReason = 'COMPLETED';
    let abortTiming: AgentAbortTiming | null = null;
    let errorCode: string | null = null;
    let finalPlainText = '';
    let stablePrefixHash = '';

    try {
      // 检查入口是否已收到主动取消
      if (await deps.coordinator.isCancelled(input.ctx.tenantId, input.runId)) {
        userAbortRequested = true;
        scopeBinding.abortController.abort('USER_ABORTED');
      }

      const loaded = await deps.sessionStore.loadSessionArchive(input.ctx.tenantId, input.sessionId);
      let archiveVersion = loaded.archiveVersion;
      const events: LingshuSessionEvent[] = [...loaded.events];
      const pushEvent = (
        type: LingshuSessionEvent['type'],
        data: Record<string, unknown>,
        extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
      ) => {
        events.push({
          type,
          seq: events.length,
          time: Date.now(),
          data,
          ...(extra?.ignorable ? { ignorable: true } : {}),
          ...(extra?.surfaceOp ? { surfaceOp: extra.surfaceOp } : {}),
        });
      };

      const turnStartIndex = events.length;
      pushEvent('turn/start', { runId: input.runId, agentCode, thinkingMode: policy.thinkingMode });
      if (input.handoffPacket) {
        pushEvent(
          'plugin:lingshu/handoff-seed',
          buildHandoffSeedEventData(input.handoffPacket),
          { ignorable: true },
        );
      }
      pushEvent(
        'user/message',
        { text: input.userText, ...(input.fileIds?.length ? { fileIds: input.fileIds } : {}) },
        { surfaceOp: 'append' },
      );

      // 装配前 3 层与历史对话
      const [preset, skillSummary, memorySummary, attachments] = await Promise.all([
        presetResolver.resolve(input.ctx, agentCode),
        skillCatalog.buildCatalogSummary(input.ctx, agentCode),
        memorySlot.buildMemorySummary(input.ctx, agentCode),
        resolveAttachments(input.ctx, input.fileIds ?? []),
      ]);

      const rawHistory = projectHistoryToChatMessages(loaded.events);
      const compacted = await compactHistoryIfNeeded({
        ctx: input.ctx,
        modelRuntime: deps.modelRuntime,
        historyMessages: rawHistory,
        idempotencyKey: `compact:${input.runId}`,
        logger: deps.logger,
      });
      if (compacted.compacted && compacted.summaryText) {
        pushEvent('compaction/summary', { summary: compacted.summaryText });
      }

      const effectiveUserText = input.handoffPacket
        ? `${formatHandoffSeedPrefix(input.handoffPacket)}\n\n${input.userText}`
        : input.userText;

      const availableTools = deps.toolPlane.getChatToolDefinitions(preset.allowedTools);
      const assembled = assembleFiveLayerMessages({
        platformBaselinePrompt: DEFAULT_PLATFORM_BASELINE_PROMPT,
        presetPrompt: preset.prompt,
        toolDefinitions: availableTools,
        skillCatalogSummary: skillSummary,
        tenantProfileSummary: `租户ID=${input.ctx.tenantId}`,
        memorySlotSummary: memorySummary,
        historyMessages: compacted.messages,
        shanghaiNowIso: formatShanghaiNowIso(),
        storeRuntimeHint: input.ctx.storeId ? `门店ID=${input.ctx.storeId}` : undefined,
        documentAttachments: attachments.documentAttachments,
        userText: effectiveUserText,
        userImages: attachments.userImages,
      });
      stablePrefixHash = assembled.stablePrefixHash;

      const loopMessages: ChatMessage[] = [...assembled.messages];
      const outputPipeline = createDualChannelOutputPipeline({
        ctx: input.ctx,
        mode: policy.outputComplianceMode,
        complianceGuard: deps.complianceGuard,
        emitter,
        logger: deps.logger,
      });

      // 多步 Agent Loop
      while (true) {
        if (scopeBinding.abortController.signal.aborted) {
          const abortedByUser = isUserAborted();
          turnEndReason = abortedByUser ? 'USER_ABORTED' : 'TIMEOUT';
          if (abortedByUser) abortTiming = guard.currentAbortTiming();
          break;
        }

        const preStepStop = guard.checkBeforeStep();
        if (preStepStop) {
          turnEndReason = preStepStop;
          break;
        }
        const currentStep = guard.summary().stepCount;
        if (firstStepMs === null) {
          firstStepMs = Date.now() - startedAtMs;
        }
        await emitStream({
          event: 'step.update',
          data: { step: `step_${currentStep}`, status: 'running', summary: '正在思考与规划' },
        });
        pushEvent('step/start', { step: currentStep });

        let stepText = '';
        let stepThinking = '';
        const stepToolCalls: ChatToolCall[] = [];
        let stepCredits = 0;

        try {
          const stream = deps.modelRuntime.chat.stream(input.ctx, {
            target: { mode: 'profile', profileKey: 'chat.default' },
            idempotencyKey: `${input.runId}:step:${currentStep}`,
            messages: loopMessages,
            tools: assembled.sortedTools,
            ...(policy.thinkingMode === 'DEEP' ? { reasoningEffort: 'high' as const } : {}),
            signal: scopeBinding.abortController.signal,
          });

          for await (const chunk of stream) {
            if (chunk.type === 'reasoning-delta') {
              if (ttftMs === null) ttftMs = Date.now() - startedAtMs;
              guard.markFirstToken();
              stepThinking += chunk.delta;
              await emitter.emitThinking(chunk.delta);
            } else if (chunk.type === 'text-delta') {
              if (ttftMs === null) ttftMs = Date.now() - startedAtMs;
              guard.markFirstToken();
              stepText += chunk.delta;
              await outputPipeline.pushModelText(chunk.delta);
            } else if (chunk.type === 'tool-call') {
              stepToolCalls.push(chunk.toolCall);
            } else if (chunk.type === 'finish') {
              inputTokens += chunk.meta.usage.inputUncachedTokens + chunk.meta.usage.inputCachedTokens;
              outputTokens += chunk.meta.usage.outputTokens;
              cacheHitTokens += chunk.meta.usage.inputCachedTokens;
              stepCredits = chunk.meta.chargedPoints;
              guard.recordStepCredits(stepCredits, false);
            }
          }
        } catch (err) {
          if (scopeBinding.abortController.signal.aborted) {
            const abortedByUser = isUserAborted();
            turnEndReason = abortedByUser ? 'USER_ABORTED' : 'TIMEOUT';
            if (abortedByUser) abortTiming = guard.currentAbortTiming();
            guard.recordStepCredits(0, true);
            break;
          }
          turnEndReason = 'MODEL_ERROR';
          errorCode = 'MODEL_PROVIDER_UNAVAILABLE';
          deps.logger.error(
            { err, traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, runId: input.runId },
            'Agent Run 调用 979 模型推理失败',
          );
          break;
        }

        if (scopeBinding.abortController.signal.aborted) {
          const abortedByUser = isUserAborted();
          turnEndReason = abortedByUser ? 'USER_ABORTED' : 'TIMEOUT';
          if (abortedByUser) abortTiming = guard.currentAbortTiming();
          guard.recordStepCredits(0, true);
          break;
        }

        pushEvent(
          'assistant/message',
          {
            text: stepText,
            ...(stepThinking ? { thinking: stepThinking } : {}),
            ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
          },
          { surfaceOp: 'append' },
        );
        loopMessages.push({
          role: 'assistant',
          content: stepText,
          ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
        });

        // 无工具调用：本轮推理完成
        if (stepToolCalls.length === 0) {
          pushEvent('step/end', { step: currentStep, toolCount: 0 });
          await emitStream({
            event: 'step.update',
            data: { step: `step_${currentStep}`, status: 'done' },
          });
          turnEndReason = 'COMPLETED';
          break;
        }

        // 执行工具调用阶段
        guard.enterToolPhase();
        let circuitBroken: AgentTurnEndReason | null = null;

        for (const tc of stepToolCalls) {
          if (scopeBinding.abortController.signal.aborted) {
            const abortedByUser = isUserAborted();
            circuitBroken = abortedByUser ? 'USER_ABORTED' : 'TIMEOUT';
            if (abortedByUser) abortTiming = guard.currentAbortTiming();
            break;
          }

          const loopStop = guard.checkAndRecordToolCall(tc.toolName, tc.args);
          if (loopStop) {
            circuitBroken = loopStop;
            break;
          }

          pushEvent('tool/call', { toolCallId: tc.toolCallId, toolName: tc.toolName });
          await emitStream({
            event: 'step.update',
            data: { step: `tool_${tc.toolName}`, status: 'running', summary: `正在调用 ${tc.toolName}` },
          });

          const outcome = await deps.toolPlane.executeTool({
            ctx: input.ctx,
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            rawArgs: tc.args,
            runSignal: scopeBinding.abortController.signal,
          });

          // 整轮中止期间工具返回 AbortError 不计入工具失败，且立即跳出以保留 DURING_TOOL 中止时机
          if (scopeBinding.abortController.signal.aborted) {
            const abortedByUser = isUserAborted();
            circuitBroken = abortedByUser ? 'USER_ABORTED' : 'TIMEOUT';
            if (abortedByUser) abortTiming = guard.currentAbortTiming();
            break;
          }

          toolCallCount += 1;
          toolTotalMs += outcome.durationMs;
          if (outcome.ok) toolSuccessCount += 1;
          else toolErrorCount += 1;

          pushEvent(
            'tool/result',
            {
              toolCallId: tc.toolCallId,
              toolName: tc.toolName,
              ok: outcome.ok,
              output: outcome.output,
              ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
            },
            { surfaceOp: 'append' },
          );
          loopMessages.push({
            role: 'tool',
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            content: outcome.output,
          });
          await emitStream({
            event: 'step.update',
            data: { step: `tool_${tc.toolName}`, status: 'done' },
          });

          const failStop = guard.recordToolOutcome(outcome.ok);
          if (failStop) {
            circuitBroken = failStop;
            break;
          }
        }

        // 步骤级检查点保底落盘 COS，防止中途崩溃/中止丢失已完工具结果
        const cp = await deps.sessionStore.saveSessionCheckpoint(input.ctx, {
          sessionId: input.sessionId,
          runId: input.runId,
          header: loaded.header,
          inheritedEventCount: loaded.inheritedEventCount,
          events,
          expectedVersion: archiveVersion,
          skipLockCheck: input.skipLockCheck,
        });
        if (cp.saved) {
          archiveVersion = cp.nextVersion;
        }

        pushEvent('step/end', { step: currentStep, toolCount: stepToolCalls.length });
        if (circuitBroken) {
          turnEndReason = circuitBroken;
          break;
        }
        guard.enterStreamingPhase();
      }

      // 终态输出管线收尾（POST_AUDIT_ANNOTATE 下发 compliance.annotate / BUFFER_BEFORE_SEND 审改）
      if (turnEndReason === 'COMPLETED') {
        const finalized = await outputPipeline.finalize();
        finalPlainText = finalized.finalPlainText;
        // BUFFER_BEFORE_SEND 审改/兜底后必须同步回写本轮 assistant/message，防止 COS 归档泄露未审改违禁原文
        if (policy.outputComplianceMode === 'BUFFER_BEFORE_SEND') {
          let lastAssistantIdx = -1;
          for (let i = events.length - 1; i >= turnStartIndex; i -= 1) {
            if (events[i]!.type === 'assistant/message') {
              lastAssistantIdx = i;
              break;
            }
          }
          if (lastAssistantIdx >= 0) {
            for (let i = turnStartIndex; i < lastAssistantIdx; i += 1) {
              const evt = events[i]!;
              if (evt.type === 'assistant/message' && evt.data['text']) {
                events[i] = { ...evt, data: { ...evt.data, text: '' } };
              }
            }
            const lastEvt = events[lastAssistantIdx]!;
            events[lastAssistantIdx] = {
              ...lastEvt,
              data: { ...lastEvt.data, text: finalized.finalPlainText },
            };
          }
        }
        if (finalized.annotations.length > 0) {
          pushEvent(
            'plugin:lingshu/compliance-annotate',
            { annotations: finalized.annotations },
            { ignorable: true },
          );
        }
      } else {
        finalPlainText = outputPipeline.getAccumulatedPlainText();
        if (turnEndReason === 'USER_ABORTED' || turnEndReason === 'MODEL_ERROR' || turnEndReason === 'INTERNAL_ERROR') {
          guard.markRemainingAsWasted();
        }
      }

      pushEvent('turn/end', {
        runId: input.runId,
        turnEndReason,
        ...(abortTiming ? { abortTiming } : {}),
      });

      // 最终 COS 归档落盘
      await deps.sessionStore.saveSessionCheckpoint(input.ctx, {
        sessionId: input.sessionId,
        runId: input.runId,
        header: loaded.header,
        inheritedEventCount: loaded.inheritedEventCount,
        events,
        expectedVersion: archiveVersion,
        skipLockCheck: input.skipLockCheck,
      });

      const guardSummary = guard.summary();
      const totalDurationMs = Math.max(0, Date.now() - startedAtMs);
      const cacheHitRateBps =
        inputTokens > 0 ? Math.min(10_000, Math.round((cacheHitTokens * 10_000) / inputTokens)) : 0;
      const finalStatus: 'COMPLETED' | 'ABORTED' | 'FAILED' =
        turnEndReason === 'COMPLETED'
          ? 'COMPLETED'
          : turnEndReason === 'USER_ABORTED'
            ? 'ABORTED'
            : 'FAILED';

      await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
        agentRunRepository.completeRun(tx, input.ctx.tenantId, input.runId, {
          status: finalStatus,
          turnEndReason,
          abortTiming,
          stepCount: guardSummary.stepCount,
          ttftMs,
          firstStepMs,
          totalDurationMs,
          toolCallCount,
          toolSuccessCount,
          toolErrorCount,
          toolTotalMs,
          inputTokens,
          outputTokens,
          cacheHitTokens,
          cacheHitRateBps,
          consumedCredits: guardSummary.consumedCredits,
          wastedCredits: guardSummary.wastedCredits,
          wastedCreditRatioBps: guardSummary.wastedCreditRatioBps,
          errorCode,
        }),
      );

      // 首轮 COMPLETED 且仍为截断占位标题时触发异步语义标题（不阻塞 done 帧）
      if (finalStatus === 'COMPLETED' && loaded.events.length === 0 && finalPlainText) {
        scheduleAsyncSemanticTitle({
          db: deps.db,
          modelRuntime: deps.modelRuntime,
          ctx: input.ctx,
          sessionId: input.sessionId,
          userText: input.userText,
          assistantText: finalPlainText,
          logger: deps.logger,
        });
      }

      return {
        runId: input.runId,
        sessionId: input.sessionId,
        status: finalStatus,
        turnEndReason,
        abortTiming,
        finalText: finalPlainText,
        consumedCredits: guardSummary.consumedCredits,
        stepCount: guardSummary.stepCount,
        stablePrefixHash,
      };
    } catch (err) {
      deps.logger.error(
        { err, traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, runId: input.runId },
        'Agent Run 执行发生未预期异常',
      );
      const guardSummary = guard.summary();
      await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
        agentRunRepository.completeRun(tx, input.ctx.tenantId, input.runId, {
          status: 'FAILED',
          turnEndReason: 'INTERNAL_ERROR',
          abortTiming: null,
          stepCount: guardSummary.stepCount,
          ttftMs,
          firstStepMs,
          totalDurationMs: Math.max(0, Date.now() - startedAtMs),
          toolCallCount,
          toolSuccessCount,
          toolErrorCount,
          toolTotalMs,
          inputTokens,
          outputTokens,
          cacheHitTokens,
          cacheHitRateBps: 0,
          consumedCredits: guardSummary.consumedCredits,
          wastedCredits: guardSummary.consumedCredits,
          wastedCreditRatioBps: guardSummary.consumedCredits > 0 ? 10_000 : 0,
          errorCode: 'SYS_INTERNAL_ERROR',
        }),
      ).catch(() => {});

      return {
        runId: input.runId,
        sessionId: input.sessionId,
        status: 'FAILED',
        turnEndReason: 'INTERNAL_ERROR',
        abortTiming: null,
        finalText: finalPlainText,
        consumedCredits: guardSummary.consumedCredits,
        stepCount: guardSummary.stepCount,
        stablePrefixHash,
      };
    } finally {
      clearTimeout(runTimeoutTimer);
      clearInterval(watchdogTimer);
      scopeBinding.dispose();
    }
  }

  /** 无头后台唤醒端口实现（供 W2-6 Handoff / 私域 / job-worker 直接调用，遵守单写者锁与租户并发槽隔离） */
  const launcher: AgentSessionLauncherPort = {
    async launchHeadless(input) {
      const effectivePolicyInput: HarnessRunPolicyInput | undefined =
        input.handoffPacket && input.policy?.maxRunCredits === undefined
          ? {
              ...input.policy,
              maxRunCredits: Math.max(1, input.handoffPacket.governance.creditBudgetCap),
            }
          : input.policy;
      const policy = resolveHarnessRunPolicy(effectivePolicyInput);
      const agentCode = input.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      const sessionId = input.sessionId ?? IdFactory.session();
      const runId = IdFactory.agentRun();

      // 1. 申请会话单写者写锁（防止与在途商家对话或其他无头调用并发双写）
      const acquireRes = await deps.coordinator.acquireOrEnqueue({
        tenantId: input.ctx.tenantId,
        sessionId,
        candidateRunId: runId,
        policy: 'REJECT',
        payload: {
          idempotencyKey: `headless:${runId}`,
          triggeredBy: input.ctx.userId,
          traceId: input.ctx.traceId,
          content: input.userMessage,
          fileIds: input.fileIds ?? [],
          thinkingMode: policy.thinkingMode,
          enqueuedAtIso: new Date().toISOString(),
        },
      });
      if (acquireRes.outcome !== 'DISPATCH') {
        throw AppError.of({
          code: 'AGENT_SESSION_BUSY',
          httpStatus: 409,
          message: '目标会话当前有运行中的任务，无法发起无头唤醒',
        });
      }

      // 2. 申请租户级 ZSET 并发槽；槽满立即回滚写锁
      const concLimit =
        input.ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
      const slotAcquired = await deps.coordinator.acquireConcurrencySlot({
        tenantId: input.ctx.tenantId,
        runId,
        limit: concLimit,
      });
      if (!slotAcquired) {
        await deps.coordinator
          .finishOrDequeue({
            tenantId: input.ctx.tenantId,
            sessionId,
            currentRunId: runId,
            nextRunId: IdFactory.agentRun(),
            skipDequeue: true,
          })
          .catch(() => {});
        throw AppError.of({
          code: 'AGENT_CONCURRENCY_LIMITED',
          httpStatus: 429,
          message: `当前企业同时运行的 AI 对话已达套餐并发上限（${concLimit}），请稍候或升级套餐`,
          retryable: true,
          action: 'UPGRADE_PLAN',
        });
      }

      try {
        if (!input.sessionId) {
          await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
            agentSessionRepository.create(tx, input.ctx.tenantId, {
              id: sessionId,
              storeId: input.ctx.storeId ?? null,
              createdBy: input.ctx.userId,
              agentCode,
              title: buildImmediateSessionTitle(input.userMessage),
              visibilityScope: input.visibilityScope ?? 'STORE_SHARED',
              spawnSource: input.spawnSource,
              parentSessionId: input.lineage?.parentSessionId ?? null,
              rootSessionId: input.lineage?.rootSessionId ?? null,
              rootTraceId: input.lineage?.rootTraceId ?? null,
              handoffId: input.lineage?.handoffId ?? input.handoffPacket?.handoffId ?? null,
              leadId: input.lineage?.leadId ?? input.handoffPacket?.refs.leadIds?.[0] ?? null,
              inheritedEventCount: input.lineage?.inheritedEventCount ?? 0,
            }),
          );
        }

        await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
          agentRunRepository.create(tx, input.ctx.tenantId, {
            id: runId,
            sessionId,
            storeId: input.ctx.storeId ?? null,
            triggeredBy: input.ctx.userId,
            traceId: input.ctx.traceId,
            idempotencyKey: `headless:${runId}`,
            agentCode,
            thinkingMode: policy.thinkingMode,
            outputComplianceMode: policy.outputComplianceMode,
            maxSteps: policy.maxSteps,
            maxRunCredits: policy.maxRunCredits,
          }),
        );

        const res = await executeRun({
          ctx: input.ctx,
          sessionId,
          runId,
          agentCode,
          userText: input.userMessage,
          fileIds: input.fileIds,
          policy: effectivePolicyInput,
          publishToStream: false,
          skipLockCheck: false,
          handoffPacket: input.handoffPacket,
        });

        return {
          sessionId,
          runId,
          turnEndReason: res.turnEndReason,
          finalText: res.finalText,
          consumedCredits: res.consumedCredits,
        };
      } finally {
        await deps.coordinator.releaseConcurrencySlot(input.ctx.tenantId, runId).catch(() => {});
        await deps.coordinator
          .finishOrDequeue({
            tenantId: input.ctx.tenantId,
            sessionId,
            currentRunId: runId,
            nextRunId: IdFactory.agentRun(),
            skipDequeue: true,
          })
          .catch(() => {});
      }
    },
  };

  return {
    executeRun,
    launcher,
  };
}

export type AgentRunExecutor = ReturnType<typeof createAgentRunExecutor>;
