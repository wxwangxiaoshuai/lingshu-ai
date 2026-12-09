import type { A2UIV1Message } from './a2ui.js';
import type { AgentTurnEndReason } from './agent.js';
import { AppError } from './errors.js';

/** SSE 事件类型枚举（含 A2UI v1.0、思考流与尾帧合规高亮注解） */
export type SseEventType =
  | 'step.update'
  | 'thinking.delta'
  | 'text.delta'
  | 'a2ui.surface'
  | 'compliance.annotate'
  | 'done'
  | 'error';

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

export interface SseDonePayload {
  readonly runId?: string;
  readonly turnEndReason?: AgentTurnEndReason;
  readonly usagePoints?: number;
  /** 同会话排队合并原地拉起下一轮时下发，供前端无缝续订下一条流 */
  readonly nextRunId?: string;
}

export interface SseEvent<T = unknown> {
  readonly id: string;
  readonly event: SseEventType;
  readonly data: T;
}

/** SseEvent 同名静态构造方法：保障流式帧格式全链路一致 */
export const SseEvent = {
  stepUpdate(id: string, payload: { step: string; status: 'running' | 'done'; summary?: string }): SseEvent {
    return { id, event: 'step.update', data: payload };
  },

  thinkingDelta(id: string, delta: string): SseEvent<{ delta: string }> {
    return { id, event: 'thinking.delta', data: { delta } };
  },

  textDelta(id: string, delta: string): SseEvent<{ delta: string }> {
    return { id, event: 'text.delta', data: { delta } };
  },

  a2uiSurface(id: string, message: A2UIV1Message): SseEvent<A2UIV1Message> {
    return { id, event: 'a2ui.surface', data: message };
  },

  complianceAnnotate(
    id: string,
    annotations: readonly ComplianceAnnotationItem[],
  ): SseEvent<{ readonly annotations: readonly ComplianceAnnotationItem[] }> {
    return { id, event: 'compliance.annotate', data: { annotations } };
  },

  done(id: string, summary?: SseDonePayload): SseEvent<SseDonePayload> {
    return { id, event: 'done', data: summary ?? {} };
  },

  error(id: string, err: AppError, traceId: string): SseEvent {
    return {
      id,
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

  /** 序列化为标准 SSE 文本帧 */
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
