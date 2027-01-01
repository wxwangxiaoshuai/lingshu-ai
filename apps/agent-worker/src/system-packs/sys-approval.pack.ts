import { z } from 'zod';
import {
  hitlApprovalRepository,
  withTenantTransaction,
  type HitlApprovalRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildMerchantDeepLink,
  getAiAgentDisplay,
  type A2UIV1Message,
  type HitlApprovalId,
  type StoreId,
  type SystemCapabilityPackCode,
  type TenantContext,
} from '@lingshu/shared';
import {
  buildHitlApprovalA2uiCard,
  evaluateCanDecideApproval,
  type SystemCapabilityPack,
  type ToolA2uiResultMarker,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { buildDeepLinkNavSurfaceMessage } from './sys-nav.pack.js';

const APPROVAL_CARD_RENDER_LIMIT = 5;

const SYS_APPROVAL_LIST_PARAMS = z.object({
  status: z.enum(['PENDING', 'ALL']).optional().default('PENDING'),
  storeId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(20).optional().default(10),
});

const SYS_APPROVAL_DETAIL_PARAMS = z.object({
  approvalId: z.string().startsWith('hitl_', '审批单 ID 格式无效'),
});

/** 过滤当前操作人有权查看的审批单（老板看全租户；店长看本店；专员仅看本人发起） */
function isApprovalVisibleToActor(ctx: TenantContext, row: HitlApprovalRow): boolean {
  if (ctx.role === 'tenant_owner') return true;
  if (ctx.role === 'store_manager') {
    return !row.storeId || row.storeId === ctx.storeId || row.requestedBy === ctx.userId;
  }
  return row.requestedBy === ctx.userId;
}

/**
 * 审批对话办理能力包（preload=false，仅 L0 只读查询 + 原位渲染标准 HitlApprovalCard）：
 * 严禁提供任何批/驳写工具，所有审批裁决必须由用户在前端点击 HITL_DECISION 完成！
 */
export function createSysApprovalPack(deps: { readonly db: LingShuDb }): SystemCapabilityPack {
  const listTool: ToolSpec<typeof SYS_APPROVAL_LIST_PARAMS> = {
    name: 'sys_approval_list',
    displayName: '查询待处理审批',
    description:
      '按当前账号角色与门店作用域查询待处理或历史 HITL 业务审批单，并在对话流原位渲染最多 5 张标准审批卡片供用户本人点击确认。严禁代用户审批；查询团队成员自助加入申请请调用 sys_team_list_join_requests。',
    parameters: SYS_APPROVAL_LIST_PARAMS,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 8_000,
    retryable: true,
    async execute(ctx, args): Promise<ToolA2uiResultMarker> {
      const effectiveStoreId =
        ctx.role === 'tenant_owner' ? (args.storeId as StoreId | undefined) : ctx.storeId;
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        hitlApprovalRepository.list(tx, ctx.tenantId, {
          ...(args.status === 'PENDING' ? { status: 'PENDING' as const } : {}),
          ...(effectiveStoreId ? { storeId: effectiveStoreId } : {}),
          ...(ctx.role === 'store_operator' ? { requestedBy: ctx.userId } : {}),
          limit: Math.min(20, Math.max(args.limit, APPROVAL_CARD_RENDER_LIMIT + 1)),
        }),
      );

      const visibleRows = rows.filter((r) => isApprovalVisibleToActor(ctx, r));
      const nowMs = Date.now();
      const cards: A2UIV1Message[] = [];

      const pendingRows = visibleRows.filter((r) => r.status === 'PENDING' && r.expiresAt.getTime() > nowMs);
      const pendingWithDecision = pendingRows.map((row) => ({
        row,
        decisionCheck: evaluateCanDecideApproval(ctx, row, nowMs),
      }));
      const actionablePendingCount = pendingWithDecision.filter((item) => item.decisionCheck.canDecide).length;
      const myPendingRequestCount = pendingRows.filter((r) => r.requestedBy === ctx.userId).length;
      for (const { row, decisionCheck } of pendingWithDecision.slice(0, APPROVAL_CARD_RENDER_LIMIT)) {
        cards.push(
          buildHitlApprovalA2uiCard({
            approvalId: row.id,
            level: row.level,
            title: row.title,
            summary: row.summary,
            canDecide: decisionCheck.canDecide,
            cannotDecideReason: decisionCheck.reason,
          }),
        );
      }

      if (pendingRows.length > APPROVAL_CARD_RENDER_LIMIT) {
        cards.push(
          buildDeepLinkNavSurfaceMessage({
            pageKey: 'approvals_pending',
            pageTitle: '待处理审批',
            contextBadge: `共 ${pendingRows.length} 条待审批`,
            reason: `对话流仅原位展示前 ${APPROVAL_CARD_RENDER_LIMIT} 条，其余待审批请前往审批中心集中处理。`,
            ctaLabel: '前往审批中心',
            routePath: buildMerchantDeepLink('approvals_pending'),
          }),
        );
      }

      return {
        __a2uiSurfaces: cards,
        data: {
          ok: true,
          totalVisible: visibleRows.length,
          // AC-07 口径：pendingCount 表示当前账号可裁决的待审数量（专员为 0），myPendingRequestCount 表示本人发起的待审进展数
          pendingCount: actionablePendingCount,
          actionablePendingCount,
          myPendingRequestCount,
          renderedCardCount: Math.min(pendingRows.length, APPROVAL_CARD_RENDER_LIMIT),
          items: visibleRows.slice(0, 10).map((r) => {
            const check = evaluateCanDecideApproval(ctx, r, nowMs);
            return {
              approvalId: r.id,
              title: r.title,
              agentName: getAiAgentDisplay(r.agentCode).name,
              status: r.status,
              canDecide: check.canDecide,
              cannotDecideReason: check.reason,
            };
          }),
        },
      };
    },
  };

  const detailTool: ToolSpec<typeof SYS_APPROVAL_DETAIL_PARAMS> = {
    name: 'sys_approval_detail',
    displayName: '查询审批单详情',
    description: '按审批单 ID 查询可读摘要与当前账号是否具备裁决权（对象级越权拦截）。',
    parameters: SYS_APPROVAL_DETAIL_PARAMS,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 8_000,
    retryable: true,
    async execute(ctx, args) {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        hitlApprovalRepository.findById(tx, ctx.tenantId, args.approvalId as HitlApprovalId),
      );
      if (!row || !isApprovalVisibleToActor(ctx, row)) {
        return { ok: false, errorCode: 'APPROVAL_NOT_FOUND', message: '未找到该审批单或当前账号无权查看' };
      }
      const check = evaluateCanDecideApproval(ctx, row);
      return {
        ok: true,
        approvalId: row.id,
        title: row.title,
        summary: row.summary,
        agentName: getAiAgentDisplay(row.agentCode).name,
        status: row.status,
        level: row.level,
        canDecide: check.canDecide,
        cannotDecideReason: check.reason,
        expiresAt: row.expiresAt.toISOString(),
      };
    },
  };

  return {
    packCode: 'sys_approval' satisfies SystemCapabilityPackCode,
    displayName: '审批对话办理',
    description: '查询待处理 HITL 业务审批并在对话流原位渲染标准审批卡片（只读，严禁代批；成员加入申请请走 sys_store_team）',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '仅可调用 sys_approval_list / sys_approval_detail 查询与呈现审批卡片；所有审批通过/驳回必须由用户点击卡片按钮完成，严禁口头或静默代批。',
    tools: [listTool, detailTool],
  };
}
