import {
  AppError,
  type LeadActivityId,
  type LeadId,
  type LeadIntentLevel,
  type LeadLostReason,
  type LeadStatus,
  type SidebarUndoableActionDto,
  type StoreId,
  type TenantContext,
  type TenantId,
  type WecomSidebarProgressAction,
} from '@lingshu/shared';
import {
  leadNurtureRepository,
  leadRepository,
  withSavepoint,
  withTenantTransaction,
  type LeadActivityRow,
  type LeadRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { LeadDomainEventBus } from './lead-event-bus.js';

const UNDO_WINDOW_MS = 5 * 60 * 1000;

const ACTION_LABELS: Readonly<Record<WecomSidebarProgressAction, string>> = {
  SET_FOLLOW_UP: '设置预约跟进',
  COMPLETE_FOLLOW_UP: '完成本次预约跟进',
  CLEAR_FOLLOW_UP: '清除预约提醒',
  MARK_WON: '标记已成交',
  APPEND_DEAL_AMOUNT: '追加成交金额',
  MARK_LOST: '标记已流失',
  SET_INTENT_LEVEL: '更新意向等级',
};

export interface SidebarLeadActor {
  readonly actorType: 'USER' | 'WECOM_MEMBER';
  readonly actorId: string;
  readonly actorName: string;
  readonly wecomUserId: string;
  readonly wecomMemberId: string;
}

export interface MutateLeadFromSidebarInput {
  readonly leadId: LeadId;
  readonly actor: SidebarLeadActor;
  readonly action: WecomSidebarProgressAction;
  readonly nextFollowUpAt?: Date | null;
  readonly dealAmountCents?: number;
  readonly lostReason?: LeadLostReason;
  readonly note?: string;
  readonly intentLevel?: LeadIntentLevel;
  readonly idempotencyKey: string;
  readonly now?: Date;
}

export interface MutateLeadFromSidebarResult {
  readonly lead: LeadRow;
  readonly activity: LeadActivityRow;
  readonly deduplicated: boolean;
  readonly lastUndoableAction: SidebarUndoableActionDto | null;
}

export interface UndoSidebarActionInput {
  readonly leadId: LeadId;
  readonly activityId: LeadActivityId;
  readonly actor: SidebarLeadActor;
  readonly idempotencyKey: string;
  readonly now?: Date;
  /** R4-P2-3：跨域表解耦回调，由 wecom 域在同事务内置 wecom_sidebar_events.reverted_at */
  readonly onUndoneInTx?: (tx: TenantTx, undoneActivityId: LeadActivityId, now: Date) => Promise<void>;
}

export interface UndoSidebarActionResult {
  readonly lead: LeadRow;
  readonly restoredStatus: LeadStatus;
  readonly dealAmountCents: number | null;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code =
    (err as { code?: string; cause?: { code?: string } }).code ??
    (err as { cause?: { code?: string } }).cause?.code;
  return code === '23505';
}

function toUndoableDto(activity: LeadActivityRow, now: Date): SidebarUndoableActionDto | null {
  const payload = activity.payloadJson ?? {};
  if (payload.sidebarAction === undefined || payload.undone === true) return null;
  const expiresAtMs = activity.createdAt.getTime() + UNDO_WINDOW_MS;
  if (expiresAtMs <= now.getTime()) return null;
  const action = payload.sidebarAction as WecomSidebarProgressAction;
  return {
    activityId: activity.id as LeadActivityId,
    actionLabel: ACTION_LABELS[action] ?? '更新跟进状态',
    createdAt: activity.createdAt.toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

/**
 * 944 面向 927 企微聊天侧边栏的公开端口（R3-P0-2 / INV-06）：
 * - 授权真源为企微多跟进人归属（由调用方 wecom-sidebar-copilot 核验），严禁复用 assertLeadStoreAccess 误拦共客或未分店协作者；
 * - 锁 leads 行 + lead_activities.idempotency_key 物理防重累加；
 * - 仅允许撤回 5 分钟内最新有效推进（否则 409）并通过 onUndoneInTx 回调冲销助攻额；
 * - 状态变更后经 LeadDomainEventBus 通知 934/931 ROI。
 */
export interface LeadSidebarPort {
  findLeadWithRecentActivities(
    tenantId: TenantId,
    leadId: LeadId,
    limit?: number,
  ): Promise<{ readonly lead: LeadRow; readonly activities: readonly LeadActivityRow[]; readonly lastUndoableAction: SidebarUndoableActionDto | null } | null>;

  mutateLeadFromSidebar(
    ctx: TenantContext,
    input: MutateLeadFromSidebarInput,
  ): Promise<MutateLeadFromSidebarResult>;

  undoSidebarAction(
    ctx: TenantContext,
    input: UndoSidebarActionInput,
  ): Promise<UndoSidebarActionResult>;

  batchFindHighIntentByExternalUserIds(
    tenantId: TenantId,
    externalUserIds: readonly string[],
  ): Promise<readonly LeadRow[]>;
}

export function createLeadSidebarPort(deps: {
  readonly db: LingShuDb;
  readonly eventBus?: LeadDomainEventBus;
}): LeadSidebarPort {
  return {
    async findLeadWithRecentActivities(tenantId, leadId, limit = 8) {
      const now = new Date();
      return withTenantTransaction(deps.db, tenantId, async (tx) => {
        const lead = await leadRepository.findById(tx, tenantId, leadId);
        if (!lead) return null;
        const activities = await leadNurtureRepository.listRecentActivitiesByLead(tx, tenantId, leadId, limit);
        const latest = activities[0];
        const lastUndoableAction =
          latest && latest.activityType !== 'SIDEBAR_ACTION_UNDONE'
            ? toUndoableDto(latest, now)
            : null;
        return { lead, activities, lastUndoableAction };
      });
    },

    async mutateLeadFromSidebar(ctx, input) {
      const now = input.now ?? new Date();
      let emittedStatusChange: {
        readonly leadId: LeadId;
        readonly fromStatus: LeadStatus;
        readonly toStatus: LeadStatus;
        readonly dealAmountDeltaCents: number | null;
        readonly dealAmountCents: number | null;
      } | null = null;

      const res = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findByIdForUpdate(tx, ctx.tenantId, input.leadId);
        if (!lead) throw AppError.notFound('客户线索不存在');

        const existingAct = await leadNurtureRepository.findActivityByIdempotencyKey(
          tx,
          ctx.tenantId,
          input.idempotencyKey,
        );
        if (existingAct) {
          return {
            lead,
            activity: existingAct,
            deduplicated: true,
            lastUndoableAction: toUndoableDto(existingAct, now),
          };
        }

        const prevSnapshot = {
          status: lead.status,
          intentLevel: lead.intentLevel,
          dealAmountCents: lead.dealAmountCents,
          dealCount: lead.dealCount,
          wonAt: lead.wonAt ? lead.wonAt.toISOString() : null,
          lostReason: lead.lostReason,
          closeNote: lead.closeNote,
          nextFollowUpAt: lead.nextFollowUpAt ? lead.nextFollowUpAt.toISOString() : null,
          lastFollowedAt: lead.lastFollowedAt ? lead.lastFollowedAt.toISOString() : null,
        };

        const patch: Partial<Omit<LeadRow, 'id' | 'tenantId'>> = {
          lastFollowedAt: now,
          updatedAt: now,
        };
        let activityType: LeadActivityRow['activityType'] = 'NOTE';
        let summary = ACTION_LABELS[input.action];
        let toStatus: LeadStatus | null = null;
        let amountCents: number | null = null;

        switch (input.action) {
          case 'SET_FOLLOW_UP': {
            if (!input.nextFollowUpAt) {
              throw AppError.validation({ nextFollowUpAt: ['请选择预约跟进时间'] });
            }
            patch.nextFollowUpAt = input.nextFollowUpAt;
            patch.followupAlertedAt = null;
            if (lead.status === 'NEW') {
              patch.status = 'CONTACTING';
              toStatus = 'CONTACTING';
            }
            patch.metadataJson = {
              ...(lead.metadataJson ?? {}),
              sidebarFollowUpWecomUserId: input.actor.wecomUserId,
              sidebarFollowUpMemberId: input.actor.wecomMemberId,
              sidebarFollowUpNote: input.note ?? null,
            };
            summary = input.note
              ? `企微侧边栏预约跟进：${input.note}`
              : '企微侧边栏设置了预约跟进提醒';
            break;
          }
          case 'COMPLETE_FOLLOW_UP': {
            patch.nextFollowUpAt = null;
            patch.followupAlertedAt = null;
            if (lead.status === 'NEW') {
              patch.status = 'CONTACTING';
              toStatus = 'CONTACTING';
            }
            summary = input.note ? `已完成预约跟进：${input.note}` : '已完成本次预约跟进';
            break;
          }
          case 'CLEAR_FOLLOW_UP': {
            patch.nextFollowUpAt = null;
            patch.followupAlertedAt = null;
            summary = '清除了预约跟进提醒';
            break;
          }
          case 'SET_INTENT_LEVEL': {
            if (!input.intentLevel) {
              throw AppError.validation({ intentLevel: ['请选择意向等级'] });
            }
            patch.intentLevel = input.intentLevel;
            if (input.intentLevel === 'A' && (lead.status === 'NEW' || lead.status === 'CONTACTING')) {
              patch.status = 'QUALIFIED';
              toStatus = 'QUALIFIED';
            }
            activityType = 'STATUS_CHANGE';
            summary = `侧边栏更新客户意向为 ${input.intentLevel} 级${input.note ? `（${input.note}）` : ''}`;
            break;
          }
          case 'MARK_WON': {
            const delta = input.dealAmountCents ?? 0;
            patch.status = 'WON';
            patch.wonAt = lead.wonAt ?? now;
            patch.nextFollowUpAt = null;
            if (delta > 0) {
              patch.dealAmountCents = (lead.dealAmountCents ?? 0) + delta;
              patch.dealCount = (lead.dealCount ?? 0) + 1;
              amountCents = delta;
            }
            toStatus = 'WON';
            activityType = 'DEAL_RECORDED';
            summary =
              delta > 0
                ? `企微侧边栏标记已成交，成交金额 ¥${(delta / 100).toFixed(2)}`
                : '企微侧边栏标记客户已成交';
            break;
          }
          case 'APPEND_DEAL_AMOUNT': {
            const delta = input.dealAmountCents ?? 0;
            if (delta <= 0) {
              throw AppError.validation({ dealAmountCents: ['追加成交金额须大于 0'] });
            }
            patch.status = 'WON';
            patch.wonAt = lead.wonAt ?? now;
            patch.dealAmountCents = (lead.dealAmountCents ?? 0) + delta;
            patch.dealCount = (lead.dealCount ?? 0) + 1;
            amountCents = delta;
            toStatus = 'WON';
            activityType = 'DEAL_RECORDED';
            summary = `企微侧边栏追加成交金额 ¥${(delta / 100).toFixed(2)}`;
            break;
          }
          case 'MARK_LOST': {
            patch.status = 'LOST';
            patch.lostReason = input.lostReason ?? 'NO_RESPONSE';
            patch.closeNote = input.note ?? null;
            patch.nextFollowUpAt = null;
            toStatus = 'LOST';
            activityType = 'STATUS_CHANGE';
            summary = input.note ? `企微侧边栏标记已流失：${input.note}` : '企微侧边栏标记客户已流失';
            break;
          }
        }

        let activity: LeadActivityRow;
        try {
          activity = await withSavepoint(tx, 'sidebar_lead_activity_insert', (sp) =>
            leadNurtureRepository.insertSidebarActivity(sp, ctx.tenantId, {
              leadId: input.leadId,
              activityType,
              actorType: input.actor.actorType,
              actorId: input.actor.actorId,
              actorName: input.actor.actorName,
              fromStatus: lead.status,
              toStatus: toStatus ?? lead.status,
              amountCents,
              summary,
              payloadJson: {
                sidebarAction: input.action,
                wecomUserId: input.actor.wecomUserId,
                wecomMemberId: input.actor.wecomMemberId,
                prevSnapshot,
                deltaAmountCents: amountCents,
              },
              idempotencyKey: input.idempotencyKey,
              createdAt: now,
            }),
          );
        } catch (err) {
          if (!isPgUniqueViolation(err)) throw err;
          const dup = await leadNurtureRepository.findActivityByIdempotencyKey(
            tx,
            ctx.tenantId,
            input.idempotencyKey,
          );
          if (!dup) throw err;
          return {
            lead,
            activity: dup,
            deduplicated: true,
            lastUndoableAction: toUndoableDto(dup, now),
          };
        }

        const updatedLead = (await leadRepository.updateById(tx, ctx.tenantId, input.leadId, patch)) ?? lead;
        if (updatedLead.status !== lead.status || (amountCents !== null && amountCents !== 0)) {
          emittedStatusChange = {
            leadId: input.leadId,
            fromStatus: lead.status,
            toStatus: updatedLead.status,
            dealAmountDeltaCents: amountCents,
            dealAmountCents: updatedLead.dealAmountCents,
          };
        }

        return {
          lead: updatedLead,
          activity,
          deduplicated: false,
          lastUndoableAction: toUndoableDto(activity, now),
        };
      });

      const statusEv = emittedStatusChange as {
        readonly leadId: LeadId;
        readonly fromStatus: LeadStatus;
        readonly toStatus: LeadStatus;
        readonly dealAmountDeltaCents: number | null;
        readonly dealAmountCents: number | null;
      } | null;
      if (statusEv && deps.eventBus) {
        await deps.eventBus.emitStatusChanged({
          tenantId: ctx.tenantId,
          storeId: res.lead.storeId as StoreId,
          leadId: statusEv.leadId,
          fromStatus: statusEv.fromStatus,
          toStatus: statusEv.toStatus,
          isConverted: statusEv.toStatus === 'WON',
          dealAmountDeltaCents: statusEv.dealAmountDeltaCents,
          totalDealAmountCents: statusEv.dealAmountCents,
          lostReason: res.lead.lostReason,
          invalidReason: res.lead.invalidReason,
          firstTouch: {
            channel: res.lead.firstTouchChannel,
            objectType: res.lead.firstTouchObjectType,
            objectId: res.lead.firstTouchObjectId,
            engine: res.lead.firstTouchEngine,
          },
          lastTouch: {
            channel: res.lead.lastTouchChannel,
            objectType: res.lead.lastTouchObjectType,
            objectId: res.lead.lastTouchObjectId,
            engine: res.lead.lastTouchEngine,
          },
          occurredAtIso: now.toISOString(),
        });
      }

      return res;
    },

    async undoSidebarAction(ctx, input) {
      const now = input.now ?? new Date();
      let emittedStatusChange: {
        readonly leadId: LeadId;
        readonly fromStatus: LeadStatus;
        readonly toStatus: LeadStatus;
        readonly dealAmountDeltaCents: number | null;
        readonly dealAmountCents: number | null;
      } | null = null;

      const result = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findByIdForUpdate(tx, ctx.tenantId, input.leadId);
        if (!lead) throw AppError.notFound('客户线索不存在');

        const existingUndo = await leadNurtureRepository.findActivityByIdempotencyKey(
          tx,
          ctx.tenantId,
          input.idempotencyKey,
        );
        if (existingUndo) {
          return {
            lead,
            restoredStatus: lead.status,
            dealAmountCents: lead.dealAmountCents,
          };
        }

        const recent = await leadNurtureRepository.listRecentActivitiesByLead(tx, ctx.tenantId, input.leadId, 5);
        const latest = recent[0];
        if (!latest || latest.id !== input.activityId || latest.activityType === 'SIDEBAR_ACTION_UNDONE') {
          throw AppError.conflict('该线索已有更新的跟进记录或已撤回，仅允许撤回最新一条推进操作');
        }
        if (now.getTime() - latest.createdAt.getTime() > UNDO_WINDOW_MS) {
          throw AppError.conflict('已超过 5 分钟撤回窗口，请在客户详情中手动调整');
        }

        const payload = latest.payloadJson ?? {};
        const prev = payload.prevSnapshot as
          | {
              readonly status: LeadStatus;
              readonly intentLevel: LeadIntentLevel;
              readonly dealAmountCents: number | null;
              readonly dealCount: number;
              readonly wonAt: string | null;
              readonly lostReason: LeadLostReason | null;
              readonly closeNote: string | null;
              readonly nextFollowUpAt: string | null;
              readonly lastFollowedAt: string | null;
            }
          | undefined;
        if (!prev) {
          throw AppError.conflict('该记录缺少回滚快照，暂不支持一键撤回');
        }

        const action = payload.sidebarAction as WecomSidebarProgressAction | undefined;
        const delta = typeof payload.deltaAmountCents === 'number' ? payload.deltaAmountCents : 0;

        const patch: Partial<Omit<LeadRow, 'id' | 'tenantId'>> =
          action === 'APPEND_DEAL_AMOUNT'
            ? {
                dealAmountCents: Math.max(0, (lead.dealAmountCents ?? 0) - delta),
                dealCount: Math.max(0, (lead.dealCount ?? 0) - (delta > 0 ? 1 : 0)),
                updatedAt: now,
              }
            : {
                status: prev.status,
                intentLevel: prev.intentLevel,
                dealAmountCents: prev.dealAmountCents,
                dealCount: prev.dealCount,
                wonAt: prev.wonAt ? new Date(prev.wonAt) : null,
                lostReason: prev.lostReason,
                closeNote: prev.closeNote,
                nextFollowUpAt: prev.nextFollowUpAt ? new Date(prev.nextFollowUpAt) : null,
                lastFollowedAt: prev.lastFollowedAt ? new Date(prev.lastFollowedAt) : null,
                updatedAt: now,
              };

        await leadNurtureRepository.insertSidebarActivity(tx, ctx.tenantId, {
          leadId: input.leadId,
          activityType: 'SIDEBAR_ACTION_UNDONE',
          actorType: input.actor.actorType,
          actorId: input.actor.actorId,
          actorName: input.actor.actorName,
          fromStatus: lead.status,
          toStatus: patch.status ?? lead.status,
          amountCents: delta > 0 ? -delta : null,
          summary: `撤回了「${ACTION_LABELS[action ?? 'SET_FOLLOW_UP'] ?? '最近推进'}」`,
          payloadJson: { undoneActivityId: input.activityId, sidebarAction: action },
          idempotencyKey: input.idempotencyKey,
          createdAt: now,
        });

        const updatedLead = (await leadRepository.updateById(tx, ctx.tenantId, input.leadId, patch)) ?? lead;
        if (input.onUndoneInTx) {
          await input.onUndoneInTx(tx, input.activityId, now);
        }

        if (updatedLead.status !== lead.status || delta > 0) {
          emittedStatusChange = {
            leadId: input.leadId,
            fromStatus: lead.status,
            toStatus: updatedLead.status,
            dealAmountDeltaCents: delta > 0 ? -delta : null,
            dealAmountCents: updatedLead.dealAmountCents,
          };
        }

        return {
          lead: updatedLead,
          restoredStatus: updatedLead.status,
          dealAmountCents: updatedLead.dealAmountCents,
        };
      });

      const undoStatusEv = emittedStatusChange as {
        readonly leadId: LeadId;
        readonly fromStatus: LeadStatus;
        readonly toStatus: LeadStatus;
        readonly dealAmountDeltaCents: number | null;
        readonly dealAmountCents: number | null;
      } | null;
      if (undoStatusEv && deps.eventBus) {
        await deps.eventBus.emitStatusChanged({
          tenantId: ctx.tenantId,
          storeId: result.lead.storeId as StoreId,
          leadId: undoStatusEv.leadId,
          fromStatus: undoStatusEv.fromStatus,
          toStatus: undoStatusEv.toStatus,
          isConverted: undoStatusEv.toStatus === 'WON',
          dealAmountDeltaCents: undoStatusEv.dealAmountDeltaCents,
          totalDealAmountCents: undoStatusEv.dealAmountCents,
          lostReason: result.lead.lostReason,
          invalidReason: result.lead.invalidReason,
          firstTouch: {
            channel: result.lead.firstTouchChannel,
            objectType: result.lead.firstTouchObjectType,
            objectId: result.lead.firstTouchObjectId,
            engine: result.lead.firstTouchEngine,
          },
          lastTouch: {
            channel: result.lead.lastTouchChannel,
            objectType: result.lead.lastTouchObjectType,
            objectId: result.lead.lastTouchObjectId,
            engine: result.lead.lastTouchEngine,
          },
          occurredAtIso: now.toISOString(),
        });
      }

      return result;
    },

    async batchFindHighIntentByExternalUserIds(tenantId, externalUserIds) {
      if (externalUserIds.length === 0) return [];
      return withTenantTransaction(deps.db, tenantId, (tx) =>
        leadNurtureRepository.batchFindHighIntentByExternalUserIds(tx, tenantId, externalUserIds),
      );
    },
  };
}
