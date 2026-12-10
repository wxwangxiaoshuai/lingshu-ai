import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { AppError, type Logger } from '@lingshu/shared';

export interface SseChannelSubscription {
  /** 等待下一条唤醒信号、超时或客户端断开（内含 pendingWake 防竞态漏信号） */
  wait(timeoutMs: number, signal: AbortSignal): Promise<'notified' | 'timeout' | 'aborted'>;
  unsubscribe(): Promise<void>;
}

export interface AgentSseStreamHub {
  /** 复用的共享非阻塞 general 连接，用于 XRANGE/XREAD */
  readonly readRedis: RedisHandle['client'];
  readonly maxConnections: number;
  activeConnectionCount(): number;
  /** 申请 1 个 SSE 连接配额；超限抛 503 AGENT_SSE_CAPACITY_EXCEEDED */
  acquireConnection(): () => void;
  /** 订阅指定 runId 的唤醒频道（多并发订阅复用同一条进程级 Pub/Sub 连接） */
  subscribeChannel(notifyChannel: string): Promise<SseChannelSubscription>;
  close(): Promise<void>;
}

/**
 * H-11：进程级共享 AgentSseStreamHub：
 * - 全进程仅占 1 条共享 Pub/Sub 连接 + 复用既有 1 条共享 general 非阻塞连接；
 * - 支持多并发 SSE 订阅、Last-Event-ID 追平与单实例最大连接数硬上限保护（默认 1000）。
 */
export function createAgentSseStreamHub(deps: {
  readonly readRedis: RedisHandle['client'];
  readonly redisUrl: string;
  readonly maxConnections?: number;
  readonly pubsubHandleOverride?: RedisHandle;
  readonly logger: Logger;
}): AgentSseStreamHub {
  const maxConnections = deps.maxConnections ?? 1000;
  const ownsPubsub = !deps.pubsubHandleOverride;
  const pubsubHandle =
    deps.pubsubHandleOverride ??
    createRedisClient({ url: deps.redisUrl, purpose: 'pubsub', logger: deps.logger });
  const pubsub = pubsubHandle.client;

  let activeConnections = 0;
  const channelListeners = new Map<string, Set<() => void>>();

  const onMessage = (channel: string) => {
    const listeners = channelListeners.get(channel);
    if (!listeners) return;
    for (const wake of listeners) {
      wake();
    }
  };
  pubsub.on('message', onMessage);

  return {
    readRedis: deps.readRedis,
    maxConnections,

    activeConnectionCount() {
      return activeConnections;
    },

    acquireConnection() {
      if (activeConnections >= maxConnections) {
        throw AppError.of({
          code: 'AGENT_SSE_CAPACITY_EXCEEDED',
          httpStatus: 503,
          message: '当前实时对话流连接数已达上限，请稍后重试',
          retryable: true,
        });
      }
      activeConnections += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        activeConnections = Math.max(0, activeConnections - 1);
      };
    },

    async subscribeChannel(notifyChannel: string): Promise<SseChannelSubscription> {
      let pendingWake = false;
      let currentResolver: ((reason: 'notified' | 'timeout' | 'aborted') => void) | null = null;

      const wake = () => {
        if (currentResolver) {
          const resolve = currentResolver;
          currentResolver = null;
          resolve('notified');
        } else {
          pendingWake = true;
        }
      };

      let set = channelListeners.get(notifyChannel);
      const isFirstSubscriber = !set;
      if (!set) {
        set = new Set();
        channelListeners.set(notifyChannel, set);
      }
      set.add(wake);

      if (isFirstSubscriber) {
        try {
          await pubsub.subscribe(notifyChannel);
        } catch (err) {
          // 订阅失败时回滚监听器集合，防止后续同频道订阅者误判跳过 SUBSCRIBE
          set.delete(wake);
          if (set.size === 0) {
            channelListeners.delete(notifyChannel);
          }
          throw err;
        }
      }

      let unsubscribed = false;

      return {
        wait(timeoutMs: number, signal: AbortSignal) {
          if (signal.aborted) return Promise.resolve('aborted');
          if (pendingWake) {
            pendingWake = false;
            return Promise.resolve('notified');
          }
          return new Promise<'notified' | 'timeout' | 'aborted'>((resolve) => {
            const onAbort = () => {
              clearTimeout(timer);
              currentResolver = null;
              resolve('aborted');
            };
            const timer = setTimeout(() => {
              signal.removeEventListener('abort', onAbort);
              currentResolver = null;
              resolve('timeout');
            }, timeoutMs);

            currentResolver = (reason) => {
              clearTimeout(timer);
              signal.removeEventListener('abort', onAbort);
              resolve(reason);
            };
            signal.addEventListener('abort', onAbort, { once: true });
          });
        },

        async unsubscribe() {
          if (unsubscribed) return;
          unsubscribed = true;
          const listeners = channelListeners.get(notifyChannel);
          if (!listeners) return;
          listeners.delete(wake);
          if (listeners.size === 0) {
            channelListeners.delete(notifyChannel);
            await pubsub.unsubscribe(notifyChannel).catch(() => {});
          }
        },
      };
    },

    async close() {
      pubsub.off('message', onMessage);
      channelListeners.clear();
      if (ownsPubsub) {
        await pubsubHandle.close().catch(() => {});
      }
    },
  };
}
