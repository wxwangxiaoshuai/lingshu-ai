import type { Logger, StoreId, TenantId, UserId } from '@lingshu/shared';
import {
  legalLedgerRepository,
  proactiveBroadcastRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type InsertBroadcastItemInput,
  type LingShuDb,
} from '@lingshu/db';
import {
  formatShanghaiDateKey,
  resolveAlertTier,
  resolveLegalAlertRecipients,
} from '@lingshu/core-domains/legal';

export interface LegalLedgerSweepResult {
  readonly scannedTenants: number;
  readonly claimedNodes: number;
  readonly broadcastsInserted: number;
}

/**
 * Feature 903：单租户合同履约 30/15/7 天幂等主动预警巡检（可独立单测与集成测试调用）
 * 1. 条件原子更新 WHERE alert_dXX_sent_at IS NULL RETURNING，分布式重跑 100% 幂等；
 * 2. 命中节点时顺手将原 ACTIVE 台账推进为 EXPIRING_SOON；
 * 3. 按门店/角色隔离路由（总部仅老板、门店投老板+本店 ACTIVE 店长、运营物理排除）；
 * 4. 同人同日多条合并写入 946 proactive_broadcast_items 防刷屏。
 */
export async function sweepLegalLedgerAlertsForTenant(
  db: LingShuDb,
  tenantId: TenantId,
  now: Date = new Date(),
): Promise<{ readonly claimedNodes: number; readonly broadcastsInserted: number }> {
  const todayCn = formatShanghaiDateKey(now);
  let claimedNodes = 0;
  let broadcastsInserted = 0;

  await withTenantTransaction(db, tenantId, async (tx) => {
    const candidates = await legalLedgerRepository.listDuePendingNodes(tx, tenantId, todayCn, 30);
    if (candidates.length === 0) return;

    const claimedItems: Array<(typeof candidates)[number] & { readonly tier: 'D7' | 'D15' | 'D30' }> = [];
    const ledgerIdsToPromote = new Set<(typeof candidates)[number]['ledgerId']>();

    for (const row of candidates) {
      const tier = resolveAlertTier(row.daysLeft);
      if (!tier) continue;
      const claimed = await legalLedgerRepository.claimNodeAlertTierAtomic(tx, tenantId, row.nodeId, tier, now);
      if (!claimed) continue;
      claimedItems.push({ ...row, tier });
      ledgerIdsToPromote.add(row.ledgerId);
    }
    if (claimedItems.length === 0) return;
    claimedNodes = claimedItems.length;

    await legalLedgerRepository.markActiveLedgersExpiringSoon(tx, tenantId, [...ledgerIdsToPromote], now);

    const users = await userRepository.listByTenant(tx, tenantId);
    const activeUsers = users.map((u) => ({
      userId: u.id as UserId,
      role: u.role,
      storeId: (u.storeId as StoreId | null) ?? null,
      status: u.status,
    }));

    const bucketByUser = new Map<UserId, typeof claimedItems>();
    for (const item of claimedItems) {
      const recipients = resolveLegalAlertRecipients(activeUsers, item.storeId);
      for (const uid of recipients) {
        const list = bucketByUser.get(uid) ?? [];
        list.push(item);
        bucketByUser.set(uid, list);
      }
    }

    const inserts: InsertBroadcastItemInput[] = [];
    for (const [userId, items] of bucketByUser.entries()) {
      const minDays = Math.min(...items.map((i) => i.daysLeft));
      const tone = minDays <= 7 ? 'danger' : minDays <= 15 ? 'warning' : 'brand';
      const first = items[0]!;
      const title =
        items.length === 1
          ? `合同履约提醒：${first.title} 距${first.nodeLabel}还有 ${Math.max(0, first.daysLeft)} 天`
          : `今日有 ${items.length} 份合同临近关键期限`;
      inserts.push({
        userId,
        broadcastKind: 'THRESHOLD_ALERT',
        title,
        cardPayload: {
          broadcastKind: 'THRESHOLD_ALERT',
          title,
          timestampLabel: '08:30 巡检',
          tone,
          summaryText: items
            .slice(0, 3)
            .map(
              (i) =>
                `「${i.title}」（${i.counterpartyName}）${i.daysLeft < 0 ? `已逾期 ${-i.daysLeft} 天` : `剩 ${i.daysLeft} 天`}`,
            )
            .join('；'),
          primaryNavPath:
            items.length === 1
              ? `/legal?tab=ledger&ledgerId=${first.ledgerId}`
              : '/legal?tab=ledger&filter=expiring',
          primaryNavLabel: '立即处理',
        },
      });
    }

    if (inserts.length > 0) {
      await proactiveBroadcastRepository.insertMany(tx, tenantId, inserts);
      broadcastsInserted = inserts.length;
    }
  });

  return { claimedNodes, broadcastsInserted };
}

/** 每日 08:30 CST 全租户合同履约预警巡检维护任务处理器 */
export function createLegalLedgerAlertSweepHandler(deps: {
  readonly db: LingShuDb;
  readonly logger: Logger;
}) {
  return async (now: Date = new Date()): Promise<LegalLedgerSweepResult> => {
    const todayCn = formatShanghaiDateKey(now);
    const tenantIds = await withPlatformAdminTransaction(deps.db, (tx) =>
      legalLedgerRepository.listTenantIdsWithDueNodesPlatform(tx, todayCn, 30),
    );
    let claimedNodes = 0;
    let broadcastsInserted = 0;
    for (const tenantId of tenantIds) {
      try {
        const res = await sweepLegalLedgerAlertsForTenant(deps.db, tenantId, now);
        claimedNodes += res.claimedNodes;
        broadcastsInserted += res.broadcastsInserted;
      } catch (err) {
        deps.logger.error({ err, tenantId }, '单租户合同履约预警巡检失败，已跳过继续处理后续租户');
      }
    }
    deps.logger.info(
      { todayCn, scannedTenants: tenantIds.length, claimedNodes, broadcastsInserted },
      '每日合同履约 30/15/7 天主动预警巡检完成',
    );
    return { scannedTenants: tenantIds.length, claimedNodes, broadcastsInserted };
  };
}
