import { createHash } from 'node:crypto';
import {
  AppError,
  type GeoKeywordId,
  type GeoSyndicateChannel,
  type GeoSyndicatePublishMode,
  type TenantId,
} from '@lingshu/shared';
import {
  geoProbeRepository,
  withTenantTransaction,
  type GeoSyndicateContentRow,
  type LingShuDb,
} from '@lingshu/db';
import { formatShanghaiDay } from '../domain/geo-slug.js';
import type { GeoCompetitorCitationContext } from '../ports.js';

export const ANTI_DIVERSION_GEO_CHANNELS: ReadonlySet<GeoSyndicateChannel> = new Set([
  'XIAOHONGSHU',
  'DOUYIN_IMAGETEXT',
]);

export const GEO_ALLOWED_MEDIA_SCENES: ReadonlySet<string> = new Set([
  'geo:infocards',
  'geo:syndicate_media',
  'geo:anchor_photos',
]);

export const BACKFILL_DELAY_MS: Readonly<Record<1 | 2 | 3, number>> = {
  1: 15 * 60_000,       // 15 分钟
  2: 2 * 60 * 60_000,   // 2 小时
  3: 6 * 60 * 60_000,   // 6 小时
};

export const RISK_FAILURE_ERROR_CODES: ReadonlySet<string> = new Set([
  'DESKTOP_HUMAN_TAKEOVER_TIMEOUT',
  'PLATFORM_RISK_BLOCKED',
]);

export function defaultPublishModeForChannel(channel: GeoSyndicateChannel): GeoSyndicatePublishMode {
  if (channel === 'WECHAT_MP') return 'WECHAT_MASS_SEND';
  if (channel === 'MANUAL_PACK') return 'MANUAL_COPY_PACK';
  return 'AUTO_PUBLISH';
}

export function hashBatchFingerprint(
  sortedKeywords: readonly GeoKeywordId[],
  sortedChannels: readonly GeoSyndicateChannel[],
  competitorCtx?: GeoCompetitorCitationContext,
): string {
  const payload = JSON.stringify({
    keywordIds: sortedKeywords,
    channels: sortedChannels,
    competitor: competitorCtx
      ? {
          domain: competitorCtx.domain,
          title: competitorCtx.title ?? null,
          url: competitorCtx.url ?? null,
        }
      : null,
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function extractInfoCardTexts(row: Pick<GeoSyndicateContentRow, 'infoCardSlidesJson'>): string {
  const slides = Array.isArray(row.infoCardSlidesJson) ? row.infoCardSlidesJson : [];
  return slides
    .map((s) => `${s.heading ?? ''} ${Array.isArray(s.bullets) ? s.bullets.join(' ') : ''} ${s.footerLabel ?? ''}`)
    .join('\n')
    .trim();
}

/** 计算给定日期所在东八区自然日的 UTC [start, end) 区间 */
export function getShanghaiDayBoundsUtc(date: Date): { readonly startUtc: Date; readonly endUtc: Date } {
  const ymd = formatShanghaiDay(date);
  const startUtc = new Date(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T00:00:00+08:00`);
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60_000);
  return { startUtc, endUtc };
}

/** 有界并发执行器 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      try {
        results[idx] = { status: 'fulfilled', value: await worker(items[idx]!) };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

/** TRIAL 全失败时回滚 trialDraftUsed 占位（下界保护 >= 0） */
export async function rollbackTrialDraftUsed(db: LingShuDb, tenantId: TenantId): Promise<void> {
  await withTenantTransaction(db, tenantId, async (tx) => {
    const state = await geoProbeRepository.lockOrCreateTenantState(tx, tenantId);
    if (state.trialDraftUsed > 0) {
      await geoProbeRepository.updateTenantState(tx, tenantId, {
        trialDraftUsed: state.trialDraftUsed - 1,
      });
    }
  });
}

export function assertCanTransitionToScheduled(row: GeoSyndicateContentRow | null): GeoSyndicateContentRow {
  if (!row) {
    throw new AppError({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });
  }
  if (['DISPATCHING', 'PUBLISHED', 'DRAFT_SAVED'].includes(row.publishStatus)) {
    throw AppError.conflict('该稿件已在发布中或已完成发布，禁止重复排期');
  }
  return row;
}
