import { createHash } from 'node:crypto';
import { splitModerationTextWindows } from './kb-ingest.pipeline.js';
import {
  AppError,
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  buildFreshDeliveryId,
  buildKbIngestBusinessKey,
  KB_CONSTANTS,
  KB_FILE_SCENES,
  PLATFORM_TENANT_ID,
  SYSTEM_KB_SEED_ACTOR_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  TenantIndustrySchema,
  type AdminKbReferenceCheckDto,
  type AgentReferenceCheckDto,
  type BatchSubmitKbDocumentItemResultDto,
  type BatchSubmitKbDocumentsResultDto,
  type CreateKbBody,
  type CreateKbDocumentBody,
  type CreateKbDocumentsBatchBody,
  type CreateKbQaBatchBody,
  type CreatePlatformKbBody,
  type FileId,
  type JobQueuePort,
  type KbChunkAssetId,
  type KbChunkEnabledFilter,
  type KbCleanupDeletedJobPayload,
  type KbDocumentId,
  type KbDocumentStatus,
  type KbDocumentStatusGroup,
  type KbId,
  type KbIngestJobPayload,
  type KbParentChunkAssetDto,
  type KbParentChunkId,
  type Logger,
  type OverrideKbDocumentBody,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UpdateKbBody,
  type UpdateKbChunkBody,
  type UpdateKbDocumentBody,
  type UserId,
} from '@lingshu/shared';
import {
  agentPresetRepository,
  auditRepository,
  kbDocumentRepository,
  kbReplayRepository,
  kbRepository,
  tenantAgentBindingRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type KbDocumentRow,
  type KbParentChunkRow,
  type KnowledgeBaseRow,
  type LingShuDb,
} from '@lingshu/db';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import type { AggregatedSubCallBreakdownItem, MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { ModelRuntimeClient, SubCallBillingContext } from '@lingshu/model-runtime';
import type { TokenizerPort } from '../tokenizer/jieba.tokenizer.js';
import { splitTextIntoChildren } from '../ingest/chunker.js';
import { buildStableDeliveryId } from '@lingshu/redis';
import { loadReplayableIngestPayload } from './kb-replay-payload.js';

export interface KbManagementServiceDeps {
  readonly db: LingShuDb;
  readonly jobQueue: JobQueuePort;
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly modelRuntime: ModelRuntimeClient;
  readonly meteringService: MeteringService;
  readonly tokenizer: TokenizerPort;
  readonly logger: Logger;
}

export type KbManagementService = ReturnType<typeof createKbManagementService>;

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function isStoreScopedRole(role: TenantContext['role']): boolean {
  return role === 'store_manager' || role === 'store_operator';
}

/** 校验读操作门店边界：门店角色仅可查看品牌通用库与本门店专属库（BR-04 / AC-08） */
function canReadOwnKb(ctx: TenantContext, kb: KnowledgeBaseRow): boolean {
  if (isStoreScopedRole(ctx.role) && kb.scope === 'STORE_SCOPED') {
    return Boolean(ctx.storeId && kb.storeId === ctx.storeId);
  }
  return true;
}

/** 校验写操作角色边界：store_manager 仅可写本店 STORE_SCOPED，store_operator 禁止写，禁止修改 TENANT_GLOBAL/PLATFORM_SHARED */
function assertCanWriteKb(ctx: TenantContext, kb: KnowledgeBaseRow): void {
  if (kb.scope === 'PLATFORM_SHARED' && ctx.role !== 'platform_admin') {
    throw AppError.forbidden('平台官方行业知识库为只读，商家端不可修改');
  }
  if (ctx.role === 'store_operator') {
    throw AppError.forbidden('门店专员仅具备只读权限，不可修改知识库');
  }
  if (ctx.role === 'store_manager') {
    if (kb.scope !== 'STORE_SCOPED' || !ctx.storeId || kb.storeId !== ctx.storeId) {
      throw AppError.forbidden('店长仅可管理本门店专属知识库，对品牌通用库与其他门店库为只读');
    }
  }
}

/** 解析知识库绑定向量模型目标：具体模型键直连，占位默认键走系统路由 Profile */
function resolveEmbeddingTarget(modelKey: string) {
  if (modelKey && modelKey !== 'embedding.default') {
    return { mode: 'model' as const, modelKey };
  }
  return { mode: 'profile' as const, profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING };
}

/** 知识库管理、平台库发布挂载、文档/Q&A/切片编排与双端观测服务 */
export interface SubmitDocumentInternalOptions {
  /** 仅允许受信任服务端能力包（如总管家 sys_kb）受控转接同租户已确认对话附件，不暴露给外部 HTTP DTO */
  readonly allowChatAttachment?: boolean;
}

const ALLOWED_KB_DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/html',
]);

const ALLOWED_KB_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function assertSupportedKbFileMimeAndSize(
  fileInfo: { readonly mimeType: string; readonly sizeBytes: number },
  sourceType: 'FILE' | 'IMAGE',
): void {
  const maxBytes = sourceType === 'IMAGE' ? KB_CONSTANTS.MAX_IMAGE_BYTES : KB_CONSTANTS.MAX_DOCUMENT_BYTES;
  if (fileInfo.sizeBytes > maxBytes) {
    throw AppError.of({
      code: 'KB_GUARDRAIL_EXCEEDED',
      httpStatus: 422,
      message: `文件体积超出上限（${Math.round(maxBytes / (1024 * 1024))}MB）`,
    });
  }
  const normalizedMime = fileInfo.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const allowedMimes = sourceType === 'IMAGE' ? ALLOWED_KB_IMAGE_MIMES : ALLOWED_KB_DOCUMENT_MIMES;
  if (!allowedMimes.has(normalizedMime)) {
    throw AppError.of({
      code: 'FILE_POLICY_VIOLATION',
      httpStatus: 422,
      message: `不支持的入库文件类型：${fileInfo.mimeType}`,
    });
  }
}

async function resolveConfirmedKbUploadFile(
  fileQueryPort: FileQueryPort,
  ctx: TenantContext,
  storageFileId: FileId,
  sourceType: 'FILE' | 'IMAGE',
  internalOpts?: SubmitDocumentInternalOptions,
): Promise<{ originalFileName: string; mimeType: string; sizeBytes: number; resolvedSourceType: 'FILE' | 'IMAGE' }> {
  const expectedScene = sourceType === 'IMAGE' ? KB_FILE_SCENES.IMAGE : KB_FILE_SCENES.DOCUMENT;
  try {
    const confirmed = await fileQueryPort.getConfirmedFile(ctx.tenantId, storageFileId, expectedScene);
    const maxBytes = sourceType === 'IMAGE' ? KB_CONSTANTS.MAX_IMAGE_BYTES : KB_CONSTANTS.MAX_DOCUMENT_BYTES;
    if (confirmed.sizeBytes > maxBytes) {
      throw AppError.of({
        code: 'KB_GUARDRAIL_EXCEEDED',
        httpStatus: 422,
        message: `文件体积超出上限（${Math.round(maxBytes / (1024 * 1024))}MB）`,
      });
    }
    return { ...confirmed, resolvedSourceType: sourceType };
  } catch (err) {
    const isSceneViolation = err instanceof AppError && err.code === 'FILE_POLICY_VIOLATION';
    if (!internalOpts?.allowChatAttachment || !isSceneViolation) {
      throw err;
    }
    // FR-C03 & F-05 / CR-03：受控降级复用同租户已确认的 agent/chat_attachment，
    // 按真实 MIME 自动区分图片（IMAGE）与文档（FILE），强制校验各自白名单与体积上限。
    const chatFile = await fileQueryPort.getConfirmedFile(ctx.tenantId, storageFileId, {actor:ctx,
      bizDomain: 'agent',
      bizScene: 'chat_attachment',
    });
    const normalizedMime = chatFile.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    const resolvedSourceType: 'FILE' | 'IMAGE' = ALLOWED_KB_IMAGE_MIMES.has(normalizedMime)
      ? 'IMAGE'
      : 'FILE';
    assertSupportedKbFileMimeAndSize(chatFile, resolvedSourceType);
    return { ...chatFile, resolvedSourceType };
  }
}

export function createKbManagementService(deps: KbManagementServiceDeps) {
  async function enqueueIngest(
    ctx: TenantContext,
    payload: KbIngestJobPayload,
    opts: { readonly delivery: 'stable' | 'fresh' },
  ): Promise<void> {
    const replayable = await loadReplayableIngestPayload(
      deps.db,
      ctx.tenantId,
      payload.documentId,
      payload.targetVersion,
    );
    const businessKey = buildKbIngestBusinessKey(payload.documentId, payload.targetVersion);
    const deliveryId =
      opts.delivery === 'stable'
        ? buildStableDeliveryId(ctx.tenantId, 'kb.ingest', businessKey)
        : buildFreshDeliveryId();
    await deps.jobQueue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, {
      traceId: ctx.traceId,
      tenantId: ctx.tenantId,
      idempotencyKey: businessKey,
      deliveryId,
      triggerSource: 'event',
      triggeredBy: ctx.userId,
      payload: replayable,
    });
  }

  async function persistReplayInput(
    tx: Parameters<typeof kbReplayRepository.upsert>[0],
    tenantId: TenantContext['tenantId'],
    input: {
      readonly documentId: KbDocumentId;
      readonly targetVersion: number;
      readonly sourceType: KbIngestJobPayload['sourceType'];
      readonly plainText?: string;
      readonly qaItems?: KbIngestJobPayload['qaItems'];
      readonly forceOcr?: boolean;
      readonly imageParseMode?: string;
    },
  ): Promise<void> {
    await kbReplayRepository.upsert(tx, tenantId, {
      id: `kbri_${IdFactory.trace().slice(4)}`,
      documentId: input.documentId,
      targetVersion: input.targetVersion,
      sourceType: input.sourceType,
      plainText: input.plainText ?? null,
      qaItemsJson: (input.qaItems ?? null) as readonly Record<string, unknown>[] | null,
      forceOcr: input.forceOcr ?? null,
      imageParseMode: input.imageParseMode ?? null,
    });
  }

  /** 批量加载租户下各知识库绑定的数字员工名称映射（分离 TenantTx 与 PlatformTx，避免品牌类型冲突与单连接并发） */
  async function loadBoundAgentNamesMap(
    ctx: TenantContext,
    bindings: readonly { readonly agentCode: string; readonly boundKbIds: readonly string[] }[],
  ): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (bindings.every((b) => b.boundKbIds.length === 0)) return map;
    const presets = await withPlatformAdminTransaction(deps.db, (tx) =>
      agentPresetRepository.listPresetsPlatform(tx, {}),
    );
    const presetNameMap = new Map(presets.map((p) => [p.agentCode, p.name]));
    for (const binding of bindings) {
      const displayName = presetNameMap.get(binding.agentCode) ?? binding.agentCode;
      for (const kbId of binding.boundKbIds) {
        const list = map.get(kbId) ?? [];
        if (!list.includes(displayName)) list.push(displayName);
        map.set(kbId, list);
      }
    }
    return map;
  }

  /** 统一可读知识库解析：allowUnmountedPlatform 仅限只读列表/问答/切片预览，严格校验 PUBLISHED 与行业可见性 */
  async function resolveReadableKb(
    ctx: TenantContext,
    kbId: KbId,
    opts?: { readonly allowUnmountedPlatform?: boolean },
  ): Promise<KnowledgeBaseRow> {
    const { own, mountedIds, tenantIndustry } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const foundOwn = await kbRepository.findById(tx, ctx.tenantId, kbId);
      if (foundOwn) return { own: foundOwn, mountedIds: [] as KbId[], tenantIndustry: null as string | null };
      const mounted = await kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId);
      const tenant = opts?.allowUnmountedPlatform ? await tenantRepository.findById(tx, ctx.tenantId) : null;
      return { own: null, mountedIds: mounted, tenantIndustry: tenant?.industry ?? null };
    });
    if (own) {
      if (!canReadOwnKb(ctx, own)) {
        throw AppError.forbidden('门店角色无权访问其他门店专属知识库');
      }
      return own;
    }

    const isMounted = mountedIds.includes(kbId);
    if (!isMounted && !opts?.allowUnmountedPlatform) {
      throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在或无权访问' });
    }
    const platformKb = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.findById(tx, PLATFORM_TENANT_ID, kbId),
    );
    if (!platformKb || platformKb.scope !== 'PLATFORM_SHARED' || platformKb.status !== 'PUBLISHED') {
      throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在或无权访问' });
    }
    if (!isMounted && platformKb.industry !== null) {
      if (!tenantIndustry || platformKb.industry !== tenantIndustry) {
        throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在或无权访问' });
      }
    }
    return platformKb;
  }

  return {
    async listMerchantKbs(ctx: TenantContext): Promise<{
      readonly ownKbs: Array<KnowledgeBaseRow & { readonly boundAgentNames: readonly string[] }>;
      readonly mountedPlatformKbs: Array<KnowledgeBaseRow & { readonly boundAgentNames: readonly string[] }>;
    }> {
      const { ownKbs, mountedIds, bindings } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const listedOwn = (await kbRepository.listByTenant(tx, ctx.tenantId)).filter((kb) => canReadOwnKb(ctx, kb));
        const listedMounted = await kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId);
        const listedBindings = await tenantAgentBindingRepository.listByTenant(tx, ctx.tenantId);
        return { ownKbs: listedOwn, mountedIds: listedMounted, bindings: listedBindings };
      });
      const [mountedPlatformKbs, boundMap] = await Promise.all([
        mountedIds.length > 0
          ? withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
              kbRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
                scope: 'PLATFORM_SHARED',
                status: 'PUBLISHED',
                kbIds: mountedIds,
              }),
            )
          : Promise.resolve([] as KnowledgeBaseRow[]),
        loadBoundAgentNamesMap(ctx, bindings),
      ]);
      return {
        ownKbs: ownKbs.map((kb) => ({ ...kb, boundAgentNames: boundMap.get(kb.id) ?? [] })),
        mountedPlatformKbs: mountedPlatformKbs.map((kb) => ({ ...kb, boundAgentNames: boundMap.get(kb.id) ?? [] })),
      };
    },

    async createMerchantKb(ctx: TenantContext, body: CreateKbBody): Promise<KnowledgeBaseRow> {
      const scope = body.scope;
      const storeId = scope === 'STORE_SCOPED' ? (body.storeId ?? ctx.storeId) : null;
      if (scope === 'STORE_SCOPED' && !storeId) {
        throw AppError.validation({ storeId: ['门店专属知识库必须指定所属门店'] });
      }
      if (ctx.role === 'store_operator') {
        throw AppError.forbidden('门店专员仅具备只读权限，不可创建知识库');
      }
      if (ctx.role === 'store_manager' && (scope !== 'STORE_SCOPED' || storeId !== ctx.storeId)) {
        throw AppError.forbidden('店长仅可创建本门店专属知识库');
      }

      const softLimit = ctx.entitlements?.kbLimitPerTenant ?? KB_CONSTANTS.DEFAULT_KB_LIMIT_PER_TENANT;
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const count = await kbRepository.countActiveByTenant(tx, ctx.tenantId);
        if (count >= softLimit) {
          throw AppError.of({
            code: 'KB_QUOTA_EXCEEDED',
            httpStatus: 403,
            message: `知识库数量已达当前上限（${softLimit} 个），请联系客服或升级企业版扩容`,
            action: 'UPGRADE_PLAN',
          });
        }
        return kbRepository.create(tx, ctx.tenantId, {
          id: IdFactory.kb(),
          storeId,
          name: body.name,
          description: body.description ?? null,
          scope,
          icon: body.icon ?? null,
          bizScope: body.bizScope ?? 'general',
          status: 'ACTIVE',
          metadataJson: body.metadata ?? {},
          embeddingModelKey: body.embeddingModelKey ?? 'embedding.default',
          embeddingDimensions: body.embeddingDimensions ?? KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
          createdBy: ctx.userId,
        });
      });
    },

    async getKbDetail(
      ctx: TenantContext,
      kbId: KbId,
    ): Promise<KnowledgeBaseRow & { readonly boundAgentNames: readonly string[] }> {
      const kb = await resolveReadableKb(ctx, kbId);
      const bindings = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantAgentBindingRepository.listByTenant(tx, ctx.tenantId),
      );
      const boundMap = await loadBoundAgentNamesMap(ctx, bindings);
      return { ...kb, boundAgentNames: boundMap.get(kb.id) ?? [] };
    },

    async updateMerchantKb(ctx: TenantContext, kbId: KbId, body: UpdateKbBody): Promise<KnowledgeBaseRow> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        // 归档知识库时同事务原子剔除员工精准绑定，防止残留脏引用
        if (body.status === 'ARCHIVED') {
          await tenantAgentBindingRepository.removeKbIdReferences(tx, ctx.tenantId, kbId, ctx.userId);
        }
        const updated = await kbRepository.update(tx, ctx.tenantId, kbId, {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.icon !== undefined ? { icon: body.icon } : {}),
          ...(body.bizScope !== undefined ? { bizScope: body.bizScope } : {}),
          ...(body.metadata !== undefined ? { metadataJson: body.metadata } : {}),
          ...(body.status !== undefined && body.status !== 'PUBLISHED' ? { status: body.status } : {}),
        });
        return updated!;
      });
    },

    /** 商家端只读预检：查询本租户下有哪些数字员工精准绑定了指定知识库 */
    async getMerchantKbReferences(ctx: TenantContext, kbId: KbId): Promise<AgentReferenceCheckDto> {
      const [agentCodes, presets] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          tenantAgentBindingRepository.listAgentCodesReferencingKb(tx, ctx.tenantId, kbId),
        ),
        withPlatformAdminTransaction(deps.db, (tx) =>
          agentPresetRepository.listPresetsPlatform(tx, {}),
        ),
      ]);
      const nameMap = new Map(presets.map((p) => [p.agentCode, p.name]));
      return {
        affectedAgents: agentCodes.map((agentCode) => ({
          agentCode,
          agentName: nameMap.get(agentCode) ?? agentCode,
        })),
      };
    },

    async deleteMerchantKb(ctx: TenantContext, kbId: KbId): Promise<void> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        await tenantAgentBindingRepository.removeKbIdReferences(tx, ctx.tenantId, kbId, ctx.userId);
        await kbRepository.softDelete(tx, ctx.tenantId, kbId);
      });
      const cleanupPayload: KbCleanupDeletedJobPayload = { tenantId: ctx.tenantId, kbId };
      await deps.jobQueue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED, {
        traceId: ctx.traceId,
        tenantId: ctx.tenantId,
        idempotencyKey: `kb.cleanup:${kbId}`,
        deliveryId: buildFreshDeliveryId(),
        triggerSource: 'event',
        triggeredBy: ctx.userId,
        payload: cleanupPayload,
      });
    },

    async listPlatformCatalog(ctx: TenantContext): Promise<Array<KnowledgeBaseRow & { mounted: boolean }>> {
      const { tenantIndustry, mountedIds } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [tenant, mounted] = await Promise.all([
          tenantRepository.findById(tx, ctx.tenantId),
          kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId),
        ]);
        return { tenantIndustry: tenant?.industry ?? null, mountedIds: mounted };
      });
      const parsedIndustry = TenantIndustrySchema.safeParse(tenantIndustry);
      const published = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        kbRepository.listPlatformKbsForTenant(tx, PLATFORM_TENANT_ID, {
          tenantIndustry: parsedIndustry.success ? parsedIndustry.data : null,
          mountedKbIds: mountedIds,
        }),
      );
      const mountedSet = new Set<string>(mountedIds);
      return published.map((kb) => ({ ...kb, mounted: mountedSet.has(kb.id) }));
    },

    async mountPlatformKb(ctx: TenantContext, kbId: KbId): Promise<void> {
      if (ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业老板（tenant_owner）可挂载或卸载平台官方行业知识库');
      }
      const platformKb = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        kbRepository.findById(tx, PLATFORM_TENANT_ID, kbId),
      );
      if (!platformKb || platformKb.scope !== 'PLATFORM_SHARED' || platformKb.status !== 'PUBLISHED') {
        throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '目标平台官方知识库不存在或尚未发布' });
      }
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (platformKb.industry !== null) {
          const tenant = await tenantRepository.findById(tx, ctx.tenantId);
          const tenantIndustry = tenant?.industry ?? null;
          if (!tenantIndustry || platformKb.industry !== tenantIndustry) {
            throw AppError.forbidden('当前企业行业无权挂载该行业专属官方知识库');
          }
        }
        await kbRepository.mountPlatformKb(tx, ctx.tenantId, {
          id: IdFactory.kbMount(),
          kbId,
          mountedBy: ctx.userId,
          mountSource: 'USER_MANUAL',
        });
      });
    },

    async unmountPlatformKb(ctx: TenantContext, kbId: KbId): Promise<void> {
      if (ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业老板（tenant_owner）可挂载或卸载平台官方行业知识库');
      }
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        await tenantAgentBindingRepository.removeKbIdReferences(tx, ctx.tenantId, kbId, ctx.userId);
        await kbRepository.unmountPlatformKb(tx, ctx.tenantId, kbId, 'USER_MANUAL');
      });
    },

    async submitDocument(
      ctx: TenantContext,
      kbId: KbId,
      body: CreateKbDocumentBody,
      internalOpts?: SubmitDocumentInternalOptions,
    ): Promise<KbDocumentRow> {
      const kb = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        kbRepository.findById(tx, ctx.tenantId, kbId),
      );
      if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
      assertCanWriteKb(ctx, kb);

      let fileInfo: { originalFileName: string; mimeType: string; sizeBytes: number } | undefined;
      let effectiveSourceType = body.sourceType;
      let contentHash: string | null = null;
      if (body.sourceType === 'FILE' || body.sourceType === 'IMAGE') {
        if (!body.storageFileId) {
          throw AppError.validation({ storageFileId: ['文件或图片入库必须提供已确认的 storageFileId'] });
        }
        const confirmed = await resolveConfirmedKbUploadFile(
          deps.fileQueryPort,
          ctx,
          body.storageFileId,
          body.sourceType,
          internalOpts,
        );
        effectiveSourceType = confirmed.resolvedSourceType;
        fileInfo = confirmed;
        contentHash = sha256Text(`${confirmed.originalFileName}:${confirmed.sizeBytes}:${confirmed.mimeType}`);
      } else {
        if (!body.plainText?.trim()) {
          throw AppError.validation({ plainText: ['纯文本入库内容不能为空'] });
        }
        contentHash = sha256Text(body.plainText.trim());
      }

      // FR-15 内容指纹去重（REJECT 拒绝并返回已有 ID；OVERWRITE 递增版本零停机覆盖）
      const existingDup = contentHash
        ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            kbDocumentRepository.findDocumentByContentHash(tx, ctx.tenantId, kbId, contentHash!),
          )
        : null;

      if (existingDup) {
        if (body.duplicatePolicy === 'REJECT') {
          throw AppError.of({
            code: 'KB_DUPLICATE_DOCUMENT',
            httpStatus: 409,
            message: '知识库中已存在相同内容的文档，如需覆盖请指定 duplicatePolicy=OVERWRITE',
            meta: {
              existingDocumentId: existingDup.id,
              existingDocumentTitle: existingDup.title,
            },
          });
        }
        return this.overrideDocument(
          ctx,
          kbId,
          existingDup.id as KbDocumentId,
          {
            title: body.title,
            storageFileId: body.storageFileId,
            plainText: body.plainText,
            forceOcr: body.forceOcr,
            imageParseMode: body.imageParseMode,
            effectiveFrom: body.effectiveFrom,
            expiresAt: body.expiresAt,
          },
          internalOpts,
        );
      }

      const doc = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const created = await kbDocumentRepository.createDocument(tx, ctx.tenantId, {
          id: IdFactory.kbDocument(),
          kbId,
          title: body.title,
          sourceType: effectiveSourceType,
          sourceChannel: body.sourceChannel,
          storageFileId: body.storageFileId ?? null,
          originalFileName: fileInfo?.originalFileName ?? null,
          mimeType: fileInfo?.mimeType ?? null,
          fileSizeBytes: fileInfo?.sizeBytes ?? 0,
          contentHash,
          metadataJson: body.metadata ?? {},
          effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : null,
          expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
          createdBy: ctx.userId,
        });
        await persistReplayInput(tx, ctx.tenantId, {
          documentId: created.id as KbDocumentId,
          targetVersion: 1,
          sourceType: effectiveSourceType,
          plainText: body.plainText,
          forceOcr: body.forceOcr,
          imageParseMode: body.imageParseMode,
        });
        return created;
      });

      await enqueueIngest(
        ctx,
        {
          tenantId: ctx.tenantId,
          kbId,
          documentId: doc.id as KbDocumentId,
          targetVersion: 1,
          sourceType: effectiveSourceType,
        },
        { delivery: 'stable' },
      );

      return doc;
    },

    async overrideDocument(
      ctx: TenantContext,
      kbId: KbId,
      docId: KbDocumentId,
      body: OverrideKbDocumentBody,
      internalOpts?: SubmitDocumentInternalOptions,
    ): Promise<KbDocumentRow> {
      const existingDoc = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        const doc = await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, docId);
        if (!doc || doc.kbId !== kbId) {
          throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        }
        return doc;
      });

      // F-05 修复：当 overrideDocument 携带新 storageFileId 时，同样强制执行文件归属/场景/MIME/体积校验
      let verifiedFileInfo: { originalFileName: string; mimeType: string; sizeBytes: number } | undefined;
      if (body.storageFileId && (existingDoc.sourceType === 'FILE' || existingDoc.sourceType === 'IMAGE')) {
        verifiedFileInfo = await resolveConfirmedKbUploadFile(
          deps.fileQueryPort,
          ctx,
          body.storageFileId,
          existingDoc.sourceType,
          internalOpts,
        );
      }

      if (existingDoc.sourceType === 'PLAIN_TEXT' && !body.plainText?.trim()) {
        throw AppError.validation({ plainText: ['纯文本覆盖必须提供原文'] });
      }

      const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const doc = await kbDocumentRepository.lockForOverride(tx, ctx.tenantId, docId);
        if (!doc || doc.kbId !== kbId) {
          throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        }
        const nextVersion = doc.latestVersion + 1;
        const isManualPlatformEdit =
          ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID;
        // 覆盖期间 activeVersion 保持旧版不变，确保零停机检索；平台人工改写浅合并打标防 Seed 覆盖
        const next = await kbDocumentRepository.updateDocument(tx, ctx.tenantId, docId, {
          ...(body.title ? { title: body.title } : {}),
          ...(body.storageFileId ? { storageFileId: body.storageFileId } : {}),
          ...(verifiedFileInfo
            ? {
                originalFileName: verifiedFileInfo.originalFileName,
                mimeType: verifiedFileInfo.mimeType,
                fileSizeBytes: verifiedFileInfo.sizeBytes,
              }
            : {}),
          ...(body.effectiveFrom !== undefined
            ? { effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : null }
            : {}),
          ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt ? new Date(body.expiresAt) : null } : {}),
          ...(isManualPlatformEdit
            ? { metadataJson: { ...(doc.metadataJson ?? {}), manuallyEdited: true } }
            : {}),
          latestVersion: nextVersion,
          status: 'QUEUED',
          errorCode: null,
          errorMessage: null,
        });
        await persistReplayInput(tx, ctx.tenantId, {
          documentId: docId,
          targetVersion: nextVersion,
          sourceType: doc.sourceType,
          plainText: body.plainText,
          forceOcr: body.forceOcr,
          imageParseMode: body.imageParseMode,
        });
        return next;
      });

      await enqueueIngest(
        ctx,
        {
          tenantId: ctx.tenantId,
          kbId,
          documentId: docId,
          targetVersion: updated!.latestVersion,
          sourceType: updated!.sourceType,
        },
        { delivery: 'stable' },
      );
      return updated!;
    },

    async submitQaBatch(ctx: TenantContext, kbId: KbId, body: CreateKbQaBatchBody): Promise<KbDocumentRow> {
      if (body.items.length > KB_CONSTANTS.MAX_QA_BATCH_SIZE) {
        throw AppError.of({
          code: 'KB_GUARDRAIL_EXCEEDED',
          httpStatus: 422,
          message: `单次批量导入 Q&A 不能超过 ${KB_CONSTANTS.MAX_QA_BATCH_SIZE} 条`,
        });
      }
      const doc = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        const created = await kbDocumentRepository.createDocument(tx, ctx.tenantId, {
          id: IdFactory.kbDocument(),
          kbId,
          title: body.title ?? `结构化 Q&A（${body.items.length} 条）`,
          sourceType: 'QA_SET',
          sourceChannel: body.sourceChannel,
          createdBy: ctx.userId,
        });
        await persistReplayInput(tx, ctx.tenantId, {
          documentId: created.id as KbDocumentId,
          targetVersion: 1,
          sourceType: 'QA_SET',
          qaItems: body.items,
        });
        return created;
      });

      await enqueueIngest(
        ctx,
        {
          tenantId: ctx.tenantId,
          kbId,
          documentId: doc.id as KbDocumentId,
          targetVersion: 1,
          sourceType: 'QA_SET',
        },
        { delivery: 'stable' },
      );
      return doc;
    },

    /** 服务端原生批量提交文档（上限 10 份）：前置统一鉴权，逐项处理并捕获单条错误返回结构化回执，绝不中途上抛丢失成功项 */
    async submitDocumentsBatch(
      ctx: TenantContext,
      kbId: KbId,
      body: CreateKbDocumentsBatchBody,
    ): Promise<BatchSubmitKbDocumentsResultDto<KbDocumentRow>> {
      const kb = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        kbRepository.findById(tx, ctx.tenantId, kbId),
      );
      if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
      assertCanWriteKb(ctx, kb);

      const results: BatchSubmitKbDocumentItemResultDto<KbDocumentRow>[] = [];
      let createdCount = 0;
      let duplicateCount = 0;
      let failedCount = 0;

      for (let i = 0; i < body.items.length; i += 1) {
        const item = body.items[i]!;
        try {
          const doc = await this.submitDocument(ctx, kbId, item);
          createdCount += 1;
          results.push({ index: i, title: item.title, status: 'CREATED', document: doc });
        } catch (err) {
          if (err instanceof AppError && err.code === 'KB_DUPLICATE_DOCUMENT') {
            duplicateCount += 1;
            const meta = (err.meta ?? {}) as Record<string, unknown>;
            results.push({
              index: i,
              title: item.title,
              status: 'DUPLICATE',
              existingDocumentId:
                typeof meta.existingDocumentId === 'string' ? (meta.existingDocumentId as KbDocumentId) : undefined,
              existingDocumentTitle:
                typeof meta.existingDocumentTitle === 'string' ? meta.existingDocumentTitle : item.title,
              errorCode: err.code,
              errorMessage: err.message,
            });
          } else {
            failedCount += 1;
            results.push({
              index: i,
              title: item.title,
              status: 'FAILED',
              errorCode: err instanceof AppError ? err.code : 'UNKNOWN_ERROR',
              errorMessage: err instanceof Error ? err.message : '提交失败，请稍后重试',
            });
          }
        }
      }

      return { results, createdCount, duplicateCount, failedCount };
    },

    async listDocuments(
      ctx: TenantContext,
      kbId: KbId,
      query: {
        status?: KbDocumentStatus;
        statusGroup?: KbDocumentStatusGroup;
        keyword?: string;
        page: number;
        pageSize: number;
        contentKind?: 'material' | 'qa_batch';
      },
    ) {
      const kb = await resolveReadableKb(ctx, kbId, { allowUnmountedPlatform: true });
      const targetTenantId = kb.tenantId as TenantId;
      return withTenantTransaction(deps.db, targetTenantId, (tx) =>
        kbDocumentRepository.listDocuments(tx, targetTenantId, kbId, query),
      );
    },

    async updateDocumentMeta(
      ctx: TenantContext,
      kbId: KbId,
      docId: KbDocumentId,
      body: UpdateKbDocumentBody,
    ): Promise<KbDocumentRow> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        const existingDoc = await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, docId);
        if (!existingDoc || existingDoc.kbId !== kbId) {
          throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        }
        const isManualPlatformEdit =
          ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID;
        const mergedMetadata =
          isManualPlatformEdit || body.metadata !== undefined
            ? {
                ...(existingDoc.metadataJson ?? {}),
                ...(body.metadata ?? {}),
                ...(isManualPlatformEdit ? { manuallyEdited: true } : {}),
              }
            : undefined;
        const updated = await kbDocumentRepository.updateDocument(tx, ctx.tenantId, docId, {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(mergedMetadata !== undefined ? { metadataJson: mergedMetadata } : {}),
          ...(body.effectiveFrom !== undefined
            ? { effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : null }
            : {}),
          ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt ? new Date(body.expiresAt) : null } : {}),
        });
        if (!updated) throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        return updated;
      });
    },

    async retryFailedDocument(ctx: TenantContext, kbId: KbId, docId: KbDocumentId): Promise<KbDocumentRow> {
      const doc = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        const existing = await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, docId);
        if (!existing || existing.kbId !== kbId) {
          throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        }
        if (existing.status !== 'FAILED') {
          throw AppError.conflict('仅 FAILED 状态的文档支持手动重跑', 'RESOURCE_CONFLICT');
        }
        return existing;
      });

      await loadReplayableIngestPayload(deps.db, ctx.tenantId, docId, doc!.latestVersion);
      const queued = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        kbDocumentRepository.retryFailedVersion(tx, ctx.tenantId, docId, doc!.latestVersion),
      );
      if (!queued) throw AppError.conflict('文档状态已变化，请刷新后重试', 'RESOURCE_CONFLICT');
      await enqueueIngest(
        ctx,
        {
          tenantId: ctx.tenantId,
          kbId,
          documentId: docId,
          targetVersion: doc!.latestVersion,
          sourceType: doc!.sourceType,
        },
        { delivery: 'fresh' },
      );
      return queued;
    },

    async getDocumentDownloadUrl(ctx: TenantContext, kbId: KbId, docId: KbDocumentId) {
      const kb = await this.getKbDetail(ctx, kbId);
      const targetTenantId = kb.tenantId as TenantId;
      const doc = await withTenantTransaction(deps.db, targetTenantId, (tx) =>
        kbDocumentRepository.findDocumentById(tx, targetTenantId, docId),
      );
      if (!doc || doc.kbId !== kbId || !doc.storageFileId) {
        throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档或原文件不存在' });
      }
      const targetCtx: TenantContext = { ...ctx, tenantId: targetTenantId };
      return deps.fileService.getDownloadUrl(targetCtx, doc.storageFileId as FileId, 300);
    },

    async deleteDocument(ctx: TenantContext, kbId: KbId, docId: KbDocumentId): Promise<void> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        const doc = await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, docId);
        if (!doc || doc.kbId !== kbId) {
          throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        }
        await kbDocumentRepository.softDeleteDocument(tx, ctx.tenantId, docId);
        if (doc.activeVersion > 0) {
          await kbRepository.adjustStats(tx, ctx.tenantId, kbId, {
            docCount: -1,
            storageBytes: -doc.fileSizeBytes,
          });
        }
      });
    },

    async listQa(ctx: TenantContext, kbId: KbId, page: number, pageSize: number, keyword?: string) {
      const kb = await resolveReadableKb(ctx, kbId, { allowUnmountedPlatform: true });
      const targetTenantId = kb.tenantId as TenantId;
      return withTenantTransaction(deps.db, targetTenantId, (tx) =>
        kbDocumentRepository.listQaParentChunks(tx, targetTenantId, kbId, page, pageSize, keyword),
      );
    },

    /** 删除单条标准问答切片：限 QA 切片且校验写权限，同事务软删父/子/资产并递减 chunkCount */
    async deleteQaChunk(ctx: TenantContext, kbId: KbId, chunkId: KbParentChunkId): Promise<void> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const kb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!kb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, kb);
        const existing = await kbDocumentRepository.findParentChunkById(tx, ctx.tenantId, chunkId);
        if (!existing || existing.kbId !== kbId) {
          throw AppError.of({ code: 'KB_CHUNK_NOT_FOUND', httpStatus: 404, message: '标准问答不存在' });
        }
        if (existing.chunkType !== 'QA') {
          throw AppError.validation({ chunkId: ['仅标准问答支持单独删除，文档段落请使用停用开关'] });
        }
        const deleted = await kbDocumentRepository.softDeleteQaParentChunk(tx, ctx.tenantId, kbId, chunkId);
        if (deleted) {
          await kbRepository.adjustStats(tx, ctx.tenantId, kbId, { chunkCount: -1 });
          if (ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID) {
            const parentDoc = await kbDocumentRepository.findDocumentById(
              tx,
              ctx.tenantId,
              existing.documentId as KbDocumentId,
            );
            if (parentDoc) {
              await kbDocumentRepository.updateDocument(tx, ctx.tenantId, parentDoc.id as KbDocumentId, {
                metadataJson: { ...(parentDoc.metadataJson ?? {}), manuallyEdited: true },
              });
            }
          }
        }
      });
    },

    async exportQa(ctx: TenantContext, kbId: KbId, format: 'json' | 'csv'): Promise<{ contentType: string; body: string }> {
      // 批量导出须自有或已挂载，禁止绕过挂载拖取未挂载官方行业库全量问答
      await resolveReadableKb(ctx, kbId);
      const { items } = await this.listQa(ctx, kbId, 1, 5000);
      if (format === 'json') {
        return {
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(
            items.map((i) => ({
              id: i.id,
              question: i.qaQuestion,
              similarQuestions: i.qaSimilarQuestions,
              answer: i.qaAnswer,
              isEnabled: i.isEnabled,
              effectiveFrom: i.effectiveFrom,
              expiresAt: i.expiresAt,
            })),
            null,
            2,
          ),
        };
      }
      const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
      const lines = ['question,similar_questions,answer,is_enabled'];
      for (const i of items) {
        lines.push(
          [
            esc(i.qaQuestion ?? ''),
            esc((i.qaSimilarQuestions ?? []).join('|')),
            esc(i.qaAnswer ?? ''),
            String(i.isEnabled),
          ].join(','),
        );
      }
      return { contentType: 'text/csv; charset=utf-8', body: lines.join('\n') };
    },

    async listDocChunks(
      ctx: TenantContext,
      kbId: KbId,
      docId: KbDocumentId,
      page: number,
      pageSize: number,
      filter?: { readonly keyword?: string; readonly enabled?: KbChunkEnabledFilter },
    ) {
      const kb = await resolveReadableKb(ctx, kbId, { allowUnmountedPlatform: true });
      const targetTenantId = kb.tenantId as TenantId;
      return withTenantTransaction(deps.db, targetTenantId, async (tx) => {
        const doc = await kbDocumentRepository.findDocumentById(tx, targetTenantId, docId);
        if (!doc || doc.kbId !== kbId) {
          throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        }
        const ver = doc.activeVersion > 0 ? doc.activeVersion : doc.latestVersion;
        const { items, total } = await kbDocumentRepository.listParentChunksByDoc(
          tx,
          targetTenantId,
          docId,
          ver,
          page,
          pageSize,
          filter,
        );
        const assets = await kbDocumentRepository.listAssetsByParentIds(
          tx,
          targetTenantId,
          items.map((c) => c.id as KbParentChunkId),
        );
        const assetMap = new Map<string, KbParentChunkAssetDto[]>();
        for (const a of assets) {
          const list = assetMap.get(a.parentChunkId) ?? [];
          list.push({
            id: a.id as KbChunkAssetId,
            mediaType: a.mediaType,
            caption: a.caption,
            pageNo: a.pageNo,
          });
          assetMap.set(a.parentChunkId, list);
        }
        return {
          total,
          items: items.map((c) => ({ ...c, assets: assetMap.get(c.id) ?? [] })),
        };
      });
    },

    async updateChunk(
      ctx: TenantContext,
      kbId: KbId,
      chunkId: KbParentChunkId,
      body: UpdateKbChunkBody,
    ): Promise<KbParentChunkRow> {
      const { kb, chunk } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const foundKb = await kbRepository.findById(tx, ctx.tenantId, kbId);
        if (!foundKb) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库不存在' });
        assertCanWriteKb(ctx, foundKb);
        const foundChunk = await kbDocumentRepository.findParentChunkById(tx, ctx.tenantId, chunkId);
        if (!foundChunk || foundChunk.kbId !== kbId) {
          throw AppError.of({ code: 'KB_CHUNK_NOT_FOUND', httpStatus: 404, message: '切片不存在' });
        }
        return { kb: foundKb, chunk: foundChunk };
      });

      const contentChanged =
        body.content !== undefined ||
        body.qaQuestion !== undefined ||
        body.qaSimilarQuestions !== undefined ||
        body.qaAnswer !== undefined;

      // 仅改启停/标签/有效期：免算力立即生效
      if (!contentChanged) {
        const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const row = await kbDocumentRepository.updateParentChunkAndChildrenFlags(tx, ctx.tenantId, chunkId, {
            ...(body.isEnabled !== undefined ? { isEnabled: body.isEnabled } : {}),
            ...(body.metadata !== undefined ? { metadataJson: body.metadata } : {}),
            ...(body.effectiveFrom !== undefined
              ? { effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : null }
              : {}),
            ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt ? new Date(body.expiresAt) : null } : {}),
          });
          if (ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID) {
            const parentDoc = await kbDocumentRepository.findDocumentById(
              tx,
              ctx.tenantId,
              chunk.documentId as KbDocumentId,
            );
            if (parentDoc) {
              await kbDocumentRepository.updateDocument(tx, ctx.tenantId, parentDoc.id as KbDocumentId, {
                metadataJson: { ...(parentDoc.metadataJson ?? {}), manuallyEdited: true },
              });
            }
          }
          return row;
        });
        return updated!;
      }

      // 改正文：走 kb.ingest 聚合结算（FR-06/FR-09/BR-08）→ 安全审核 Fail-Close → 重新切分与向量化
      const nextQuestion = body.qaQuestion ?? chunk.qaQuestion;
      const nextSimilar = body.qaSimilarQuestions ?? chunk.qaSimilarQuestions;
      const nextAnswer = body.qaAnswer ?? chunk.qaAnswer;
      const nextContent =
        chunk.chunkType === 'QA'
          ? `问：${nextQuestion ?? ''}\n答：${nextAnswer ?? ''}`
          : (body.content ?? chunk.content);

      const childDrafts =
        chunk.chunkType === 'QA'
          ? [nextQuestion ?? '', ...nextSimilar]
              .map((q) => q.trim())
              .filter(Boolean)
              .map((q) => ({ content: `${q}\n${(nextAnswer ?? '').slice(0, 120)}` }))
          : splitTextIntoChildren(nextContent, chunk.sectionPath, chunk.pageStart ?? undefined);

      if (!nextContent.trim() || childDrafts.length === 0) {
        throw AppError.validation({ content: ['切片正文不能为空'] });
      }

      const editSeq = Date.now();
      const isPlatform = ctx.tenantId === PLATFORM_TENANT_ID;
      const breakdown: AggregatedSubCallBreakdownItem[] = [];
      let holdId: string | undefined;
      let billingContext: SubCallBillingContext | undefined;

      if (!isPlatform) {
        const estimatedPages = Math.max(1, Math.ceil(nextContent.length / KB_CONSTANTS.CHARS_PER_ESTIMATED_PAGE));
        const hold = await deps.meteringService.estimateAndHold(ctx, {
          meterKey: 'kb.ingest',
          idempotencyKey: `kb_chunk_hold:${chunkId}:${editSeq}`,
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPages },
          ttlSeconds: 300,
          bizRefId: chunkId,
        });
        holdId = hold.holdId;
        billingContext = {
          mode: 'AGGREGATE_TO_PARENT',
          parentBizKey: 'kb.ingest',
          parentHoldId: hold.holdId,
        };
      }

      const settleSubCalls = async () => {
        if (!holdId) return;
        const actualPoints = breakdown.reduce((sum, item) => sum + item.points, 0);
        const costCnyMicros = breakdown.reduce((sum, item) => sum + item.costCnyMicros, 0);
        await deps.meteringService.settleAggregatedCommit(ctx, {
          holdId: holdId as Parameters<MeteringService['settleAggregatedCommit']>[1]['holdId'],
          actualPoints,
          costCnyMicros,
          breakdown,
        });
        holdId = undefined;
      };

      // 查询该切片关联图片资产：IMAGE_DESC 切片仅走纯文字审核，其余仅对 IMAGE 资产走图文联合审核
      const chunkAssets =
        chunk.chunkType === 'IMAGE_DESC'
          ? []
          : (
              await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                kbDocumentRepository.listAssetsByParentIds(tx, ctx.tenantId, [chunkId]),
              )
            ).filter((a) => a.mediaType === 'IMAGE');

      let renewTimer: ReturnType<typeof setInterval> | null = null;
      let holdHeartbeatFailed = false;
      const assertHoldAlive = () => {
        if (holdHeartbeatFailed) {
          throw AppError.of({
            code: 'LEASE_LOST',
            httpStatus: 503,
            retryable: true,
            message: '算力预冻结心跳续期失败，已中止本次更新，请重试',
          });
        }
      };
      if (holdId && deps.meteringService.renewHold) {
        const activeHoldId = holdId;
        renewTimer = setInterval(() => {
          void deps.meteringService
            .renewHold!(ctx, {
              holdId: activeHoldId as Parameters<NonNullable<MeteringService['renewHold']>>[1]['holdId'],
              extendSeconds: 120,
            })
            .then((res) => {
              if (!res.renewed) {
                holdHeartbeatFailed = true;
                deps.logger.warn(
                  { traceId: ctx.traceId, holdId: activeHoldId, status: res.status, reason: res.reason },
                  'kb.updateChunk Hold 心跳续期未生效，触发 Fail-Close',
                );
              }
            })
            .catch((err: unknown) => {
              holdHeartbeatFailed = true;
              deps.logger.warn({ traceId: ctx.traceId, holdId: activeHoldId, err }, 'kb.updateChunk Hold 心跳续期失败，触发 Fail-Close');
            });
        }, 60_000);
      }

      try {
        const textWindows = splitModerationTextWindows(nextContent);
        const modCalls: Array<{
          readonly idempotencyKey: string;
          readonly items: import('@lingshu/model-runtime').ModerationItem[];
        }> = [];
        if (chunkAssets.length === 0) {
          for (const [windowIndex, win] of textWindows.entries()) {
            modCalls.push({
              idempotencyKey: `kb_chunk_mod:${chunkId}:${editSeq}:t${windowIndex}`,
              items: [{ type: 'text', text: win }],
            });
          }
        } else {
          for (const [windowIndex, win] of textWindows.entries()) {
            for (const [imgIndex, asset] of chunkAssets.entries()) {
              modCalls.push({
                idempotencyKey: `kb_chunk_mod:${chunkId}:${editSeq}:t${windowIndex}:i${imgIndex}`,
                items: [
                  { type: 'text', text: win },
                  { type: 'image', cosFileId: asset.storageFileId as import('@lingshu/shared').FileId },
                ],
              });
            }
          }
        }

        for (const call of modCalls) {
          assertHoldAlive();
          let modRes;
          try {
            modRes = await deps.modelRuntime.moderation.check(ctx, {
              target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION },
              idempotencyKey: call.idempotencyKey,
              items: call.items,
              billingContext,
              inputModerationOnly: true,
            });
          } catch (err) {
            // 同步 HTTP 接口遇 429 限流不做 65s 长等待，立即快速返回可读提示并释放冻结
            if (err instanceof AppError && err.code === 'MODEL_RATE_LIMITED') {
              throw AppError.of({
                code: 'MODEL_RATE_LIMITED',
                httpStatus: 429,
                retryable: true,
                message: '审核通道繁忙，请稍后重试',
              });
            }
            throw err;
          }
          breakdown.push({
            invocationId: modRes.meta.invocationId,
            modelKey: modRes.meta.modelKey,
            capabilityFamily: 'moderation.check',
            points: modRes.billingSummary.points,
            costCnyMicros: modRes.billingSummary.costCnyMicros,
          });

          if (modRes.decision !== 'pass') {
            // 违规驳回按已消耗子调用实算结算防白嫖（BR-08）
            await settleSubCalls();
            throw AppError.of({
              code: 'KB_DOCUMENT_UNSAFE',
              httpStatus: 422,
              message: '内容未通过安全审核，请修改后重试',
            });
          }
        }

        assertHoldAlive();
        const embRes = await deps.modelRuntime.embedding.embedBatch(ctx, {
          target: resolveEmbeddingTarget(kb.embeddingModelKey),
          idempotencyKey: `kb_chunk_emb:${chunkId}:${editSeq}`,
          texts: childDrafts.map((c) => c.content),
          dimensions: kb.embeddingDimensions,
          billingContext,
        });
        breakdown.push({
          invocationId: embRes.meta.invocationId,
          modelKey: embRes.meta.modelKey,
          capabilityFamily: 'embedding.embed',
          points: embRes.billingSummary.points,
          costCnyMicros: embRes.billingSummary.costCnyMicros,
        });

        assertHoldAlive();
        const updatedParent = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const updated = await kbDocumentRepository.updateParentChunkAndChildrenFlags(tx, ctx.tenantId, chunkId, {
            content: nextContent,
            qaQuestion: nextQuestion,
            qaSimilarQuestions: nextSimilar,
            qaAnswer: nextAnswer,
            ...(body.isEnabled !== undefined ? { isEnabled: body.isEnabled } : {}),
            ...(body.metadata !== undefined ? { metadataJson: body.metadata } : {}),
            ...(body.effectiveFrom !== undefined
              ? { effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : null }
              : {}),
            ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt ? new Date(body.expiresAt) : null } : {}),
          });
          await kbDocumentRepository.replaceChildrenForParent(tx, ctx.tenantId, chunkId);
          // 同步父切片启停状态，严禁在编辑停用切片时误激活子块与向量（P1-5）
          const nextEnabled = updated!.isEnabled;
          const childRows = childDrafts.map((c, idx) => ({
            id: IdFactory.kbChildChunk(),
            kbId,
            documentId: chunk.documentId as KbDocumentId,
            parentChunkId: chunkId,
            docVersion: chunk.docVersion,
            chunkIndex: idx,
            chunkType: chunk.chunkType,
            sectionPath: chunk.sectionPath,
            pageNo: chunk.pageStart ?? null,
            content: c.content,
            tokenString: deps.tokenizer.tokenizeForIndex(c.content),
            isEnabled: nextEnabled,
            effectiveFrom: updated!.effectiveFrom,
            expiresAt: updated!.expiresAt,
          }));
          await kbDocumentRepository.insertChildChunks(tx, ctx.tenantId, childRows);
          if (ctx.tenantId === PLATFORM_TENANT_ID && ctx.userId !== SYSTEM_KB_SEED_ACTOR_ID) {
            const parentDoc = await kbDocumentRepository.findDocumentById(
              tx,
              ctx.tenantId,
              chunk.documentId as KbDocumentId,
            );
            if (parentDoc) {
              await kbDocumentRepository.updateDocument(tx, ctx.tenantId, parentDoc.id as KbDocumentId, {
                metadataJson: { ...(parentDoc.metadataJson ?? {}), manuallyEdited: true },
              });
            }
          }
          await kbDocumentRepository.insertChunkVectors(
            tx,
            ctx.tenantId,
            childRows.map((c, idx) => ({
              id: IdFactory.kbChunkVector(),
              kbId,
              documentId: chunk.documentId as KbDocumentId,
              childChunkId: c.id,
              docVersion: chunk.docVersion,
              indexVersion: kb.activeIndexVersion,
              embeddingModelKey: embRes.meta.modelKey,
              embeddingDimensions: embRes.dimensions,
              embedding: embRes.vectors[idx]!,
              isActive: nextEnabled,
            })),
          );
          return updated!;
        });

        await settleSubCalls();
        return updatedParent;
      } catch (err) {
        if (holdId) {
          await deps.meteringService
            .releaseHold(ctx, {
              holdId: holdId as Parameters<MeteringService['releaseHold']>[1]['holdId'],
              failureReason: err instanceof Error ? err.message : 'KB_CHUNK_UPDATE_FAILED',
            })
            .catch(() => undefined);
        }
        throw err;
      } finally {
        if (renewTimer) clearInterval(renewTimer);
      }
    },

    async getMerchantAnalyticsOverview(ctx: TenantContext, days = 7) {
      const since = new Date(Date.now() - Math.min(30, Math.max(1, days)) * 86_400_000);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [summary, topZeroHitQueries, topHitDocs] = await Promise.all([
          kbRepository.getSearchAnalytics(tx, ctx.tenantId, since),
          kbRepository.listTopZeroHitQueries(tx, ctx.tenantId, since, 10),
          kbDocumentRepository.listTopHitDocuments(tx, ctx.tenantId, 10),
        ]);
        return {
          days,
          ...summary,
          zeroHitRateBps:
            summary.totalSearches > 0 ? Math.round((summary.zeroHitCount / summary.totalSearches) * 10000) : 0,
          topZeroHitQueries,
          topHitDocuments: topHitDocs.map((d) => ({
            documentId: d.id,
            kbId: d.kbId,
            title: d.title,
            hitCount: d.hitCount,
            lastHitAt: d.lastHitAt,
          })),
        };
      });
    },

    // ==================== 管理端平台官方库与跨租户运维 ====================

    async listPlatformKbsAdmin(): Promise<KnowledgeBaseRow[]> {
      return withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        kbRepository.listByTenant(tx, PLATFORM_TENANT_ID, { scope: 'PLATFORM_SHARED' }),
      );
    },

    async createPlatformKbAdmin(actor: { traceId: TraceId; actorId: UserId; clientIp?: string | null }, body: CreatePlatformKbBody) {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const kb = await kbRepository.create(tx, PLATFORM_TENANT_ID, {
          id: IdFactory.kb(),
          name: body.name,
          description: body.description ?? null,
          scope: 'PLATFORM_SHARED',
          icon: body.icon ?? null,
          industry: body.industry ?? null,
          bizScope: body.bizScope ?? 'general',
          status: 'ACTIVE',
          metadataJson: body.metadata ?? {},
          embeddingModelKey: body.embeddingModelKey ?? 'embedding.default',
          embeddingDimensions: body.embeddingDimensions ?? KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
          createdBy: actor.actorId,
        });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: actor.actorId,
          action: 'kb.platform.create',
          targetType: 'knowledge_base',
          targetId: kb.id,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          afterSnapshot: { name: kb.name, status: kb.status },
        });
        return kb;
      });
    },

    /** 管理端只读预检：查询引用该平台官方库的员工预设与跨租户绑定数量 */
    async getPlatformKbReferencesAdmin(kbId: KbId): Promise<AdminKbReferenceCheckDto> {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const [affectedPresets, affectedTenantBindingCount] = await Promise.all([
          agentPresetRepository.listPresetsReferencingPlatformKbPlatform(tx, kbId),
          tenantAgentBindingRepository.countTenantsReferencingKbPlatform(tx, kbId),
        ]);
        return { affectedPresets, affectedTenantBindingCount };
      });
    },

    async updatePlatformKbAdmin(actor: { traceId: TraceId; actorId: UserId; clientIp?: string | null }, kbId: KbId, body: UpdateKbBody) {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await kbRepository.findById(tx, PLATFORM_TENANT_ID, kbId);
        if (!existing) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '平台官方知识库不存在' });
        if (body.status === 'ARCHIVED') {
          await agentPresetRepository.removePlatformKbFromVersionsPlatform(tx, kbId);
          await tenantAgentBindingRepository.removeKbIdReferencesPlatform(tx, kbId);
        }
        const isManualEdit = actor.actorId !== SYSTEM_KB_SEED_ACTOR_ID;
        const mergedMetadata =
          isManualEdit || body.metadata !== undefined
            ? {
                ...(existing.metadataJson ?? {}),
                ...(body.metadata ?? {}),
                ...(isManualEdit ? { manuallyEdited: true } : {}),
              }
            : undefined;
        const updated = await kbRepository.update(tx, PLATFORM_TENANT_ID, kbId, {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.icon !== undefined ? { icon: body.icon } : {}),
          ...(body.industry !== undefined ? { industry: body.industry } : {}),
          ...(body.bizScope !== undefined ? { bizScope: body.bizScope } : {}),
          ...(mergedMetadata !== undefined ? { metadataJson: mergedMetadata } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
        });
        if (!updated) throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '平台官方知识库不存在' });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: actor.actorId,
          action: 'kb.platform.update',
          targetType: 'knowledge_base',
          targetId: kbId,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          afterSnapshot: { status: updated.status, name: updated.name, industry: updated.industry },
        });
        return updated;
      });
    },

    /** 管理端删除平台官方行业库（仅允许删除草稿或已归档状态，防止误删线上在用库） */
    async deletePlatformKbAdmin(actor: { traceId: TraceId; actorId: UserId; clientIp?: string | null }, kbId: KbId): Promise<{ deleted: true }> {
      await withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await kbRepository.findById(tx, PLATFORM_TENANT_ID, kbId);
        if (!existing || existing.scope !== 'PLATFORM_SHARED') {
          throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '平台官方知识库不存在' });
        }
        if (existing.status === 'PUBLISHED') {
          throw AppError.conflict('已发布的平台行业库请先归档下线后再删除');
        }
        await agentPresetRepository.removePlatformKbFromVersionsPlatform(tx, kbId);
        await tenantAgentBindingRepository.removeKbIdReferencesPlatform(tx, kbId);
        await kbRepository.softDeletePlatformMountsByKbPlatform(tx, kbId);
        await kbRepository.softDelete(tx, PLATFORM_TENANT_ID, kbId);
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: actor.actorId,
          action: 'kb.platform.delete',
          targetType: 'knowledge_base',
          targetId: kbId,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
          beforeSnapshot: { name: existing.name, status: existing.status },
        });
      });
      const cleanupPayload: KbCleanupDeletedJobPayload = { tenantId: PLATFORM_TENANT_ID, kbId };
      await deps.jobQueue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED, {
        traceId: actor.traceId,
        tenantId: PLATFORM_TENANT_ID,
        idempotencyKey: `kb.cleanup.platform:${kbId}`,
        deliveryId: buildFreshDeliveryId(),
        triggerSource: 'event',
        triggeredBy: actor.actorId,
        payload: cleanupPayload,
      });
      return { deleted: true };
    },

    /** 显式断言目标知识库属于平台官方行业库（防管理端路由越权访问租户私域库） */
    async assertPlatformSharedKb(kbId: KbId): Promise<KnowledgeBaseRow> {
      const kb = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        kbRepository.findById(tx, PLATFORM_TENANT_ID, kbId),
      );
      if (!kb || kb.scope !== 'PLATFORM_SHARED') {
        throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '平台知识库不存在' });
      }
      return kb;
    },

    async getTenantsOverviewAdmin() {
      return withPlatformAdminTransaction(deps.db, (tx) => kbRepository.getTenantsOverviewPlatform(tx));
    },

    async listTenantDocumentsAdmin(filter: {
      tenantId?: TenantId;
      keyword?: string;
      status?: KbDocumentStatus;
      page: number;
      pageSize: number;
    }) {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const res = await kbRepository.listDocumentsPlatform(tx, filter);
        // 严禁跨租户返回文档原文，仅返回脱敏元信息与状态摘要
        return {
          total: res.total,
          items: res.items.map((d) => ({
            id: d.id,
            tenantId: d.tenantId,
            tenantName: d.tenantName,
            kbId: d.kbId,
            kbName: d.kbName,
            title: d.title,
            sourceType: d.sourceType,
            status: d.status,
            errorCode: d.errorCode,
            errorMessage: d.errorMessage,
            fileSizeBytes: d.fileSizeBytes,
            pageCount: d.pageCount,
            updatedAt: d.updatedAt,
          })),
        };
      });
    },

    async retryTenantDocumentAdmin(actor: { traceId: TraceId; actorId: UserId; clientIp?: string | null }, tenantId: TenantId, docId: KbDocumentId) {
      const doc = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await kbDocumentRepository.findDocumentById(tx, tenantId, docId);
        if (!existing) throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
        if (existing.status !== 'FAILED') {
          throw AppError.conflict('仅 FAILED 状态文档支持重跑', 'RESOURCE_CONFLICT');
        }
        await auditRepository.append(tx, {
          tenantId,
          actorUserId: actor.actorId,
          action: 'kb.admin.retry_document',
          targetType: 'kb_document',
          targetId: docId,
          traceId: actor.traceId,
          clientIp: actor.clientIp ?? null,
        });
        return existing;
      });

      const targetCtx: TenantContext = {
        traceId: actor.traceId,
        ...(actor.clientIp ? { clientIp: actor.clientIp } : {}),
        tenantId,
        userId: actor.actorId,
        role: 'platform_admin',
      };
      await loadReplayableIngestPayload(deps.db, tenantId, docId, doc.latestVersion);
      const queued = await withPlatformAdminTransaction(deps.db, (tx) =>
        kbDocumentRepository.retryFailedVersion(tx, tenantId, docId, doc.latestVersion),
      );
      if (!queued) throw AppError.conflict('文档状态已变化，请刷新后重试', 'RESOURCE_CONFLICT');
      await enqueueIngest(
        targetCtx,
        {
          tenantId,
          kbId: doc.kbId as KbId,
          documentId: docId,
          targetVersion: doc.latestVersion,
          sourceType: doc.sourceType,
        },
        { delivery: 'fresh' },
      );
      return queued;
    },
  };
}
