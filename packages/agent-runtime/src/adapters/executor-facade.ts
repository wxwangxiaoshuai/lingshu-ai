import { Readable } from 'node:stream';
import type { Redis } from 'ioredis';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import {
  agentRunRepository,
  fileParseCacheRepository,
  tenantAgentBindingRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { KbSearchPort } from '@lingshu/kb';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import { AppError, type Logger, type MaterializeProgressItem } from '@lingshu/shared';
import type { RedisAgentCoordinator } from '../coordination/redis-coordinator.js';
import { createAgentRuntimeEngine } from '../core/engine.js';
import type { DurableCommitPort } from '../core/durable-types.js';
import type { TempHireGatePort } from '../core/hitl-types.js';
import type { SystemCapabilityPackRegistry } from '../core/system-capability-pack.js';
import type { KbRosterPort } from '../ports/kb-roster.port.js';
import type { PlanBoardStorePort } from './plan-board-tools.js';
import type { AgentHarnessPlugin } from '../core/plugin.js';
import { createCoreToolPlane, type CoreToolPlane } from '../core/tool-plane.js';
import type {
  ArchiveStorePort,
  AttachmentResolverPort,
  ExecuteAgentRunInput,
  RunMetricsRecorderPort,
  SelectedAssetResolverPort,
  StreamSinkPort,
  ToolSpec,
} from '../core/types.js';
import type {
  CapabilityProviderPort,
  HitlGatePort,
  MemorySlotPort,
  PresetResolverPort,
  SkillCatalogPort,
  TenantAgentBindingPort,
  TenantProfilePort,
  ToolAuthGatePort,
  ToolBillingGatePort,
} from '../ports/extension-ports.js';
import { createAsyncTitlePlugin } from './async-title.js';
import { createDualChannelOutputPipeline } from './dual-channel-output.js';
import { createHeadlessLauncher } from './headless-launcher.js';
import { createInputMaterializer } from './input-materializer.js';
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
  readonly redis?: Redis;
  readonly fileParseCacheRepo?: typeof fileParseCacheRepository;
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
  readonly kbSearchPort?: KbSearchPort;
  readonly kbRosterPort?: KbRosterPort;
  readonly systemPackRegistry?: SystemCapabilityPackRegistry;
  readonly planBoardStore?: PlanBoardStorePort;
  readonly tenantAgentBindingPort?: TenantAgentBindingPort;
  readonly memorySlot?: MemorySlotPort;
  readonly tenantProfile?: TenantProfilePort;
  readonly tempHireGate?: TempHireGatePort;
  readonly selectedAssetResolver?: SelectedAssetResolverPort;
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
  const tenantAgentBindingPort: TenantAgentBindingPort = deps.tenantAgentBindingPort ?? {
    async findByAgentCode(tenantId, agentCode) {
      const row = await withTenantTransaction(deps.db, tenantId, (tx) =>
        tenantAgentBindingRepository.findByAgentCode(tx, tenantId, agentCode),
      );
      if (!row) return null;
      return {
        boundKbIds: row.boundKbIds ?? [],
        boundConnectorIds: row.boundConnectorIds ?? null,
        assignedSkillCodes: row.assignedSkillCodes ?? [],
        pinnedSkillCodes: row.pinnedSkillCodes ?? [],
      };
    },
  };
  const inputMaterializer = createInputMaterializer({
    db: deps.db,
    redis: deps.redis,
    fileQueryPort: deps.fileQueryPort,
    modelRuntime: deps.modelRuntime,
    fileParseCacheRepo: deps.fileParseCacheRepo ?? fileParseCacheRepository,
    logger: deps.logger,
  });

  const attachmentResolver: AttachmentResolverPort = {
    async resolve(ctx, fileIds) {
      const chatAttachmentScenes = [{ bizDomain: 'agent', bizScene: 'chat_attachment' }] as const;
      const uniqueIds = [...new Set(fileIds)];
      const confirmed = deps.fileQueryPort.getConfirmedFilesBatch
        ? await deps.fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, uniqueIds, ctx, chatAttachmentScenes)
        : await Promise.all(
            uniqueIds.map((fid) =>
              deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fid, { actor: ctx, allowedScenes: chatAttachmentScenes }),
            ),
          );
      if (confirmed.length !== uniqueIds.length) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '引用的附件不存在或无权访问' });
      }
      const byId = new Map(confirmed.map((item) => [item.fileId, item]));
      const ordered = fileIds.map((fid) => byId.get(fid)!);
      const imageInfos = ordered.filter((info) => info.mimeType.startsWith('image/'));
      const signedImages = await Promise.all(
        imageInfos.map(async (info) => {
          const signed = await deps.fileQueryPort.getSignedReadUrl(ctx.tenantId, info.fileId, 300, ctx, chatAttachmentScenes);
          return { imageUrl: signed.url, mimeType: info.mimeType };
        }),
      );
      const documentAttachments = ordered
        .filter((info) => !info.mimeType.startsWith('image/'))
        .map((info) => ({
          fileId: info.fileId,
          fileName: info.originalFileName,
          mimeType: info.mimeType,
        }));
      return { userImages: signedImages, documentAttachments };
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
    if (!(input.publishToStream ?? true) || !input.turnId) return createNoopStreamSink();
    const turnId = input.turnId;
    const publishPreview = (
      event: 'thinking.delta' | 'text.delta' | 'tool.progress',
      data:
        | { readonly delta: string }
        | {
            readonly step: string;
            readonly status: 'running' | 'done' | 'failed';
            readonly summary?: string;
            readonly details?: readonly MaterializeProgressItem[];
          },
    ) =>
      deps.coordinator
        .publishSessionLivePreview(input.ctx.tenantId, input.sessionId, {
          event,
          turnId,
          runId: input.runId,
          data,
        })
        .catch(() => undefined);

    return {
      emitStepUpdate: (payload) => publishPreview('tool.progress', payload),
      emitThinking: (delta) => publishPreview('thinking.delta', { delta }),
      emitText: (delta) => publishPreview('text.delta', { delta }),
      // A2UI 卡片与合规批注已通过 commitMilestone 落 PG 事实轨，严禁经预览轨重复发送
      emitA2ui: async () => undefined,
      emitComplianceAnnotate: async () => undefined,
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
    selectedAssetResolver: deps.selectedAssetResolver,
    capabilityIntrospector: (profileKey) => deps.modelRuntime.resolveEffectiveCapabilities(profileKey),
    inputMaterializer,
    fileQueryPort: deps.fileQueryPort,
    coordination: deps.coordinator,
    metricsRecorder,
    createStreamSink,
    presetResolver: deps.presetResolver,
    skillCatalog: deps.skillCatalog,
    kbSearchPort: deps.kbSearchPort,
    kbRosterPort: deps.kbRosterPort,
    systemPackRegistry: deps.systemPackRegistry,
    planBoardStore: deps.planBoardStore,
    tenantAgentBindingPort,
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
