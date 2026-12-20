import crypto from 'node:crypto';
import {
  AppError,
  RedisKeys,
  type DesktopDeviceId,
  type DesktopSlotId,
  type ErrorCode,
  type HandsWsAckPayload,
  type Logger,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { DesktopHandsGatewayPort } from '../ports/hands-dispatch.port.js';

export interface DesktopOnlineRoute {
  readonly instanceId: string;
  readonly connectionSeq: string;
  readonly paused: boolean;
  readonly appVersion: string;
  readonly lastHeartbeatAtIso: string;
}

/** 结构化最小 Redis 命令窄接口（兼容 ioredis Redis 实例，避免跨包强绑定运行时依赖） */
export interface DesktopGatewayRedisClient {
  get(key: string): Promise<string | null>;
  publish(channel: string, message: string): Promise<number>;
}

export interface DesktopGatewayPubSubSubscriber {
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  off(event: 'message', listener: (channel: string, message: string) => void): unknown;
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
}

export interface DesktopHandsGatewayStore {
  readonly prepareDispatchInTx: (
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly deviceId: DesktopDeviceId;
      readonly slotId?: DesktopSlotId;
      readonly actionCode: string;
      readonly args: Record<string, unknown>;
    },
  ) => Promise<
    | { readonly ok: true; readonly desktopExecutionId: string }
    | { readonly ok: false; readonly errorCode: string; readonly errorMessage: string }
  >;
  readonly markRunningAfterAck: (tenantId: TenantId, executionId: string, timeoutMs: number) => Promise<void>;
  readonly rollbackDispatchBeforeAck: (
    tenantId: TenantId,
    executionId: string,
    errorCode: string,
    errorMessage: string,
  ) => Promise<void>;
  readonly findExecutionByLedgerId: (
    tenantId: TenantId,
    ledgerEntryId: string,
  ) => Promise<{
    readonly id: string;
    readonly deviceId: DesktopDeviceId;
    readonly storeId?: StoreId | null;
    readonly status: string;
    readonly resultJson: Record<string, unknown> | null;
    readonly evidenceRefsJson: Record<string, unknown> | null;
    readonly errorCode: string | null;
  } | null>;
  readonly cancelQueuedOfflineIfStillQueued: (
    tenantId: TenantId,
    ledgerEntryId: string,
    reason?: string,
  ) => Promise<{
    readonly cancelled: boolean;
    readonly wakeTurnId?: string;
    readonly committedSession?: { readonly sessionId: SessionId; readonly lastSeq: number };
  }>;
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: unknown) => void;
  readonly timer: NodeJS.Timeout;
}

function safeParseOnlineRoute(raw: string | null | undefined): DesktopOnlineRoute | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DesktopOnlineRoute>;
    if (!parsed || typeof parsed.instanceId !== 'string' || parsed.instanceId.length === 0) {
      return null;
    }
    return {
      instanceId: parsed.instanceId,
      connectionSeq: typeof parsed.connectionSeq === 'string' ? parsed.connectionSeq : '',
      paused: Boolean(parsed.paused),
      appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion : '0.0.0',
      lastHeartbeatAtIso: typeof parsed.lastHeartbeatAtIso === 'string' ? parsed.lastHeartbeatAtIso : '',
    };
  } catch {
    return null;
  }
}

/**
 * 跨实例桌面端 WSS 协议网关（运行于 apps/agent-worker 与 apps/api）：
 * - 每进程启动订阅单一常驻回执频道 ls:sys:desktop:rpc_reply:{callerInstanceId}，零动态 SUBSCRIBE 与监听器泄漏；
 * - 单槽位串行互斥由 PG uq_desktop_executions_active_slot 强一致保证。
 */
export async function createRedisDesktopHandsGateway(deps: {
  readonly callerInstanceId: string;
  readonly redis: DesktopGatewayRedisClient;
  readonly pubSubSubscriber: DesktopGatewayPubSubSubscriber;
  readonly store: DesktopHandsGatewayStore;
  readonly rpcTimeoutMs?: number;
  readonly logger?: Logger;
}): Promise<DesktopHandsGatewayPort & { close(): Promise<void> }> {
  const rpcTimeoutMs = deps.rpcTimeoutMs ?? 5_000;
  const replyChannel = RedisKeys.desktopRpcReply(deps.callerInstanceId);
  const pending = new Map<string, PendingRpc>();

  const onMessage = (channel: string, raw: string) => {
    if (channel !== replyChannel) return;
    let parsed: { reqId?: string; payload?: unknown; errorCode?: ErrorCode; errorMessage?: string };
    try {
      parsed = JSON.parse(raw) as {
        reqId?: string;
        payload?: unknown;
        errorCode?: ErrorCode;
        errorMessage?: string;
      };
    } catch {
      return;
    }
    if (!parsed.reqId) return;
    const entry = pending.get(parsed.reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(parsed.reqId);
    if (parsed.errorCode || parsed.errorMessage) {
      entry.reject(
        AppError.of({
          code: parsed.errorCode ?? 'DESKTOP_RPC_FAILED',
          httpStatus: 503,
          message: parsed.errorMessage ?? '桌面端 RPC 调用失败',
          retryable: true,
        }),
      );
    } else {
      entry.resolve(parsed.payload);
    }
  };

  deps.pubSubSubscriber.on('message', onMessage);
  await deps.pubSubSubscriber.subscribe(replyChannel);

  async function publishAndWaitRpc<T>(targetInstanceId: string, envelope: Record<string, unknown>): Promise<T> {
    const reqId = crypto.randomUUID();
    const instChannel = RedisKeys.desktopInstanceChannel(targetInstanceId);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(
          AppError.of({
            code: 'DESKTOP_RPC_TIMEOUT',
            httpStatus: 504,
            message: '等待桌面端响应超时，请稍后重试',
            retryable: true,
          }),
        );
      }, rpcTimeoutMs);
      pending.set(reqId, { resolve: resolve as (v: unknown) => void, reject, timer });
      deps.redis
        .publish(instChannel, JSON.stringify({ ...envelope, reqId, replyChannel }))
        .catch((err) => {
          const entry = pending.get(reqId);
          if (entry) {
            clearTimeout(entry.timer);
            pending.delete(reqId);
            entry.reject(err);
          }
        });
    });
  }

  return {
    async sendDispatch(ctx, payload): Promise<HandsWsAckPayload> {
      const deviceId = payload.args['deviceId'] as DesktopDeviceId;
      const slotId = payload.args['slotId'] as DesktopSlotId | undefined;
      const actionCode = String(payload.args['actionCode'] ?? payload.toolName);

      const rawRoute = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, deviceId));
      const route = safeParseOnlineRoute(rawRoute);
      if (!route) {
        throw AppError.desktopOffline('目标桌面端当前离线，请检查电脑开机与客户端在线状态');
      }
      if (route.paused) {
        return {
          executionId: payload.executionId,
          accepted: false,
          errorCode: 'DESKTOP_PAUSED',
          errorMessage: '该电脑已开启暂停接单，请先在桌面端恢复接单',
        };
      }

      const prep = await deps.store.prepareDispatchInTx(ctx, {
        executionId: payload.executionId,
        turnId: payload.turnId,
        deviceId,
        slotId,
        actionCode,
        args: payload.args,
      });
      if (!prep.ok) {
        return {
          executionId: payload.executionId,
          accepted: false,
          errorCode: prep.errorCode,
          errorMessage: prep.errorMessage,
        };
      }

      try {
        const ack = await publishAndWaitRpc<HandsWsAckPayload>(route.instanceId, {
          kind: 'DISPATCH',
          tenantId: ctx.tenantId,
          deviceId,
          payload,
        });
        if (ack.accepted) {
          await deps.store.markRunningAfterAck(ctx.tenantId, payload.executionId, payload.timeoutMs);
          return ack;
        }
        await deps.store.rollbackDispatchBeforeAck(
          ctx.tenantId,
          payload.executionId,
          ack.errorCode ?? 'DESKTOP_REJECTED',
          ack.errorMessage ?? '桌面端拒绝受理',
        );
        return ack;
      } catch (err) {
        if (err instanceof AppError && err.code === 'SOCKET_NOT_FOUND') {
          await deps.store.rollbackDispatchBeforeAck(
            ctx.tenantId,
            payload.executionId,
            'DESKTOP_OFFLINE',
            '桌面端连接已断开',
          );
        }
        throw err;
      }
    },

    async sendQuery(ctx, payload) {
      const row = await deps.store.findExecutionByLedgerId(ctx.tenantId, payload.executionId);
      if (!row) return { status: 'NOT_FOUND' };
      if (row.status === 'COMPLETED') {
        return {
          status: 'COMPLETED',
          output: JSON.stringify(row.resultJson ?? {}),
          evidenceRefs: row.evidenceRefsJson ?? undefined,
        };
      }
      if (row.status === 'FAILED' || row.status === 'CANCELLED' || row.status === 'EXPIRED') {
        return { status: 'FAILED', errorCode: row.errorCode ?? row.status };
      }
      if (row.status === 'QUEUED_OFFLINE') {
        return { status: 'RUNNING' };
      }
      const rawRoute = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, row.deviceId));
      const route = safeParseOnlineRoute(rawRoute);
      if (!route) return { status: 'RUNNING' };
      return publishAndWaitRpc(route.instanceId, {
        kind: 'QUERY',
        tenantId: ctx.tenantId,
        deviceId: row.deviceId,
        payload,
      });
    },

    async sendCancel(ctx, payload) {
      const row = await deps.store.findExecutionByLedgerId(ctx.tenantId, payload.executionId);
      if (!row) return { status: 'UNREACHABLE' };
      // 多门店隔离校验：非老板/平台管理员仅可中止本人授权门店的桌面任务
      if (ctx.role !== 'tenant_owner' && ctx.role !== 'platform_admin') {
        if (!ctx.storeId || !row.storeId || ctx.storeId !== row.storeId) {
          throw AppError.forbidden('无权中止非授权门店的桌面任务');
        }
      }
      if (row.status === 'COMPLETED') {
        return { status: 'ALREADY_COMPLETED', output: JSON.stringify(row.resultJson ?? {}) };
      }
      if (row.status === 'RECONCILE_REQUIRED') {
        return { status: 'UNREACHABLE' };
      }
      if (row.status === 'CANCELLED' || row.status === 'FAILED' || row.status === 'EXPIRED') {
        return { status: 'CANCELLED' };
      }
      if (row.status === 'QUEUED_OFFLINE') {
        const res = await deps.store.cancelQueuedOfflineIfStillQueued(
          ctx.tenantId,
          payload.executionId,
          payload.reason,
        );
        if (res.cancelled) {
          if (res.committedSession) {
            await deps.redis
              .publish(
                RedisKeys.agentSessionCommittedChannel(ctx.tenantId, res.committedSession.sessionId),
                String(res.committedSession.lastSeq),
              )
              .catch((err) => {
                deps.logger?.warn({ err, tenantId: ctx.tenantId }, '取消离线任务后发布会话提交事件失败');
              });
          }
          if (res.wakeTurnId) {
            await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), res.wakeTurnId).catch((err) => {
              deps.logger?.warn({ err, tenantId: ctx.tenantId, turnId: res.wakeTurnId }, '取消离线任务后发布 Turn 唤醒失败');
            });
          }
          return { status: 'CANCELLED' };
        }
        // 并发竞态重查：离线任务可能刚在并发中被置为 RECONCILE_REQUIRED/COMPLETED/CANCELLED，严禁盲发 CANCEL
        const refreshed = await deps.store.findExecutionByLedgerId(ctx.tenantId, payload.executionId);
        if (!refreshed || refreshed.status === 'RECONCILE_REQUIRED') {
          return { status: 'UNREACHABLE' };
        }
        if (refreshed.status === 'COMPLETED') {
          return { status: 'ALREADY_COMPLETED', output: JSON.stringify(refreshed.resultJson ?? {}) };
        }
        if (refreshed.status === 'CANCELLED' || refreshed.status === 'FAILED' || refreshed.status === 'EXPIRED') {
          return { status: 'CANCELLED' };
        }
      }
      const rawRoute = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, row.deviceId));
      const route = safeParseOnlineRoute(rawRoute);
      if (!route) return { status: 'UNREACHABLE' };
      return publishAndWaitRpc(route.instanceId, {
        kind: 'CANCEL',
        tenantId: ctx.tenantId,
        deviceId: row.deviceId,
        payload,
      });
    },

    async close() {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(AppError.internal('桌面端网关正在关闭'));
      }
      pending.clear();
      deps.pubSubSubscriber.off('message', onMessage);
      await deps.pubSubSubscriber.unsubscribe(replyChannel);
    },
  };
}
