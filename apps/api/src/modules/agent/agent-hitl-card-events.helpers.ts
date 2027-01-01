import {
  capabilityConnectorRepository,
  type HitlApprovalRow,
  type TenantTx,
} from '@lingshu/db';
import {
  hasPermission,
  IdFactory,
  type AgentThreadId,
  type AgentTurnId,
  type ConnectorId,
  type HitlApprovalId,
  type HitlEditDiff,
  type TenantContext,
} from '@lingshu/shared';

interface LeaseCheckpointLike {
  checkpoint(mode: 'local' | 'remote'): Promise<void>;
}

/** BR-06 / P0-1：对话流 L2 确认卡一键“以后自动执行”覆写（L3 恒拒绝；平台试跑禁止写回） */
export async function applyAutoApproveConnectorOverrideInTx(
  tx: TenantTx,
  ctx: TenantContext,
  approval: HitlApprovalRow,
  cpRef: Record<string, unknown> | null,
  decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED',
  autoApproveFuture: boolean | undefined,
  isPlatformTest: boolean,
  lease: LeaseCheckpointLike,
): Promise<void> {
  if (
    isPlatformTest ||
    !autoApproveFuture ||
    (decision !== 'APPROVED' && decision !== 'APPROVED_WITH_EDITS') ||
    approval.level !== 'L2_INLINE_CONFIRM' ||
    typeof cpRef?.connectorId !== 'string' ||
    typeof cpRef?.rawToolName !== 'string'
  ) {
    return;
  }
  const ownerScope = cpRef.ownerScope as string | undefined;
  const scopeType = ownerScope === 'USER' ? 'USER' : 'TENANT';
  const canWriteOverride =
    scopeType === 'USER' ? approval.requestedBy === ctx.userId : hasPermission(ctx.role, 'connector.manage');
  if (!canWriteOverride) return;

  await lease.checkpoint('local');
  const existingInst = await capabilityConnectorRepository.findInstallation(
    tx,
    ctx.tenantId,
    cpRef.connectorId as ConnectorId,
    scopeType,
    scopeType === 'USER' ? ctx.userId : null,
  );
  await lease.checkpoint('local');
  await capabilityConnectorRepository.upsertInstallation(tx, ctx.tenantId, {
    id: IdFactory.connectorInstall(),
    connectorId: cpRef.connectorId as ConnectorId,
    scopeType,
    userId: scopeType === 'USER' ? ctx.userId : null,
    enabled: existingInst?.enabled ?? true,
    toolOverrides: {
      ...(existingInst?.toolOverrides ?? {}),
      [cpRef.rawToolName]: {
        hitlLevel: 'L1_AUTO',
        enabled: true,
        updatedBy: ctx.userId,
        updatedAt: new Date().toISOString(),
      },
    },
    actorUserId: ctx.userId,
  });
}

/** 构造同事务写入的 card/state_updated 与 turn/state_changed 收敛事件列表 */
export function buildApprovalConvergedEvents(input: {
  readonly approvalId: HitlApprovalId;
  readonly approval: HitlApprovalRow;
  readonly updated: HitlApprovalRow;
  readonly cpRef: Record<string, unknown> | null;
  readonly actorDisplayName: string;
  readonly threadId: AgentThreadId;
  readonly signalRes: {
    readonly applied: boolean;
    readonly turnId?: AgentTurnId | null;
    readonly turnStatus?: string | null;
  };
}): Array<{
  readonly eventType: string;
  readonly payloadJson: Record<string, unknown>;
  readonly ignorable: boolean;
}> {
  const { approvalId, approval, updated, cpRef, actorDisplayName, threadId, signalRes } = input;
  const resolvedCardKind =
    typeof cpRef?.cardKind === 'string' && cpRef.cardKind.length > 0
      ? cpRef.cardKind
      : approval.actionType === 'agent.temp_hire'
        ? 'temp_hire_confirm'
        : approval.actionType === 'sys_kb.update_chunk'
          ? 'kb_chunk_edit_confirm'
          : approval.actionType === 'media.generate_video'
            ? 'media_generation'
            : approval.actionType === 'desktop.zhihu_article'
              ? 'desktop_execution'
              : 'hitl_approval';
  const decidedAtIso = updated.decidedAt ? updated.decidedAt.toISOString() : new Date().toISOString();

  const mediaPatch =
    resolvedCardKind === 'media_generation'
      ? updated.status === 'REJECTED'
        ? { status: 'CANCELLED', chargedPoints: 0, resolvedAt: decidedAtIso }
        : updated.status === 'APPROVED' || updated.status === 'APPROVED_WITH_EDITS'
          ? { status: 'GENERATING' }
          : undefined
      : undefined;

  const desktopPatch =
    resolvedCardKind === 'desktop_execution'
      ? updated.status === 'REJECTED'
        ? { lifecycle: 'CANCELLED' as const, errorMessage: '已拒绝执行' }
        : updated.status === 'APPROVED' || updated.status === 'APPROVED_WITH_EDITS'
          ? { lifecycle: 'RUNNING' as const, stepLabel: '审批已通过，正在派发本地桌面端' }
          : undefined
      : undefined;

  const eventsToAppend: Array<{
    readonly eventType: string;
    readonly payloadJson: Record<string, unknown>;
    readonly ignorable: boolean;
  }> = [
    {
      eventType: 'card/state_updated',
      payloadJson: {
        cardKind: resolvedCardKind,
        refId: approvalId,
        status: updated.status,
        resolvedState: {
          status: updated.status,
          decidedByName: actorDisplayName,
          decidedAt: decidedAtIso,
          decisionReason: updated.decisionReason ?? null,
          editDiff: (updated.editDiff as HitlEditDiff | null) ?? null,
        },
        ...(mediaPatch ? { mediaPatch } : {}),
        ...(desktopPatch ? { desktopPatch } : {}),
      },
      ignorable: true,
    },
  ];
  if (signalRes.applied && signalRes.turnId && signalRes.turnStatus) {
    eventsToAppend.push({
      eventType: 'turn/state_changed',
      payloadJson: {
        turnId: signalRes.turnId,
        threadId,
        status: signalRes.turnStatus,
      },
      ignorable: true,
    });
  }
  return eventsToAppend;
}
