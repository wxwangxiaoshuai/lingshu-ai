import type { A2UIV1Message } from './a2ui.js';
import type { AgentRunId, AgentTurnId } from './ids.js';
import type { MaterializeProgressItem } from './multimodal-capabilities.js';
import { AppError } from './errors.js';

/** 事实轨 SSE 事件类型（必带 PG seq 作为 SSE id） */
export type CommittedSseEventType =
  | 'snapshot.reset'
  | 'message.committed'
  | 'a2ui.surface'
  | 'async_inbox.updated'
  | 'turn.state'
  | 'card.state'
  | 'compliance.annotate'
  | 'error';

/** 预览轨 SSE 事件类型（纯内存流式增量，严禁输出 SSE id 行） */
export type PreviewSseEventType = 'thinking.delta' | 'text.delta' | 'tool.progress';

/** Session 级双轨 SSE 事件总联合类型 */
export type SseEventType = CommittedSseEventType | PreviewSseEventType;

export interface ComplianceAnnotationItem {
  /** 相对本轮拼接后纯文本的 UTF-16 起始偏移（含） */
  readonly start: number;
  /** 相对本轮拼接后纯文本的 UTF-16 结束偏移（不含） */
  readonly end: number;
  readonly matchedText: string;
  readonly severity: 'WARN' | 'BLOCK';
  readonly suggestedReplacement?: string;
  readonly reason?: string;
}

/** 预览轨广播载荷（经 Redis Pub/Sub :live 频道下发，不写 PG、不带 seq） */
export interface SessionLivePreviewFrame {
  readonly event: PreviewSseEventType;
  readonly turnId: AgentTurnId;
  readonly runId: AgentRunId;
  readonly data:
    | { readonly delta: string }
    | {
        readonly step: string;
        readonly status: 'running' | 'done' | 'failed';
        readonly summary?: string;
        readonly details?: readonly MaterializeProgressItem[];
      };
}

/** 事实轨已提交帧（带 PG seq，经网关按序输出） */
export interface CommittedSseFrame<T = unknown> {
  readonly seq: number;
  readonly event: CommittedSseEventType;
  readonly data: T;
}

export interface SseEvent<T = unknown> {
  readonly id: string;
  readonly event: CommittedSseEventType;
  readonly data: T;
}

/** SseEvent 同名静态构造方法：保障双轨流式帧格式全链路一致 */
export const SseEvent = {
  snapshotReset<T>(seq: number, payload: T): SseEvent<T> {
    return { id: String(seq), event: 'snapshot.reset', data: payload };
  },

  messageCommitted<T>(seq: number, payload: T): SseEvent<T> {
    return { id: String(seq), event: 'message.committed', data: payload };
  },

  a2uiSurface(seq: number, message: A2UIV1Message): SseEvent<A2UIV1Message> {
    return { id: String(seq), event: 'a2ui.surface', data: message };
  },

  turnState<T>(seq: number, payload: T): SseEvent<T> {
    return { id: String(seq), event: 'turn.state', data: payload };
  },

  cardState<T>(seq: number, payload: T): SseEvent<T> {
    return { id: String(seq), event: 'card.state', data: payload };
  },

  complianceAnnotate(
    seq: number,
    annotations: readonly ComplianceAnnotationItem[],
  ): SseEvent<{ readonly annotations: readonly ComplianceAnnotationItem[] }> {
    return { id: String(seq), event: 'compliance.annotate', data: { annotations } };
  },

  error(seq: number, err: AppError, traceId: string): SseEvent {
    return {
      id: String(seq),
      event: 'error',
      data: {
        code: err.code,
        message: err.message,
        retryable: err.retryable,
        action: err.action,
        traceId,
      },
    };
  },

  /** 序列化事实轨帧（必带 id: <seq>） */
  formatCommitted(seq: number, event: CommittedSseEventType, data: unknown): string {
    return `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  },

  /** 序列化预览轨帧（严禁输出 id: 行，防止污染客户端 Last-Event-ID 游标） */
  formatPreview(frame: SessionLivePreviewFrame): string {
    return `event: ${frame.event}\ndata: ${JSON.stringify({
      turnId: frame.turnId,
      runId: frame.runId,
      ...frame.data,
    })}\n\n`;
  },

  /** 序列化已构造的事实轨 SseEvent 对象 */
  format(evt: SseEvent): string {
    return `id: ${evt.id}\nevent: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`;
  },
} as const;

/** 桌面端加密 WSS 消息协议 */
export interface WsMessage<T = unknown> {
  readonly type: string;
  readonly reqId: string;
  readonly ts: number;
  readonly payload: T;
}

export const WsMessage = {
  create<T>(type: string, payload: T, reqId: string): WsMessage<T> {
    return { type, reqId, ts: Date.now(), payload };
  },

  ping(reqId: string): WsMessage<Record<string, never>> {
    return WsMessage.create('ping', {}, reqId);
  },

  pong(reqId: string): WsMessage<Record<string, never>> {
    return WsMessage.create('pong', {}, reqId);
  },

  ack(reqId: string, data?: Record<string, unknown>): WsMessage<Record<string, unknown>> {
    return WsMessage.create('ack', data ?? {}, reqId);
  },

  error(reqId: string, err: AppError): WsMessage<{ code: string; message: string; retryable: boolean }> {
    return WsMessage.create('error', { code: err.code, message: err.message, retryable: err.retryable }, reqId);
  },
} as const;
