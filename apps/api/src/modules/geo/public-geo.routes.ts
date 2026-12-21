import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  AppError,
  PublicGeoEventSubmitBodySchema,
  PublicGeoLeadSubmitBodySchema,
  RedisKeys,
  SYSTEM_GEO_LEAD_USER_ID,
  type TenantContext,
  type TraceId,
} from '@lingshu/shared';
import { geoPublicRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import { normalizeLeadPhone, type LeadIngestPort } from '@lingshu/core-domains/lead';
import { isPublicLeadAllowedSubscription } from '@lingshu/core-domains/geo';
import type { RedisHandle } from '@lingshu/redis';

type RedisClient = RedisHandle['client'];

export interface PublicGeoRoutesDeps {
  readonly db: LingShuDb;
  readonly redis: RedisClient;
  readonly leadIngestPort: LeadIngestPort;
}

async function assertSlidingLimit(
  redis: RedisClient,
  key: string,
  limit: number,
  ttlSec: number,
): Promise<void> {
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, ttlSec);
  if (count > limit) {
    throw Object.assign(new AppError({
      code: 'GEO_RATE_LIMITED',
      httpStatus: 429,
      message: '提交过于频繁，请稍后再试',
    }), { statusCode: 429 });
  }
}

/**
 * 公开免登录 GEO 留资与转化事件接口（/api/v1/public/geo/*）
 * 严格防护：停服/下线拦截 → normalizeLeadPhone + 三维限流 → 无外层事务直调 944 LeadIngestPort
 */
export function registerPublicGeoRoutes(app: FastifyInstance, deps: PublicGeoRoutesDeps): void {
  app.post('/geo/leads', async (req, reply) => {
    const parsed = PublicGeoLeadSubmitBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_FAILED', message: parsed.error.issues[0]?.message });
    }
    const body = parsed.data;

    // 1. 平台只读反查名片页归属，拦截管理员强制下线或停服租户
    const page = await withPlatformAdminTransaction(deps.db, (ptx) =>
      geoPublicRepository.findPublicAnchorRoutingByIdPlatform(ptx, body.anchorPageId),
    );
    if (!page || page.indexState !== 'INDEXABLE' || page.publishedSnapshotJson?.leadFormEnabled === false ||
      page.adminForceOffline || !isPublicLeadAllowedSubscription(page.subscriptionStatus)) {
      return reply.code(410).send({ error: 'GEO_ANCHOR_OFFLINE', message: '该名片页暂不可提交预约' });
    }

    // 2. 规范化手机号 + 三维限流（单 IP 5/min + 设备指纹 3/10min + (anchorPageId, phoneHash) 3/10min）
    const normalizedPhone = normalizeLeadPhone(body.phone);
    if (!normalizedPhone) {
      return reply.code(400).send({ error: 'VALIDATION_FAILED', message: '请填写有效的手机或联系电话' });
    }
    const phoneHash = createHash('sha256').update(normalizedPhone).digest('hex');
    const ip = req.ip || 'unknown';
    await Promise.all([
      assertSlidingLimit(deps.redis, RedisKeys.geoPublicLeadIpLimit(ip), 5, 60),
      assertSlidingLimit(deps.redis, RedisKeys.geoPublicLeadFpLimit(body.deviceFingerprint), 3, 600),
      assertSlidingLimit(deps.redis, RedisKeys.geoPublicLeadPhoneLimit(page.id, phoneHash), 3, 600),
    ]);

    // 3. 构造真实 TenantContext，不包外层事务直接调用 944 LeadIngestPort.ingestLead
    const tenMinBucket = Math.floor(Date.now() / (10 * 60_000));
    const systemCtx: TenantContext = {
      traceId: (`trc_${req.id}`) as TraceId,
      tenantId: page.tenantId,
      userId: SYSTEM_GEO_LEAD_USER_ID,
      role: 'tenant_owner',
      storeId: page.storeId ?? undefined,
    };

    const result = await deps.leadIngestPort.ingestLead(systemCtx, {
      idempotencyKey: `geo_lead:${page.tenantId}:${page.id}:${phoneHash}:${tenMinBucket}`,
      sourceChannel: 'GEO_PAGE',
      storeId: page.storeId,
      customerName: body.customerName,
      phone: normalizedPhone,
      contactNote: body.note ?? null,
      sourceObjectType: 'GEO_ANCHOR_PAGE',
      sourceObjectId: page.id,
      sourceEngine: body.referrerEngine ?? null,
      intentTag: body.intentTag ?? null,
      autoHandoff: true,
      triggerSource: 'AUTO_CAPTURE',
    });

    return reply.code(200).send({
      accepted: true,
      deduped: result.isIdempotentReplay || result.isMerged,
    });
  });

  app.post('/geo/events', async (req, reply) => {
    const parsed = PublicGeoEventSubmitBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_FAILED' });
    }
    const ip = req.ip || 'unknown';
    await assertSlidingLimit(deps.redis, RedisKeys.geoPublicLeadIpLimit(`evt:${ip}`), 30, 60);
    // 只信任数据库反查到的归属，点击仅计意向，不能代替真实线索。
    const { anchorPageId, eventType } = parsed.data;
    const page = await withPlatformAdminTransaction(deps.db, (tx) =>
      geoPublicRepository.findPublicAnchorRoutingByIdPlatform(tx, anchorPageId),
    );
    if (!page || page.indexState !== 'INDEXABLE' || page.adminForceOffline ||
        !isPublicLeadAllowedSubscription(page.subscriptionStatus)) return reply.code(410).send();
    const snap = page.publishedSnapshotJson ?? {};
    const config = page.conversionConfigJson;
    const contact = eventType === 'WECOM_QR_OPEN'
      ? snap.wecomQrUrl ?? config.wecomQrUrl ?? config.wechatQrUrl
      : snap.contactPhone ?? config.phone;
    if (!contact) return reply.code(400).send({ error: 'VALIDATION_FAILED' });
    await deps.redis.hincrby(RedisKeys.geoConversionTotals(page.tenantId, page.id), eventType, 1);
    return reply.code(204).send();
  });
}
