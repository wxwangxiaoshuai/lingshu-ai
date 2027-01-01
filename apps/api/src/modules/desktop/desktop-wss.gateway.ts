import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RedisHandle } from '@lingshu/redis';
import {
  desktopRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  HumanVerifyMediaSchema,
  RedisKeys,
  type DesktopDeviceId,
  type DesktopSlotId,
  type HandsWsAckPayload,
  type HandsWsProgressPayload,
  type HandsWsResultPayload,
  type Logger,
  type TenantId,
} from '@lingshu/shared';
import type { DesktopService } from './desktop.service.js';
import {
  dispatchNextQueuedForDevice,
  handleHandsProgress,
  handleHandsResult,
  type WssHandlersDeps,
} from './desktop-wss-handlers.js';

type DesktopRedisClient = RedisHandle['client'];

interface WsLikeSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', listener: (raw: Buffer | string) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
}

const HEARTBEAT_TTL_SEC = 65;
const PG_LAST_SEEN_THROTTLE_MS = 5 * 60_000;
const MAX_SLOTS_PER_REPORT = 200;

const SlotReportPayloadSchema = z.object({
  slots: z
    .array(
      z.object({
        slotId: z.string().startsWith('dslot_'),
        health: z.enum(['READY', 'BUSY', 'LOGIN_EXPIRED', 'NEED_HUMAN']),
      }),
    )
    .max(MAX_SLOTS_PER_REPORT),
});

const PauseChangedPayloadSchema = z.object({
  paused: z.boolean(),
});

const HandsAckPayloadSchema = z.object({
  executionId: z.string().min(1).max(128),
  accepted: z.boolean(),
  errorCode: z.string().max(64).optional(),
  errorMessage: z.string().max(500).optional(),
});

const HandsProgressPayloadSchema = z.object({
  executionId: z.string().min(1).max(128),
  stage: z.enum(['RUNNING', 'NEED_HUMAN']),
  stepLabel: z.string().max(200),
  humanReason: z.string().max(300).optional(),
  slotId: z.string().startsWith('dslot_').optional(),
  humanVerifyMedia: HumanVerifyMediaSchema.optional(),
});

const HandsResultPayloadSchema = z.object({
  executionId: z.string().min(1).max(128),
  status: z.enum(['COMPLETED', 'FAILED']),
  output: z.string().max(200_000).optional(),
  errorCode: z.string().max(64).optional(),
  evidenceRefs: z.record(z.unknown()).optional(),
});

/** 心跳原子 Lua：先查撤销黑名单，再校验 connectionSeq 一致后 EXPIRE 续期 */
const HEARTBEAT_LUA = `
if redis.call('EXISTS', KEYS[2]) == 1 then return 'REVOKED' end
local raw = redis.call('GET', KEYS[1])
if not raw then return 'MISSING' end
local obj = cjson.decode(raw)
if obj.connectionSeq ~= ARGV[1] then return 'SUPERSEDED' end
obj.lastHeartbeatAtIso = ARGV[2]
if ARGV[3] ~= '' then obj.paused = (ARGV[3] == '1') end
redis.call('SET', KEYS[1], cjson.encode(obj), 'EX', tonumber(ARGV[4]))
return 'OK'
`;

/** 断连清理原子 Lua：仅当 connectionSeq 匹配时才 DEL，防闪断切实例后误删新路由 */
const CLEANUP_ONLINE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local obj = cjson.decode(raw)
if obj.connectionSeq == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

interface LiveSocketEntry {
  readonly socket: WsLikeSocket;
  readonly tenantId: TenantId;
  readonly deviceId: DesktopDeviceId;
  readonly connectionSeq: string;
  lastPgSeenMs: number;
}

interface PendingDeviceAck {
  readonly reqId: string;
  readonly deviceId: DesktopDeviceId;
  readonly connectionSeq: string;
  readonly kind: 'DISPATCH' | 'QUERY' | 'CANCEL';
  readonly executionId: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: unknown) => void;
  readonly timer: NodeJS.Timeout;
}

export interface DesktopWssGatewayDeps {
  readonly instanceId: string;
  readonly db: LingShuDb;
  readonly redis: DesktopRedisClient;
  readonly pubSubSubscriber: DesktopRedisClient;
  readonly desktopService: DesktopService;
  readonly logger: Logger;
  /** Feature 934：935 桌面端终态出口入队 geo.desktop-exec-settled 回调 */
  readonly enqueueGeoDesktopSettled?: WssHandlersDeps['enqueueGeoDesktopSettled'];
  /** Feature 931：935 桌面端终态出口入队 viral.desktop-exec-settled 回调（R2-P1-3） */
  readonly enqueueViralDesktopSettled?: WssHandlersDeps['enqueueViralDesktopSettled'];
  /** Feature 924：935 桌面端终态出口入队 comment-scan-settled 回调 */
  readonly enqueueCommentScanSettled?: WssHandlersDeps['enqueueCommentScanSettled'];
  readonly enqueueMapPoiReviewsSettled?: WssHandlersDeps['enqueueMapPoiReviewsSettled'];
  /** Feature 934：NEED_HUMAN 短效二维码 cosKey 实时签发 120s URL */
  readonly signVerifyMediaUrl?: WssHandlersDeps['signVerifyMediaUrl'];
}

/**
 * 跨实例加密 WSS 网关（挂载 /ws/v1/desktop）：
 * - 进程内仅存当前节点存活 WebSocket 索引与待回执 Map；
 * - 全部在线路由、撤销黑名单、配对限流均外置 PG + Redis。
 */
export async function registerDesktopWssGateway(
  app: FastifyInstance,
  deps: DesktopWssGatewayDeps,
): Promise<{ close(): Promise<void> }> {
  const sockets = new Map<string, LiveSocketEntry>();
  const pendingAcks = new Map<string, PendingDeviceAck>();
  const instChannel = RedisKeys.desktopInstanceChannel(deps.instanceId);

  function replyRpc(replyChannel: string | undefined, reqId: string | undefined, body: Record<string, unknown>) {
    if (!replyChannel || !reqId) return;
    void deps.redis.publish(replyChannel, JSON.stringify({ reqId, ...body })).catch((err) => {
      deps.logger.warn({ err, replyChannel, reqId }, 'WSS 网关回写 RPC 响应失败');
    });
  }

  function resolvePendingAck(
    deviceId: DesktopDeviceId,
    connectionSeq: string,
    kind: 'DISPATCH' | 'QUERY' | 'CANCEL',
    executionId: string,
    payload: unknown,
  ): void {
    for (const [key, item] of pendingAcks) {
      if (
        item.deviceId === deviceId &&
        item.connectionSeq === connectionSeq &&
        item.kind === kind &&
        item.executionId === executionId
      ) {
        clearTimeout(item.timer);
        pendingAcks.delete(key);
        item.resolve(payload);
        return;
      }
    }
  }

  function rejectPendingForConnection(deviceId: DesktopDeviceId, connectionSeq: string): void {
    for (const [key, item] of pendingAcks) {
      if (item.deviceId === deviceId && item.connectionSeq === connectionSeq) {
        clearTimeout(item.timer);
        pendingAcks.delete(key);
        item.reject(AppError.of({ code: 'SOCKET_NOT_FOUND', httpStatus: 503, message: '桌面端连接已关闭' }));
      }
    }
  }

  function sendLocalRpc(
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    kind: 'DISPATCH' | 'QUERY' | 'CANCEL',
    payload: Record<string, unknown>,
    reqId: string,
  ): Promise<unknown> {
    const entry = sockets.get(deviceId);
    if (!entry || entry.tenantId !== tenantId) {
      return Promise.reject(
        AppError.of({ code: 'SOCKET_NOT_FOUND', httpStatus: 503, message: '桌面端连接不在当前节点或已断开' }),
      );
    }
    const executionId = String(payload['executionId'] ?? '');
    const frameType = kind === 'DISPATCH' ? 'hands.dispatch' : kind === 'QUERY' ? 'hands.query' : 'hands.cancel';
    const ackKey = `${deviceId}:${kind}:${executionId}:${reqId}`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingAcks.delete(ackKey);
        reject(AppError.of({ code: 'DESKTOP_RPC_TIMEOUT', httpStatus: 504, message: '等待桌面端回执超时' }));
      }, 4_500);

      pendingAcks.set(ackKey, {
        reqId,
        deviceId,
        connectionSeq: entry.connectionSeq,
        kind,
        executionId,
        timer,
        resolve,
        reject,
      });

      try {
        entry.socket.send(JSON.stringify({ type: frameType, payload }));
      } catch (err) {
        clearTimeout(timer);
        pendingAcks.delete(ackKey);
        reject(
          AppError.of({
            code: 'SOCKET_NOT_FOUND',
            httpStatus: 503,
            message: err instanceof Error ? err.message : '发送帧失败',
          }),
        );
      }
    });
  }

  const handlerDeps: WssHandlersDeps = {
    db: deps.db,
    redis: deps.redis,
    logger: deps.logger,
    enqueueGeoDesktopSettled: deps.enqueueGeoDesktopSettled,
    enqueueViralDesktopSettled: deps.enqueueViralDesktopSettled,
    enqueueCommentScanSettled: deps.enqueueCommentScanSettled,
    enqueueMapPoiReviewsSettled: deps.enqueueMapPoiReviewsSettled,
    signVerifyMediaUrl: deps.signVerifyMediaUrl,
    async dispatchToLocalDevice(tenantId, deviceId, payload) {
      const ack = (await sendLocalRpc(tenantId, deviceId, 'DISPATCH', payload, crypto.randomUUID())) as HandsWsAckPayload;
      return { accepted: ack.accepted, errorCode: ack.errorCode, errorMessage: ack.errorMessage };
    },
  };

  const onChannelMessage = async (channel: string, raw: string) => {
    if (channel !== instChannel) return;
    let msg: {
      kind: 'DISPATCH' | 'QUERY' | 'CANCEL' | 'KICK' | 'SLOT_SYNC' | 'REFRESH_VERIFY_MEDIA';
      tenantId: TenantId;
      deviceId: DesktopDeviceId;
      reqId?: string;
      replyChannel?: string;
      payload?: Record<string, unknown>;
    };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    const entry = sockets.get(msg.deviceId);
    if (msg.kind === 'KICK') {
      if (entry && entry.tenantId === msg.tenantId) {
        try {
          entry.socket.send(JSON.stringify({ type: 'device.revoked', payload: { deviceId: msg.deviceId, reason: 'UNBOUND_BY_ADMIN' } }));
        } catch (err) {
          deps.logger.warn({ err, deviceId: msg.deviceId }, '发送 device.revoked 帧失败');
        }
        entry.socket.close(4001, 'UNBOUND_BY_ADMIN');
      }
      return;
    }

    if (!entry || entry.tenantId !== msg.tenantId) {
      replyRpc(msg.replyChannel, msg.reqId, { errorCode: 'SOCKET_NOT_FOUND', errorMessage: '桌面端连接不在当前节点或已断开' });
      return;
    }

    if (msg.kind === 'SLOT_SYNC') {
      try {
        entry.socket.send(JSON.stringify({ type: 'slot.sync', payload: msg.payload }));
      } catch (err) {
        deps.logger.warn({ err, deviceId: msg.deviceId }, '发送 slot.sync 帧失败');
      }
      return;
    }

    if (msg.kind === 'REFRESH_VERIFY_MEDIA') {
      try {
        entry.socket.send(JSON.stringify({ type: 'hands.refresh_verify_media', payload: msg.payload ?? {} }));
      } catch (err) {
        deps.logger.warn({ err, deviceId: msg.deviceId }, '发送 hands.refresh_verify_media 帧失败');
      }
      return;
    }

    const reqId = msg.reqId ?? crypto.randomUUID();
    sendLocalRpc(msg.tenantId, msg.deviceId, msg.kind, msg.payload ?? {}, reqId).then(
      (payload) => replyRpc(msg.replyChannel, msg.reqId, { payload }),
      (err) => {
        const errorCode = err instanceof AppError ? err.code : 'DESKTOP_RPC_FAILED';
        const errorMessage = err instanceof Error ? err.message : '桌面端指令失败';
        replyRpc(msg.replyChannel, msg.reqId, { errorCode, errorMessage });
      },
    );
  };

  deps.pubSubSubscriber.on('message', onChannelMessage);
  await deps.pubSubSubscriber.subscribe(instChannel);

  app.get('/ws/v1/desktop', { websocket: true } as never, (async (socket: WsLikeSocket, req: { headers: Record<string, string | undefined> }) => {
    let authed;
    try {
      authed = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    } catch (err) {
      if (err instanceof AppError && err.httpStatus === 401) {
        socket.close(4001, 'UNAUTHORIZED');
      } else {
        deps.logger.error({ err }, 'WSS 握手鉴权遇到内部瞬时异常');
        socket.close(1011, 'INTERNAL_ERROR');
      }
      return;
    }

    const connectionSeq = crypto.randomUUID();
    const onlineKey = RedisKeys.desktopOnline(authed.tenantId, authed.deviceId);
    const revokedKey = RedisKeys.desktopRevoked(authed.tenantId, authed.deviceId);
    const nowIso = new Date().toISOString();

    try {
      await deps.redis.set(
        onlineKey,
        JSON.stringify({
          instanceId: deps.instanceId,
          connectionSeq,
          connectedAtIso: nowIso,
          lastHeartbeatAtIso: nowIso,
          paused: authed.paused,
          appVersion: String(req.headers['x-app-version'] ?? '0.1.0'),
        }),
        'EX',
        HEARTBEAT_TTL_SEC,
      );

      // 握手后立刻复验 DB status === ACTIVE 与撤销黑名单，防解绑竞态僵尸连接
      const [recheck, revokedExists] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          desktopRepository.findDeviceForAuthPlatform(tx, authed.deviceId),
        ),
        deps.redis.exists(revokedKey),
      ]);
      if (!recheck || recheck.status !== 'ACTIVE' || revokedExists > 0) {
        await deps.redis.eval(CLEANUP_ONLINE_LUA, 1, onlineKey, connectionSeq).catch((err) => {
          deps.logger.warn({ err, deviceId: authed.deviceId }, '握手复验失败后清理在线路由失败');
        });
        socket.close(4001, 'REVOKED');
        return;
      }
    } catch (err) {
      deps.logger.error({ err, deviceId: authed.deviceId }, 'WSS 握手登记在线路由失败');
      socket.close(1011, 'INTERNAL_ERROR');
      return;
    }

    // 同设备重连先主动关闭同实例旧连接，防双活游离
    const prev = sockets.get(authed.deviceId);
    if (prev && prev.connectionSeq !== connectionSeq) {
      rejectPendingForConnection(authed.deviceId, prev.connectionSeq);
      try {
        prev.socket.close(4002, 'SUPERSEDED');
      } catch { /* ignore */ }
    }

    const entry: LiveSocketEntry = {
      socket,
      tenantId: authed.tenantId,
      deviceId: authed.deviceId,
      connectionSeq,
      lastPgSeenMs: Date.now(),
    };
    sockets.set(authed.deviceId, entry);

    // 单连接生命周期内轻量化令牌桶限频（容量 40 帧、恢复 20 帧/秒）及单帧 512 KiB 硬上限，防异常设备洪泛耗尽内存或 PG 连接池
    const MAX_FRAME_BYTES = 512 * 1024;
    const BUCKET_CAPACITY = 40;
    const BUCKET_REFILL_PER_MS = 20 / 1000;
    let tokens = BUCKET_CAPACITY;
    let lastRefillMs = Date.now();

    socket.on('message', async (rawBuf: Buffer | string) => {
      try {
        const byteLen = typeof rawBuf === 'string' ? Buffer.byteLength(rawBuf, 'utf8') : rawBuf.byteLength;
        if (byteLen > MAX_FRAME_BYTES) {
          deps.logger.warn({ deviceId: authed.deviceId, byteLen }, 'WSS 单帧载荷超过 512 KiB 上限，拒绝并断开');
          socket.close(1009, 'PAYLOAD_TOO_LARGE');
          return;
        }
        const nowMs = Date.now();
        tokens = Math.min(BUCKET_CAPACITY, tokens + (nowMs - lastRefillMs) * BUCKET_REFILL_PER_MS);
        lastRefillMs = nowMs;
        if (tokens < 1) {
          deps.logger.warn({ deviceId: authed.deviceId }, 'WSS 帧频率超限，断开连接');
          socket.close(1008, 'RATE_LIMIT_EXCEEDED');
          return;
        }
        tokens -= 1;

        let frame: { type?: string; payload?: Record<string, unknown> };
        try {
          frame = JSON.parse(rawBuf.toString());
        } catch {
          return;
        }

        if (frame.type === 'heartbeat') {
        const pausedFlag =
          typeof frame.payload?.['paused'] === 'boolean' ? (frame.payload['paused'] ? '1' : '0') : '';
        const res = await deps.redis.eval(
          HEARTBEAT_LUA,
          2,
          onlineKey,
          revokedKey,
          connectionSeq,
          new Date().toISOString(),
          pausedFlag,
          String(HEARTBEAT_TTL_SEC),
        );
        if (res === 'REVOKED') {
          socket.close(4001, 'REVOKED');
          return;
        }
        if (res === 'SUPERSEDED') {
          socket.close(4002, 'SUPERSEDED');
          return;
        }
        if (res === 'MISSING') {
          socket.close(4003, 'SESSION_EXPIRED');
          return;
        }
        const nowMs = Date.now();
        if (nowMs - entry.lastPgSeenMs >= PG_LAST_SEEN_THROTTLE_MS) {
          void withTenantTransaction(deps.db, authed.tenantId, (tx) =>
            desktopRepository.updateDeviceMeta(tx, authed.tenantId, authed.deviceId, { lastSeenAt: new Date(nowMs) }),
          )
            .then(() => {
              entry.lastPgSeenMs = nowMs;
            })
            .catch((err) => {
              deps.logger.warn({ err, tenantId: authed.tenantId, deviceId: authed.deviceId }, '节流回写设备 last_seen_at 失败');
            });
        }
        socket.send(JSON.stringify({ type: 'heartbeat.ack', ts: nowMs }));
        return;
      }

        if (frame.type === 'device.pause_changed') {
          const parsed = PauseChangedPayloadSchema.safeParse(frame.payload);
          if (!parsed.success) return;
          const hbRes = await deps.redis.eval(
            HEARTBEAT_LUA,
            2,
            onlineKey,
            revokedKey,
            connectionSeq,
            new Date().toISOString(),
            parsed.data.paused ? '1' : '0',
            String(HEARTBEAT_TTL_SEC),
          );
          if (hbRes === 'REVOKED') {
            socket.close(4001, 'REVOKED');
            return;
          }
          if (hbRes === 'SUPERSEDED') {
            socket.close(4002, 'SUPERSEDED');
            return;
          }
          if (hbRes === 'MISSING') {
            socket.close(4003, 'SESSION_EXPIRED');
            return;
          }
          await withTenantTransaction(deps.db, authed.tenantId, (tx) =>
            desktopRepository.updateDeviceMeta(tx, authed.tenantId, authed.deviceId, { paused: parsed.data.paused }),
          );
          if (!parsed.data.paused) {
            void dispatchNextQueuedForDevice(handlerDeps, authed.tenantId, authed.deviceId).catch((err) => {
              deps.logger.warn({ err, tenantId: authed.tenantId, deviceId: authed.deviceId }, '恢复接单后拉取离线队列失败');
            });
          }
          return;
        }

      if (frame.type === 'hands.ack') {
        const parsed = HandsAckPayloadSchema.safeParse(frame.payload);
        if (!parsed.success) return;
        resolvePendingAck(authed.deviceId, connectionSeq, 'DISPATCH', parsed.data.executionId, parsed.data);
        return;
      }

      if (frame.type === 'hands.query_reply' || frame.type === 'hands.cancel_reply') {
        const kind = frame.type === 'hands.query_reply' ? 'QUERY' : 'CANCEL';
        const executionId = String(frame.payload?.['executionId'] ?? '');
        if (!executionId) return;
        resolvePendingAck(authed.deviceId, connectionSeq, kind, executionId, frame.payload);
        return;
      }

      if (frame.type === 'slot.report') {
        const parsed = SlotReportPayloadSchema.safeParse(frame.payload);
        if (!parsed.success) return;
        await withTenantTransaction(deps.db, authed.tenantId, (tx) =>
          desktopRepository.updateSlotHealthBatch(
            tx,
            authed.tenantId,
            authed.deviceId,
            parsed.data.slots.map((s) => ({ slotId: s.slotId as DesktopSlotId, health: s.health })),
          ),
        );
        await dispatchNextQueuedForDevice(handlerDeps, authed.tenantId, authed.deviceId).catch((err) => {
          deps.logger.warn({ err, tenantId: authed.tenantId, deviceId: authed.deviceId }, 'slot.report 后拉取离线队列失败');
        });
        return;
      }

      if (frame.type === 'hands.progress') {
        const parsed = HandsProgressPayloadSchema.safeParse(frame.payload);
        if (!parsed.success) return;
        await handleHandsProgress(handlerDeps, authed.tenantId, authed.deviceId, parsed.data as HandsWsProgressPayload);
        return;
      }

        if (frame.type === 'hands.result') {
          const parsed = HandsResultPayloadSchema.safeParse(frame.payload);
          if (!parsed.success) return;
          await handleHandsResult(handlerDeps, authed.tenantId, authed.deviceId, parsed.data as HandsWsResultPayload);
          // P0-5：终态入库收敛后回发 hands.result_ack，供桌面端 TerminalReceiptQueue 清除本地补报队列
          socket.send(
            JSON.stringify({
              type: 'hands.result_ack',
              payload: { executionId: parsed.data.executionId },
            }),
          );
        }
      } catch (err) {
        deps.logger.error({ err, tenantId: authed.tenantId, deviceId: authed.deviceId }, 'WSS 入站消息处理发生未捕获异常');
      }
    });

    socket.on('close', () => {
      rejectPendingForConnection(authed.deviceId, connectionSeq);
      const current = sockets.get(authed.deviceId);
      if (current && current.connectionSeq === connectionSeq) {
        sockets.delete(authed.deviceId);
      }
      void deps.redis.eval(CLEANUP_ONLINE_LUA, 1, onlineKey, connectionSeq).catch((err) => {
        deps.logger.warn({ err, tenantId: authed.tenantId, deviceId: authed.deviceId }, '断连清理在线路由失败');
      });
    });
  }) as never);

  return {
    async close() {
      for (const [, p] of pendingAcks) {
        clearTimeout(p.timer);
        p.reject(new Error('WSS gateway closing'));
      }
      pendingAcks.clear();
      for (const [, entry] of sockets) {
        entry.socket.close(1001, 'SERVER_SHUTDOWN');
      }
      sockets.clear();
      deps.pubSubSubscriber.off('message', onChannelMessage);
      await deps.pubSubSubscriber.unsubscribe(instChannel);
    },
  };
}
