import {
  auditRepository,
  kbDocumentRepository,
  kbRepository,
  withTenantTransaction,
  type KnowledgeBaseRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  buildMerchantDeepLink,
  hasPermission,
  type A2UIV1Message,
  type KbDocumentId,
  type KbId,
  type KbParentChunkId,
  type TenantContext,
} from '@lingshu/shared';
import {
  SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA,
  type HitlCustomCardBuilder,
} from '@lingshu/agent-runtime';

/** 判定当前操作人是否对指定知识库具备写权限（与 @lingshu/kb assertCanWriteKb 同源） */
export function canActorWriteKb(
  ctx: Pick<TenantContext, 'role' | 'storeId'>,
  kb: Pick<KnowledgeBaseRow, 'scope' | 'storeId'>,
): boolean {
  if (!hasPermission(ctx.role, 'kb.manage')) return false;
  if (kb.scope === 'PLATFORM_SHARED') return false;
  if (ctx.role === 'tenant_owner') return true;
  if (kb.scope === 'TENANT_GLOBAL') return false;
  return Boolean(ctx.storeId && kb.storeId === ctx.storeId);
}

/**
 * HITL 挂起前的只读对象级写权与归属预检（CR-02）：
 * 在 ToolPlane Step 4 拦截越权目标，避免先建 hitl_approvals 审批单再 403。
 */
export async function assertKbTargetWritable(
  db: LingShuDb,
  ctx: TenantContext,
  target: { readonly kbId: string; readonly docId?: string; readonly chunkId?: string },
): Promise<void> {
  await withTenantTransaction(db, ctx.tenantId, async (tx) => {
    const kb = await kbRepository.findById(tx, ctx.tenantId, target.kbId as KbId);
    if (!kb) {
      throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '目标知识库不存在' });
    }
    if (!canActorWriteKb(ctx, kb)) {
      throw AppError.forbidden('当前账号无权修改该知识库，请仅操作本门店专属知识库或联系企业老板');
    }
    if (target.docId) {
      const doc = await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, target.docId as KbDocumentId);
      if (!doc || doc.kbId !== kb.id) {
        throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '目标文档不存在或不属于该知识库' });
      }
    }
    if (target.chunkId) {
      const chunk = await kbDocumentRepository.findParentChunkById(tx, ctx.tenantId, target.chunkId as KbParentChunkId);
      if (!chunk || chunk.kbId !== kb.id) {
        throw AppError.of({ code: 'KB_CHUNK_NOT_FOUND', httpStatus: 404, message: '目标切片不存在或不属于该知识库' });
      }
    }
  });
}

/** 总管家系统能力包写操作统一审计落盘（标注 AI 总管家代操作） */
export async function appendOrchestratorAudit(
  db: LingShuDb,
  ctx: TenantContext,
  input: {
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly afterSnapshot?: Record<string, unknown>;
  },
): Promise<void> {
  await withTenantTransaction(db, ctx.tenantId, (tx) =>
    auditRepository.append(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      traceId: ctx.traceId,
      afterSnapshot: {
        source: 'ORCHESTRATOR_SYSTEM_PACK',
        sourceLabel: 'AI 总管家代操作',
        ...(input.afterSnapshot ?? {}),
      },
    }),
  ).catch(() => undefined);
}

/** 构造标准 A2UI v1.0 kb_ingest_summary 入库结果摘要卡 */
export function buildKbIngestSummaryCard(props: {
  readonly status: 'INGESTED' | 'PROCESSING';
  readonly kbId: string;
  readonly kbName: string;
  readonly sourceKind: 'QA' | 'DOCUMENT';
  readonly itemCount: number;
  readonly previewItems: readonly { readonly title: string; readonly subtitle?: string }[];
}): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  const targetRoutePath = buildMerchantDeepLink('knowledge_detail', {
    kbId: props.kbId,
    subView: props.sourceKind === 'QA' ? 'QA' : 'DOCS',
  });
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `kb_ingest_${props.kbId}_${Date.now().toString(36)}`,
          component: 'kb_ingest_summary',
          props: {
            status: props.status,
            kbId: props.kbId,
            kbName: props.kbName,
            sourceKind: props.sourceKind,
            itemCount: props.itemCount,
            previewItems: props.previewItems.slice(0, 3).map((item) => ({
              title: item.title.slice(0, 120),
              ...(item.subtitle ? { subtitle: item.subtitle.slice(0, 160) } : {}),
            })),
            targetRoutePath,
          },
        },
      ],
    },
  };
}

/**
 * Worker 侧注入 createDbHitlGateAdapter 的自定义 L2 切片微调确认卡构建器（F-03 / F-06）：
 * 查询目标知识库名称、文档标题、切片定位与原切片文本，输出标准 A2UI v1.0 kb_chunk_edit_confirm 卡片。
 */
export function createSysKbChunkEditCardBuilder(deps: {
  readonly db: LingShuDb;
}): HitlCustomCardBuilder {
  return async (ctx, hitlInput) => {
    const args = SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA.parse(hitlInput.args);
    const detail = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const kb = await kbRepository.findById(tx, ctx.tenantId, args.kbId as KbId);
      if (!kb) {
        throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '目标知识库不存在' });
      }
      if (!canActorWriteKb(ctx, kb)) {
        throw AppError.forbidden('当前账号无权修改该知识库');
      }
      const chunk = await kbDocumentRepository.findParentChunkById(
        tx,
        ctx.tenantId,
        args.chunkId as KbParentChunkId,
      );
      if (!chunk || chunk.kbId !== kb.id) {
        throw AppError.of({ code: 'KB_CHUNK_NOT_FOUND', httpStatus: 404, message: '目标切片不存在或不属于该知识库' });
      }
      const doc = await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, chunk.documentId as KbDocumentId);
      return {
        kbName: kb.name,
        docTitle: doc?.title ?? '未命名文档',
        currentContent: chunk.content,
        locationLabel: chunk.sectionPath?.length
          ? chunk.sectionPath.join(' / ')
          : `切片 #${chunk.chunkIndex + 1}`,
      };
    });

    const canViewBilling = hasPermission(ctx.role, 'billing.view');
    const surfaceId = IdFactory.surface();
    return {
      version: '1.0',
      updateComponents: {
        surfaceId,
        components: [
          {
            id: `kb_chunk_edit_${hitlInput.approvalId}`,
            component: 'kb_chunk_edit_confirm',
            props: {
              approvalId: hitlInput.approvalId,
              kbId: args.kbId,
              kbName: detail.kbName,
              docTitle: detail.docTitle,
              chunkId: args.chunkId,
              chunkLocation: detail.locationLabel,
              beforeContent: detail.currentContent || '（原切片正文为空）',
              afterContent: args.content,
              hitlLevel: 'L2_INLINE_CONFIRM',
              ...(canViewBilling && hitlInput.estimatedCreditPoints !== undefined
                ? { estimatedCredits: hitlInput.estimatedCreditPoints }
                : {}),
            },
          },
        ],
      },
    };
  };
}
