import type {
  LeadActivityActorType,
  LeadActivityType,
  LeadId,
  LeadIntentLevel,
  LeadStatus,
  StoreId,
  TenantContext,
  TenantId,
} from '@lingshu/shared';
import {
  leadNurtureRepository,
  withTenantTransaction,
  type LingShuDb,
  type SilentWecomLeadRow,
  type TenantTx,
} from '@lingshu/db';

export type { SilentWecomLeadRow };

/** 944 面向 928 私域养熟与反哺的只读与批量活动写入公开端口（INV-01：严禁跨域直查 leads 表） */
export interface LeadNurtureQueryPort {
  listSilentWecomLeads(
    ctx: TenantContext,
    input: {
      readonly storeId?: StoreId | null;
      readonly intentLevels?: readonly LeadIntentLevel[];
      readonly silentBefore: Date;
      readonly limit?: number;
    },
  ): Promise<SilentWecomLeadRow[]>;

  countLeadEngagementAfter(
    ctx: TenantContext,
    input: {
      readonly leadIds: readonly LeadId[];
      readonly since: Date;
    },
  ): Promise<{
    readonly repliedLeadIds: ReadonlySet<LeadId>;
    readonly progressedLeadIds: ReadonlySet<LeadId>;
  }>;

  appendNurtureActivitiesBatch(
    ctx: TenantContext,
    items: readonly {
      readonly leadId: LeadId;
      readonly activityType: LeadActivityType;
      readonly actorType: LeadActivityActorType;
      readonly actorId: string;
      readonly actorName: string;
      readonly summary: string;
      readonly payloadJson?: Record<string, unknown>;
    }[],
  ): Promise<void>;

  listLostObjectionsForFeedback(
    ctx: TenantContext,
    input: { readonly since: Date; readonly limit?: number },
  ): Promise<
    readonly {
      readonly leadId: LeadId;
      readonly storeId: StoreId;
      readonly lostReason: string | null;
      readonly closeNote: string | null;
      readonly updatedAt: Date;
    }[]
  >;

  listLeadStatusesInTx(
    tx: TenantTx,
    tenantId: TenantId,
    leadIds: readonly LeadId[],
  ): Promise<
    Map<
      LeadId,
      {
        readonly status: LeadStatus;
        readonly lastFollowedAt: Date | null;
        readonly lastTouchAt: Date;
      }
    >
  >;
}

export function createLeadNurtureQueryPort(db: LingShuDb): LeadNurtureQueryPort {
  return {
    listSilentWecomLeads(ctx, input) {
      return withTenantTransaction(db, ctx.tenantId, (tx) =>
        leadNurtureRepository.listSilentWecomLeads(tx, ctx.tenantId, input),
      );
    },

    async countLeadEngagementAfter(ctx, input) {
      const rows = await withTenantTransaction(db, ctx.tenantId, (tx) =>
        leadNurtureRepository.listLeadActivitiesAfterBatch(tx, ctx.tenantId, input.leadIds, input.since),
      );
      const repliedLeadIds = new Set<LeadId>();
      const progressedLeadIds = new Set<LeadId>();
      for (const r of rows) {
        if (r.activityType === 'WECOM_WAKEUP_REPLIED' || r.activityType === 'NOTE') {
          repliedLeadIds.add(r.leadId);
        }
        if (r.activityType === 'STATUS_CHANGE' || r.activityType === 'DEAL_RECORDED') {
          progressedLeadIds.add(r.leadId);
        }
      }
      return { repliedLeadIds, progressedLeadIds };
    },

    async appendNurtureActivitiesBatch(ctx, items) {
      if (items.length === 0) return;
      await withTenantTransaction(db, ctx.tenantId, (tx) =>
        leadNurtureRepository.insertActivitiesBatch(tx, ctx.tenantId, items),
      );
    },

    listLostObjectionsForFeedback(ctx, input) {
      return withTenantTransaction(db, ctx.tenantId, (tx) =>
        leadNurtureRepository.listLostLeadsForFeedback(tx, ctx.tenantId, input.since, input.limit),
      );
    },

    listLeadStatusesInTx(tx, tenantId, leadIds) {
      return leadNurtureRepository.listLeadStatusesInTx(tx, tenantId, leadIds);
    },
  };
}
