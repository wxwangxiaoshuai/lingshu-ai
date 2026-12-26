import { EventEmitter } from 'node:events';
import {
  IdFactory,
  RedisKeys,
  type CommentPlatform,
  type DesktopExecutionId,
  type DesktopSlotId,
  type TenantContext,
} from '@lingshu/shared';

export interface CommentsPrefillDispatchArgs {
  readonly platform: CommentPlatform;
  readonly targetCommentUrl: string;
  readonly authorNickname: string;
  readonly commentSnippet: string;
  readonly replyText: string;
}

export interface PrefillWaitResult {
  readonly prefilled: boolean;
  readonly fallbackReasonZh?: string;
}

export interface SharedPubSubSubscriberLike {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

export interface PrefillWaitBrokerDeps {
  /** 复用共享 Redis pubsub 订阅连接，避免高频预填点击导致瞬时连接数膨胀（落实评审建议 F-08） */
  readonly pubSubSubscriber: SharedPubSubSubscriberLike;
  readonly dispatchPrefillAction: (
    ctx: TenantContext,
    input: {
      readonly executionId: DesktopExecutionId;
      readonly slotId: DesktopSlotId;
      readonly args: CommentsPrefillDispatchArgs;
    },
  ) => Promise<void>;
  readonly timeoutMs?: number;
}

/**
 * 基于共享 Redis pubsub 连接 + 进程内 EventEmitter 的 15s 短超时同步等待器（零 DB 轮询）
 */
export function createPrefillWaitBroker(deps: PrefillWaitBrokerDeps) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(200);
  const timeoutMs = deps.timeoutMs ?? 15_000;

  deps.pubSubSubscriber.on('message', (channel: string, raw: string) => {
    emitter.emit(channel, raw);
  });

  async function dispatchAndWait(
    ctx: TenantContext,
    input: { readonly slotId: DesktopSlotId; readonly args: CommentsPrefillDispatchArgs },
  ): Promise<PrefillWaitResult> {
    const executionId = IdFactory.desktopExecution() as DesktopExecutionId;
    const channel = RedisKeys.desktopExecDoneChannel(ctx.tenantId, executionId);

    // 先订阅再下发 WSS，杜绝桌面端极速回包丢消息
    await deps.pubSubSubscriber.subscribe(channel);
    let timer: NodeJS.Timeout | undefined;
    let onMsg: ((raw: string) => void) | undefined;

    try {
      const waitPromise = new Promise<PrefillWaitResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            prefilled: false,
            fallbackReasonZh: '桌面端响应超时（15 秒），已自动复制话术供手动粘贴',
          });
        }, timeoutMs);

        onMsg = (raw: string) => {
          if (timer) clearTimeout(timer);
          try {
            const parsed = JSON.parse(raw) as { prefilled?: boolean; fallbackReasonZh?: string };
            resolve({
              prefilled: Boolean(parsed.prefilled),
              fallbackReasonZh: parsed.fallbackReasonZh,
            });
          } catch {
            resolve({
              prefilled: false,
              fallbackReasonZh: '桌面端回执解析失败，已自动复制话术供手动粘贴',
            });
          }
        };
        emitter.once(channel, onMsg);
      });

      await deps.dispatchPrefillAction(ctx, {
        executionId,
        slotId: input.slotId,
        args: input.args,
      });

      return await waitPromise;
    } finally {
      if (timer) clearTimeout(timer);
      if (onMsg) emitter.off(channel, onMsg);
      await deps.pubSubSubscriber.unsubscribe(channel).catch(() => undefined);
    }
  }

  return { dispatchAndWait };
}

export type PrefillWaitBroker = ReturnType<typeof createPrefillWaitBroker>;
