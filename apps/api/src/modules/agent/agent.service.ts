import type { PlanAgentAccessPolicy } from '@lingshu/billing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  assertSamePlaceholderIntent,
  assertSameTurnIntent,
  findAssetsByIds,
  isPlaceholderTurn,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildImmediateSessionTitle,
  createAgentCircuitBreaker,
  createRedisAgentCoordinator,
  type PresetResolverPort,
  type RedisAgentCoordinator,
} from '@lingshu/agent-runtime';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  OPEN_MEDIA_MIN_PLAN,
  OPEN_WEB_MIN_PLAN,
  PLAN_CODE_RANKS,
  WORKBENCH_MAX_SELECTED_ASSETS,
  evaluateA2UIActionGuard,
  hasPermission,
  resolveEffectiveEnableThinking,
  toAgentCapabilitiesDto,
  validateAttachmentAgainstCapabilities,
  type A2UIUserAction,
  type AgentCapabilitiesDto,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentThinkingMode,
  type AgentThreadId,
  type AgentTurnId,
  type AssetId,
  type EffectiveCapabilities,
  type FileId,
  type Logger,
  type MediaGenerationCapabilitiesDto,
  type PlanCode,
  type SendMessageReceiptDto,
  type SessionId,
  type StoreId,
  type TenantContext,
  type WebSearchCapabilityDto,
  type WebSearchMode,
} from '@lingshu/shared';
import {
  blockedAssistantText,
  persistFailureThenThrow,
  rememberCreditInsufficientExchange,
  writeBlockedReceipt,
} from './credit-insufficient-record.js';
import { toQueuedTurnViewDto } from './agent-session-snapshot.service.js';
import { createMerchantAgentSessionOperations } from './agent-session.service.js';
import type { AgentWorkerClient } from './agent-worker.client.js';

export type { AgentSessionDetailDto, AgentSessionDto, SendMessageReceiptDto };

export interface MerchantAgentServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly creditQueryPort: CreditQueryPort;
  readonly workerClient?: AgentWorkerClient;
  readonly modelRuntime?: Pick<ModelRuntimeClient, 'resolveEffectiveCapabilities' | 'estimateMediaRoute'>;
  readonly webSearchEnabled?: boolean;
  readonly presetResolver?: PresetResolverPort;
  readonly resolvePresetVersion?: (tenantId: TenantContext['tenantId'], agentCode: string) => Promise<number>;
  readonly getPlanAgentPolicy?: (planCode: PlanCode) => Promise<PlanAgentAccessPolicy>;
  readonly cancelTurn?: (
    ctx: TenantContext,
    turnId: AgentTurnId,
    reason?: string,
  ) => Promise<unknown>;
  readonly logger: Logger;
}

/** 商家端 Agent 会话控制面、最前置积分预检与 PG Turn 受理服务（FR-03 / CHG-02 / BR-01） */
export function createMerchantAgentService(deps: MerchantAgentServiceDeps) {
  const coordinator: RedisAgentCoordinator = createRedisAgentCoordinator(deps.redis);
  const circuitBreaker = createAgentCircuitBreaker(deps.redis);
  const sessionOps = createMerchantAgentSessionOperations({
    db: deps.db,
    redis: deps.redis,
    fileQueryPort: deps.fileQueryPort,
    presetResolver: deps.presetResolver,
    resolvePresetVersion: deps.resolvePresetVersion,
    getPlanAgentPolicy: deps.getPlanAgentPolicy,
  });

  return {
    createSession: sessionOps.createSession,
    listSessions: sessionOps.listSessions,
    getSessionDetail: sessionOps.getSessionDetail,
    listSessionMessages: sessionOps.listSessionMessages,
    getSessionLastEventSeq: sessionOps.getSessionLastEventSeq,
    getSessionSnapshot: sessionOps.getSessionSnapshot,
    loadCommittedFramesAfterSeq: sessionOps.loadCommittedFramesAfterSeq,
    requireReadableSession: sessionOps.requireReadableSession,
    resolveLiveReaderContext: sessionOps.resolveLiveReaderContext,
    listSessionRedactionTokens: sessionOps.listSessionRedactionTokens,
    updateSession: sessionOps.updateSession,
    archiveSession: sessionOps.archiveSession,
    unarchiveSession: sessionOps.unarchiveSession,
    async cancelSessionPlan(
      ctx: TenantContext,
      sessionId: SessionId,
      input?: { readonly planId?: string; readonly reason?: string },
    ) {
      const current = await sessionOps.peekSessionPlan(ctx, sessionId, input?.planId);
      const allDone =
        current.steps.length > 0 &&
        current.steps.every((s) => s.status === 'completed' || s.status === 'skipped');
      const planStillActive = current.status !== 'CANCELLED' && current.status !== 'COMPLETED' && !allDone;
      if (planStillActive) {
        const activeTurn = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentTurnRepository.findActiveBySession(tx, ctx.tenantId, sessionId),
        );
        if (activeTurn) {
          if (!deps.cancelTurn) {
            throw AppError.of({
              code: 'AGENT_SESSION_BUSY',
              httpStatus: 409,
              message: '当前会话有运行中的任务，请先中止后再结束计划',
            });
          }
          // 仅在计划仍活跃时停掉在途回合，避免误取消计划完成后的新对话
          await deps.cancelTurn(ctx, activeTurn.id as AgentTurnId, input?.reason?.trim() || '结束任务计划');
        }
      }
      return sessionOps.cancelSessionPlan(ctx, sessionId, input);
    },
    deleteSession: sessionOps.deleteSession,

    /** 956：商家端脱敏有效能力契约下发（支持按 agentCode 或 sessionId 查询，零内部路由字段泄露） */
    async getCapabilities(
      ctx: TenantContext,
      query: { readonly agentCode?: string; readonly sessionId?: SessionId },
    ): Promise<AgentCapabilitiesDto> {
      let agentCode = query.agentCode?.trim() || AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      let pinnedVersion: number | undefined;
      if (query.sessionId) {
        const session = await sessionOps.requireReadableSession(ctx, query.sessionId);
        agentCode = session.agentCode;
        pinnedVersion = session.presetVersion ?? undefined;
      }

      if (deps.presetResolver?.exists) {
        const exists = await deps.presetResolver.exists(ctx, agentCode);
        if (!exists) {
          throw AppError.of({
            code: 'AGENT_PRESET_NOT_FOUND',
            httpStatus: 404,
            message: '未找到对应的数字员工配置',
          });
        }
      }

      const preset = deps.presetResolver
        ? await deps.presetResolver.resolve(ctx, agentCode, { pinnedVersion })
        : { modelProfileKey: 'chat.standard' };
      const profileKey = preset.modelProfileKey ?? 'chat.standard';

      if (!deps.modelRuntime) {
        throw AppError.of({
          code: 'SYS_INTERNAL_ERROR',
          httpStatus: 503,
          message: '模型能力自省服务暂不可用',
        });
      }
      const effective = await deps.modelRuntime.resolveEffectiveCapabilities(profileKey);
      const tenantPlanCode: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const hasChatPerm = hasPermission(ctx.role, 'workspace.chat');
      const hasContentPerm = hasPermission(ctx.role, 'content.generate');
      const webPlanOk = PLAN_CODE_RANKS[tenantPlanCode] >= PLAN_CODE_RANKS[OPEN_WEB_MIN_PLAN];
      const mediaPlanOk = PLAN_CODE_RANKS[tenantPlanCode] >= PLAN_CODE_RANKS[OPEN_MEDIA_MIN_PLAN];
      const platformWebEnabled = deps.webSearchEnabled === true;

      const isOrchestrator = agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      const webSearch: WebSearchCapabilityDto = !isOrchestrator
        ? { enabled: false, defaultMode: 'OFF', unavailableReason: '仅 AI 总管家支持通用联网搜索' }
        : !platformWebEnabled
          ? { enabled: false, defaultMode: 'OFF', unavailableReason: '平台暂未开启联网搜索服务' }
          : !webPlanOk
            ? { enabled: false, defaultMode: 'OFF', unavailableReason: '当前套餐暂不支持联网搜索' }
            : !hasChatPerm
              ? { enabled: false, defaultMode: 'OFF', unavailableReason: '当前账号角色暂无联网搜索权限' }
              : { enabled: true, defaultMode: 'AUTO' };

      const resolveMediaKindCap = async (mediaKind: 'image' | 'video' | 'speech') => {
        if (!mediaPlanOk) return { enabled: false, unavailableReason: '升级至轻量获客组及以上套餐即可使用素材生成' };
        if (!hasContentPerm) return { enabled: false, unavailableReason: '当前账号角色暂无素材生成权限' };
        if (!deps.modelRuntime?.estimateMediaRoute) return { enabled: false, unavailableReason: '暂未配置素材生成服务' };
        const est = await deps.modelRuntime.estimateMediaRoute(ctx, { mediaKind });
        return est.available
          ? { enabled: true }
          : { enabled: false, unavailableReason: est.unavailableReason ?? '暂未配置素材生成模型' };
      };

      const [imageCap, videoCap, speechCap] = await Promise.all([
        resolveMediaKindCap('image'),
        resolveMediaKindCap('video'),
        resolveMediaKindCap('speech'),
      ]);
      const mediaGeneration: MediaGenerationCapabilitiesDto = {
        image: imageCap,
        video: videoCap,
        speech: speechCap,
      };

      return toAgentCapabilitiesDto(agentCode, effective, { webSearch, mediaGeneration });
    },

    async sendMessage(
      ctx: TenantContext,
      sessionId: SessionId,
      input: {
        readonly content: string;
        readonly threadId?: AgentThreadId;
        readonly fileIds?: readonly FileId[];
        readonly selectedAssetIds?: readonly AssetId[];
        readonly attachmentMetas?: readonly {
          readonly fileId: FileId;
          readonly declaredDurationSeconds?: number;
        }[];
        readonly selectedConnectorIds?: readonly string[];
        readonly selectedSkillCodes?: readonly string[];
        readonly a2uiAction?: A2UIUserAction;
        readonly thinkingMode?: AgentThinkingMode;
        readonly webSearchMode?: WebSearchMode;
        readonly clientRequestId?: string;
        readonly idempotencyKey?: string;
      },
    ): Promise<SendMessageReceiptDto> {
      const clientRequestId = (input.clientRequestId ?? input.idempotencyKey ?? '').trim();
      if (!clientRequestId) {
        throw AppError.validation({ clientRequestId: ['clientRequestId 不能为空'] });
      }
      const uniqueAssetIds = [...new Set(input.selectedAssetIds ?? [])];

      const session = await sessionOps.requireWritableSession(ctx, sessionId);
      const acceptedReplay = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const thread = input.threadId
          ? await agentThreadRepository.lockByIdForUpdate(tx, ctx.tenantId, input.threadId, sessionId)
          : await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, ctx.tenantId, {
              sessionId,
              agentCode: session.agentCode,
              presetVersion: session.presetVersion,
            });
        if (!thread) return null;
        const existing = await agentTurnRepository.findTurnByClientRequestId(
          tx,
          ctx.tenantId,
          thread.id as AgentThreadId,
          clientRequestId,
          thread.intakePolicyJson.inFlightPolicy === 'COALESCE_NEXT' ? 20 : 0,
        );
        if (existing && isPlaceholderTurn(existing)) {
          assertSamePlaceholderIntent(existing, {
            clientRequestId,
            content: input.content,
            fileIds: input.fileIds ?? [],
            executionOptions: {
              ...(input.a2uiAction ? { a2uiAction: input.a2uiAction } : {}),
              ...(uniqueAssetIds.length > 0 ? { selectedAssetIds: uniqueAssetIds } : {}),
            },
          });
          return null;
        }
        return existing;
      });
      if (acceptedReplay) {
        let capabilities: EffectiveCapabilities | null = null;
        if (deps.modelRuntime) {
          const preset = deps.presetResolver
            ? await deps.presetResolver.resolve(ctx, session.agentCode, {
                pinnedVersion: session.presetVersion ?? undefined,
              })
            : { modelProfileKey: 'chat.standard' };
          capabilities = await deps.modelRuntime
            .resolveEffectiveCapabilities(preset.modelProfileKey ?? 'chat.standard')
            .catch(() => null);
        }
        const normalizedThinkingMode: AgentThinkingMode = capabilities
          ? resolveEffectiveEnableThinking(capabilities.thinkingPolicy, input.thinkingMode)
            ? 'DEEP'
            : 'AUTO'
          : (input.thinkingMode ?? 'AUTO');
        const tenantPlanForWeb: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
        const canUseWebSearch =
          deps.webSearchEnabled === true &&
          PLAN_CODE_RANKS[tenantPlanForWeb] >= PLAN_CODE_RANKS[OPEN_WEB_MIN_PLAN] &&
          hasPermission(ctx.role, 'workspace.chat');
        const normalizedWebSearchMode: WebSearchMode =
          !canUseWebSearch && input.webSearchMode === 'ON' ? 'OFF' : (input.webSearchMode ?? 'AUTO');
        assertSameTurnIntent(acceptedReplay, {
          clientRequestId,
          content: input.content,
          fileIds: input.fileIds ?? [],
          executionOptions: {
            thinkingMode: normalizedThinkingMode,
            webSearchMode: normalizedWebSearchMode,
            ...(input.selectedConnectorIds !== undefined ? { selectedConnectorIds: input.selectedConnectorIds } : {}),
            ...(input.selectedSkillCodes?.length ? { selectedSkillCodes: input.selectedSkillCodes } : {}),
            ...(uniqueAssetIds.length > 0 ? { selectedAssetIds: uniqueAssetIds } : {}),
            ...(input.a2uiAction ? { a2uiAction: input.a2uiAction } : {}),
          },
        });
        const segments = Array.isArray(acceptedReplay.inputSegmentsJson) ? acceptedReplay.inputSegmentsJson : [];
        return {
          sessionId: acceptedReplay.sessionId as SessionId,
          threadId: acceptedReplay.threadId as AgentThreadId,
          turnId: acceptedReplay.id as AgentTurnId,
          status: acceptedReplay.status,
          scheduledAt: acceptedReplay.scheduledAt.toISOString(),
          coalesced: acceptedReplay.clientRequestId !== clientRequestId,
          segmentCount: Math.max(1, segments.length),
        };
      }

      if (input.a2uiAction) {
        const guard = evaluateA2UIActionGuard(input.a2uiAction.actionName, input.a2uiAction.formValues);
        if (guard.decision === 'BLOCK_INJECTION') {
          throw AppError.validation({ a2uiAction: [guard.reason] }, guard.reason);
        }
        if (guard.decision === 'ESCALATE_TO_TRACK_A') {
          throw AppError.forbidden(guard.reason);
        }
      }
      const failureDeps = {
        db: deps.db,
        coordinator,
        logger: deps.logger,
        ctx,
        session,
        sessionId,
        input: { content: input.content, threadId: input.threadId, fileIds: input.fileIds, clientRequestId },
      };
      try {
        await circuitBreaker.assertNotCircuitOpen(ctx.tenantId, session.agentCode);
      } catch (err) {
        if (err instanceof AppError && err.code === 'AGENT_CIRCUIT_OPEN') {
          await persistFailureThenThrow(failureDeps, err);
        }
        throw err;
      }
      if (session.status === 'ARCHIVED') {
        await persistFailureThenThrow(
          failureDeps,
          AppError.of({
            code: 'AGENT_SESSION_ARCHIVED',
            httpStatus: 409,
            message: '该会话已归档，仅支持只读查看',
          }),
        );
      }
      // BR-01：当前门店钉在会话创建时的 store_id，跨店发消息直接拒绝，防止执行目标漂移
      if (session.storeId && ctx.storeId && session.storeId !== ctx.storeId) {
        throw AppError.of({
          code: 'STORE_CONTEXT_MISMATCH',
          httpStatus: 409,
          message: '该对话属于其他门店，切换后可打开',
        });
      }
      const executionStoreId = (session.storeId as StoreId | null) ?? ctx.storeId ?? null;

      // 【BR-01】积分预检仍在任何可执行 Turn 之前；余额不足时只落一条已完成回执，供历史回放，不入队
      const balance = await deps.creditQueryPort.getAccountSummary(ctx);
      if (balance.status === 'FROZEN') {
        await persistFailureThenThrow(
          failureDeps,
          AppError.of({
            code: 'CREDIT_ACCOUNT_FROZEN',
            httpStatus: 403,
            message: '积分账户已冻结，暂无法发起对话',
          }),
        );
      }
      if (balance.signedNetAvailablePoints <= 0) {
        const availablePoints = Math.max(0, Math.trunc(balance.availablePoints));
        await rememberCreditInsufficientExchange({ ...failureDeps, availablePoints }).catch((err: unknown) => {
          deps.logger.error({ err, tenantId: ctx.tenantId, sessionId }, '积分不足对话回执落库失败');
        });
        throw AppError.of({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          message: '算力积分不足，请先充值后再发起对话',
          action: 'TOPUP_CREDITS',
          meta: { availablePoints, requiredPoints: 0 },
        });
      }

      // ③ 批量校验附件与企业素材租户归属 + 状态/合规态（单次 IN 查询，无 N+1）与思考模式归一化
      const fileIds = input.fileIds ?? [];
      if (input.content.trim().length === 0 && fileIds.length === 0 && uniqueAssetIds.length === 0) {
        throw AppError.validation({ content: ['消息内容、附件和素材不能同时为空'] });
      }
      if (uniqueAssetIds.length > WORKBENCH_MAX_SELECTED_ASSETS) {
        const limitMsg = `单次对话最多选用 ${WORKBENCH_MAX_SELECTED_ASSETS} 项素材`;
        throw AppError.validation({ selectedAssetIds: [limitMsg] }, limitMsg);
      }

      let firstAssetTitle: string | undefined;
      if (uniqueAssetIds.length > 0) {
        const assetRows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          findAssetsByIds(tx, ctx.tenantId, uniqueAssetIds),
        );
        const byId = new Map(assetRows.map((row) => [row.id as AssetId, row]));
        const notAccessible: AssetId[] = [];
        const unavailable: AssetId[] = [];
        const blocked: AssetId[] = [];
        for (const aid of uniqueAssetIds) {
          const row = byId.get(aid);
          if (!row || (executionStoreId && row.scope === 'STORE_ONLY' && row.storeId !== executionStoreId)) {
            notAccessible.push(aid);
            continue;
          }
          if (row.status !== 'ACTIVE') {
            unavailable.push(aid);
            continue;
          }
          if (row.light === 'BLOCKED') {
            blocked.push(aid);
            continue;
          }
          if (!firstAssetTitle) firstAssetTitle = row.title;
        }
        if (notAccessible.length > 0) {
          throw AppError.of({
            code: 'ASSET_NOT_ACCESSIBLE',
            httpStatus: 400,
            message: '部分所选素材不存在或不属于当前门店，请移除后重试',
            meta: { invalidAssetIds: notAccessible },
          });
        }
        if (unavailable.length > 0) {
          throw AppError.of({
            code: 'ASSET_UNAVAILABLE',
            httpStatus: 400,
            message: '部分所选素材已删除，请移除后重试',
            meta: { invalidAssetIds: unavailable },
          });
        }
        if (blocked.length > 0) {
          throw AppError.of({
            code: 'ASSET_COMPLIANCE_BLOCKED',
            httpStatus: 400,
            message: '部分所选素材因合规问题已下线，请移除后重试',
            meta: { invalidAssetIds: blocked },
          });
        }
      }

      let capabilities: EffectiveCapabilities | null = null;
      if (deps.modelRuntime) {
        const preset = deps.presetResolver
          ? await deps.presetResolver.resolve(ctx, session.agentCode, {
              pinnedVersion: session.presetVersion ?? undefined,
            })
          : { modelProfileKey: 'chat.standard' };
        try {
          capabilities = await deps.modelRuntime.resolveEffectiveCapabilities(
            preset.modelProfileKey ?? 'chat.standard',
          );
        } catch (err) {
          // 仅纯文本对话允许能力自省异常降级放行；携带附件必须 fail-closed 拦截（BR-04）
          if (fileIds.length > 0) {
            const capabilityErr =
              err instanceof AppError
                ? err
                : AppError.of({
                    code: 'MODEL_CAPABILITY_UNAVAILABLE',
                    httpStatus: 503,
                    message: '当前数字员工多模态能力校验暂时不可用，请稍后重试',
                  });
            await persistFailureThenThrow(failureDeps, capabilityErr);
          }
          capabilities = null;
        }
      }

      let firstAttachmentName: string | undefined;
      if (fileIds.length > 0) {
        if (capabilities && fileIds.length > capabilities.maxAttachmentsPerMessage) {
          const limitMessage = `单条消息最多附带 ${capabilities.maxAttachmentsPerMessage} 个附件`;
          await persistFailureThenThrow(
            failureDeps,
            AppError.of({
              code: 'VALIDATION_FAILED',
              httpStatus: 422,
              message: limitMessage,
              fieldErrors: { fileIds: [limitMessage] },
            }),
          );
        }
        const uniqueIds = [...new Set(fileIds)];
        const chatAttachmentScenes = [{ bizDomain: 'agent', bizScene: 'chat_attachment' }] as const;
        const confirmedFiles = deps.fileQueryPort.getConfirmedFilesBatch
          ? await deps.fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, uniqueIds, ctx, chatAttachmentScenes)
          : await Promise.all(uniqueIds.map((fid) => deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fid, {actor:ctx,allowedScenes:chatAttachmentScenes})));
        if (confirmedFiles.length !== uniqueIds.length) {
          await persistFailureThenThrow(
            failureDeps,
            AppError.of({
              code: 'FILE_NOT_FOUND',
              httpStatus: 404,
              message: '附件不存在或尚未完成上传',
            }),
          );
        }
        firstAttachmentName = confirmedFiles[0]?.originalFileName;

        if (capabilities) {
          const metaById = new Map((input.attachmentMetas ?? []).map((m) => [m.fileId, m]));
          for (const file of confirmedFiles) {
            const verdict = validateAttachmentAgainstCapabilities(
              {
                fileName: file.originalFileName,
                mimeType: file.mimeType,
                sizeBytes: file.sizeBytes,
                durationSeconds: metaById.get(file.fileId)?.declaredDurationSeconds,
              },
              capabilities,
            );
            if (!verdict.ok) {
              await persistFailureThenThrow(
                failureDeps,
                AppError.of({
                  code: 'MODEL_CAPABILITY_MISMATCH',
                  httpStatus: 400,
                  message: verdict.reason,
                }),
              );
            }
          }
        }
      }

      const normalizedThinkingMode: AgentThinkingMode = capabilities
        ? resolveEffectiveEnableThinking(capabilities.thinkingPolicy, input.thinkingMode)
          ? 'DEEP'
          : 'AUTO'
        : (input.thinkingMode ?? 'AUTO');

      const immediateTitle =
        session.title === '新对话' && session.titleSource === 'TRUNCATED'
          ? buildImmediateSessionTitle(input.content.trim() || firstAttachmentName || firstAssetTitle || '附件对话')
          : null;

      // 单 PG 租户事务内：锁定 Thread -> 校验幂等 -> 按 intakePolicy 排队或防抖合并 -> 追加 turn/state_changed
      const outcome = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (immediateTitle) {
          await agentSessionRepository.updateImmediateTitleIfDefault(tx, ctx.tenantId, sessionId, immediateTitle);
        }

        const thread = input.threadId
          ? await agentThreadRepository.lockByIdForUpdate(tx, ctx.tenantId, input.threadId, sessionId)
          : await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, ctx.tenantId, {
              sessionId,
              agentCode: session.agentCode,
              presetVersion: session.presetVersion,
            });
        if (!thread) {
          throw AppError.of({
            code: 'AGENT_THREAD_NOT_FOUND',
            httpStatus: 404,
            message: '目标对话分支不存在',
          });
        }

        // P0-3：套餐并发上限预校验（允许同会话排队，但跨会话并发线程数达到 cloudConcurrencyLimit 立即返回 429）
        const concLimit =
          ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
        const activeOtherThreads = await agentTurnRepository.countActiveThreadsByTenant(
          tx,
          ctx.tenantId,
          thread.id as AgentThreadId,
        );
        if (activeOtherThreads >= concLimit) {
          const limitMessage = `当前企业同时运行的 AI 对话已达套餐并发上限（${concLimit}），请稍候或升级套餐`;
          const blockedSeq = await writeBlockedReceipt(tx, failureDeps, {
            assistantText: blockedAssistantText(limitMessage),
            errorCode: 'AGENT_CONCURRENCY_LIMITED',
          });
          return {
            receipt: null,
            committedSeq: blockedSeq,
            blocked: AppError.of({
              code: 'AGENT_CONCURRENCY_LIMITED',
              httpStatus: 429,
              message: limitMessage,
              retryable: true,
              action: 'UPGRADE_PLAN',
            }),
          };
        }

        // 若租户无联网权限或平台未开启联网搜索而前端误传 ON，静默降级为 OFF，不阻断主对话
        const tenantPlanForWeb: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
        const canUseWebSearch =
          deps.webSearchEnabled === true &&
          PLAN_CODE_RANKS[tenantPlanForWeb] >= PLAN_CODE_RANKS[OPEN_WEB_MIN_PLAN] &&
          hasPermission(ctx.role, 'workspace.chat');
        const normalizedWebSearchMode: WebSearchMode =
          !canUseWebSearch && input.webSearchMode === 'ON'
            ? 'OFF'
            : (input.webSearchMode ?? 'AUTO');

        const intakeReceipt = await agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
          sessionId,
          thread,
          triggeredBy: ctx.userId,
          actorRole: ctx.role,
          storeId: executionStoreId,
          traceId: ctx.traceId,
          clientRequestId,
          content: input.content,
          fileIds,
          executionOptions: {
            thinkingMode: normalizedThinkingMode,
            webSearchMode: normalizedWebSearchMode,
            ...(input.selectedConnectorIds !== undefined ? { selectedConnectorIds: input.selectedConnectorIds } : {}),
            ...(input.selectedSkillCodes?.length ? { selectedSkillCodes: input.selectedSkillCodes } : {}),
            ...(uniqueAssetIds.length > 0 ? { selectedAssetIds: uniqueAssetIds } : {}),
            ...(input.a2uiAction ? { a2uiAction: input.a2uiAction } : {}),
            ...(ctx.entitlements ? { entitlements: ctx.entitlements } : {}),
            ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
          },
        });

        let lastSeq: number | null = null;
        if (intakeReceipt.status === 'QUEUED') {
          const turnRow = await agentTurnRepository.findById(tx, ctx.tenantId, intakeReceipt.turnId);
          const editable = thread.intakePolicyJson?.inFlightPolicy === 'SEPARATE_QUEUE';
          const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId,
            threadId: intakeReceipt.threadId,
            turnId: intakeReceipt.turnId,
            runId: null,
            events: [
              {
                eventType: 'turn/state_changed',
                payloadJson: {
                  turnId: intakeReceipt.turnId,
                  threadId: intakeReceipt.threadId,
                  status: 'QUEUED',
                  ...(turnRow ? { queuedItem: toQueuedTurnViewDto(turnRow, editable) } : {}),
                },
                ignorable: true,
              },
            ],
          });
          lastSeq = seqs[seqs.length - 1] ?? null;
        }
        return { receipt: intakeReceipt, committedSeq: lastSeq, blocked: null };
      });

      if (outcome.committedSeq !== null) {
        await coordinator.publishSessionCommitted(ctx.tenantId, sessionId, outcome.committedSeq).catch(() => {});
      }
      if (outcome.blocked) throw outcome.blocked;
      if (!outcome.receipt) {
        throw AppError.internal();
      }
      // 事务提交后才唤醒执行器，中断回执不会入队
      await coordinator.publishTurnWake(outcome.receipt.turnId).catch(() => {});
      return outcome.receipt;
    },
  };
}

export type MerchantAgentService = ReturnType<typeof createMerchantAgentService>;
