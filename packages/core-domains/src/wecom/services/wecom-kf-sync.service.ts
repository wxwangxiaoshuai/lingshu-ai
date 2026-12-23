import type { DistributedLockPort } from '@lingshu/redis';
import {
  storeRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomMessageRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  IdFactory,
  JOB_QUEUES,
  RedisKeys,
  WECOM_REALTIME_JOB_NAMES,
  type JobQueuePort,
  type Logger,
  type StoreId,
  type TenantContext,
  type WecomSessionId,
} from '@lingshu/shared';
import type { WecomGatewayPort, WecomKfSyncedMessage } from '../ports.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';
import type { createWecomIdentityService } from './wecom-identity.service.js';

const TWO_HOURS_MS = 2 * 60 * 60_000;
const DEBOUNCE_DELAY_MS = 3_000;

export interface WecomKfSyncRedisPort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

export interface WecomKfSyncServiceDeps {
  readonly db: LingShuDb;
  readonly redis: WecomKfSyncRedisPort;
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly identityService: ReturnType<typeof createWecomIdentityService>;
  readonly jobQueue: JobQueuePort;
  readonly logger: Logger;
}

/**
 * 微信客服 sync_msg 增量拉取与 origin=3/4/5 排序分流服务（P0-6 / R2-P1-1 / R2-P1-2）：
 * - acquire(autoRenew=true, ttl=30s, max=120s) + 抢锁失败写脏标记 + 放锁后复检防 Lost Wakeup；
 * - 页内严格按 (sendTime ASC, msgId ASC) 排序，先聚合 origin=4/5 静音态再决定是否入队 3 秒防抖。
 */
export function createWecomKfSyncService(deps: WecomKfSyncServiceDeps) {
  async function syncWecomKfMessages(
    ctx: TenantContext,
    input: { readonly openKfId: string; readonly token: string },
  ): Promise<{ readonly syncedCount: number; readonly debouncedSessions: number }> {
    const dirtyKey = RedisKeys.tenant(ctx.tenantId, 'wecom', `kf-sync-dirty:${input.openKfId}`);
    const lease = await deps.lock.acquire({
      target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:kf-sync:${input.openKfId}` },
      ttlMs: 30_000,
      autoRenew: true,
      maxDurationMs: 120_000,
    });

    if (!lease) {
      await deps.redis.set(dirtyKey, input.token, 'EX', 600);
      return { syncedCount: 0, debouncedSessions: 0 };
    }

    let syncedCount = 0;
    let debouncedSessions = 0;

    try {
      let currentToken: string | null = input.token;
      while (currentToken) {
        let hasMore = true;
        while (hasMore) {
          await lease.checkpoint('remote');
          const setup = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
            if (!connCtx) return null;
            const kf = await wecomConnectionRepository.findKfAccountByOpenKfId(
              tx,
              ctx.tenantId,
              connCtx.connection.id,
              input.openKfId,
            );
            if (!kf || !kf.isEnabled) return null;
            const stores = await storeRepository.listByTenant(tx, ctx.tenantId);
            const fallbackStoreId =
              kf.defaultStoreId ?? (stores.find((s) => s.status === 'ACTIVE')?.id as StoreId | undefined);
            return { connCtx, kf, fallbackStoreId };
          });
          if (!setup || !setup.fallbackStoreId) return { syncedCount, debouncedSessions };

          const page = await deps.gateway.syncKfMessages(
            ctx.tenantId,
            setup.connCtx.connection.id,
            setup.connCtx.creds,
            {
              openKfId: input.openKfId,
              cursor: setup.kf.syncCursor ?? undefined,
              token: currentToken,
            },
          );

          const sorted = [...page.msgList].sort(
            (a, b) => a.sendTime - b.sendTime || a.msgId.localeCompare(b.msgId),
          );
          syncedCount += sorted.length;

          const uniqueExtIds = [...new Set(sorted.map((m) => m.externalUserId).filter(Boolean))];
          const customers = await deps.gateway.batchGetKfCustomers(
            ctx.tenantId,
            setup.connCtx.connection.id,
            setup.connCtx.creds,
            uniqueExtIds,
          );
          const customerMap = new Map(customers.map((c) => [c.externalUserId, c]));

          const sessionsToDebounce = await processPage(
            ctx,
            setup.connCtx.connection.id,
            setup.kf.id,
            setup.fallbackStoreId,
            sorted,
            customerMap,
            setup.kf.syncCursor ?? null,
            page.nextCursor,
          );

          for (const sessionId of sessionsToDebounce) {
            const debounceKey = RedisKeys.tenant(ctx.tenantId, 'wecom', `debounce:${sessionId}`);
            const seq = await deps.redis.incr(debounceKey);
            await deps.redis.expire(debounceKey, 300);
            await deps.jobQueue.enqueue(
              JOB_QUEUES.WECOM_REALTIME,
              WECOM_REALTIME_JOB_NAMES.KF_DEBOUNCE_REPLY,
              {
                traceId: ctx.traceId,
                tenantId: ctx.tenantId,
                idempotencyKey: `wecom:debounce:${sessionId}:${seq}`,
                deliveryId: IdFactory.trace(),
                triggerSource: 'event',
                payload: { sessionId, expectedSeq: seq },
              },
              { delayMs: DEBOUNCE_DELAY_MS, attempts: 1 },
            );
            debouncedSessions += 1;
          }

          hasMore = page.hasMore === 1;
        }
        currentToken = await deps.redis.getdel(dirtyKey);
      }
    } finally {
      await lease.release();
    }

    // 放锁后复检 dirtyKey，彻底闭合 getdel -> release 间的 Lost Wakeup 窗口（R2-P1-1 / P1-7 稳定业务锚点）
    const tailToken = await deps.redis.get(dirtyKey);
    if (tailToken) {
      await deps.jobQueue.enqueue(
        JOB_QUEUES.WECOM_REALTIME,
        WECOM_REALTIME_JOB_NAMES.KF_SYNC_MSG,
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          idempotencyKey: `wecom:kf-sync:tail:${input.openKfId}:${tailToken}`,
          deliveryId: IdFactory.trace(),
          triggerSource: 'event',
          payload: { openKfId: input.openKfId, token: tailToken },
        },
        { attempts: 2 },
      );
    }

    return { syncedCount, debouncedSessions };
  }

  async function processPage(
    ctx: TenantContext,
    connectionId: import('@lingshu/shared').WecomConnectionId,
    kfAccountId: import('@lingshu/shared').WecomKfAccountId,
    fallbackStoreId: StoreId,
    sorted: readonly WecomKfSyncedMessage[],
    customerMap: ReadonlyMap<string, { nickname: string; avatar?: string; unionid?: string }>,
    expectedCursor: string | null,
    nextCursor: string,
  ): Promise<Set<WecomSessionId>> {
    const candidateSessions = new Set<WecomSessionId>();
    const mutedInThisBatch = new Set<WecomSessionId>();

    // 页内批量查去重 sceneCode，避免循环内逐条查表（规则 11 / P1-10）
    const uniqueScenes = [...new Set(sorted.map((m) => m.scene).filter((s): s is string => Boolean(s)))];
    const sceneEntryMap = new Map<string, Awaited<ReturnType<typeof wecomChannelEntryRepository.findBySceneCode>>>();
    if (uniqueScenes.length > 0) {
      const entries = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomChannelEntryRepository.findBySceneCodes(tx, ctx.tenantId, connectionId, uniqueScenes),
      );
      for (const e of entries) {
        if (e.sceneCode) sceneEntryMap.set(e.sceneCode, e);
      }
    }

    // 按客户分组，确保同页内先收敛身份入池（0 积分不丢单），再落消息并判定静音/防抖
    for (const msg of sorted) {
      if (!msg.externalUserId) continue;
      const cust = customerMap.get(msg.externalUserId);
      const entry = msg.scene ? (sceneEntryMap.get(msg.scene) ?? null) : null;
      const storeId = entry?.storeId ?? fallbackStoreId;

      const { identity, leadId } = await deps.identityService.resolveAndIngestContact(ctx, {
        connectionId,
        storeId,
        channelEntryId: entry?.id ?? null,
        unionid: cust?.unionid ?? null,
        kfExternalUserId: msg.externalUserId,
        nickname: cust?.nickname ?? '微信客户',
        avatarUrl: cust?.avatar ?? null,
        sourceChannel: entry?.sourceChannel ?? 'WECOM_PRIVATE',
        stateOrSceneCode: msg.scene ?? null,
        intentTag: entry?.intentTag ?? null,
        promisedOffer: entry?.promisedOffer ?? null,
        idempotencyKey: `wecom:kf:${connectionId}:${msg.externalUserId}:${msg.scene ?? 'direct'}`,
      });

      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        let session = await wecomSessionRepository.findKfSession(tx, ctx.tenantId, kfAccountId, identity.id);
        if (!session) {
          session = await wecomSessionRepository.create(tx, ctx.tenantId, {
            connectionId,
            sessionKind: 'KF_CHAT',
            kfAccountId,
            channelEntryId: entry?.id ?? null,
            contactIdentityId: identity.id,
            leadId,
            storeId,
            hostState: 'AI_HOSTED',
          });
        }

        const sentAt = new Date(msg.sendTime * 1000);
        const inserted = await wecomMessageRepository.insertIdempotent(tx, ctx.tenantId, {
          sessionId: session.id,
          wecomMsgId: msg.msgId,
          origin: msg.origin,
          direction: msg.origin === 3 ? 'INBOUND' : msg.origin === 5 ? 'OUTBOUND' : 'SYSTEM',
          msgType: msg.msgType,
          contentText: msg.textContent ?? (msg.eventType ? `[事件:${msg.eventType}]` : `[${msg.msgType}]`),
          mediaMetaJson: msg.mediaId ? { mediaId: msg.mediaId } : null,
          sentAt,
        });
        if (!inserted) return;

        if (msg.origin === 5) {
          // 员工原生回复：立即顺延 2 小时静音并递增 mute_version，绝不触发 AI 防抖（INV-02）
          mutedInThisBatch.add(session.id);
          await wecomSessionRepository.applyHumanMute(tx, ctx.tenantId, {
            sessionId: session.id,
            hostState: 'HUMAN_ACTIVE',
            mutedUntil: new Date(Date.now() + TWO_HOURS_MS),
            muteReason: '员工在企业微信原生回复，AI 自动静音顺延 2 小时',
            assignedServicerWecomUserId: msg.servicerUserId ?? session.assignedServicerWecomUserId,
            officialServiceState: 3,
            officialSyncPending: false,
          });
        } else if (msg.origin === 3) {
          const refreshed = await wecomSessionRepository.refreshCustomerWindow(
            tx,
            ctx.tenantId,
            session.id,
            sentAt,
            msg.textContent ?? `[${msg.msgType}]`,
            leadId,
          );
          const latest = refreshed ?? session;
          const isMuted = latest.mutedUntil !== null && latest.mutedUntil > new Date();
          if (latest.hostState === 'AI_HOSTED' && !isMuted) {
            candidateSessions.add(latest.id);
          }
        }
      });
    }

    // 单调 CAS 推进游标（P0-5：防止并发覆盖回退）
    if (nextCursor && nextCursor !== expectedCursor) {
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.advanceSyncCursorCas(
          tx,
          ctx.tenantId,
          kfAccountId,
          expectedCursor,
          nextCursor,
        ),
      );
    }

    // 移除同页内已有 origin=5 员工回复的会话
    for (const mutedId of mutedInThisBatch) {
      candidateSessions.delete(mutedId);
    }
    return candidateSessions;
  }

  return { syncWecomKfMessages };
}
