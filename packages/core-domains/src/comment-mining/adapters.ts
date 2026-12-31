import type {
  AgentLedgerEntryId,
  AgentTurnId,
  DesktopDeviceId,
  DesktopExecutionId,
  ErrorCode,
  LeadIntentLevel,
  StoreId,
  TenantContext,
} from '@lingshu/shared';
import { AppError, IdFactory, RedisKeys } from '@lingshu/shared';
import {
  desktopRepository,
  geoRepository,
  storeRepository,
  tenantRepository,
  viralRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { buildPublicAnchorUrl } from '../geo/domain/geo-slug.js';
import type { DesktopSlotSelector } from '../agent-ops/desktop-slot-selector.types.js';
import type {
  CommentAnalysisLlmPort,
  CommentMiningBusinessContextPort,
  CommentMiningCompliancePort,
  CommentMiningDesktopDispatcherPort,
} from './ports.js';

const OFFLINE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;
const OFFLINE_QUEUE_MAX_PER_DEVICE = 20;
const COMMENT_SCAN_TIMEOUT_MS = 10 * 60 * 1000;

export interface ComplianceFieldCheckerLike {
  checkFields(
    ctx: TenantContext,
    input: {
      readonly channel: 'GENERAL';
      readonly scene: 'public_publish';
      readonly fields: Record<string, string>;
    },
  ): Promise<{
    readonly decision: string;
    readonly fields: ReadonlyArray<{
      readonly hits: ReadonlyArray<{ readonly severity: string; readonly word: string }>;
    }>;
  }>;
}

/** 980 合规闸门适配器：校验公域回复是否命中广告法/平台红线词 */
export function createCommentMiningComplianceAdapter(
  guard: ComplianceFieldCheckerLike,
): CommentMiningCompliancePort {
  return {
    async checkAndRewritePublicReply(ctx, text) {
      const res = await guard.checkFields(ctx, {
        channel: 'GENERAL',
        scene: 'public_publish',
        fields: { reply: text },
      });
      if (res.decision === 'BLOCK') {
        const words = [
          ...new Set(
            res.fields
              .flatMap((f) => f.hits)
              .filter((h) => h.severity === 'BLOCK')
              .map((h) => h.word),
          ),
        ].slice(0, 5);
        return {
          passed: false,
          finalText: text,
          blockedReasons: words.length > 0 ? words : ['命中内容合规风险词'],
        };
      }
      return { passed: true, finalText: text, blockedReasons: [] };
    },
  };
}

/** 947 经营画像 + 934 预约名片短链 + 931 已发作品 + 多店属地只读上下文适配器 */
export function createCommentMiningBusinessContextAdapter(deps: {
  readonly db: LingShuDb;
  readonly publicBaseUrl?: string;
}): CommentMiningBusinessContextPort {
  const publicBaseUrl = deps.publicBaseUrl ?? 'https://geo.cyjhub.com';
  return {
    async getBusinessContext(ctx) {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [tenant, stores, anchors, publishedWorks] = await Promise.all([
          tenantRepository.findById(tx, ctx.tenantId),
          storeRepository.listActiveByTenant(tx, ctx.tenantId),
          geoRepository.listAnchorPages(tx, ctx.tenantId),
          viralRepository.listPublishedWorks(tx, ctx.tenantId, ctx.storeId ?? null, 5),
        ]);

        const primaryStore =
          (ctx.storeId ? stores.find((s) => s.id === ctx.storeId) : undefined) ?? stores[0];
        const publishedAnchor =
          anchors.find((a) => a.publishedAt !== null && (!primaryStore || a.storeId === primaryStore.id)) ??
          anchors.find((a) => a.publishedAt !== null);
        const bookingShortUrl = publishedAnchor
          ? buildPublicAnchorUrl(publicBaseUrl, publishedAnchor.tenantSlug, publishedAnchor.storeSlug)
          : null;

        const city = primaryStore?.city?.trim() || null;
        const industryLabel = tenant?.subIndustry?.trim() || tenant?.industry?.trim() || null;
        const storeName = primaryStore?.name?.trim() || tenant?.name?.trim() || '本地门店';
        const storeProfileSummary = [
          storeName,
          industryLabel && industryLabel !== 'general' ? `行业：${industryLabel}` : null,
          city ? `所在城市：${city}` : null,
          primaryStore?.address?.trim() ? `地址：${primaryStore.address.trim()}` : null,
        ]
          .filter(Boolean)
          .join('；');

        return {
          isLocalPhysicalBusiness: Boolean(city) || stores.length > 0,
          storeCity: city,
          storeProvince: null,
          industryLabel: industryLabel && industryLabel !== 'general' ? industryLabel : null,
          storeProfileSummary: storeProfileSummary || '本地生活与中小企业门店',
          bookingShortUrl,
          hasRecentOwnWorks: publishedWorks.length > 0,
          activeStores: stores.map((s) => ({
            storeId: s.id as StoreId,
            city: s.city?.trim() || null,
            province: null,
          })),
        };
      });
    },
  };
}

export interface CommentMiningChatInvoker {
  invoke(
    ctx: TenantContext,
    input: {
      readonly target: { readonly mode: 'profile'; readonly profileKey: 'chat.fast' };
      readonly idempotencyKey: string;
      readonly messages: ReadonlyArray<{ readonly role: 'system' | 'user'; readonly content: string }>;
    },
  ): Promise<{ readonly text: string }>;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  return JSON.parse(candidate);
}

/** 经 model-runtime 计量的批量 AI 评论意向分级与双话术生成适配器（单批 <= 30 条） */
export function createCommentMiningLlmAdapter(chat: CommentMiningChatInvoker): CommentAnalysisLlmPort {
  return {
    async gradeBatch(ctx, input) {
      const res = await chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: 'chat.fast' },
        idempotencyKey: `comment_grade:${ctx.traceId}:${input.comments[0]?.index ?? 0}:${input.comments.length}`,
        messages: [
          {
            role: 'system',
            content:
              '你是中国中小企业公域评论区获客分析专家。请对每条评论判定意向等级（A=明确问价/问地址/预约/求链接等高意向，B=一般咨询，C=无关/水评）并提炼1-3个简短意向标签。仅输出严格 JSON：{"items":[{"index":number,"intentLevel":"A"|"B"|"C","intentTags":string[]}],"atmosphereSummary":string,"hookSuggestion":string|null}。',
          },
          {
            role: 'user',
            content: JSON.stringify({
              platform: input.platform,
              scanMode: input.scanMode,
              workTitle: input.workTitle,
              comments: input.comments,
            }),
          },
        ],
      });
      const parsed = extractJsonObject(res.text) as {
        items?: Array<{ index?: number; intentLevel?: string; intentTags?: unknown }>;
        atmosphereSummary?: string;
        hookSuggestion?: string | null;
      };
      const items = Array.isArray(parsed.items)
        ? parsed.items
            .filter((i): i is { index: number; intentLevel: LeadIntentLevel; intentTags?: unknown } =>
              typeof i.index === 'number' && (i.intentLevel === 'A' || i.intentLevel === 'B' || i.intentLevel === 'C'),
            )
            .map((i) => ({
              index: i.index,
              intentLevel: i.intentLevel,
              intentTags: Array.isArray(i.intentTags)
                ? i.intentTags.filter((t): t is string => typeof t === 'string').slice(0, 4)
                : [],
            }))
        : [];
      return {
        items,
        atmosphereSummary: typeof parsed.atmosphereSummary === 'string' ? parsed.atmosphereSummary : undefined,
        hookSuggestion: typeof parsed.hookSuggestion === 'string' ? parsed.hookSuggestion : undefined,
      };
    },

    async generateScriptsBatch(ctx, input) {
      const res = await chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: 'chat.fast' },
        idempotencyKey: `comment_scripts:${ctx.traceId}:${input.items[0]?.index ?? 0}:${input.items.length}`,
        messages: [
          {
            role: 'system',
            content:
              '你是公域评论区防吞评回复专家。请为每条高/中意向评论生成3条简短自然话术：publicReplyFriendly（亲切公域回复）、publicReplyProfessional（专业公域回复）、privateReplyScript（私信承接话术）。公域回复严禁出现微信、VX、手机号、二维码、加我等站外引流词；私信话术可自然融入预约链接。仅输出严格 JSON：{"items":[{"index":number,"publicReplyFriendly":string,"publicReplyProfessional":string,"privateReplyScript":string}]}。',
          },
          {
            role: 'user',
            content: JSON.stringify({
              platform: input.platform,
              scanMode: input.scanMode,
              workTitle: input.workTitle,
              storeProfileSummary: input.storeProfileSummary,
              bookingShortUrl: input.bookingShortUrl ?? null,
              items: input.items,
            }),
          },
        ],
      });
      const parsed = extractJsonObject(res.text) as {
        items?: Array<{
          index?: number;
          publicReplyFriendly?: string;
          publicReplyProfessional?: string;
          privateReplyScript?: string;
        }>;
      };
      if (!Array.isArray(parsed.items)) return [];
      return parsed.items.filter(
        (i): i is {
          index: number;
          publicReplyFriendly: string;
          publicReplyProfessional: string;
          privateReplyScript: string;
        } =>
          typeof i.index === 'number' &&
          typeof i.publicReplyFriendly === 'string' &&
          typeof i.publicReplyProfessional === 'string' &&
          typeof i.privateReplyScript === 'string',
      );
    },
  };
}

export interface DesktopHandsDispatchLike {
  sendDispatch(
    ctx: TenantContext,
    payload: {
      readonly executionId: AgentLedgerEntryId;
      readonly turnId: AgentTurnId;
      readonly toolName: string;
      readonly timeoutMs: number;
      readonly idempotencyKey: string;
      readonly args: Record<string, unknown>;
    },
  ): Promise<{ readonly accepted: boolean; readonly errorMessage?: string }>;
}

/**
 * 924 评论区只读巡检统一桌面端派发适配器（同时支持在线实时派发与 946 离线 24h QUEUED_OFFLINE 入队）
 */
export function createCommentMiningDesktopDispatcherAdapter(deps: {
  readonly db: LingShuDb;
  readonly redis: { get(key: string): Promise<string | null> };
  readonly slotSelector: DesktopSlotSelector;
  readonly handsGateway?: DesktopHandsDispatchLike;
}): CommentMiningDesktopDispatcherPort {
  return {
    async dispatchCommentScan(ctx, input) {
      const executionId =
        input.executionId ?? (IdFactory.desktopExecution() as DesktopExecutionId);
      const turnId = input.turnId ?? (IdFactory.agentTurn() as AgentTurnId);
      const slotsSnap = await deps.slotSelector.listEnrichedSlots(ctx);
      const slot = slotsSnap.slots.find((s) => s.slotId === input.slotId);
      if (!slot) {
        throw AppError.desktopOffline('目标桌面账号槽位不存在或不可用');
      }

      const onlineRaw = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, slot.deviceId));
      if (!onlineRaw) {
        if (!input.allowOffline) {
          throw AppError.desktopOffline('目标桌面端当前离线，请检查电脑开机与客户端在线状态');
        }
        const now = new Date();
        const enqueued = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          desktopRepository.enqueueOfflineExecution(tx, ctx.tenantId, {
            id: executionId,
            deviceId: slot.deviceId as DesktopDeviceId,
            idempotencyKey: `comment_scan:${executionId}`,
            maxQueuePerDevice: OFFLINE_QUEUE_MAX_PER_DEVICE,
            queuedExpiresAt: new Date(now.getTime() + OFFLINE_QUEUE_TTL_MS),
            payload: {
              id: executionId,
              deviceId: slot.deviceId,
              slotId: slot.slotId,
              storeId: (slot.storeId ?? ctx.storeId ?? null) as StoreId | null,
              turnId,
              ledgerEntryId: executionId,
              idempotencyKey: `comment_scan:${executionId}`,
              actionScope: 'BROWSER_SLOT',
              actionCode: 'comments.scan',
              dispatchMode: 'OFFLINE_DEFERRED',
              status: 'QUEUED_OFFLINE',
              taskTitle: `每日公域评论只读巡检（${input.args.platform}）`,
              argsJson: {
                ...input.args,
                deviceId: slot.deviceId,
                slotId: input.slotId,
                actionCode: 'comments.scan',
              },
              createdByUserId: ctx.userId,
            },
          }),
        );
        if (!enqueued.accepted) {
          throw AppError.of({
            code: (enqueued.reason === 'QUEUE_FULL' ? 'DESKTOP_QUEUE_FULL' : 'DESKTOP_OFFLINE') as ErrorCode,
            httpStatus: enqueued.reason === 'QUEUE_FULL' ? 429 : 503,
            message:
              enqueued.reason === 'QUEUE_FULL'
                ? '目标电脑离线待领队列已满，请先上线消化后再执行评论巡检'
                : '目标桌面设备已解绑',
          });
        }
        return { desktopExecutionId: enqueued.rowId as DesktopExecutionId, queuedOffline: true };
      }

      if (deps.handsGateway) {
        await deps.handsGateway.sendDispatch(ctx, {
          executionId: executionId as unknown as AgentLedgerEntryId,
          turnId,
          toolName: 'comments.scan',
          timeoutMs: COMMENT_SCAN_TIMEOUT_MS,
          idempotencyKey: `comment_scan:${executionId}`,
          args: {
            ...input.args,
            deviceId: slot.deviceId,
            slotId: input.slotId,
            actionCode: 'comments.scan',
          },
        });
      }
      return { desktopExecutionId: executionId, queuedOffline: false };
    },
  };
}
