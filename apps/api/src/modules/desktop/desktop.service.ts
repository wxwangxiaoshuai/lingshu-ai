import crypto from 'node:crypto';
import {
  resolveTenantQuota,
  type PlanCode,
} from '@lingshu/billing';
import {
  downgradeHandsEntryToReconcileInTx,
} from '@lingshu/agent-runtime';
import {
  agentSignalRepository,
  desktopRepository,
  storeRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DesktopDeviceRow,
  type DesktopSlotRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  assertPermission,
  IdFactory,
  isGeoDesktopActionCode,
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopDeviceId,
  type DesktopExecutionId,
  type DesktopSlotId,
  type Logger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { RedisHandle } from '@lingshu/redis';

type DesktopRedisClient = RedisHandle['client'];

const PAIR_CODE_TTL_SEC = 300;
const PAIR_TICKET_TTL_SEC = 60;
const PAIR_FAIL_WINDOW_SEC = 900;
const PAIR_MAX_FAILS = 5;
const REVOKED_BLACKLIST_TTL_SEC = 120;

export interface DesktopPairSession {
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly createdByUserId: UserId;
  readonly status: 'PENDING' | 'CLAIMED' | 'CONFIRMING' | 'CONFIRMED';
  readonly claimFingerprint?: string;
  /** 仅存服务端 Redis 内部，绝不暴露给浏览器 getPairCodeStatus */
  readonly claimTicket?: string;
  readonly claimedMeta?: {
    readonly deviceName: string;
    readonly platform: 'macos' | 'windows';
    readonly osVersion: string;
    readonly appVersion: string;
  };
}

export interface AuthedDesktopDevice {
  readonly deviceId: DesktopDeviceId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly paused: boolean;
  readonly boundByUserId: UserId;
}

export function hashDeviceSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function timingSafeUtf8Equal(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function safeParseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

const CLAIM_PAIR_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return nil end
local obj = cjson.decode(raw)
if obj.status ~= 'PENDING' then return 'ALREADY_CLAIMED' end
obj.status = 'CLAIMED'
obj.claimFingerprint = ARGV[1]
obj.claimedMeta = cjson.decode(ARGV[2])
obj.claimTicket = ARGV[3]
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = 60 end
redis.call('SET', KEYS[1], cjson.encode(obj), 'EX', ttl)
return cjson.encode(obj)
`;

/** 确认配对原子 CAS：仅当 status == 'CLAIMED' 时抢占置为 CONFIRMING，杜绝并发双击生成孤儿设备 */
const LOCK_CONFIRM_PAIR_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'EXPIRED' end
local obj = cjson.decode(raw)
if obj.status ~= 'CLAIMED' then return 'STATUS:' .. tostring(obj.status) end
obj.status = 'CONFIRMING'
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = 60 end
redis.call('SET', KEYS[1], cjson.encode(obj), 'EX', ttl)
return raw
`;

/** 事务失败回滚 CONFIRMING -> CLAIMED */
const UNLOCK_CONFIRM_PAIR_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local obj = cjson.decode(raw)
if obj.status == 'CONFIRMING' then
  obj.status = 'CLAIMED'
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 1 then ttl = 60 end
  redis.call('SET', KEYS[1], cjson.encode(obj), 'EX', ttl)
  return 1
end
return 0
`;

/** 原子单次消费领取桶：仅当 status == 'CONFIRMED' 时 GET + DEL，杜绝并发双次取走明文密钥 */
const CONSUME_PAIR_TICKET_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return nil end
local obj = cjson.decode(raw)
if obj.status ~= 'CONFIRMED' then
  return 'WAITING_CONFIRM'
end
redis.call('DEL', KEYS[1])
return raw
`;

/** 事务提交后原子读取最新在线路由并删键，防解绑期间设备切实例漏发 KICK */
const GETDEL_ONLINE_LUA = `
local raw = redis.call('GET', KEYS[1])
if raw then
  redis.call('DEL', KEYS[1])
end
return raw
`;

export interface DesktopServiceDeps {
  readonly db: LingShuDb;
  readonly redis: DesktopRedisClient;
  readonly logger: Logger;
  readonly instanceId: string;
  /** Feature 934：解绑设备清理 GEO 在途/离线任务时幂等入队 geo.desktop-exec-settled */
  readonly enqueueGeoDesktopSettled?: (payload: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId?: string;
    readonly probeResultId?: string;
    readonly terminalClass: 'CANCELLED' | 'RECONCILE_REQUIRED';
  }) => Promise<void>;
}

function isTenantWideRole(role: TenantContext['role']): boolean {
  return role === 'tenant_owner' || role === 'platform_admin';
}

function assertMerchantStoreWritable(ctx: TenantContext, storeId: StoreId | null | undefined, label: string): void {
  if (isTenantWideRole(ctx.role)) return;
  if (!ctx.storeId) {
    throw AppError.forbidden(`当前账号未绑定授权门店，无权${label}`);
  }
  if (!storeId || storeId !== ctx.storeId) {
    throw AppError.forbidden(`仅可操作当前授权门店的桌面设备与槽位（无权${label}）`);
  }
}

async function assertStoreBelongsToTenant(
  tx: TenantTx,
  tenantId: TenantId,
  storeId: StoreId | null | undefined,
): Promise<void> {
  if (!storeId) return;
  const store = await storeRepository.findById(tx, tenantId, storeId);
  if (!store || store.deletedAt) {
    throw AppError.validation({ storeId: ['目标门店不存在或不属于当前租户'] }, '目标门店无效');
  }
}

function resolveDesktopEntitlements(snapshot: unknown) {
  const raw = (snapshot ?? {}) as Record<string, unknown>;
  const subStatus = typeof raw.subscriptionStatus === 'string' ? raw.subscriptionStatus : undefined;
  const inactive =
    raw.canExecuteActiveAiTasks === false ||
    subStatus === 'INACTIVE' ||
    subStatus === 'FROZEN_READONLY' ||
    subStatus === 'ARCHIVED';
  const base = resolveTenantQuota((snapshot ?? null) as { planCode?: PlanCode } | null);
  if (inactive) {
    return {
      ...base,
      active: false as const,
      maxDesktopNodes: 0,
      maxSocialAccounts: 0,
    };
  }
  return {
    ...base,
    active: true as const,
  };
}

function assertDesktopSubscriptionActive(ent: ReturnType<typeof resolveDesktopEntitlements>): void {
  if (!ent.active) {
    throw AppError.of({
      code: 'SUBSCRIPTION_INACTIVE',
      httpStatus: 403,
      message: '当前尚未开通有效订阅套餐，请先前往「订阅与计费」开通体验版或正式套餐后再操作',
    });
  }
}

export function createDesktopService(deps: DesktopServiceDeps) {
  async function loadQuotaReadOnly(tenantId: TenantId) {
    const tenant = await withPlatformAdminTransaction(deps.db, (tx) =>
      tenantRepository.findById(tx, tenantId),
    );
    return resolveDesktopEntitlements(tenant?.entitlementsSnapshot);
  }

  return {
    /** 常量时间鉴权桌面端设备请求头：Authorization: Device <deviceId>:<secret> */
    async authenticateDeviceHeader(authHeader: string | undefined): Promise<AuthedDesktopDevice> {
      if (!authHeader || !authHeader.startsWith('Device ')) {
        throw AppError.unauthorized('缺少有效的桌面设备认证凭证');
      }
      const tokenPart = authHeader.slice('Device '.length).trim();
      const sep = tokenPart.indexOf(':');
      if (sep <= 0) {
        throw AppError.unauthorized('桌面设备认证格式无效');
      }
      const deviceId = tokenPart.slice(0, sep) as DesktopDeviceId;
      const rawSecret = tokenPart.slice(sep + 1);
      if (!deviceId.startsWith('ddev_') || rawSecret.length < 16) {
        throw AppError.unauthorized('桌面设备认证格式无效');
      }

      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        desktopRepository.findDeviceForAuthPlatform(tx, deviceId),
      );
      if (!row || row.status !== 'ACTIVE') {
        throw AppError.unauthorized('设备不存在或已被解绑吊销');
      }
      const tenantId = row.tenantId as TenantId;
      const isRevokedCached = await deps.redis.exists(RedisKeys.desktopRevoked(tenantId, deviceId));
      if (isRevokedCached > 0) {
        throw AppError.unauthorized('设备已被解绑吊销');
      }
      const candidateHash = hashDeviceSecret(rawSecret);
      if (!timingSafeHexEqual(candidateHash, row.tokenHash)) {
        throw AppError.unauthorized('设备认证密钥校验失败');
      }
      return {
        deviceId,
        tenantId,
        storeId: (row.storeId as StoreId | null) ?? null,
        paused: row.paused,
        boundByUserId: row.boundByUserId as UserId,
      };
    },

    /** 校验指定执行记录归属当前设备（供存证预签、确认与 933 配图白名单下载复核，杜绝越权） */
    async assertExecutionOwnedByDevice(
      device: AuthedDesktopDevice,
      executionId: string,
      options?: { readonly allowNonActiveStatus?: boolean },
    ): Promise<{
      readonly actionCode: string;
      readonly status: string;
      readonly desktopExecutionId: DesktopExecutionId;
      readonly uploadedBy: UserId;
      readonly argsJson: Record<string, unknown> | null;
    }> {
      const exec = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        if (executionId.startsWith('dexec_')) {
          return desktopRepository.findExecutionById(tx, device.tenantId, executionId as DesktopExecutionId);
        }
        return desktopRepository.findLatestExecutionByLedgerId(tx, device.tenantId, executionId);
      });
      if (!exec || exec.deviceId !== device.deviceId) {
        throw AppError.forbidden('执行任务不存在或不属于当前桌面设备');
      }
      if (
        !options?.allowNonActiveStatus &&
        exec.status !== 'DISPATCHING' &&
        exec.status !== 'RUNNING' &&
        exec.status !== 'NEED_HUMAN' &&
        exec.status !== 'RECONCILE_REQUIRED'
      ) {
        throw AppError.conflict('当前执行任务已收口，禁止继续上传存证');
      }
      return {
        actionCode: exec.actionCode,
        status: exec.status,
        desktopExecutionId: exec.id as DesktopExecutionId,
        uploadedBy: ((exec.createdByUserId as UserId | null) ?? device.boundByUserId),
        argsJson: (exec.argsJson as Record<string, unknown> | null) ?? null,
      };
    },

    /** 商家端生成 6 位配对码（前置软上限 + 门店归属与权限校验） */
    async createPairCode(ctx: TenantContext, input: { readonly storeId?: StoreId }) {
      assertPermission(ctx, 'desktop.bind');
      const targetStoreId = input.storeId ?? ctx.storeId ?? null;
      assertMerchantStoreWritable(ctx, targetStoreId, '生成配对码');

      const { quota, used } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        await assertStoreBelongsToTenant(tx, ctx.tenantId, targetStoreId);
        const [tenant, activeCount] = await Promise.all([
          tenantRepository.findById(tx, ctx.tenantId),
          desktopRepository.countActiveDevices(tx, ctx.tenantId),
        ]);
        return { quota: resolveDesktopEntitlements(tenant?.entitlementsSnapshot), used: activeCount };
      });
      assertDesktopSubscriptionActive(quota);
      if (used >= quota.maxDesktopNodes) {
        throw AppError.of({
          code: 'DESKTOP_QUOTA_EXCEEDED',
          httpStatus: 422,
          message: `当前套餐最多支持绑定 ${quota.maxDesktopNodes} 台桌面电脑，请先解绑旧设备或升级套餐`,
          meta: { used, limit: quota.maxDesktopNodes },
        });
      }

      const code = String(crypto.randomInt(100_000, 1_000_000));
      const session: DesktopPairSession = {
        tenantId: ctx.tenantId,
        storeId: targetStoreId,
        createdByUserId: ctx.userId,
        status: 'PENDING',
      };
      await deps.redis
        .multi()
        .set(RedisKeys.desktopPair(ctx.tenantId, code), JSON.stringify(session), 'EX', PAIR_CODE_TTL_SEC)
        .set(RedisKeys.desktopPairLookup(code), ctx.tenantId, 'EX', PAIR_CODE_TTL_SEC)
        .exec();
      const expiresAtIso = new Date(Date.now() + PAIR_CODE_TTL_SEC * 1000).toISOString();
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: ctx.userId, storeId: targetStoreId },
        '已生成桌面端配对码',
      );
      return { code, expiresAtIso };
    },

    async getPairCodeStatus(ctx: TenantContext, code: string) {
      assertPermission(ctx, 'desktop.bind');
      const raw = await deps.redis.get(RedisKeys.desktopPair(ctx.tenantId, code));
      const parsed = safeParseJson<DesktopPairSession>(raw);
      if (!parsed) return { status: 'EXPIRED' as const };
      assertMerchantStoreWritable(ctx, parsed.storeId, '查看配对状态');
      return {
        status: parsed.status,
        claimFingerprint: parsed.claimFingerprint ?? null,
        claimedMeta: parsed.claimedMeta ?? null,
      };
    },

    /** 桌面端免登录认领 6 位配对码（IP + 单码双重限流防爆破，单码错 5 次立即作废） */
    async claimPairCode(
      ip: string,
      input: {
        readonly code: string;
        readonly deviceName: string;
        readonly platform: 'macos' | 'windows';
        readonly osVersion: string;
        readonly appVersion: string;
      },
    ) {
      const ipKey = RedisKeys.desktopPairFailIp(ip);
      const codeFailKey = RedisKeys.desktopPairCodeFail(input.code);
      const lookupKey = RedisKeys.desktopPairLookup(input.code);
      const [ipFails, codeFails] = await deps.redis.mget(ipKey, codeFailKey);
      if (Number(ipFails ?? 0) >= PAIR_MAX_FAILS) {
        throw AppError.of({
          code: 'AUTH_SMS_RATE_LIMITED',
          httpStatus: 429,
          message: '配对失败次数过多，请 15 分钟后再试',
          retryable: true,
        });
      }
      if (Number(codeFails ?? 0) >= PAIR_MAX_FAILS) {
        await deps.redis.del(lookupKey);
        throw AppError.validation({ code: ['配对码已失效，请在网页端重新生成'] }, '配对码已失效');
      }

      const tenantIdStr = await deps.redis.get(lookupKey);
      if (!tenantIdStr) {
        const nextIp = await deps.redis.incr(ipKey);
        if (nextIp === 1) await deps.redis.expire(ipKey, PAIR_FAIL_WINDOW_SEC);
        const nextCode = await deps.redis.incr(codeFailKey);
        if (nextCode === 1) await deps.redis.expire(codeFailKey, PAIR_CODE_TTL_SEC);
        if (nextCode >= PAIR_MAX_FAILS) {
          await deps.redis.del(lookupKey);
        }
        throw AppError.validation({ code: ['配对码无效或已过期'] }, '配对码无效或已过期');
      }

      const tenantId = tenantIdStr as TenantId;
      const claimFingerprint = crypto.randomBytes(8).toString('hex');
      const claimTicket = crypto.randomBytes(24).toString('hex');
      const meta = {
        deviceName: input.deviceName,
        platform: input.platform,
        osVersion: input.osVersion,
        appVersion: input.appVersion,
      };
      const pairKey = RedisKeys.desktopPair(tenantId, input.code);
      const result = (await deps.redis.eval(
        CLAIM_PAIR_LUA,
        1,
        pairKey,
        claimFingerprint,
        JSON.stringify(meta),
        claimTicket,
      )) as string | null;

      if (!result) {
        const nextCode = await deps.redis.incr(codeFailKey);
        if (nextCode === 1) await deps.redis.expire(codeFailKey, PAIR_CODE_TTL_SEC);
        if (nextCode >= PAIR_MAX_FAILS) {
          await deps.redis.del(lookupKey, pairKey);
        }
        throw AppError.validation({ code: ['配对码已过期，请重新生成'] }, '配对码已过期');
      }
      if (result === 'ALREADY_CLAIMED') {
        const nextCode = await deps.redis.incr(codeFailKey);
        if (nextCode === 1) await deps.redis.expire(codeFailKey, PAIR_CODE_TTL_SEC);
        if (nextCode >= PAIR_MAX_FAILS) {
          await deps.redis.del(lookupKey, pairKey);
        }
        throw AppError.conflict('该配对码已被其他设备认领');
      }

      await deps.redis.set(
        RedisKeys.desktopPairTicket(claimTicket),
        JSON.stringify({ status: 'WAITING_CONFIRM', tenantId, code: input.code, claimFingerprint }),
        'EX',
        PAIR_CODE_TTL_SEC,
      );
      deps.logger.info(
        { tenantId, platform: input.platform, appVersion: input.appVersion },
        '桌面端已认领配对码，等待商家确认',
      );
      return { claimTicket, claimFingerprint };
    },

    /** 商家端确认配对并签发 32 字节长期密钥（租户行锁 FOR UPDATE 防并发突破配额 + 写回 session.claimTicket） */
    async confirmPairCode(
      ctx: TenantContext,
      code: string,
      input: {
        readonly claimFingerprint: string;
        readonly deviceName?: string;
        readonly storeId?: StoreId;
      },
    ) {
      assertPermission(ctx, 'desktop.bind');
      const pairKey = RedisKeys.desktopPair(ctx.tenantId, code);
      const lockRes = (await deps.redis.eval(LOCK_CONFIRM_PAIR_LUA, 1, pairKey)) as string;
      if (lockRes === 'EXPIRED') {
        throw AppError.validation({ code: ['配对码已过期，请重新生成'] }, '配对码已过期');
      }
      if (lockRes.startsWith('STATUS:')) {
        throw AppError.conflict('该配对码正在确认中或已被处理，请勿重复提交');
      }
      const session = safeParseJson<DesktopPairSession>(lockRes);
      if (!session || !session.claimedMeta || !session.claimFingerprint || !session.claimTicket) {
        await deps.redis.eval(UNLOCK_CONFIRM_PAIR_LUA, 1, pairKey).catch(() => {});
        throw AppError.conflict('请先在桌面端输入配对码并等待识别');
      }
      if (!timingSafeUtf8Equal(session.claimFingerprint, input.claimFingerprint)) {
        await deps.redis.eval(UNLOCK_CONFIRM_PAIR_LUA, 1, pairKey).catch(() => {});
        throw AppError.forbidden('配对校验指纹不一致，已拒绝绑定');
      }

      const targetStoreId = input.storeId ?? session.storeId ?? null;
      try {
        assertMerchantStoreWritable(ctx, session.storeId, '确认配对');
        assertMerchantStoreWritable(ctx, targetStoreId, '绑定到目标门店');
      } catch (err) {
        await deps.redis.eval(UNLOCK_CONFIRM_PAIR_LUA, 1, pairKey).catch(() => {});
        throw err;
      }

      const rawSecret = crypto.randomBytes(32).toString('base64url');
      const tokenHash = hashDeviceSecret(rawSecret);
      const deviceId = IdFactory.desktopDevice();
      const finalName = input.deviceName?.trim() || session.claimedMeta.deviceName;

      let tenantName = '灵枢商家';
      let storeName: string | null = null;
      try {
        const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          // 单事务内先 FOR UPDATE 锁租户行，串行化并发绑定并直读权益快照防双连接嵌套
          const tenant = await tenantRepository.findByIdForUpdate(tx, ctx.tenantId);
          if (!tenant) {
            throw AppError.notFound('租户不存在');
          }
          await assertStoreBelongsToTenant(tx, ctx.tenantId, targetStoreId);
          const quota = resolveDesktopEntitlements(tenant.entitlementsSnapshot);
          assertDesktopSubscriptionActive(quota);
          const used = await desktopRepository.countActiveDevices(tx, ctx.tenantId);
          if (used >= quota.maxDesktopNodes) {
            throw AppError.of({
              code: 'DESKTOP_QUOTA_EXCEEDED',
              httpStatus: 422,
              message: `当前套餐最多支持绑定 ${quota.maxDesktopNodes} 台桌面电脑`,
              meta: { used, limit: quota.maxDesktopNodes },
            });
          }
          await desktopRepository.insertDevice(tx, ctx.tenantId, {
            id: deviceId,
            storeId: targetStoreId,
            deviceName: finalName,
            platform: session.claimedMeta!.platform,
            osVersion: session.claimedMeta!.osVersion,
            appVersion: session.claimedMeta!.appVersion,
            tokenHash,
            status: 'ACTIVE',
            paused: false,
            boundByUserId: ctx.userId,
            lastSeenAt: new Date(),
          });
          const store = targetStoreId ? await storeRepository.findById(tx, ctx.tenantId, targetStoreId) : null;
          return { tenantName: tenant.name ?? '灵枢商家', storeName: store?.name ?? null };
        });
        tenantName = txRes.tenantName;
        storeName = txRes.storeName;
      } catch (err) {
        await deps.redis.eval(UNLOCK_CONFIRM_PAIR_LUA, 1, pairKey).catch(() => {});
        throw err;
      }

      const updatedSession: DesktopPairSession = { ...session, status: 'CONFIRMED' };
      const ticketPayload = JSON.stringify({
        status: 'CONFIRMED',
        deviceId,
        deviceSecret: rawSecret,
        tenantName,
        storeName,
      });

      await deps.redis
        .multi()
        .set(pairKey, JSON.stringify(updatedSession), 'EX', PAIR_TICKET_TTL_SEC)
        .del(RedisKeys.desktopPairLookup(code))
        .set(RedisKeys.desktopPairTicket(session.claimTicket), ticketPayload, 'EX', PAIR_TICKET_TTL_SEC)
        .exec();

      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: ctx.userId, deviceId, storeId: targetStoreId },
        '桌面端配对确认成功',
      );
      return { deviceId, deviceName: finalName };
    },

    /** 桌面端原子单次消费领取桶（单条 Lua GET + DEL，服务端零明文残留） */
    async pollPairTicket(claimTicket: string) {
      const key = RedisKeys.desktopPairTicket(claimTicket);
      const raw = (await deps.redis.eval(CONSUME_PAIR_TICKET_LUA, 1, key)) as string | null;
      if (!raw) return { status: 'EXPIRED' as const };
      if (raw === 'WAITING_CONFIRM') return { status: 'WAITING_CONFIRM' as const };
      const parsed = safeParseJson<Record<string, unknown>>(raw);
      if (!parsed || parsed.status !== 'CONFIRMED') return { status: 'EXPIRED' as const };
      return {
        status: 'CONFIRMED' as const,
        deviceId: parsed.deviceId as string,
        deviceSecret: parsed.deviceSecret as string,
        tenantName: (parsed.tenantName as string) ?? '灵枢商家',
        storeName: (parsed.storeName as string | null) ?? null,
      };
    },

    /** 商家端修改设备元信息（鉴权 + 源/目标门店双向授权 + 归属校验 + 持久化） */
    async updateDeviceMeta(
      ctx: TenantContext,
      deviceId: DesktopDeviceId,
      input: { readonly deviceName?: string; readonly storeId?: StoreId | null },
    ) {
      assertPermission(ctx, 'desktop.bind');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await desktopRepository.findDeviceById(tx, ctx.tenantId, deviceId);
        if (!existing || existing.status !== 'ACTIVE') {
          throw AppError.notFound('桌面设备不存在');
        }
        assertMerchantStoreWritable(ctx, existing.storeId as StoreId | null, '修改原门店设备');
        if (input.storeId !== undefined) {
          assertMerchantStoreWritable(ctx, input.storeId, '变更目标门店');
          await assertStoreBelongsToTenant(tx, ctx.tenantId, input.storeId);
        }
        const updated = await desktopRepository.updateDeviceMeta(tx, ctx.tenantId, deviceId, {
          ...(input.deviceName !== undefined ? { deviceName: input.deviceName } : {}),
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
        });
        if (!updated) throw AppError.notFound('桌面设备不存在');
        deps.logger.info(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: ctx.userId, deviceId, storeId: updated.storeId },
          '已更新桌面设备配置',
        );
        return updated;
      });
    },

    /** 商家端总览（登录只读可见，按角色门店范围过滤设备与槽位） */
    async getOverview(ctx: TenantContext) {
      const quota = await loadQuotaReadOnly(ctx.tenantId);
      const { allDevices, allSlots, stores } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [d, s, st] = await Promise.all([
          desktopRepository.listDevices(tx, ctx.tenantId, { includeRevoked: false }),
          desktopRepository.listSlots(tx, ctx.tenantId),
          storeRepository.listByTenant(tx, ctx.tenantId),
        ]);
        return { allDevices: d, allSlots: s, stores: st };
      });

      const scopedStoreId = isTenantWideRole(ctx.role) ? null : (ctx.storeId ?? null);
      const devices = scopedStoreId
        ? allDevices.filter((d) => d.storeId === scopedStoreId)
        : isTenantWideRole(ctx.role)
          ? allDevices
          : [];
      const visibleDeviceIds = new Set(devices.map((d) => d.id));
      const slots = scopedStoreId
        ? allSlots.filter((s) => s.storeId === scopedStoreId || (s.storeId === null && visibleDeviceIds.has(s.deviceId)))
        : isTenantWideRole(ctx.role)
          ? allSlots
          : [];

      const onlineKeys = devices.map((d) => RedisKeys.desktopOnline(ctx.tenantId, d.id));
      const onlineVals = onlineKeys.length > 0 ? await deps.redis.mget(...onlineKeys) : [];
      const storeNameById = new Map(stores.map((s) => [s.id, s.name]));
      const slotsByDevice = new Map<string, DesktopSlotRow[]>();
      for (const slot of slots) {
        const arr = slotsByDevice.get(slot.deviceId) ?? [];
        arr.push(slot);
        slotsByDevice.set(slot.deviceId, arr);
      }

      const items = devices.map((d: DesktopDeviceRow, i: number) => {
        const onlineRaw = onlineVals[i];
        const route = safeParseJson<{ paused?: boolean; lastHeartbeatAtIso?: string }>(onlineRaw);
        return {
          id: d.id,
          deviceName: d.deviceName,
          platform: d.platform,
          osVersion: d.osVersion,
          appVersion: d.appVersion,
          storeId: d.storeId,
          storeName: d.storeId ? (storeNameById.get(d.storeId) ?? null) : null,
          online: Boolean(onlineRaw),
          paused: route?.paused ?? d.paused,
          lastSeenAt: route?.lastHeartbeatAtIso ?? (d.lastSeenAt?.toISOString() ?? null),
          slotCount: (slotsByDevice.get(d.id) ?? []).length,
          slots: (slotsByDevice.get(d.id) ?? []).map((s) => ({
            id: s.id,
            platform: s.platform,
            accountLabel: s.accountLabel,
            purpose: s.purpose,
            health: s.health,
            storeId: s.storeId,
            storeName: s.storeId ? (storeNameById.get(s.storeId) ?? null) : null,
            metadataVersion: s.metadataVersion,
          })),
        };
      });

      const visibleStores = scopedStoreId ? stores.filter((s) => s.id === scopedStoreId) : stores;

      return {
        subscriptionActive: quota.active,
        quota: {
          maxDesktopNodes: quota.maxDesktopNodes,
          usedDesktopNodes: allDevices.length,
          maxSocialAccounts: quota.maxSocialAccounts,
          usedSocialAccounts: allSlots.length,
        },
        onlineCount: items.filter((i) => i.online).length,
        isMultiStore: stores.length > 1,
        stores: visibleStores.map((s) => ({ id: s.id, name: s.name })),
        devices: items,
      };
    },

    async listSlots(
      ctx: TenantContext,
      filters?: {
        readonly platform?: string;
        readonly purpose?: string;
        readonly health?: string;
        readonly storeId?: StoreId;
      },
    ) {
      let effectiveStoreId = filters?.storeId;
      if (!isTenantWideRole(ctx.role)) {
        if (!ctx.storeId) return [];
        if (filters?.storeId && filters.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权查看非授权门店的账号槽位');
        }
        effectiveStoreId = ctx.storeId;
      }

      const { slots, devices, stores } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [s, d, st] = await Promise.all([
          desktopRepository.listSlots(tx, ctx.tenantId, {
            ...filters,
            storeId: effectiveStoreId,
          }),
          desktopRepository.listDevices(tx, ctx.tenantId, { includeRevoked: false }),
          storeRepository.listByTenant(tx, ctx.tenantId),
        ]);
        return { slots: s, devices: d, stores: st };
      });
      const devMap = new Map(devices.map((d) => [d.id, d]));
      const storeMap = new Map(stores.map((st) => [st.id, st.name]));
      return slots.map((s) => ({
        id: s.id,
        deviceId: s.deviceId,
        deviceName: devMap.get(s.deviceId)?.deviceName ?? '未知设备',
        storeId: s.storeId,
        storeName: s.storeId ? (storeMap.get(s.storeId) ?? null) : null,
        platform: s.platform,
        accountLabel: s.accountLabel,
        purpose: s.purpose,
        health: s.health,
        metadataVersion: s.metadataVersion,
      }));
    },

    /** 强踢解绑设备：事务内收口 QUEUED_OFFLINE 与在途 RECONCILE_REQUIRED，提交后写撤销黑名单并原子读取最新路由发 KICK */
    async unbindDevice(ctx: TenantContext, deviceId: DesktopDeviceId) {
      assertPermission(ctx, 'desktop.bind');
      const now = new Date();
      const onlineKey = RedisKeys.desktopOnline(ctx.tenantId, deviceId);

      const { cancelledCount, reconcileCount, wakes, committed, geoSettledItems } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const device = await desktopRepository.findDeviceById(tx, ctx.tenantId, deviceId);
          if (!device) throw AppError.notFound('桌面设备不存在');
          assertMerchantStoreWritable(ctx, device.storeId as StoreId | null, '解绑该门店设备');
          const cleanup = await desktopRepository.revokeDeviceAndCleanup(
            tx,
            ctx.tenantId,
            deviceId,
            ctx.userId,
            now,
          );
          const wakeList: string[] = [];
          const committedList: Array<{ sessionId: string; lastSeq: number }> = [];
          const geoList: Array<{
            readonly tenantId: TenantId;
            readonly desktopExecutionId?: string;
            readonly probeResultId?: string;
            readonly terminalClass: 'CANCELLED' | 'RECONCILE_REQUIRED';
          }> = [];

          for (const item of cleanup.cancelledOffline) {
            if (isGeoDesktopActionCode(item.actionCode)) {
              geoList.push({
                tenantId: ctx.tenantId,
                desktopExecutionId: item.ledgerEntryId ?? item.id,
                probeResultId:
                  typeof item.argsJson?.['probeResultId'] === 'string'
                    ? (item.argsJson['probeResultId'] as string)
                    : undefined,
                terminalClass: 'CANCELLED',
              });
            }
            if (item.ledgerEntryId) {
              const sig = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
                signalKey: SignalKeys.exec(item.ledgerEntryId as AgentLedgerEntryId),
                idempotencyKey: `device_unbound:${item.id}`,
                targetStatus: 'FAILED',
                resultJson: { ok: false, errorCode: 'DEVICE_UNBOUND', output: '设备已解绑，待领任务自动取消' },
                now,
              });
              if (sig.shouldPublishWake && sig.turnId) wakeList.push(sig.turnId);
            }
          }
          for (const item of cleanup.inFlightReconcile) {
            if (isGeoDesktopActionCode(item.actionCode)) {
              geoList.push({
                tenantId: ctx.tenantId,
                desktopExecutionId: item.ledgerEntryId ?? item.id,
                probeResultId:
                  typeof item.argsJson?.['probeResultId'] === 'string'
                    ? (item.argsJson['probeResultId'] as string)
                    : undefined,
                terminalClass: 'RECONCILE_REQUIRED',
              });
            }
            if (item.turnId && item.ledgerEntryId) {
              const downgraded = await downgradeHandsEntryToReconcileInTx(
                tx,
                ctx.tenantId,
                item.turnId as AgentTurnId,
                item.ledgerEntryId as AgentLedgerEntryId,
                now,
                { reason: 'DEVICE_UNBOUND_IN_FLIGHT', summary: '任务执行期间设备被解绑，请人工核实平台状态' },
              );
              if (downgraded) committedList.push(downgraded);
            }
          }
          return {
            cancelledCount: cleanup.cancelledOffline.length,
            reconcileCount: cleanup.inFlightReconcile.length,
            wakes: wakeList,
            committed: committedList,
            geoSettledItems: geoList,
          };
        },
      );

      if (geoSettledItems.length > 0 && deps.enqueueGeoDesktopSettled) {
        await Promise.allSettled(geoSettledItems.map((p) => deps.enqueueGeoDesktopSettled!(p)));
      }

      // 事务提交后先写 120s 撤销黑名单，再原子 GET+DEL 读取最新在线路由（防事务期间重连至新实例漏踢）
      await deps.redis.set(RedisKeys.desktopRevoked(ctx.tenantId, deviceId), '1', 'EX', REVOKED_BLACKLIST_TTL_SEC);
      const latestRouteRaw = (await deps.redis.eval(GETDEL_ONLINE_LUA, 1, onlineKey)) as string | null;
      const latestRoute = safeParseJson<{ instanceId?: string }>(latestRouteRaw);
      if (latestRoute?.instanceId) {
        await deps.redis
          .publish(
            RedisKeys.desktopInstanceChannel(latestRoute.instanceId),
            JSON.stringify({ kind: 'KICK', tenantId: ctx.tenantId, deviceId }),
          )
          .catch((err) => {
            deps.logger.warn({ err, tenantId: ctx.tenantId, deviceId }, '发布桌面端 KICK 强踢信号失败');
          });
      }

      if (committed.length > 0) {
        const res = await Promise.allSettled(
          committed.map((s) =>
            deps.redis.publish(
              RedisKeys.agentSessionCommittedChannel(ctx.tenantId, s.sessionId as never),
              String(s.lastSeq),
            ),
          ),
        );
        const failed = res.filter((r) => r.status === 'rejected').length;
        if (failed > 0) {
          deps.logger.warn({ tenantId: ctx.tenantId, deviceId, failed }, '解绑后发布会话提交通知部分失败');
        }
      }
      if (wakes.length > 0) {
        const res = await Promise.allSettled(
          wakes.map((t) => deps.redis.publish(RedisKeys.agentTurnWakeChannel(), t)),
        );
        const failed = res.filter((r) => r.status === 'rejected').length;
        if (failed > 0) {
          deps.logger.warn({ tenantId: ctx.tenantId, deviceId, failed }, '解绑后发布 Turn 唤醒通知部分失败');
        }
      }

      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: ctx.userId, deviceId, cancelledCount, reconcileCount },
        '桌面设备已解绑并触发强踢',
      );
      return { ok: true, cancelledCount, reconcileCount };
    },

    async getBootstrap(device: AuthedDesktopDevice) {
      const quota = await loadQuotaReadOnly(device.tenantId);
      const { stores, slots, usedSlots } = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const [st, s, cnt] = await Promise.all([
          storeRepository.listByTenant(tx, device.tenantId),
          desktopRepository.listSlots(tx, device.tenantId, { deviceId: device.deviceId }),
          desktopRepository.countActiveSlots(tx, device.tenantId),
        ]);
        return { stores: st, slots: s, usedSlots: cnt };
      });
      return {
        deviceId: device.deviceId,
        tenantId: device.tenantId,
        stores: stores.map((st) => ({ id: st.id, name: st.name })),
        slotQuota: { used: usedSlots, limit: quota.maxSocialAccounts },
        slots: slots.map((s) => ({
          slotId: s.id,
          storeId: s.storeId,
          platform: s.platform,
          accountLabel: s.accountLabel,
          purpose: s.purpose,
          health: s.health,
          metadataVersion: s.metadataVersion,
        })),
      };
    },

    /** 端侧新建槽位：同事务 FOR UPDATE 锁租户行校验配额 + 校验门店归属 */
    async createSlotFromDevice(
      device: AuthedDesktopDevice,
      input: {
        readonly slotId?: DesktopSlotId;
        readonly platform: string;
        readonly accountLabel: string;
        readonly purpose?: string;
        readonly storeId?: StoreId | null;
      },
    ) {
      const targetStoreId = input.storeId !== undefined ? input.storeId : device.storeId;
      return withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, device.tenantId);
        if (!tenant) throw AppError.notFound('租户不存在');
        await assertStoreBelongsToTenant(tx, device.tenantId, targetStoreId);
        const quota = resolveDesktopEntitlements(tenant.entitlementsSnapshot);
        assertDesktopSubscriptionActive(quota);
        const used = await desktopRepository.countActiveSlots(tx, device.tenantId);
        if (used >= quota.maxSocialAccounts) {
          throw AppError.of({
            code: 'DESKTOP_QUOTA_EXCEEDED',
            httpStatus: 422,
            message: `当前套餐最多支持 ${quota.maxSocialAccounts} 个账号槽位`,
            meta: { used, limit: quota.maxSocialAccounts },
          });
        }
        return desktopRepository.insertSlot(tx, device.tenantId, {
          id: input.slotId ?? IdFactory.desktopSlot(),
          deviceId: device.deviceId,
          storeId: targetStoreId ?? null,
          platform: input.platform,
          accountLabel: input.accountLabel,
          purpose: input.purpose ?? 'GENERAL',
          health: 'LOGIN_EXPIRED',
          metadataVersion: 1,
        });
      });
    },

    async updateSlotFromDevice(
      device: AuthedDesktopDevice,
      slotId: DesktopSlotId,
      input: {
        readonly expectedVersion: number;
        readonly storeId?: StoreId | null;
        readonly accountLabel?: string;
        readonly purpose?: string;
        readonly health?: string;
      },
    ) {
      const updated = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
        const existing = await desktopRepository.findSlotById(tx, device.tenantId, slotId);
        if (!existing || existing.deviceId !== device.deviceId) {
          throw AppError.notFound('账号槽位不存在');
        }
        if (input.storeId !== undefined) {
          await assertStoreBelongsToTenant(tx, device.tenantId, input.storeId);
        }
        const row = await desktopRepository.updateSlotWithVersion(
          tx,
          device.tenantId,
          slotId,
          input.expectedVersion,
          {
            ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
            ...(input.accountLabel !== undefined ? { accountLabel: input.accountLabel } : {}),
            ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
            ...(input.health !== undefined ? { health: input.health, lastHealthAt: new Date() } : {}),
          },
        );
        if (!row) {
          return { conflict: true as const, latest: existing };
        }
        return { conflict: false as const, slot: row };
      });
      if (updated.conflict) {
        throw AppError.of({
          code: 'RESOURCE_CONFLICT',
          httpStatus: 409,
          message: '槽位元信息已被云端更新，请先同步最新版本',
          meta: { latest: updated.latest },
        });
      }
      return updated.slot;
    },

    async updateSlotFromMerchant(
      ctx: TenantContext,
      slotId: DesktopSlotId,
      input: { readonly storeId?: StoreId | null; readonly purpose?: string },
    ) {
      assertPermission(ctx, 'desktop.bind');
      const row = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await desktopRepository.findSlotById(tx, ctx.tenantId, slotId);
        if (!existing) throw AppError.notFound('账号槽位不存在');
        assertMerchantStoreWritable(ctx, existing.storeId as StoreId | null, '修改原门店槽位');
        if (input.storeId !== undefined) {
          assertMerchantStoreWritable(ctx, input.storeId, '变更槽位目标门店');
          await assertStoreBelongsToTenant(tx, ctx.tenantId, input.storeId);
        }
        const next = await desktopRepository.updateSlotWithVersion(
          tx,
          ctx.tenantId,
          slotId,
          existing.metadataVersion,
          {
            ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
            ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
          },
        );
        if (!next) throw AppError.conflict('槽位正在被更新，请重试');
        return next;
      });
      const onlineRaw = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, row.deviceId));
      const route = safeParseJson<{ instanceId?: string }>(onlineRaw);
      if (route?.instanceId) {
        await deps.redis
          .publish(
            RedisKeys.desktopInstanceChannel(route.instanceId),
            JSON.stringify({
              kind: 'SLOT_SYNC',
              tenantId: ctx.tenantId,
              deviceId: row.deviceId,
              payload: {
                slotId: row.id,
                storeId: row.storeId,
                purpose: row.purpose,
                metadataVersion: row.metadataVersion,
              },
            }),
          )
          .catch((err) => {
            deps.logger.warn({ err, tenantId: ctx.tenantId, slotId }, '发布槽位同步事件失败');
          });
      }
      return row;
    },

    async deleteSlotFromMerchant(ctx: TenantContext, slotId: DesktopSlotId) {
      assertPermission(ctx, 'desktop.bind');
      const deleted = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await desktopRepository.findSlotById(tx, ctx.tenantId, slotId);
        if (!existing) throw AppError.notFound('账号槽位不存在');
        assertMerchantStoreWritable(ctx, existing.storeId as StoreId | null, '删除该门店账号槽位');
        const ok = await desktopRepository.softDeleteSlot(
          tx,
          ctx.tenantId,
          existing.deviceId as DesktopDeviceId,
          slotId,
        );
        if (!ok) throw AppError.notFound('账号槽位不存在');
        return existing;
      });
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: ctx.userId, slotId, deviceId: deleted.deviceId },
        '商家端已删除账号槽位',
      );
      return { ok: true, slotId };
    },

    async deleteSlotFromDevice(device: AuthedDesktopDevice, slotId: DesktopSlotId) {
      const ok = await withTenantTransaction(deps.db, device.tenantId, (tx) =>
        desktopRepository.softDeleteSlot(tx, device.tenantId, device.deviceId, slotId),
      );
      if (!ok) throw AppError.notFound('账号槽位不存在');
      return { ok: true };
    },
  };
}

export type DesktopService = ReturnType<typeof createDesktopService>;
