import { Readable } from 'node:stream';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import { agentRunRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import type { Logger } from '@lingshu/shared';
import type { RedisAgentCoordinator } from '../coordination/redis-coordinator.js';
import { createAgentRuntimeEngine } from '../core/engine.js';
import type { DurableCommitPort } from '../core/durable-types.js';
import type { TempHireGatePort } from '../core/hitl-types.js';
import type { AgentHarnessPlugin } from '../core/plugin.js';
import { createCoreToolPlane, type CoreToolPlane } from '../core/tool-plane.js';
import type {
  ArchiveStorePort,
  AttachmentResolverPort,
  ExecuteAgentRunInput,
  RunMetricsRecorderPort,
  StreamSinkPort,
  ToolSpec,
} from '../core/types.js';
import type {
  CapabilityProviderPort,
  HitlGatePort,
  MemorySlotPort,
  PresetResolverPort,
  SkillCatalogPort,
  TenantProfilePort,
  ToolAuthGatePort,
  ToolBillingGatePort,
} from '../ports/extension-ports.js';
import { createAsyncTitlePlugin } from './async-title.js';
import { createDualChannelOutputPipeline } from './dual-channel-output.js';
import { createHeadlessLauncher } from './headless-launcher.js';
import { createModelRuntimeLlmAdapter } from './model-runtime.adapter.js';
import { createPgTenantProfileAdapter } from './tenant-profile.adapter.js';

function createNoopStreamSink(): StreamSinkPort {
  return {
    async emitStepUpdate() {},
    async emitThinking() {},
    async emitText() {},
    async emitA2ui() {},
    async emitComplianceAnnotate() {},
  };
}

/** 灵枢业务装配版 ToolPlane 工厂（桥接 980 合规入参检查与 993 COS Spill 存储） */
export function createToolPlane(deps: {
  readonly tools: readonly ToolSpec[];
  readonly complianceGuard?: ComplianceGuardService;
  readonly hitlGate: HitlGatePort;
  readonly toolAuthGate?: ToolAuthGatePort;
  readonly toolBillingGate?: ToolBillingGatePort;
  readonly fileService?: FileService;
  readonly spillThresholdChars?: number;
  readonly logger: Logger;
}): CoreToolPlane {
  return createCoreToolPlane({
    tools: deps.tools,
    hitlGate: deps.hitlGate,
    toolAuthGate: deps.toolAuthGate,
    toolBillingGate: deps.toolBillingGate,
    spillThresholdChars: deps.spillThresholdChars,
    logger: deps.logger,
    inputComplianceChecker: deps.complianceGuard
      ? {
          async checkInputBlocked(ctx, serializedInput) {
            const check = await deps.complianceGuard!.checkFields(ctx, {
              channel: 'GENERAL',
              text: serializedInput,
            });
            return check.decision === 'BLOCK';
          },
        }
      : undefined,
    spillStorage: deps.fileService
      ? {
          async saveSpill(ctx, input) {
            const buf = Buffer.from(input.content, 'utf8');
            const uploaded = await deps.fileService!.ingestServerStream(ctx, {
              bizDomain: 'agent',
              bizScene: 'tool_spill',
              fileName: `${input.toolName}-${input.toolCallId}.txt`,
              mimeType: 'text/plain',
              contentLength: buf.byteLength,
              idempotencyKey: `tool_spill:${input.toolCallId}`,
              stream: Readable.from([buf]),
            });
            return uploaded.fileId;
          },
        }
      : undefined,
  });
}

export type ToolPlane = CoreToolPlane;

export interface AgentRunExecutorDeps {
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
  readonly complianceGuard: ComplianceGuardService;
  readonly fileQueryPort: FileQueryPort;
  readonly sessionStore: ArchiveStorePort;
  readonly durableStore?: DurableCommitPort;
  readonly coordinator: RedisAgentCoordinator;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly presetResolver?: PresetResolverPort;
  readonly skillCatalog?: SkillCatalogPort;
  readonly memorySlot?: MemorySlotPort;
  readonly tenantProfile?: TenantProfilePort;
  readonly tempHireGate?: TempHireGatePort;
  readonly plugins?: readonly AgentHarnessPlugin[];
  readonly maxHistoryTokens?: number;
  readonly keepRecentMessages?: number;
  readonly logger: Logger;
}

/**
 * 灵枢业务组合根门面：将零耦合纯内核 AgentRuntimeEngine 与 979/980/993/PG 适配器装配为统一执行器与无头唤醒器
 */
export function createAgentRunExecutor(deps: AgentRunExecutorDeps) {
  const llmPort = createModelRuntimeLlmAdapter(deps.modelRuntime);
  const tenantProfile = deps.tenantProfile ?? createPgTenantProfileAdapter({ db: deps.db, logger: deps.logger });

  const attachmentResolver: AttachmentResolverPort = {
    async resolve(ctx, fileIds) {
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
    },
  };

  const metricsRecorder: RunMetricsRecorderPort = {
    async completeRun(tenantId, runId, metrics) {
      await withTenantTransaction(deps.db, tenantId, (tx) =>
        agentRunRepository.completeRun(tx, tenantId, runId, metrics),
      );
    },
  };

  const createStreamSink = (input: ExecuteAgentRunInput): StreamSinkPort => {
    if (!(input.publishToStream ?? true)) return createNoopStreamSink();
    const maxLen = input.streamMaxLen ?? 2000;
    const ttlSeconds = input.streamTtlSeconds ?? 900;
    const emit = (event: { readonly event: 'step.update' | 'thinking.delta' | 'text.delta' | 'a2ui.surface' | 'compliance.annotate'; readonly data: unknown }) =>
      deps.coordinator
        .appendStreamEvent({
          tenantId: input.ctx.tenantId,
          runId: input.runId,
          event,
          maxLen,
          ttlSeconds,
        })
        .then(() => undefined);

    return {
      emitStepUpdate: (payload) => emit({ event: 'step.update', data: payload }),
      emitThinking: (delta) => emit({ event: 'thinking.delta', data: { delta } }),
      emitText: (delta) => emit({ event: 'text.delta', data: { delta } }),
      emitA2ui: (message) => emit({ event: 'a2ui.surface', data: message }),
      emitComplianceAnnotate: (annotations) => emit({ event: 'compliance.annotate', data: { annotations } }),
    };
  };

  const engine = createAgentRuntimeEngine({
    llmPort,
    archiveStore: deps.sessionStore,
    toolPlane: deps.toolPlane,
    capabilityProvider: deps.capabilityProvider,
    outputPipelineFactory: ({ ctx, mode, sink }) =>
      createDualChannelOutputPipeline({
        ctx,
        mode,
        complianceGuard: deps.complianceGuard,
        emitter: sink,
        logger: deps.logger,
      }),
    attachmentResolver,
    coordination: deps.coordinator,
    metricsRecorder,
    createStreamSink,
    presetResolver: deps.presetResolver,
    skillCatalog: deps.skillCatalog,
    memorySlot: deps.memorySlot,
    tenantProfile,
    tempHireGate: deps.tempHireGate,
    plugins: [
      ...(deps.plugins ?? []),
      createAsyncTitlePlugin({ db: deps.db, modelRuntime: deps.modelRuntime, logger: deps.logger }),
    ],
    maxHistoryTokens: deps.maxHistoryTokens,
    keepRecentMessages: deps.keepRecentMessages,
    logger: deps.logger,
  });

  const launcher = createHeadlessLauncher({
    db: deps.db,
    coordinator: deps.coordinator,
    durableStore: deps.durableStore,
    executeRun: engine.executeRun,
  });

  return {
    executeRun: engine.executeRun,
    launcher,
  };
}

export type AgentRunExecutor = ReturnType<typeof createAgentRunExecutor>;
