import { z } from 'zod';
import {
  kbDocumentRepository,
  kbRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { KbManagementService, KbSearchPort } from '@lingshu/kb';
import {
  AppError,
  type FileId,
  type KbDocumentId,
  type KbId,
  type KbParentChunkId,
  type StoreId,
  type SystemCapabilityPackCode,
} from '@lingshu/shared';
import {
  SYS_KB_CREATE_KB_ARGS_SCHEMA,
  SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA,
  SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA,
  SYS_KB_UNMOUNT_PLATFORM_ARGS_SCHEMA,
  SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA,
  type SystemCapabilityPack,
  type ToolA2uiResultMarker,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import {
  appendOrchestratorAudit,
  assertKbTargetWritable,
  buildKbIngestSummaryCard,
  canActorWriteKb,
} from './sys-kb.helpers.js';

export interface SysKbPackDeps {
  readonly db: LingShuDb;
  readonly kbSearchPort?: KbSearchPort;
  readonly kbManagementService?: KbManagementService;
}

const SYS_KB_LIST_PARAMS = z.object({});

const SYS_KB_DIAGNOSE_PARAMS = z.object({
  query: z.string().trim().min(1).max(500),
  kbIds: z.array(z.string().trim().min(1)).max(10).optional(),
  topK: z.number().int().min(1).max(10).optional().default(5),
});

const SYS_KB_ANALYTICS_PARAMS = z.object({
  days: z.number().int().min(1).max(30).optional().default(7),
});

const SYS_KB_ADD_QA_PARAMS = z.object({
  kbId: z.string().trim().min(1),
  items: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(500),
        answer: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1)
    .max(20),
});

const SYS_KB_INGEST_ATTACHMENT_PARAMS = z.object({
  kbId: z.string().trim().min(1),
  fileId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  sourceType: z.enum(['FILE', 'IMAGE']).optional(),
});

const SYS_KB_RETRY_DOC_PARAMS = z.object({
  kbId: z.string().trim().min(1),
  docId: z.string().trim().min(1),
});

const SYS_KB_MOUNT_PLATFORM_PARAMS = z.object({
  platformKbId: z.string().trim().min(1),
});

/** 知识库对话治理能力包（preload=false，覆盖 L0 只读、L1 自动写、L2 HITL 确认与防双重扣费） */
export function createSysKbPack(deps: SysKbPackDeps): SystemCapabilityPack {
  const requireKbMgmt = (): KbManagementService => {
    if (!deps.kbManagementService) {
      throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 503, message: '知识库管理服务未就绪' });
    }
    return deps.kbManagementService;
  };

  const tools: ToolSpec[] = [
    {
      name: 'sys_kb_list',
      displayName: '查询知识库清单',
      description: '列出当前操作人可见的知识库（含可读名、范围、是否可写与文档数）。',
      parameters: SYS_KB_LIST_PARAMS,
      requiredPermission: 'workspace.chat',
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbRepository.listByTenant(tx, ctx.tenantId, { status: 'ACTIVE' }),
        );
        const visible = rows.filter((kb) => {
          if (ctx.role === 'tenant_owner') return true;
          if (kb.scope === 'TENANT_GLOBAL') return true;
          return Boolean(ctx.storeId && kb.storeId === ctx.storeId);
        });
        return {
          ok: true,
          total: visible.length,
          writableCount: visible.filter((kb) => canActorWriteKb(ctx, kb)).length,
          items: visible.map((kb) => ({
            kbId: kb.id,
            name: kb.name,
            bizScope: kb.bizScope,
            scope: kb.scope,
            docCount: kb.docCount,
            canWrite: canActorWriteKb(ctx, kb),
          })),
        };
      },
    },
    {
      name: 'sys_kb_diagnose_search',
      displayName: '诊断知识库命中切片',
      description: '按问题检索命中切片，返回切片 ID、文档标题、召回分与原切片正文，供答错溯源与切片微调前定位。',
      parameters: SYS_KB_DIAGNOSE_PARAMS,
      requiredPermission: 'workspace.chat',
      isReadOnly: true,
      timeoutMs: 12_000,
      retryable: true,
      async execute(ctx, rawArgs) {
        if (!deps.kbSearchPort) {
          return { ok: false, errorCode: 'KB_SEARCH_UNAVAILABLE', message: '知识库检索服务未就绪' };
        }
        const args = SYS_KB_DIAGNOSE_PARAMS.parse(rawArgs);
        const res = await deps.kbSearchPort.search(ctx, {
          query: args.query,
          storeId: ctx.storeId,
          topK: args.topK,
          ...(args.kbIds?.length ? { kbIds: args.kbIds as unknown as readonly KbId[] } : {}),
          callerSource: 'agent_chat',
        });
        return {
          ok: true,
          hitCount: res.hits.length,
          hits: res.hits.map((h) => ({
            kbId: h.kbId,
            documentId: h.documentId,
            documentTitle: h.documentTitle,
            chunkId: h.parentChunkId,
            score: h.score,
            content: h.content,
            sectionPath: h.sectionPath,
          })),
        };
      },
    },
    {
      name: 'sys_kb_analytics_zero_hit',
      displayName: '查询知识库零命中盲区',
      description: '查询近期知识库检索零命中问题清单，辅助补录 FAQ。',
      parameters: SYS_KB_ANALYTICS_PARAMS,
      requiredPermission: 'kb.manage',
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx, rawArgs) {
        const args = SYS_KB_ANALYTICS_PARAMS.parse(rawArgs);
        const overview = await requireKbMgmt().getMerchantAnalyticsOverview(ctx, args.days);
        return { ok: true, ...overview };
      },
    },
    {
      name: 'sys_kb_platform_catalog',
      displayName: '查看官方行业知识库',
      description: '列出同行业可挂载的官方知识库清单及挂载状态。',
      parameters: SYS_KB_LIST_PARAMS,
      requiredPermission: 'kb.manage',
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        const items = await requireKbMgmt().listPlatformCatalog(ctx);
        return {
          ok: true,
          items: items.map((kb) => ({
            platformKbId: kb.id,
            name: kb.name,
            bizScope: kb.bizScope,
            docCount: kb.docCount,
            mounted: kb.mounted,
          })),
        };
      },
    },
    {
      name: 'sys_kb_add_qa',
      displayName: '写入知识库 Q&A',
      description: '将用户口述或整理的问答条目直接写入指定可写知识库（L1 自动写，立即生效并返回已入库摘要卡）。',
      parameters: SYS_KB_ADD_QA_PARAMS,
      requiredPermission: 'kb.manage',
      timeoutMs: 12_000,
      retryable: false,
      async execute(ctx, rawArgs): Promise<ToolA2uiResultMarker> {
        const args = SYS_KB_ADD_QA_PARAMS.parse(rawArgs);
        const kbMgmt = requireKbMgmt();
        const kb = await kbMgmt.getKbDetail(ctx, args.kbId as KbId);
        const doc = await kbMgmt.submitQaBatch(ctx, args.kbId as KbId, {
          items: args.items.map((item) => ({
            question: item.question,
            answer: item.answer,
            similarQuestions: [],
            attachmentFileIds: [],
          })),
          sourceChannel: 'a2ui_chat_ingest',
        });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.add_qa',
          targetType: 'kb_document',
          targetId: doc.id,
          afterSnapshot: { kbId: kb.id, kbName: kb.name, itemCount: args.items.length },
        });
        const card = buildKbIngestSummaryCard({
          status: 'INGESTED',
          kbId: kb.id,
          kbName: kb.name,
          sourceKind: 'QA',
          itemCount: args.items.length,
          previewItems: args.items.slice(0, 3).map((i) => ({ title: i.question, subtitle: i.answer.slice(0, 120) })),
        });
        return {
          __a2uiSurfaces: [card],
          data: { ok: true, kbId: kb.id, kbName: kb.name, docId: doc.id, itemCount: args.items.length },
        };
      },
    },
    {
      name: 'sys_kb_ingest_attachment',
      displayName: '对话附件转入知识库',
      description: '将用户刚在对话中上传的附件转入指定知识库（L1 轻量提交即返回；若重复 409 返回冲突文档名以引导 L2 覆盖）。',
      parameters: SYS_KB_INGEST_ATTACHMENT_PARAMS,
      requiredPermission: 'kb.manage',
      meterKey: 'kb.ingest',
      billingOwnership: 'DOWNSTREAM_SERVICE',
      timeoutMs: 15_000,
      retryable: false,
      async execute(ctx, rawArgs): Promise<ToolA2uiResultMarker | Record<string, unknown>> {
        const args = SYS_KB_INGEST_ATTACHMENT_PARAMS.parse(rawArgs);
        const kbMgmt = requireKbMgmt();
        const kb = await kbMgmt.getKbDetail(ctx, args.kbId as KbId);
        try {
          const doc = await kbMgmt.submitDocument(
            ctx,
            args.kbId as KbId,
            {
              title: args.title ?? '对话附件文档',
              sourceType: args.sourceType ?? 'FILE',
              sourceChannel: 'a2ui_chat_ingest',
              storageFileId: args.fileId as FileId,
              duplicatePolicy: 'REJECT',
              forceOcr: false,
              metadata: {},
            },
            { allowChatAttachment: true },
          );
          await appendOrchestratorAudit(deps.db, ctx, {
            action: 'sys_kb.ingest_attachment',
            targetType: 'kb_document',
            targetId: doc.id,
            afterSnapshot: { kbId: kb.id, kbName: kb.name, docTitle: doc.title, fileId: args.fileId },
          });
          const card = buildKbIngestSummaryCard({
            status: 'PROCESSING',
            kbId: kb.id,
            kbName: kb.name,
            sourceKind: 'DOCUMENT',
            itemCount: 1,
            previewItems: [{ title: doc.title, subtitle: '后台正在解析切片并建向量索引' }],
          });
          return {
            __a2uiSurfaces: [card],
            data: { ok: true, kbId: kb.id, kbName: kb.name, docId: doc.id, docTitle: doc.title, status: doc.status },
          };
        } catch (err) {
          if (err instanceof AppError && err.code === 'KB_DUPLICATE_DOCUMENT') {
            return {
              ok: false,
              errorCode: 'KB_DUPLICATE_DOCUMENT',
              message: err.message,
              ...(err.meta ?? {}),
            };
          }
          throw err;
        }
      },
    },
    {
      name: 'sys_kb_retry_document',
      displayName: '重试解析失败文档',
      description: '对解析失败的知识库文档重新发起解析入库。',
      parameters: SYS_KB_RETRY_DOC_PARAMS,
      requiredPermission: 'kb.manage',
      timeoutMs: 10_000,
      retryable: false,
      async execute(ctx, rawArgs) {
        const args = SYS_KB_RETRY_DOC_PARAMS.parse(rawArgs);
        const doc = await requireKbMgmt().retryFailedDocument(ctx, args.kbId as KbId, args.docId as KbDocumentId);
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.retry_document',
          targetType: 'kb_document',
          targetId: doc.id,
          afterSnapshot: { kbId: args.kbId, docTitle: doc.title },
        });
        return { ok: true, docId: doc.id, docTitle: doc.title, status: doc.status };
      },
    },
    {
      name: 'sys_kb_mount_platform',
      displayName: '挂载官方行业知识库',
      description: '挂载官方行业知识库（仅企业老板可用）。',
      parameters: SYS_KB_MOUNT_PLATFORM_PARAMS,
      requiredPermission: 'kb.manage',
      allowedRoles: ['tenant_owner'],
      timeoutMs: 10_000,
      retryable: false,
      async execute(ctx, rawArgs) {
        const args = SYS_KB_MOUNT_PLATFORM_PARAMS.parse(rawArgs);
        await requireKbMgmt().mountPlatformKb(ctx, args.platformKbId as KbId);
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.mount_platform',
          targetType: 'knowledge_base',
          targetId: args.platformKbId,
        });
        return { ok: true, platformKbId: args.platformKbId };
      },
    },
    {
      name: 'sys_kb_update_chunk',
      displayName: '修改知识库切片正文',
      description: '修改指定知识库切片正文并重算向量（L2 HITL 对比确认，支持用户在卡片内微调后确认生效）。',
      parameters: SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA,
      requiredPermission: 'kb.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_kb.update_chunk',
      meterKey: 'kb.ingest',
      billingOwnership: 'DOWNSTREAM_SERVICE',
      timeoutMs: 15_000,
      retryable: false,
      async beforeHitlGuard(ctx, rawArgs) {
        const args = SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA.parse(rawArgs);
        await assertKbTargetWritable(deps.db, ctx, { kbId: args.kbId, chunkId: args.chunkId });
      },
      async execute(ctx, rawArgs) {
        const args = SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA.parse(rawArgs);
        const chunk = await requireKbMgmt().updateChunk(
          ctx,
          args.kbId as KbId,
          args.chunkId as KbParentChunkId,
          { content: args.content },
        );
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.update_chunk',
          targetType: 'kb_chunk',
          targetId: chunk.id,
          afterSnapshot: { kbId: args.kbId, reason: args.reason },
        });
        return { ok: true, kbId: args.kbId, chunkId: chunk.id };
      },
    },
    {
      name: 'sys_kb_override_document',
      displayName: '覆盖已有知识库文档',
      description: '使用新附件或新正文覆盖已有知识库文档并零停机重建索引（L2 HITL 确认）。',
      parameters: SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA,
      requiredPermission: 'kb.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_kb.override_document',
      meterKey: 'kb.ingest',
      billingOwnership: 'DOWNSTREAM_SERVICE',
      timeoutMs: 15_000,
      retryable: false,
      async beforeHitlGuard(ctx, rawArgs) {
        const args = SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA.parse(rawArgs);
        await assertKbTargetWritable(deps.db, ctx, { kbId: args.kbId, docId: args.docId });
      },
      async execute(ctx, rawArgs) {
        const args = SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA.parse(rawArgs);
        const doc = await requireKbMgmt().overrideDocument(
          ctx,
          args.kbId as KbId,
          args.docId as KbDocumentId,
          {
            title: args.title,
            storageFileId: args.storageFileId as FileId | undefined,
            plainText: args.rawContent,
            forceOcr: false,
          },
          { allowChatAttachment: true },
        );
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.override_document',
          targetType: 'kb_document',
          targetId: doc.id,
          afterSnapshot: { kbId: args.kbId, docTitle: doc.title, latestVersion: doc.latestVersion },
        });
        return { ok: true, kbId: args.kbId, docId: doc.id, docTitle: doc.title, latestVersion: doc.latestVersion };
      },
    },
    {
      name: 'sys_kb_create_kb',
      displayName: '新建知识库',
      description: '新建企业通用或门店专属知识库（L2 HITL 确认）。',
      parameters: SYS_KB_CREATE_KB_ARGS_SCHEMA,
      requiredPermission: 'kb.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_kb.create_kb',
      timeoutMs: 10_000,
      retryable: false,
      async beforeHitlGuard(ctx, rawArgs) {
        const args = SYS_KB_CREATE_KB_ARGS_SCHEMA.parse(rawArgs);
        const scope = args.scope ?? (ctx.role === 'tenant_owner' ? 'TENANT_GLOBAL' : 'STORE_SCOPED');
        if (ctx.role === 'store_manager') {
          if (scope !== 'STORE_SCOPED' || !ctx.storeId || (args.storeId && args.storeId !== ctx.storeId)) {
            throw AppError.forbidden('店长仅可新建本门店专属知识库，不可创建品牌通用库或其他门店库');
          }
        }
      },
      async execute(ctx, rawArgs) {
        const args = SYS_KB_CREATE_KB_ARGS_SCHEMA.parse(rawArgs);
        const kb = await requireKbMgmt().createMerchantKb(ctx, {
          name: args.name,
          bizScope: args.bizScope,
          description: args.description,
          scope: args.scope ?? (ctx.role === 'tenant_owner' ? 'TENANT_GLOBAL' : 'STORE_SCOPED'),
          storeId: (args.storeId ?? ctx.storeId) as StoreId | undefined,
        });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.create_kb',
          targetType: 'knowledge_base',
          targetId: kb.id,
          afterSnapshot: { kbName: kb.name, scope: kb.scope, bizScope: kb.bizScope },
        });
        return { ok: true, kbId: kb.id, kbName: kb.name, scope: kb.scope };
      },
    },
    {
      name: 'sys_kb_unmount_platform',
      displayName: '卸载官方行业知识库',
      description: '卸载已挂载的官方行业知识库（L2 硬红线确认，仅老板可用）。',
      parameters: SYS_KB_UNMOUNT_PLATFORM_ARGS_SCHEMA,
      requiredPermission: 'kb.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_kb.unmount_platform',
      timeoutMs: 10_000,
      retryable: false,
      async beforeHitlGuard(ctx) {
        if (ctx.role !== 'tenant_owner') {
          throw AppError.forbidden('仅企业老板可卸载平台官方行业知识库');
        }
      },
      async execute(ctx, rawArgs) {
        const args = SYS_KB_UNMOUNT_PLATFORM_ARGS_SCHEMA.parse(rawArgs);
        await requireKbMgmt().unmountPlatformKb(ctx, args.platformKbId as KbId);
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.unmount_platform',
          targetType: 'knowledge_base',
          targetId: args.platformKbId,
        });
        return { ok: true, platformKbId: args.platformKbId };
      },
    },
    {
      name: 'sys_kb_delete_document',
      displayName: '删除知识库文档',
      description: '软删除指定知识库中的单个文档（L2 硬红线确认；删除整库请引导用户走 sys_nav_open）。',
      parameters: SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA,
      requiredPermission: 'kb.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_kb.delete_document',
      timeoutMs: 10_000,
      retryable: false,
      async beforeHitlGuard(ctx, rawArgs) {
        const args = SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA.parse(rawArgs);
        await assertKbTargetWritable(deps.db, ctx, { kbId: args.kbId, docId: args.docId });
      },
      async execute(ctx, rawArgs) {
        const args = SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA.parse(rawArgs);
        const doc = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbDocumentRepository.findDocumentById(tx, ctx.tenantId, args.docId as KbDocumentId),
        );
        await requireKbMgmt().deleteDocument(ctx, args.kbId as KbId, args.docId as KbDocumentId);
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_kb.delete_document',
          targetType: 'kb_document',
          targetId: args.docId,
          afterSnapshot: { kbId: args.kbId, docTitle: doc?.title },
        });
        return { ok: true, kbId: args.kbId, docId: args.docId, docTitle: doc?.title ?? '' };
      },
    },
  ];

  return {
    packCode: 'sys_kb' satisfies SystemCapabilityPackCode,
    displayName: '知识库对话治理',
    description: '诊断命中切片、写入 Q&A、转入对话附件、原位微调切片与管理文档',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    usageGuide: [
      '1) 写入目标库防误写三态：仅 1 个可写库或用户明确指定时直接落库；多可写库归属歧义时先向用户确认目标库；无任何可写库时引导新建门店知识库。',
      '2) 附件入库遇到 409 KB_DUPLICATE_DOCUMENT 时，向用户说明冲突文档名并询问是否调用 sys_kb_override_document（L2 确认）覆盖，严禁静默覆盖。',
      '3) 删除整个知识库属于高危重运维，请调用 sys_nav_open 引导前往知识库页面操作。',
    ].join('\n'),
    tools,
  };
}
