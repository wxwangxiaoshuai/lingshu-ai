import { useState } from 'react';
import { toast } from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS as channels,
  type GeoSyndicateChannel,
  type GeoSyndicateItemDto as Item,
} from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import type { SyndicateGenerateStreamEvent } from '../../api/geo-generate-stream';
import { readableSyndicateFailReason, summarizeSyndicateGenerate } from './geo-page-helpers';

export function useGeoContentReview(reload: () => Promise<void>, loadMetrics: () => Promise<void>) {
  const [item, open] = useState<Item>();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [url, setUrl] = useState('');
  const [mode, setMode] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generateStatus, setGenerateStatus] = useState('');
  const [generateError, setGenerateError] = useState('');

  function review(next: Item) {
    open(next);
    setReviewOpen(true);
    setGenerating(false);
    setGenerateError('');
    setTitle(next.title);
    setBody(next.bodyMarkdown);
    setUrl(next.publishedUrl ?? '');
    setMode(next.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : next.publishMode);
  }

  function closeReview() {
    setReviewOpen(false);
    open(undefined);
  }

  function applyGenerateEvent(event: SyndicateGenerateStreamEvent) {
    if (event.type === 'started') {
      setGenerateStatus(event.total > 0 ? `准备生成 ${event.total} 篇稿件…` : '正在载入已生成稿件…');
    }
    if (event.type === 'channel_started') {
      const label = channels[event.channel as GeoSyndicateChannel] ?? event.channel;
      setGenerateStatus(`正在撰写${label}稿件（${event.index}/${event.total}）…`);
    }
    if (event.type === 'delta') {
      if (event.title) setTitle(event.title);
      if (event.bodyMarkdown) setBody(event.bodyMarkdown);
    }
    if (event.type === 'item') {
      open(event.item);
      setTitle(event.item.title);
      setBody(event.item.bodyMarkdown);
      setUrl(event.item.publishedUrl ?? '');
      setMode(event.item.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : event.item.publishMode);
    }
    if (event.type === 'failed') {
      const label = channels[event.channel as GeoSyndicateChannel] ?? event.channel;
      setGenerateError(`${label}稿件没有生成成功：${readableSyndicateFailReason(event.reason)}`);
    }
  }

  async function generateDrafts(input: {
    keywordId: string;
    channels: readonly string[];
    softAttributionCode?: string;
    setBusy: (busy: boolean) => void;
  }) {
    input.setBusy(true);
    setGenerating(true);
    setReviewOpen(true);
    setGenerateError('');
    setGenerateStatus('正在根据本店资料撰写稿件…');
    open(undefined);
    setTitle('');
    setBody('');
    try {
      const done = await geoApi.batchGenerateStream(
        {
          keywordIds: [input.keywordId],
          channels: input.channels,
          softAttributionCode: input.softAttributionCode,
          idempotencyKey: crypto.randomUUID(),
        },
        applyGenerateEvent,
      );
      const result = summarizeSyndicateGenerate(done);
      if (result.tone === 'error') {
        setGenerateError(result.message);
        toast.error(result.message);
      } else if (result.tone === 'warning') toast.warning(result.message);
      if (result.tone !== 'error') {
        await reload();
        await loadMetrics();
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : '稿件生成失败，请稍后重试';
      setGenerateError(message);
      toast.error(message);
    } finally {
      setGenerating(false);
      input.setBusy(false);
    }
  }

  return {
    item,
    title,
    body,
    url,
    mode,
    reviewOpen,
    generating,
    generateStatus,
    generateError,
    setTitle,
    setBody,
    setUrl,
    setMode,
    review,
    closeReview,
    generateDrafts,
    clearItem: () => open(undefined),
    closeAfterAct: () => {
      open(undefined);
      setReviewOpen(false);
    },
  };
}
