import { useCallback, useRef, useState } from 'react';
import { toast } from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS,
  type BatchDispatchGeoSyndicateBody,
  type GeoSyndicateChannel,
  type GeoSyndicateContentId,
  type GeoSyndicateItemDto,
  type GeoSyndicatePublishMode,
} from '@lingshu/shared';
import { geoApi, type GeoBatchDispatchResultDto } from '../../api/geo-api';
import type { SyndicateGenerateStreamEvent } from '../../api/geo-generate-stream';
import { readableSyndicateFailReason } from './geo-page-helpers';

export type GeoStudioStep = 'compose' | 'streaming' | 'review';
export type SchedulePreset = 'NOW' | 'DELAY_2H' | 'TOMORROW_10AM';

export const ANTI_DIVERSION_CHANNELS = new Set<string>(['XIAOHONGSHU', 'DOUYIN_IMAGETEXT']);

export interface GeoStudioVariantState {
  readonly key: string;
  readonly keywordId: string;
  readonly channel: GeoSyndicateChannel;
  readonly status: 'pending' | 'streaming' | 'ready' | 'failed';
  readonly streamTitle: string;
  readonly streamBody: string;
  readonly item?: GeoSyndicateItemDto;
  readonly failReason?: string;
  readonly checked: boolean;
  readonly publishMode: GeoSyndicatePublishMode;
}

export function resolveScheduleAtIso(preset: SchedulePreset, now = new Date()): string | undefined {
  if (preset === 'NOW') return undefined;
  if (preset === 'DELAY_2H') return new Date(now.getTime() + 2 * 3600_000).toISOString();
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(10, 0, 0, 0);
  return next.toISOString();
}

export function defaultPublishModeForChannel(channel: string, fallback?: string): GeoSyndicatePublishMode {
  if (channel === 'WECHAT_MP') return 'WECHAT_DRAFT_ONLY';
  if (channel === 'MANUAL_PACK') return 'MANUAL_COPY_PACK';
  if (fallback === 'AUTO_PUBLISH' || fallback === 'AUTO_DRAFT' || fallback === 'MANUAL_COPY_PACK') {
    return fallback;
  }
  return 'AUTO_DRAFT';
}

export function buildBatchDispatchItems(
  slots: readonly GeoStudioVariantState[],
  options: { readonly draftOnly: boolean; readonly scheduleAt?: string },
): BatchDispatchGeoSyndicateBody['items'] {
  return slots
    .filter((s) => s.checked && s.status === 'ready' && s.item?.complianceState === 'PASS')
    .map((s) => {
      const mode: GeoSyndicatePublishMode = options.draftOnly
        ? s.channel === 'WECHAT_MP'
          ? 'WECHAT_DRAFT_ONLY'
          : s.channel === 'MANUAL_PACK'
            ? 'MANUAL_COPY_PACK'
            : 'AUTO_DRAFT'
        : s.publishMode;
      const isManual = s.channel === 'MANUAL_PACK' || mode === 'MANUAL_COPY_PACK';
      return {
        contentId: s.item!.id as GeoSyndicateContentId,
        publishMode: mode,
        ...(!isManual && options.scheduleAt ? { scheduleAt: options.scheduleAt } : {}),
      };
    });
}

export function summarizeBatchDispatchResult(
  result: GeoBatchDispatchResultDto,
  hasManualInSchedule: boolean,
): { readonly tone: 'success' | 'warning' | 'error'; readonly message: string } {
  const parts: string[] = [];
  if (result.dispatched.length) parts.push(`已发起 ${result.dispatched.length} 篇`);
  if (result.scheduled.length) parts.push(`已预约 ${result.scheduled.length} 篇`);
  if (result.queuedOffline.length) parts.push(`电脑离线已入队 ${result.queuedOffline.length} 篇`);
  if (result.failed.length) {
    const firstMsg = readableSyndicateFailReason(result.failed[0]?.message ?? result.failed[0]?.code);
    parts.push(`失败 ${result.failed.length} 篇（${firstMsg}）`);
  }
  if (hasManualInSchedule && result.dispatched.length > 0) {
    parts.push('人工图文包已立即准备好可直接复制');
  }
  const message = parts.length ? parts.join('，') : '已提交发布任务';
  const okCount = result.dispatched.length + result.scheduled.length + result.queuedOffline.length;
  if (okCount === 0 && result.failed.length > 0) return { tone: 'error', message };
  if (result.failed.length > 0) return { tone: 'warning', message };
  return { tone: 'success', message };
}

export function applyStreamEventToSlots(
  prev: Record<string, GeoStudioVariantState>,
  event: SyndicateGenerateStreamEvent,
): Record<string, GeoStudioVariantState> {
  if (event.type === 'channel_started') {
    const key = `${event.keywordId}:${event.channel}`;
    const cur = prev[key];
    return cur ? { ...prev, [key]: { ...cur, status: 'streaming' } } : prev;
  }
  if (event.type === 'delta') {
    const key = `${event.keywordId}:${event.channel}`;
    const cur = prev[key];
    if (!cur) return prev;
    return {
      ...prev,
      [key]: {
        ...cur,
        status: 'streaming',
        streamTitle: event.title ?? cur.streamTitle,
        streamBody: event.bodyMarkdown ?? cur.streamBody,
      },
    };
  }
  if (event.type === 'item') {
    const key = `${event.item.keywordId}:${event.item.channel}`;
    const passed = event.item.complianceState === 'PASS';
    return {
      ...prev,
      [key]: {
        key,
        keywordId: event.item.keywordId,
        channel: event.item.channel as GeoSyndicateChannel,
        status: 'ready',
        streamTitle: event.item.title,
        streamBody: event.item.bodyMarkdown,
        item: event.item,
        checked: passed,
        publishMode: defaultPublishModeForChannel(event.item.channel, event.item.publishMode),
      },
    };
  }
  if (event.type === 'failed') {
    const key = `${event.keywordId}:${event.channel}`;
    const cur = prev[key];
    if (!cur) return prev;
    return {
      ...prev,
      [key]: {
        ...cur,
        status: 'failed',
        checked: false,
        failReason: readableSyndicateFailReason(event.reason),
      },
    };
  }
  return prev;
}

export function useGeoContentStudio(
  reload: () => Promise<void>,
  loadMetrics: () => Promise<void>,
) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<GeoStudioStep>('compose');
  const [slotsByKey, setSlotsByKey] = useState<Record<string, GeoStudioVariantState>>({});
  const [slotOrder, setSlotOrder] = useState<string[]>([]);
  const [activeKey, setActiveKey] = useState('');
  const [streamError, setStreamError] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const openCompose = useCallback(() => {
    abortRef.current?.abort();
    setSlotsByKey({});
    setSlotOrder([]);
    setActiveKey('');
    setStreamError('');
    setStep('compose');
    setOpen(true);
  }, []);

  const openSingleReview = useCallback((item: GeoSyndicateItemDto) => {
    abortRef.current?.abort();
    const key = `${item.keywordId}:${item.channel}:${item.id}`;
    const passed = item.complianceState === 'PASS';
    const slot: GeoStudioVariantState = {
      key,
      keywordId: item.keywordId,
      channel: item.channel as GeoSyndicateChannel,
      status: 'ready',
      streamTitle: item.title,
      streamBody: item.bodyMarkdown,
      item,
      checked: passed,
      publishMode: defaultPublishModeForChannel(item.channel, item.publishMode),
    };
    setSlotsByKey({ [key]: slot });
    setSlotOrder([key]);
    setActiveKey(key);
    setStreamError('');
    setStep('review');
    setOpen(true);
  }, []);

  const close = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setOpen(false);
  }, []);

  const startStreamGenerate = useCallback(
    async (input: {
      readonly keywordIds: readonly string[];
      readonly channels: readonly GeoSyndicateChannel[];
      readonly softAttributionCode?: string;
    }) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const initialSlots: Record<string, GeoStudioVariantState> = {};
      const order: string[] = [];
      for (const kwId of input.keywordIds) {
        for (const ch of input.channels) {
          const key = `${kwId}:${ch}`;
          order.push(key);
          initialSlots[key] = {
            key,
            keywordId: kwId,
            channel: ch,
            status: 'pending',
            streamTitle: '',
            streamBody: '',
            checked: false,
            publishMode: defaultPublishModeForChannel(ch),
          };
        }
      }
      setSlotsByKey(initialSlots);
      setSlotOrder(order);
      setActiveKey(order[0] ?? '');
      setStreamError('');
      setStep('streaming');

      let firstReadyKey = '';
      try {
        const done = await geoApi.batchGenerateStream(
          {
            keywordIds: input.keywordIds,
            channels: input.channels,
            softAttributionCode: input.softAttributionCode,
            idempotencyKey: crypto.randomUUID(),
          },
          (event) => {
            if (event.type === 'channel_started') {
              setActiveKey(`${event.keywordId}:${event.channel}`);
            } else if (event.type === 'item' && !firstReadyKey) {
              firstReadyKey = `${event.item.keywordId}:${event.item.channel}`;
            }
            setSlotsByKey((prev) => applyStreamEventToSlots(prev, event));
          },
          ctrl.signal,
        );
        await Promise.all([reload(), loadMetrics()]);
        if (done.items.length === 0) {
          const firstFail = done.failedChannels?.[0];
          const chName = firstFail
            ? (GEO_SYNDICATE_CHANNEL_LABELS[firstFail.channel as GeoSyndicateChannel] ?? firstFail.channel)
            : '';
          const reason = readableSyndicateFailReason(firstFail?.reason);
          setStreamError(chName ? `${chName}没有生成成功：${reason}` : `文章没有生成成功：${reason}`);
        } else {
          setActiveKey(firstReadyKey || order[0] || '');
          setStep('review');
        }
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setStreamError(readableSyndicateFailReason(e instanceof Error ? e.message : undefined));
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
      }
    },
    [reload, loadMetrics],
  );

  const updateSlotItem = useCallback((key: string, nextItem: GeoSyndicateItemDto) => {
    setSlotsByKey((prev) => {
      const cur = prev[key];
      if (!cur) return prev;
      const passed = nextItem.complianceState === 'PASS';
      return {
        ...prev,
        [key]: {
          ...cur,
          item: nextItem,
          streamTitle: nextItem.title,
          streamBody: nextItem.bodyMarkdown,
          checked: passed ? cur.checked || true : false,
        },
      };
    });
  }, []);

  const toggleSlotCheck = useCallback((key: string, checked: boolean) => {
    setSlotsByKey((prev) => {
      const cur = prev[key];
      if (!cur || cur.status !== 'ready' || cur.item?.complianceState !== 'PASS') return prev;
      return { ...prev, [key]: { ...cur, checked } };
    });
  }, []);

  const setSlotPublishMode = useCallback((key: string, publishMode: GeoSyndicatePublishMode) => {
    setSlotsByKey((prev) => {
      const cur = prev[key];
      if (!cur) return prev;
      return { ...prev, [key]: { ...cur, publishMode } };
    });
  }, []);

  const dispatchBatch = useCallback(
    async (options: { readonly draftOnly: boolean; readonly schedulePreset: SchedulePreset }) => {
      const ordered = slotOrder.map((k) => slotsByKey[k]).filter((s): s is GeoStudioVariantState => Boolean(s));
      const scheduleAt = options.draftOnly ? undefined : resolveScheduleAtIso(options.schedulePreset);
      const items = buildBatchDispatchItems(ordered, { draftOnly: options.draftOnly, scheduleAt });
      if (!items.length) {
        toast.warning('请至少勾选 1 篇通过内容安全检查的文章');
        return;
      }
      const hasManualInSchedule =
        Boolean(scheduleAt) &&
        ordered.some((s) => s.checked && (s.channel === 'MANUAL_PACK' || s.publishMode === 'MANUAL_COPY_PACK'));
      setDispatching(true);
      try {
        const res = await geoApi.batchDispatch({ items, idempotencyKey: crypto.randomUUID() });
        const summary = summarizeBatchDispatchResult(res.data, hasManualInSchedule);
        if (summary.tone === 'error') toast.error(summary.message);
        else if (summary.tone === 'warning') toast.warning(summary.message);
        else toast.success(summary.message);
        await Promise.all([reload(), loadMetrics()]);
        // 若存在公众号需扫码态则保持弹窗便于原位扫码（在 setState 前同步计算，避免 React 19 自动批处理延迟执行 updater）
        const listRes = await geoApi.listSyndicate().catch(() => null);
        const refreshedMap = new Map((listRes?.data ?? []).map((x) => [x.id, x]));
        let wechatSlotKey = '';
        for (const s of ordered) {
          const fresh = s.item ? refreshedMap.get(s.item.id) : undefined;
          if (
            !wechatSlotKey &&
            fresh &&
            fresh.channel === 'WECHAT_MP' &&
            fresh.desktopExecutionId &&
            (fresh.publishStatus === 'DISPATCHING' || fresh.publishStatus === 'NEED_HUMAN')
          ) {
            wechatSlotKey = s.key;
          }
        }
        setSlotsByKey((prev) => {
          const next = { ...prev };
          for (const k of Object.keys(next)) {
            const s = next[k]!;
            const fresh = s.item ? refreshedMap.get(s.item.id) : undefined;
            if (fresh) {
              next[k] = { ...s, item: fresh };
            }
          }
          return next;
        });
        if (wechatSlotKey) {
          setActiveKey(wechatSlotKey);
        } else if (res.data.failed.length === 0) {
          setOpen(false);
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : '批量提交失败，请稍后重试');
      } finally {
        setDispatching(false);
      }
    },
    [slotOrder, slotsByKey, reload, loadMetrics],
  );

  const slots = slotOrder.map((k) => slotsByKey[k]).filter((s): s is GeoStudioVariantState => Boolean(s));
  const activeSlot = slotsByKey[activeKey] ?? slots[0];

  return {
    open,
    step,
    setStep,
    slots,
    activeKey,
    setActiveKey,
    activeSlot,
    streamError,
    dispatching,
    openCompose,
    openSingleReview,
    close,
    startStreamGenerate,
    updateSlotItem,
    toggleSlotCheck,
    setSlotPublishMode,
    dispatchBatch,
  };
}
