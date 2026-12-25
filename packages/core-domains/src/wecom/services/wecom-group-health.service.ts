import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  subscriptionRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomGroupRepository,
  wecomSidebarRepository,
  withTenantTransaction,
  type LingShuDb,
  type WecomGroupRow,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  RedisKeys,
  type Logger,
  type ProactiveBriefProps,
  type ProactiveBroadcastKind,
  type StoreId,
  type TenantContext,
  type WecomGroupHealthStatus,
  type WecomGroupId,
} from '@lingshu/shared';
import type { WecomGatewayPort } from '../ports.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';

function formatShanghaiDateKey(d: Date): string {
  const cst = new Date(d.getTime() + 8 * 3600_000);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const day = String(cst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface GroupHealthPatrolBroadcastItem {
  readonly broadcastKind: ProactiveBroadcastKind;
  readonly title: string;
  readonly cardPayload: ProactiveBriefProps;
}

export interface WecomGroupHealthServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly logger: Logger;
  readonly onToggleHealthRoutine?: (ctx: TenantContext, enabled: boolean) => Promise<void>;
}

/**
 * 946 每日 0 积分客户群健康、满员末槽与每周侧边栏助攻巡检服务（AC-10 / R3-P1-1 / R4-P2-1）
 */
export function createWecomGroupHealthService(deps: WecomGroupHealthServiceDeps) {
  return {
    async updateHealthPatrolToggle(ctx: TenantContext, enabled: boolean) {
      assertPermission(ctx, 'content.publish');
      const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, ctx.tenantId),
      );
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (enabled && !ent.allowGroupHealthRoutine) {
        throw AppError.of({
          code: 'WECOM_PLAN_REQUIRED',
          httpStatus: 403,
          message: '客户群每日健康与满员巡检需升级至全能增长小队',
          action: 'UPGRADE_PLAN',
        });
      }
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!conn) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, conn.id, {
          autoGroupHealthEnabled: enabled,
        });
      });
      if (deps.onToggleHealthRoutine) {
        await deps.onToggleHealthRoutine(ctx, enabled);
      }
      return { autoGroupHealthEnabled: enabled };
    },

    /** 0 积分每日巡检：返回冷却去重后的 broadcasts 供 proactive-routine.executor 同事务扇出落库 */
    async runDailyPatrol(
      ctx: TenantContext,
      input: { readonly storeId: StoreId | null; readonly windowKey: string; readonly idempotencyKey: string },
    ): Promise<{
      readonly summaryText: string;
      readonly bullets: readonly string[];
      readonly broadcasts: readonly GroupHealthPatrolBroadcastItem[];
    }> {
      // R4-P2-1：直查 subscriptionRepository 校验 allowGroupHealthRoutine（不依赖 ownerCtx.entitlements）
      const { sub, connCtx } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [s, c] = await Promise.all([
          subscriptionRepository.findByTenant(tx, ctx.tenantId),
          deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
        ]);
        return { sub: s, connCtx: c };
      });
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (!ent.allowGroupHealthRoutine || !connCtx) {
        return {
          summaryText: '当前套餐未开通社群健康巡检或未绑定企微连接，已跳过。',
          bullets: [],
          broadcasts: [],
        };
      }

      const now = new Date();
      const yesterdayStart = Math.floor((now.getTime() - 86400_000) / 1000);
      const yesterdayEnd = Math.floor(now.getTime() / 1000);

      // 游标翻页遍历全量客户群
      const allGroups: WecomGroupRow[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 20; page++) {
        const batch = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomGroupRepository.listGroupsCursor(tx, ctx.tenantId, connCtx.connection.id, cursor, 200, input.storeId),
        );
        if (batch.length === 0) break;
        allGroups.push(...batch);
        cursor = batch[batch.length - 1]!.id;
        if (batch.length < 200) break;
      }

      // 按群主每批 <= 100 拉取官方 groupchat/statistic 防 81017
      const ownerIds = [...new Set(allGroups.map((g) => g.ownerWecomUserId).filter(Boolean))];
      if (deps.gateway.getGroupChatStatistic && ownerIds.length > 0) {
        const STAT_BATCH = 100;
        for (let i = 0; i < ownerIds.length; i += STAT_BATCH) {
          const slice = ownerIds.slice(i, i + STAT_BATCH);
          const statRows = await deps.gateway
            .getGroupChatStatistic(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
              dayBeginTime: yesterdayStart,
              dayEndTime: yesterdayEnd,
              ownerUserIds: slice,
            })
            .catch((err) => {
              deps.logger.warn({ err, tenantId: ctx.tenantId }, '拉取企微 groupchat/statistic 失败，降级沿用历史统计');
              return [];
            });
          if (statRows.length > 0) {
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              wecomGroupRepository.upsertOwnerDailyStatsBatch(
                tx,
                ctx.tenantId,
                statRows.map((r) => ({ ...r, connectionId: connCtx.connection.id })),
              ),
            );
          }
        }
      }

      // 查近 7 天群主统计与全部已启用群活码，计算健康态与末槽预警
      const since7dKey = formatShanghaiDateKey(new Date(now.getTime() - 7 * 86400_000));
      const { ownerMsg7dMap, urgentRotateEntries } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const [stats, groupEntries] = await Promise.all([
            wecomGroupRepository.listOwnerDailyStatsSince(tx, ctx.tenantId, connCtx.connection.id, since7dKey),
            wecomChannelEntryRepository.list(tx, ctx.tenantId, {
              connectionId: connCtx.connection.id,
              entryType: 'GROUP_JOIN_WAY',
              enabledOnly: true,
            }),
          ]);
          const msgMap = new Map<string, number>();
          for (const s of stats) {
            msgMap.set(s.ownerWecomUserId, (msgMap.get(s.ownerWecomUserId) ?? 0) + s.msgTotal);
          }
          const groupByChatId = new Map(allGroups.map((g) => [g.chatId, g]));
          const urgent: Array<{ readonly entryId: string; readonly entryName: string; readonly lastChatId: string; readonly memberCount: number }> = [];
          for (const entry of groupEntries) {
            const chatIds = entry.groupChatIdsJson ?? [];
            if (chatIds.length >= 5) {
              const lastChatId = chatIds[chatIds.length - 1]!;
              const lastGroup = groupByChatId.get(lastChatId);
              if (lastGroup && lastGroup.memberCount >= 180) {
                urgent.push({
                  entryId: entry.id,
                  entryName: entry.name,
                  lastChatId,
                  memberCount: lastGroup.memberCount,
                });
              }
            }
          }
          return { ownerMsg7dMap: msgMap, urgentRotateEntries: urgent };
        },
      );

      const urgentChatSet = new Set(urgentRotateEntries.map((u) => u.lastChatId));
      const healthUpdates: Array<{ readonly groupId: WecomGroupId; readonly healthStatus: WecomGroupHealthStatus }> = [];
      const dormantGroups: Array<{ readonly name: string; readonly chatId: string }> = [];

      for (const g of allGroups) {
        let nextHealth: WecomGroupHealthStatus = 'HEALTHY';
        const daysSinceBcast = g.lastBroadcastAt ? (now.getTime() - g.lastBroadcastAt.getTime()) / 86400_000 : 999;
        const owner7dMsgs = ownerMsg7dMap.get(g.ownerWecomUserId) ?? 0;

        if (urgentChatSet.has(g.chatId)) {
          nextHealth = 'URGENT_ROTATE';
        } else if (g.memberCount >= 180) {
          nextHealth = 'NEAR_FULL';
        } else if ((g.joins7dCount === 0 && daysSinceBcast >= 7) || (ownerMsg7dMap.has(g.ownerWecomUserId) && owner7dMsgs === 0)) {
          nextHealth = 'DORMANT';
          dormantGroups.push({ name: g.name, chatId: g.chatId });
        }

        if (nextHealth !== g.healthStatus) {
          healthUpdates.push({ groupId: g.id, healthStatus: nextHealth });
        }
      }

      if (healthUpdates.length > 0) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomGroupRepository.updateGroupHealthBatch(tx, ctx.tenantId, healthUpdates),
        );
      }

      const broadcasts: GroupHealthPatrolBroadcastItem[] = [];
      const tsLabel = formatShanghaiDateKey(now);

      // 播报 1：活码第 5 群末槽紧急换码预警
      if (urgentRotateEntries.length > 0) {
        const cdKey = RedisKeys.wecomGroupPatrolBroadcastCooldown(ctx.tenantId, 'URGENT_ROTATE', tsLabel);
        const claimed = await deps.redis.set(cdKey, '1', 'EX', 20 * 3600, 'NX');
        if (claimed) {
          broadcasts.push({
            broadcastKind: 'THRESHOLD_ALERT',
            title: `有 ${urgentRotateEntries.length} 个客户群活码末槽即将满员，请及时原码续命`,
            cardPayload: {
              broadcastKind: 'THRESHOLD_ALERT',
              routineType: 'WECOM_GROUP_HEALTH_PATROL',
              title: `客户群活码末槽预警（${urgentRotateEntries.length} 个活码待换群）`,
              timestampLabel: tsLabel,
              tone: 'warning',
              summaryText: '活码关联的第 5 个客户群已接近 200 人上限，建议点击「原码续命」替换未满新群，保持原有二维码不变。',
              bullets: urgentRotateEntries.slice(0, 5).map((u) => `活码「${u.entryName}」末群当前 ${u.memberCount}/200 人`),
              primaryNavPath: '/scrm?tab=codes',
              primaryNavLabel: '去原码续命',
            },
          });
        }
      }

      // 播报 2：沉寂群破冰建议（3 天冷却键使用固定标识，避免每日 tsLabel 变化导致重复播报）
      if (dormantGroups.length > 0) {
        const cdKey = RedisKeys.wecomGroupPatrolBroadcastCooldown(ctx.tenantId, 'DORMANT', 'cooldown');
        const claimed = await deps.redis.set(cdKey, '1', 'EX', 3 * 86400, 'NX');
        if (claimed) {
          broadcasts.push({
            broadcastKind: 'BRIEF',
            title: `发现 ${dormantGroups.length} 个客户群连续 7 天沉寂，建议发起一次轻破冰群发`,
            cardPayload: {
              broadcastKind: 'BRIEF',
              routineType: 'WECOM_GROUP_HEALTH_PATROL',
              title: `社群活跃巡检：${dormantGroups.length} 个客户群待破冰`,
              timestampLabel: tsLabel,
              tone: 'brand',
              summaryText: '以下客户群近 7 天无新增且未触达，可由 AI 总管家起草合规破冰内容一键发群主确认。',
              bullets: dormantGroups.slice(0, 5).map((g) => `沉寂群：${g.name}`),
              primaryNavPath: '/scrm?tab=groups',
              primaryNavLabel: '去客户群运营',
              allowDraftChat: true,
            },
          });
        }
      }

      // 播报 3：每周一侧边栏助攻战报（6 天冷却键使用固定标识）
      const cstDay = new Date(now.getTime() + 8 * 3600_000).getUTCDay();
      if (cstDay === 1) {
        const cdKey = RedisKeys.wecomGroupPatrolBroadcastCooldown(ctx.tenantId, 'WEEKLY_ASSIST', 'weekly');
        const claimed = await deps.redis.set(cdKey, '1', 'EX', 6 * 86400, 'NX');
        if (claimed) {
          const events = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomSidebarRepository.listEventsSinceDateKey(tx, ctx.tenantId, since7dKey, input.storeId),
          );
          if (events.length > 0) {
            const wonCents = events.reduce((acc, e) => acc + (e.dealAmountCents ?? 0), 0);
            broadcasts.push({
              broadcastKind: 'BRIEF',
              title: `上周企微侧边栏共助攻 ${events.length} 次，关联成交 ¥${(wonCents / 100).toFixed(0)}`,
              cardPayload: {
                broadcastKind: 'BRIEF',
                routineType: 'WECOM_GROUP_HEALTH_PATROL',
                title: '上周企微侧边栏销冠助攻战报',
                timestampLabel: tsLabel,
                tone: 'brand',
                summaryText: `近 7 天一线销售共使用侧边栏助攻 ${events.length} 次，带动成交金额 ¥${(wonCents / 100).toFixed(2)}。`,
                primaryNavPath: '/scrm?tab=nurture',
                primaryNavLabel: '查看复盘明细',
              },
            });
          }
        }
      }

      return {
        summaryText: `已完成 ${allGroups.length} 个客户群健康巡检：末槽预警 ${urgentRotateEntries.length} 个，沉寂待破冰 ${dormantGroups.length} 个。`,
        bullets: [
          `巡检客户群总数：${allGroups.length}`,
          `末槽紧急换码：${urgentRotateEntries.length}`,
          `沉寂待破冰群：${dormantGroups.length}`,
        ],
        broadcasts,
      };
    },
  };
}

export type WecomGroupHealthService = ReturnType<typeof createWecomGroupHealthService>;
