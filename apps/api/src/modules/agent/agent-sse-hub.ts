import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { AGENT_SSE_INVARIANTS, AppError, type Logger } from '@lingshu/shared';

export interface SseChannelSubscription {
  /** 等待下一条唤醒信号、超时或客户端断开（内含 pendingWake 防竞态漏信号） */
  wait(timeoutMs: number, signal: AbortSignal): Promise<'notified' | 'timeout' | 'aborted'>;
  unsubscribe(): Promise<void>;
}

export interface AgentSseStreamHub {
  readonly maxConnections: number;
  activeConnectionCount(): number;
  /** 申请 1 个 SSE 连接配额；超限抛 503 AGENT_SSE_CAPACITY_EXCEEDED */
  acquireConnection(): () => void;
  /** 事实轨唤醒订阅（带 pendingWake 防竞态） */
  subscribeChannel(channel: string): Promise<SseChannelSubscription>;
  /** 预览轨载荷订阅（共享同一条进程级 Pub/Sub 连接，透传原始 JSON 字符串） */
  subscribeChannelPayload(
    channel: string,
    onPayload: (payload: string) => void,
  ): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

/**
 * 进程级共享 AgentSseStreamHub（L4 Session 双轨 SSE 底座）：
 * - 全进程仅占 1 条共享 Pub/Sub 连接，同时服务 :committed 唤醒频道与 :live 预览频道；
 * - 首订 SUBSCRIBE、末退 UNSUBSCRIBE，订阅失败自动回滚监听器；
 * - 单实例默认 1000 连接硬上限保护（超限抛 503 AGENT_SSE_CAPACITY_EXCEEDED）。
 */
export function createAgentSseStreamHub(deps: {
  readonly redisUrl: string;
  readonly maxConnections?: number;
  readonly pubsubHandleOverride?: RedisHandle;
  readonly logger: Logger;
}): AgentSseStreamHub {
  const maxConnections = deps.maxConnections ?? AGENT_SSE_INVARIANTS.DEFAULT_MAX_CONNECTIONS;
  const ownsPubsub = !deps.pubsubHandleOverride;
  const pubsubHandle =
    deps.pubsubHandleOverride ??
    createRedisClient({ url: deps.redisUrl, purpose: 'pubsub', logger: deps.logger });
  const pubsub = pubsubHandle.client;

  let activeConnections = 0;
  const channelListeners = new Map<string, Set<(payload: string) => void>>();
  /** 记录每个频道正在进行的首订 Promise，串行化并发首订避免竞态与僵尸频道 */
  const pendingSubscribes = new Map<string, Promise<void>>();

  const onMessage = (channel: string, payload: string) => {
    const listeners = channelListeners.get(channel);
    if (!listeners) return;
    for (const listener of listeners) {
      listener(payload);
    }
  };
  pubsub.on('message', onMessage);

  async function addListener(
    channel: string,
    listener: (payload: string) => void,
  ): Promise<() => Promise<void>> {
    let set = channelListeners.get(channel);
    const isFirstSubscriber = !set;
    if (!set) {
      set = new Set();
      channelListeners.set(channel, set);
    }
    set.add(listener);

    if (isFirstSubscriber) {
      const subPromise = Promise.resolve(pubsub.subscribe(channel)).then(() => undefined);
      pendingSubscribes.set(channel, subPromise);
      try {
        await subPromise;
      } catch (err) {
        // 首订失败必须整频道清理，防止并发合入的其他监听者将频道留在内存形成僵尸频道
        channelListeners.delete(channel);
        throw err;
      } finally {
        if (pendingSubscribes.get(channel) === subPromise) {
          pendingSubscribes.delete(channel);
        }
      }
    } else {
      const inflight = pendingSubscribes.get(channel);
      if (inflight) {
        try {
          await inflight;
        } catch (err) {
          set.delete(listener);
          if (set.size === 0) channelListeners.delete(channel);
          throw err;
        }
      }
    }

    let unsubscribed = false;
    return async () => {
      if (unsubscribed) return;
      unsubscribed = true;
      const listeners = channelListeners.get(channel);
      if (!listeners) return;
      listeners.delete(listener);
      if (listeners.size === 0) {
        channelListeners.delete(channel);
        await pubsub.unsubscribe(channel).catch(() => {});
      }
    };
  }

  return {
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

    async subscribeChannel(channel: string): Promise<SseChannelSubscription> {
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

      const unsubscribe = await addListener(channel, wake);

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
        unsubscribe,
      };
    },

    subscribeChannelPayload(channel: string, onPayload: (payload: string) => void) {
      return addListener(channel, onPayload);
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
