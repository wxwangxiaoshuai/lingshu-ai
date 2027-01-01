import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  AppError,
  RedisKeys,
  type Logger,
  type SessionScope,
  type UserId,
} from '@lingshu/shared';
import type { ApiEnv } from '../../src/config/env.js';
import {
  getCookieRefreshIntervalMs,
  MAX_CONCURRENT_SESSIONS,
  SESSION_TTL_SECONDS,
  type SessionRecord,
  type SessionStorePort,
} from '../../src/infra/session/session.store.js';
import { maskMobile, type SmsProviderPort } from '../../src/infra/sms/sms.port.js';
import type { SmsService } from '../../src/infra/sms/sms.service.js';
import type { OrderSyncThrottlePort } from '@lingshu/core-domains/order';

interface MemorySessionEntry {
  record: SessionRecord;
  expiresAt: number;
}

/** 测试专用内存 Session Store（严禁在生产源码目录引用） */
export function createInMemorySessionStore(nowFn: () => number = () => Date.now()): SessionStorePort {
  const sessions = new Map<string, MemorySessionEntry>();
  const userIndex = new Map<string, string[]>();
  let seq = 0;

  function pruneUserIndex(scope: SessionScope, userId: UserId, now: number): string[] {
    const idxKey = RedisKeys.userSessions(scope, userId);
    const list = userIndex.get(idxKey) ?? [];
    const alive = list.filter((sid) => {
      const entry = sessions.get(RedisKeys.scopedSession(scope, sid));
      if (!entry || entry.expiresAt <= now) {
        sessions.delete(RedisKeys.scopedSession(scope, sid));
        return false;
      }
      return true;
    });
    if (alive.length === 0) {
      userIndex.delete(idxKey);
    } else {
      userIndex.set(idxKey, alive);
    }
    return alive;
  }

  return {
    async createSession(input) {
      const sid = randomBytes(32).toString('base64url');
      const now = nowFn() + seq++;
      const ttlMs = SESSION_TTL_SECONDS[input.scope] * 1000;
      const record: SessionRecord = {
        ...input,
        sid,
        createdAt: now,
        lastActiveAt: now,
        cookieRefreshedAt: now,
      };

      const alive = pruneUserIndex(input.scope, input.userId, now);
      sessions.set(RedisKeys.scopedSession(input.scope, sid), {
        record,
        expiresAt: now + ttlMs,
      });
      alive.push(sid);

      while (alive.length > MAX_CONCURRENT_SESSIONS) {
        const evicted = alive.shift();
        if (evicted) {
          sessions.delete(RedisKeys.scopedSession(input.scope, evicted));
        }
      }
      userIndex.set(RedisKeys.userSessions(input.scope, input.userId), alive);
      return record;
    },

    async exists(scope, sid) {
      const now = nowFn();
      const key = RedisKeys.scopedSession(scope, sid);
      const entry = sessions.get(key);
      if (!entry || entry.expiresAt <= now) return false;
      const idxKey = RedisKeys.userSessions(scope, entry.record.userId);
      return (userIndex.get(idxKey) ?? []).includes(sid);
    },

    async getAndTouch(scope, sid) {
      const now = nowFn();
      const key = RedisKeys.scopedSession(scope, sid);
      const entry = sessions.get(key);
      if (!entry || entry.expiresAt <= now) {
        sessions.delete(key);
        return null;
      }
      const idxKey = RedisKeys.userSessions(scope, entry.record.userId);
      if (!(userIndex.get(idxKey) ?? []).includes(sid)) {
        sessions.delete(key);
        return null;
      }

      const ttlMs = SESSION_TTL_SECONDS[scope] * 1000;
      const shouldRefreshCookie = now - entry.record.cookieRefreshedAt >= getCookieRefreshIntervalMs(scope);
      const updated: SessionRecord = {
        ...entry.record,
        lastActiveAt: now,
        cookieRefreshedAt: shouldRefreshCookie ? now : entry.record.cookieRefreshedAt,
      };
      sessions.set(key, { record: updated, expiresAt: now + ttlMs });
      return { session: updated, shouldRefreshCookie };
    },

    async revokeSession(scope, sid) {
      const key = RedisKeys.scopedSession(scope, sid);
      const entry = sessions.get(key);
      if (!entry) return false;
      sessions.delete(key);
      const idxKey = RedisKeys.userSessions(scope, entry.record.userId);
      const next = (userIndex.get(idxKey) ?? []).filter((s) => s !== sid);
      if (next.length === 0) userIndex.delete(idxKey);
      else userIndex.set(idxKey, next);
      return true;
    },

    async revokeUserSessions(scope, userId) {
      const idxKey = RedisKeys.userSessions(scope, userId);
      const sids = userIndex.get(idxKey) ?? [];
      let count = 0;
      for (const sid of sids) {
        if (sessions.delete(RedisKeys.scopedSession(scope, sid))) {
          count += 1;
        }
      }
      userIndex.delete(idxKey);
      return count;
    },

    async revokeUsersSessions(scope, userIds) {
      let total = 0;
      for (const userId of userIds) {
        total += await this.revokeUserSessions(scope, userId);
      }
      return total;
    },
  };
}

interface MemoryCodeEntry {
  codeHash: string;
  attempts: number;
  expiresAt: number;
}

interface MemoryCounterEntry {
  count: number;
  expiresAt: number;
}

const CODE_TTL_SECONDS = 300;
const COOLDOWN_SECONDS = 60 as const;
const MAX_DAILY_PER_MOBILE = 10;
const MAX_HOURLY_PER_IP = 30;
const MAX_VERIFY_ATTEMPTS = 5;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function getShanghaiParts(date: Date): { yyyymmdd: string; yyyymmddhh: string } {
  const shanghai = new Date(date.getTime() + 8 * 3600 * 1000);
  const yyyy = shanghai.getUTCFullYear();
  const mm = String(shanghai.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shanghai.getUTCDate()).padStart(2, '0');
  const hh = String(shanghai.getUTCHours()).padStart(2, '0');
  return { yyyymmdd: `${yyyy}${mm}${dd}`, yyyymmddhh: `${yyyy}${mm}${dd}${hh}` };
}

function resolveCodeForEnv(env: ApiEnv): string {
  if (env.NODE_ENV === 'production' || env.SMS_PROVIDER === 'aliyun') {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }
  return env.SMS_DEV_FIXED_CODE;
}

/** 测试专用内存 SMS 验证码服务（严禁在生产源码目录引用） */
export function createInMemorySmsService(deps: {
  provider: SmsProviderPort;
  env: ApiEnv;
  logger: Logger;
  now?: () => number;
}): SmsService {
  const nowFn = deps.now ?? (() => Date.now());
  const codes = new Map<string, MemoryCodeEntry>();
  const cooldowns = new Map<string, number>();
  const dailyCounts = new Map<string, MemoryCounterEntry>();
  const ipCounts = new Map<string, MemoryCounterEntry>();

  return {
    async sendVerificationCode(input) {
      const now = nowFn();
      const cdKey = RedisKeys.smsCooldown(input.scene, input.mobile);
      const cdUntil = cooldowns.get(cdKey);
      if (cdUntil && cdUntil > now) {
        const remaining = Math.ceil((cdUntil - now) / 1000);
        throw AppError.smsRateLimited(`获取验证码过于频繁，请 ${remaining} 秒后重试`, remaining);
      }

      const { yyyymmdd, yyyymmddhh } = getShanghaiParts(new Date(now));
      const dayKey = RedisKeys.smsDaily(input.mobile, yyyymmdd);
      const prevDay = dailyCounts.get(dayKey);
      const curDayCount = prevDay && prevDay.expiresAt > now ? prevDay.count : 0;
      if (curDayCount >= MAX_DAILY_PER_MOBILE) {
        throw AppError.smsRateLimited('今日获取次数已达上限，请明日再试');
      }

      const ipKey = RedisKeys.smsIp(input.clientIp, yyyymmddhh);
      const prevIp = ipCounts.get(ipKey);
      const curIpCount = prevIp && prevIp.expiresAt > now ? prevIp.count : 0;
      if (curIpCount >= MAX_HOURLY_PER_IP) {
        throw AppError.smsRateLimited('当前网络请求过于频繁，请稍后再试');
      }

      cooldowns.set(cdKey, now + COOLDOWN_SECONDS * 1000);
      const code = resolveCodeForEnv(deps.env);
      try {
        await deps.provider.sendCode({
          mobile: input.mobile,
          scene: input.scene,
          code,
          traceId: input.traceId,
        });
      } catch (err) {
        cooldowns.delete(cdKey);
        throw err;
      }

      dailyCounts.set(dayKey, {
        count: curDayCount + 1,
        expiresAt: prevDay && prevDay.expiresAt > now ? prevDay.expiresAt : now + 86_400_000,
      });
      ipCounts.set(ipKey, {
        count: curIpCount + 1,
        expiresAt: prevIp && prevIp.expiresAt > now ? prevIp.expiresAt : now + 3_600_000,
      });

      const codeKey = RedisKeys.smsCode(input.scene, input.mobile);
      codes.set(codeKey, {
        codeHash: sha256(code),
        attempts: 0,
        expiresAt: now + CODE_TTL_SECONDS * 1000,
      });

      return { cooldownSeconds: COOLDOWN_SECONDS };
    },

    async verifyAndConsumeCode(input) {
      const now = nowFn();
      const codeKey = RedisKeys.smsCode(input.scene, input.mobile);
      const entry = codes.get(codeKey);
      if (!entry || entry.expiresAt <= now) {
        codes.delete(codeKey);
        throw AppError.smsInvalid('验证码无效或已过期，请重新获取');
      }

      if (entry.codeHash === sha256(input.code)) {
        codes.delete(codeKey);
        return;
      }

      entry.attempts += 1;
      if (entry.attempts >= MAX_VERIFY_ATTEMPTS) {
        codes.delete(codeKey);
      }
      deps.logger.warn(
        { scene: input.scene, mobile: maskMobile(input.mobile), attempts: entry.attempts },
        '短信验证码校验未通过',
      );
      throw AppError.smsInvalid('验证码无效或已过期，请重新获取');
    },
  };
}

/** 测试专用内存主动查单节流器（严禁在生产源码目录引用） */
export function createInMemoryOrderSyncThrottle(): OrderSyncThrottlePort {
  const expiries = new Map<string, number>();
  return {
    async tryAcquire(tenantId, orderId, windowMs) {
      if (windowMs <= 0) return true;
      const key = RedisKeys.tenant(tenantId, 'order_sync_cd', orderId);
      const now = Date.now();
      const exp = expiries.get(key);
      if (exp && exp > now) return false;
      expiries.set(key, now + windowMs);
      return true;
    },
  };
}
