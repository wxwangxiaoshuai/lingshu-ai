import { redactInviteSecretsInText } from '@lingshu/shared';
import type {
  AgentLedgerEntryRow,
  AgentSessionRow,
  AgentTurnRow,
  HitlApprovalRow,
  ModelAsyncJobRow,
} from '@lingshu/db';
import {
  formatConvergedResolvedState,
  HITL_CONVERGEABLE_CARD_COMPONENTS,
  type A2UIV1Message,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type AssetId,
  type FileId,
  type HitlApprovalId,
  type HitlEditDiff,
  type ProjectedSessionMessage,
  type QueuedTurnViewDto,
  type TenantAgentMemoryId,
  type TenantContext,
  type TurnInputSegment,
} from '@lingshu/shared';
import { evaluateCanDecideApproval } from './agent-projection.helpers.js';
import {
  extractChargedPointsFromJob,
  extractMediaOutputAssetsFromJob,
} from './agent-media-cancel.service.js';

/** 判断当前请求用户是否有权操作某条 Turn / 异常核实卡（与 assertTurnOperatorPermission 严格一致） */
export function evaluateCanOperateTurn(input: {
  readonly ctx: TenantContext;
  readonly turnTriggeredBy: string | undefined;
  readonly session: AgentSessionRow;
  readonly personalOnly: boolean;
}): boolean {
  const { ctx, turnTriggeredBy, session, personalOnly } = input;
  const isOwnerOfTurn = Boolean(turnTriggeredBy) && ctx.userId === turnTriggeredBy;
  if (session.visibilityScope === 'PRIVATE' || personalOnly) {
    return isOwnerOfTurn;
  }
  if (isOwnerOfTurn) return true;
  if (ctx.role === 'tenant_owner') return true;
  if (ctx.role === 'store_manager' && session.storeId && ctx.storeId === session.storeId) return true;
  return false;
}

/** 将 agent_turns 排队行投影为前端 QueuedTurnViewDto */
export function toQueuedTurnViewDto(turn: AgentTurnRow, editable: boolean): QueuedTurnViewDto {
  const segments = (turn.inputSegmentsJson ?? []) as readonly TurnInputSegment[];
  const texts: string[] = [];
  const fileSet = new Set<FileId>();
  for (const seg of segments) {
    if (seg.content) texts.push(seg.content);
    for (const fid of seg.fileIds ?? []) fileSet.add(fid);
  }
  const fileIds = [...fileSet];
  const rawAssetIds = (turn.executionOptionsJson as Record<string, unknown> | null)?.selectedAssetIds;
  const selectedAssetIds = Array.isArray(rawAssetIds)
    ? ([...new Set(rawAssetIds.filter((id): id is AssetId => typeof id === 'string'))] as AssetId[])
    : [];
  return {
    turnId: turn.id as AgentTurnId,
    threadId: turn.threadId as AgentThreadId,
    queueOrder: Number(turn.queueOrder),
    text: redactInviteSecretsInText(texts.join('\n')),
    fileCount: fileIds.length,
    fileIds,
    ...(selectedAssetIds.length > 0
      ? { selectedAssetCount: selectedAssetIds.length, selectedAssetIds }
      : {}),
    editable,
    createdAt: turn.createdAt.toISOString(),
  };
}

/** 扫描窗口消息与异常核实记录，收集需要批量水合最新状态的 Turn / 跨会话审批 / 个人记忆 / 媒体执行 ID */
export function collectCardReferenceIdsFromMessages(
  rawMessages: readonly ProjectedSessionMessage[],
  reconciles: readonly AgentLedgerEntryRow[],
): {
  readonly turnIds: Set<AgentTurnId>;
  readonly referencedApprovalIds: Set<HitlApprovalId>;
  readonly referencedMemoryIds: Set<TenantAgentMemoryId>;
  readonly mediaExecutionIds: Set<AgentLedgerEntryId>;
} {
  const turnIds = new Set<AgentTurnId>();
  const referencedApprovalIds = new Set<HitlApprovalId>();
  const referencedMemoryIds = new Set<TenantAgentMemoryId>();
  const mediaExecutionIds = new Set<AgentLedgerEntryId>();
  for (const r of reconciles) turnIds.add(r.turnId as AgentTurnId);
  for (const m of rawMessages) {
    if (m.turnId) turnIds.add(m.turnId);
    for (const s of m.a2uiSurfaces ?? []) {
      if (!('updateComponents' in s)) continue;
      for (const c of s.updateComponents.components) {
        if (c.component === 'manual_reconcile' && typeof c.props.turnId === 'string') {
          turnIds.add(c.props.turnId as AgentTurnId);
        }
        if (
          c.component === 'personal_memory_notice' &&
          typeof c.props.memoryId === 'string' &&
          c.props.memoryId
        ) {
          referencedMemoryIds.add(c.props.memoryId as TenantAgentMemoryId);
        }
        if (c.component === 'media_generation') {
          if (typeof c.props.executionId === 'string' && c.props.executionId) {
            mediaExecutionIds.add(c.props.executionId as AgentLedgerEntryId);
          }
          if (typeof c.props.approvalId === 'string' && c.props.approvalId.startsWith('hitl_')) {
            referencedApprovalIds.add(c.props.approvalId as HitlApprovalId);
          }
        }
        if (
          HITL_CONVERGEABLE_CARD_COMPONENTS.has(c.component) &&
          !(c.component === 'system_op_confirm' && c.props.mode === 'RECEIPT') &&
          typeof c.props.approvalId === 'string' &&
          c.props.approvalId.startsWith('hitl_')
        ) {
          referencedApprovalIds.add(c.props.approvalId as HitlApprovalId);
        }
      }
    }
  }
  return { turnIds, referencedApprovalIds, referencedMemoryIds, mediaExecutionIds };
}

/** 回放态合并：按 DB 最新终态覆写 connector_auth / hitl_approval / temp_hire_confirm / manual_reconcile */
export function mergeReplayCardStates(input: {
  readonly ctx: TenantContext;
  readonly session: AgentSessionRow;
  readonly rawMessages: readonly ProjectedSessionMessage[];
  readonly authStatusMap: ReadonlyMap<string, string>;
  readonly approvals: readonly HitlApprovalRow[];
  readonly reconcileEntries: readonly AgentLedgerEntryRow[];
  readonly turnTriggeredByMap: ReadonlyMap<string, string>;
  readonly userNames: ReadonlyMap<string, string>;
  readonly personalMemoryDeletedAtMap?: ReadonlyMap<string, string>;
  readonly mediaLedgerById?: ReadonlyMap<string, AgentLedgerEntryRow>;
  readonly mediaJobByBizRef?: ReadonlyMap<string, ModelAsyncJobRow>;
}): ProjectedSessionMessage[] {
  const {
    ctx,
    session,
    rawMessages,
    authStatusMap,
    approvals,
    reconcileEntries,
    turnTriggeredByMap,
    userNames,
    personalMemoryDeletedAtMap,
    mediaLedgerById,
    mediaJobByBizRef,
  } = input;
  const approvalById = new Map(approvals.map((a) => [a.id, a]));
  const reconcileById = new Map(reconcileEntries.map((r) => [r.id, r]));
  const nowMs = Date.now();

  return rawMessages.map((msg) => {
    if (!msg.a2uiSurfaces?.length) return msg;
    const nextSurfaces = msg.a2uiSurfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      const nextComps = surface.updateComponents.components.map((comp) => {
        if (comp.component === 'connector_auth') {
          const reqId = typeof comp.props.authRequestId === 'string' ? comp.props.authRequestId : '';
          const latestStatus = authStatusMap.get(reqId);
          if (!latestStatus || latestStatus === comp.props.status) return comp;
          return { ...comp, props: { ...comp.props, status: latestStatus } };
        }
        if (comp.component === 'personal_memory_notice') {
          const memoryId = typeof comp.props.memoryId === 'string' ? comp.props.memoryId : '';
          const undoneAt = personalMemoryDeletedAtMap?.get(memoryId);
          if (!undoneAt) return comp;
          return {
            ...comp,
            props: {
              ...comp.props,
              resolvedState: { status: 'UNDONE', undoneAt },
            },
          };
        }
        if (HITL_CONVERGEABLE_CARD_COMPONENTS.has(comp.component)) {
          // 回执只用审批编号定位原卡，不再参与审批决策
          if (comp.component === 'system_op_confirm' && comp.props.mode === 'RECEIPT') {
            return comp;
          }
          const approvalId = typeof comp.props.approvalId === 'string' ? comp.props.approvalId : '';
          const approvalRow = approvalById.get(approvalId);
          if (!approvalRow) return comp;
          const effectiveStatus =
            approvalRow.status === 'PENDING' && approvalRow.expiresAt.getTime() <= nowMs
              ? 'EXPIRED'
              : approvalRow.status;
          const decisionCheck = evaluateCanDecideApproval(ctx, approvalRow, nowMs);
          if (effectiveStatus === 'PENDING') {
            return {
              ...comp,
              props: {
                ...comp.props,
                canDecide: decisionCheck.canDecide,
                ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
              },
            };
          }
          const resolvedObj = {
            status: effectiveStatus,
            decidedByName: approvalRow.decidedBy ? (userNames.get(approvalRow.decidedBy) ?? '企业成员') : null,
            decidedAt: approvalRow.decidedAt ? approvalRow.decidedAt.toISOString() : null,
            decisionReason: approvalRow.decisionReason ?? null,
            editDiff: (approvalRow.editDiff as HitlEditDiff | null) ?? null,
          };
          const desktopLifecycleOverride =
            comp.component === 'desktop_execution' &&
            comp.props.lifecycle === 'AWAITING_CONFIRM' &&
            (effectiveStatus === 'REJECTED' || effectiveStatus === 'EXPIRED')
              ? { lifecycle: 'CANCELLED' }
              : {};
          return {
            ...comp,
            props: {
              ...comp.props,
              ...desktopLifecycleOverride,
              canDecide: false,
              ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
              resolvedState: formatConvergedResolvedState(comp.component, resolvedObj),
            },
          };
        }
        if (comp.component === 'manual_reconcile') {
          const entryId = typeof comp.props.entryId === 'string' ? comp.props.entryId : '';
          const turnId = typeof comp.props.turnId === 'string' ? comp.props.turnId : '';
          const personalOnly = comp.props.personalOnly === true;
          const canDecide = evaluateCanOperateTurn({
            ctx,
            turnTriggeredBy: turnTriggeredByMap.get(turnId),
            session,
            personalOnly,
          });
          const ledger = reconcileById.get(entryId);
          const resultObj = (ledger?.resultJson ?? null) as Record<string, unknown> | null;
          const decisionRaw = resultObj?.['reconcileDecision'];
          let resolvedState = comp.props.resolvedState as Record<string, unknown> | undefined;
          if (
            decisionRaw === 'CONFIRMED_DONE' ||
            decisionRaw === 'RETRY' ||
            decisionRaw === 'ABORT' ||
            decisionRaw === 'EXPIRED'
          ) {
            const decidedById =
              typeof resultObj?.['reconcileDecidedBy'] === 'string'
                ? resultObj['reconcileDecidedBy']
                : null;
            const decidedAt =
              typeof resultObj?.['reconcileDecidedAt'] === 'string'
                ? resultObj['reconcileDecidedAt']
                : ledger!.updatedAt.toISOString();
            const note = typeof resultObj?.['reconcileNote'] === 'string' ? resultObj['reconcileNote'] : undefined;
            resolvedState = {
              decision: decisionRaw,
              ...(decidedById ? { decidedByName: userNames.get(decidedById) ?? '企业成员' } : {}),
              decidedAt,
              ...(note ? { note } : {}),
            };
          } else if (ledger && ledger.status !== 'NEEDS_RECONCILE' && !resolvedState) {
            const fallbackDecision =
              ledger.status === 'COMPLETED' ? 'CONFIRMED_DONE' : ledger.status === 'DISPATCHED' ? 'RETRY' : 'ABORT';
            resolvedState = {
              decision: fallbackDecision,
              decidedAt: ledger.updatedAt.toISOString(),
            };
          }
          return {
            ...comp,
            props: {
              ...comp.props,
              canDecide,
              ...(resolvedState ? { resolvedState } : {}),
            },
          };
        }
        if (comp.component === 'media_generation') {
          const execId = typeof comp.props.executionId === 'string' ? comp.props.executionId : '';
          const approvalId = typeof comp.props.approvalId === 'string' ? comp.props.approvalId : '';
          const job = execId ? mediaJobByBizRef?.get(execId) : undefined;
          if (job) {
            const mappedStatus =
              job.status === 'SUCCEEDED'
                ? 'COMPLETED'
                : job.status === 'CANCELLED'
                  ? 'CANCELLED'
                  : job.status === 'FAILED' || job.status === 'TIMEOUT'
                    ? 'FAILED'
                    : 'GENERATING';
            const outputAssets = extractMediaOutputAssetsFromJob(job);
            const chargedPoints = extractChargedPointsFromJob(job);
            return {
              ...comp,
              props: {
                ...comp.props,
                status: mappedStatus,
                canDecide: false,
                ...(outputAssets.length > 0 ? { outputAssets } : {}),
                ...(chargedPoints !== undefined ? { chargedPoints } : {}),
                ...(mappedStatus === 'FAILED'
                  ? {
                      errorReason:
                        job.errorMessage && /[\u4e00-\u9fa5]/.test(job.errorMessage)
                          ? job.errorMessage.slice(0, 200)
                          : '素材生成未成功完成，未扣除积分，请稍后重试',
                    }
                  : {}),
                ...(job.finishedAt ? { resolvedAt: job.finishedAt.toISOString() } : {}),
              },
            };
          }
          const ledger = execId ? mediaLedgerById?.get(execId) : undefined;
          if (ledger) {
            const mappedLedgerStatus =
              ledger.status === 'COMPLETED'
                ? 'COMPLETED'
                : ledger.status === 'CANCELLED'
                  ? 'CANCELLED'
                  : ledger.status === 'FAILED'
                    ? 'FAILED'
                    : 'GENERATING';
            return {
              ...comp,
              props: {
                ...comp.props,
                status: mappedLedgerStatus,
                canDecide: false,
              },
            };
          }
          const approvalRow = approvalId ? approvalById.get(approvalId) : undefined;
          if (approvalRow) {
            const effectiveStatus =
              approvalRow.status === 'PENDING' && approvalRow.expiresAt.getTime() <= nowMs
                ? 'EXPIRED'
                : approvalRow.status;
            if (effectiveStatus === 'REJECTED' || effectiveStatus === 'EXPIRED') {
              return { ...comp, props: { ...comp.props, status: 'CANCELLED', canDecide: false } };
            }
            // R1 窗口期兜底：审批已通过但 executionId 尚未落盘时，展示 GENERATING 且禁用审批按钮
            if (effectiveStatus === 'APPROVED' || effectiveStatus === 'APPROVED_WITH_EDITS') {
              return { ...comp, props: { ...comp.props, status: 'GENERATING', canDecide: false } };
            }
            const decisionCheck = evaluateCanDecideApproval(ctx, approvalRow, nowMs);
            return {
              ...comp,
              props: {
                ...comp.props,
                canDecide: decisionCheck.canDecide,
                ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
              },
            };
          }
          return comp;
        }
        return comp;
      });
      return {
        ...surface,
        updateComponents: { ...surface.updateComponents, components: nextComps },
      };
    });
    return { ...msg, a2uiSurfaces: nextSurfaces };
  });
}

/** 为实时 SSE a2ui.surface 帧中的 manual_reconcile 卡片注入当前连接用户的单卡 canDecide（P0-2） */
export function enrichRealtimeA2uiSurface(
  card: A2UIV1Message,
  ctx: TenantContext,
  session: AgentSessionRow,
  turnTriggeredByMap: ReadonlyMap<string, string>,
): A2UIV1Message {
  if (!('updateComponents' in card)) return card;
  let changed = false;
  const nextComps = card.updateComponents.components.map((comp) => {
    if (comp.component !== 'manual_reconcile') return comp;
    changed = true;
    const turnId = typeof comp.props.turnId === 'string' ? comp.props.turnId : '';
    const personalOnly = comp.props.personalOnly === true;
    const canDecide = evaluateCanOperateTurn({
      ctx,
      turnTriggeredBy: turnTriggeredByMap.get(turnId),
      session,
      personalOnly,
    });
    return { ...comp, props: { ...comp.props, canDecide } };
  });
  if (!changed) return card;
  return { ...card, updateComponents: { ...card.updateComponents, components: nextComps } };
}

/** 为实时 SSE plugin:lingshu/hitl-suspended 卡片按当前实时读者重算 canDecide/cannotDecideReason */
export function enrichRealtimeHitlCardForReader(
  card: A2UIV1Message,
  ctx: TenantContext,
  approvalById: ReadonlyMap<string, HitlApprovalRow>,
  nowMs: number,
): A2UIV1Message {
  if (!('updateComponents' in card)) return card;
  let changed = false;
  const nextComps = card.updateComponents.components.map((comp) => {
    const approvalId = typeof comp.props['approvalId'] === 'string' ? comp.props['approvalId'] : '';
    const row = approvalId ? approvalById.get(approvalId) : undefined;
    if (!row) return comp;
    changed = true;
    const check = evaluateCanDecideApproval(ctx, row, nowMs);
    return {
      ...comp,
      props: {
        ...comp.props,
        canDecide: check.canDecide,
        ...(check.reason ? { cannotDecideReason: check.reason } : { cannotDecideReason: undefined }),
      },
    };
  });
  if (!changed) return card;
  return { ...card, updateComponents: { ...card.updateComponents, components: nextComps } };
}
