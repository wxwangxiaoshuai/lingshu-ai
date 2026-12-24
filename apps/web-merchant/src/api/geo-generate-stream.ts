import type { GeoSyndicateItemDto } from '@lingshu/shared';
import { MerchantApiError } from '../api-client';
import { bindRequest, PICK_STORE, readStore } from '../session/browser-context';
import { parseSseFrame } from './sse-stream';

export type SyndicateGenerateStreamEvent =
  | { readonly type: 'started'; readonly total: number }
  | {
      readonly type: 'channel_started';
      readonly keywordId: string;
      readonly channel: string;
      readonly index: number;
      readonly total: number;
    }
  | {
      readonly type: 'delta';
      readonly keywordId: string;
      readonly channel: string;
      readonly title?: string;
      readonly bodyMarkdown?: string;
    }
  | { readonly type: 'item'; readonly item: GeoSyndicateItemDto }
  | { readonly type: 'failed'; readonly keywordId: string; readonly channel: string; readonly reason: string }
  | {
      readonly type: 'done';
      readonly batchGroupId: string;
      readonly items: readonly GeoSyndicateItemDto[];
      readonly failedChannels?: ReadonlyArray<{ keywordId: string; channel: string; reason: string }>;
    }
  | { readonly type: 'error'; readonly code?: string; readonly message: string };

export interface SyndicateGenerateStreamInput {
  readonly keywordIds: readonly string[];
  readonly channels: readonly string[];
  readonly softAttributionCode?: string;
  readonly idempotencyKey: string;
}

/** 消费稿件生成 SSE：边收 delta 边回调，结束时给出完整批次结果 */
export async function consumeSyndicateGenerateStream(
  body: SyndicateGenerateStreamInput,
  onEvent: (event: SyndicateGenerateStreamEvent) => void,
  signal?: AbortSignal,
): Promise<Extract<SyndicateGenerateStreamEvent, { type: 'done' }>> {
  const headers = new Headers({
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
  });
  const storeId = readStore();
  if (storeId === PICK_STORE) throw new DOMException('请重新选择门店', 'AbortError');
  if (storeId) headers.set('X-Store-Id', storeId);

  const path = '/api/v1/merchant/geo/syndicate/batch-generate/stream';
  const scope = bindRequest(path, headers, signal);
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(body),
    signal: scope.signal,
  });
  scope.check();

  if (!res.ok || !res.body) {
    let message = '稿件生成失败，请稍后重试';
    try {
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      if (json.error?.message) message = json.error.message;
      throw new MerchantApiError({
        code: (json.error?.code as never) ?? 'SYS_INTERNAL_ERROR',
        httpStatus: res.status,
        message,
      });
    } catch (err) {
      if (err instanceof MerchantApiError) throw err;
      throw new MerchantApiError({ code: 'SYS_INTERNAL_ERROR', httpStatus: res.status, message });
    }
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let doneEvent: Extract<SyndicateGenerateStreamEvent, { type: 'done' }> | undefined;

  const flushFrame = (raw: string) => {
    const frame = parseSseFrame(raw);
    if (!frame) return;
    const payload = (frame.data ?? {}) as Record<string, unknown>;
    const type = (frame.type || payload.type) as SyndicateGenerateStreamEvent['type'];
    const event = { ...payload, type } as SyndicateGenerateStreamEvent;
    onEvent(event);
    if (event.type === 'done') doneEvent = event;
    if (event.type === 'error') {
      throw new MerchantApiError({
        code: (event.code as never) ?? 'SYS_INTERNAL_ERROR',
        httpStatus: 500,
        message: event.message,
      });
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) flushFrame(part);
    if (done) break;
  }
  if (buffer.trim()) flushFrame(buffer);
  if (!doneEvent) throw new MerchantApiError({ code: 'SYS_INTERNAL_ERROR', httpStatus: 500, message: '稿件生成中断，请稍后重试' });
  return doneEvent;
}
