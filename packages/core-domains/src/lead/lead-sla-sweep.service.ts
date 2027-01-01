import {
  getLeadSourceChannelLabel,
  type LeadId,
  type Logger,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  leadRepository,
  storeRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LeadRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  formatShanghaiTimestampLabel,
  pushLeadBroadcastAlertsInTx,
  resolveLeadAlertRecipientsFromMembers,
} from './lead-broadcast-helper.js';

const COOLDOWN_MS = 24 * 60 * 60 * 1000;

export interface LeadSlaSweepResult {
  readonly scannedTenants: number;
  readonly slaAlertsSent: number;
  readonly followUpAlertsSent: number;
}

export interface LeadSlaSweepDeps {
  readonly db: LingShuDb;
  readonly logger?: Logger;
  /** R2-P1-2 跨域解耦 Outbox 回调：由 job-worker 装配侧在 TenantTx 内写入 wecom_action_jobs(FOLLOWUP_REMINDER) */
  readonly onFollowUpDueInTx?: (
    tx: TenantTx,
    tenantId: TenantId,
    leads: readonly LeadRow[],
    now: Date,
  ) => Promise<ReadonlyArray<{ readonly leadId: LeadId; readonly actionJobId: string }>>;
  readonly onFollowUpDueAfterCommit?: (
    tenantId: TenantId,
    items: ReadonlyArray<{ readonly leadId: LeadId; readonly actionJobId: string }>,
  ) => Promise<void>;
}

/**
 * 防漏单 0 积分定时巡检服务（Feature 944 FR-09 / BR-09）：
 * - 两段式巡检：先用 PlatformTx 拉取候选租户 ID 列表，再逐租户开 TenantTx 按动态 SLA 阈值过滤；
 * - 24h 冷却去重（sla_alerted_at / followup_alerted_at），人工跟进后清零；
 * - 确定性路由接收人（assigneeUserId 优先，否则门店 store_manager + tenant_owner）。
 */
export function createLeadSlaSweepService(deps: LeadSlaSweepDeps) {
  async function runSweepForTenant(tenantId: TenantId, now: Date): Promise<{
    readonly slaSent: number;
    readonly followUpSent: number;
  }> {
    let slaSent = 0;
    let followUpSent = 0;
    let outboxItems: ReadonlyArray<{ readonly leadId: LeadId; readonly actionJobId: string }> = [];

    await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const [{ unfollowedNew, dueFollowUp }, storeRows, tenantMembers] = await Promise.all([
        leadRepository.listSlaAndFollowUpCandidates(tx, tenantId, now, 200, COOLDOWN_MS),
        storeRepository.listByTenant(tx, tenantId),
        userRepository.listByTenant(tx, tenantId),
      ]);

      const storeMap = new Map(storeRows.map((s) => [s.id, s.name]));
      const activeStoreCount = storeRows.filter((s) => s.status === 'ACTIVE').length;
      const tsLabel = formatShanghaiTimestampLabel(now);

      const slaAlertedIds: LeadId[] = [];
      for (const lead of unfollowedNew) {
        if (lead.slaAlertedAt && now.getTime() - lead.slaAlertedAt.getTime() < COOLDOWN_MS) {
          continue;
        }
        const elapsedMin = Math.floor((now.getTime() - lead.firstTouchAt.getTime()) / 60_000);
        const recipients = resolveLeadAlertRecipientsFromMembers(
          tenantMembers,
          lead.storeId as StoreId,
          (lead.assigneeUserId as UserId | null) ?? null,
        );
        const channelLabel = getLeadSourceChannelLabel(lead.firstTouchChannel);
        const inserted = await pushLeadBroadcastAlertsInTx(tx, tenantId, recipients, {
          broadcastKind: 'THRESHOLD_ALERT',
          title: `高意向线索待跟进：${lead.customerName}`,
          timestampLabel: tsLabel,
          tone: 'warning',
          summaryText: `来自${channelLabel}，已超过 ${elapsedMin} 分钟未记录跟进`,
          primaryNavPath: `/crm?leadId=${lead.id}`,
          primaryNavLabel: '查看线索详情',
          allowDraftChat: true,
        });
        if (inserted > 0) {
          slaAlertedIds.push(lead.id as LeadId);
          slaSent += inserted;
        }
      }

      const followUpAlertedSet = new Set<LeadId>();
      const eligibleDueLeads: LeadRow[] = [];
      for (const lead of dueFollowUp) {
        if (lead.followupAlertedAt && now.getTime() - lead.followupAlertedAt.getTime() < COOLDOWN_MS) {
          continue;
        }
        eligibleDueLeads.push(lead);
        const recipients = resolveLeadAlertRecipientsFromMembers(
          tenantMembers,
          lead.storeId as StoreId,
          (lead.assigneeUserId as UserId | null) ?? null,
        );
        const dueLabel = lead.nextFollowUpAt ? formatShanghaiTimestampLabel(lead.nextFollowUpAt) : tsLabel;
        const storeName = storeMap.get(lead.storeId) ?? '默认门店';
        const storeSuffix = activeStoreCount > 1 ? ` · ${storeName}` : '';
        const inserted = await pushLeadBroadcastAlertsInTx(tx, tenantId, recipients, {
          broadcastKind: 'THRESHOLD_ALERT',
          title: `预约跟进已到期：${lead.customerName}`,
          timestampLabel: tsLabel,
          tone: 'brand',
          summaryText: `原定 ${dueLabel} 跟进${storeSuffix}`,
          primaryNavPath: `/crm?leadId=${lead.id}`,
          primaryNavLabel: '查看线索详情',
          allowDraftChat: true,
        });
        if (inserted > 0) {
          followUpAlertedSet.add(lead.id as LeadId);
          followUpSent += inserted;
        }
      }

      if (deps.onFollowUpDueInTx && eligibleDueLeads.length > 0) {
        outboxItems = await deps.onFollowUpDueInTx(tx, tenantId, eligibleDueLeads, now);
        for (const item of outboxItems) {
          // 即使站内接收人为空，只要写入了企微提醒 Outbox 也计入 followUpAlertedIds 防重复扫盘
          followUpAlertedSet.add(item.leadId);
        }
      }

      const followUpAlertedIds = [...followUpAlertedSet];
      if (slaAlertedIds.length > 0 || followUpAlertedIds.length > 0) {
        await leadRepository.markAlertedBatch(tx, tenantId, {
          slaLeadIds: slaAlertedIds,
          followUpLeadIds: followUpAlertedIds,
          now,
        });
      }
    });

    if (outboxItems.length > 0 && deps.onFollowUpDueAfterCommit) {
      await deps.onFollowUpDueAfterCommit(tenantId, outboxItems);
    }

    return { slaSent, followUpSent };
  }

  return {
    async runSweepPlatform(opts?: { readonly guard?: import('@lingshu/redis').LeaseGuard; readonly now?: Date; readonly tenantId?: TenantId }): Promise<LeadSlaSweepResult> {
      const now = opts?.now ?? new Date();
      let scannedTenants = 0;
      let slaAlertsSent = 0;
      let followUpAlertsSent = 0;

      if (opts?.tenantId) {
        await opts?.guard?.checkpoint('remote');
        const res = await runSweepForTenant(opts.tenantId, now);
        return {
          scannedTenants: 1,
          slaAlertsSent: res.slaSent,
          followUpAlertsSent: res.followUpSent,
        };
      }

      // 游标分页全量遍历候选租户 + 单租户异常隔离，防止 >200 户饥饿或单租户报错中断全平台告警（D-08）
      let afterTenantId: TenantId | undefined;
      for (let page = 0; page < 40; page++) {
        const tenantIds = await withPlatformAdminTransaction(deps.db, (tx) =>
          leadRepository.listSlaCandidateTenantsPlatform(tx, now, 200, undefined, afterTenantId),
        );
        if (tenantIds.length === 0) break;
        afterTenantId = tenantIds[tenantIds.length - 1]!;
        scannedTenants += tenantIds.length;

        for (const tid of tenantIds) {
          await opts?.guard?.checkpoint('remote');
          try {
            const res = await runSweepForTenant(tid, now);
            slaAlertsSent += res.slaSent;
            followUpAlertsSent += res.followUpSent;
          } catch (err) {
            deps.logger?.warn({ err, tenantId: tid }, '线索 SLA 巡检单租户失败，已隔离跳过');
          }
        }
        if (tenantIds.length < 200) break;
      }

      return {
        scannedTenants,
        slaAlertsSent,
        followUpAlertsSent,
      };
    },
  };
}

export type LeadSlaSweepService = ReturnType<typeof createLeadSlaSweepService>;
