import { randomBytes } from 'node:crypto';
import type { RedisHandle } from '@lingshu/redis';
import {
  RedisKeys,
  type SessionScope,
  type StoreId,
  type TenantId,
  type UserId,
  type UserRole,
} from '@lingshu/shared';

type RedisClient = RedisHandle['client'];

export interface SessionRecord {
  readonly sid: string;
  readonly scope: SessionScope;
  readonly userId: UserId;
  readonly tenantId: TenantId;
  readonly role: UserRole;
  readonly storeId?: StoreId;
  readonly createdAt: number;
  readonly lastActiveAt: number;
  readonly cookieRefreshedAt: number;
}

export interface SessionTouchResult {
  readonly session: SessionRecord;
  readonly shouldRefreshCookie: boolean;
}

export const SESSION_TTL_SECONDS: Record<SessionScope, number> = {
  merchant: 7 * 24 * 3600,
  admin: 24 * 3600,
};

export const MAX_CONCURRENT_SESSIONS = 5;

/** 浏览器 Cookie Max-Age 节流续期阈值：超过 TTL 的 1/4 即随响应刷新 Set-Cookie（P1-1） */
export function getCookieRefreshIntervalMs(scope: SessionScope): number {
  return Math.floor((SESSION_TTL_SECONDS[scope] * 1000) / 4);
}

export interface SessionStorePort {
  createSession(
    input: Omit<SessionRecord, 'sid' | 'createdAt' | 'lastActiveAt' | 'cookieRefreshedAt'>,
  ): Promise<SessionRecord>;
  getAndTouch(scope: SessionScope, sid: string): Promise<SessionTouchResult | null>;
  revokeSession(scope: SessionScope, sid: string): Promise<boolean>;
  revokeUserSessions(scope: SessionScope, userId: UserId): Promise<number>;
  revokeUsersSessions(scope: SessionScope, userIds: readonly UserId[]): Promise<number>;
}

const CREATE_SESSION_LUA = `
local sessionKey = KEYS[1]
local userSetKey = KEYS[2]
local sid = ARGV[1]
local payload = ARGV[2]
local ttl = tonumber(ARGV[3])
local maxSessions = tonumber(ARGV[4])
local keyPrefix = ARGV[5]

local existing = redis.call('ZRANGE', userSetKey, 0, -1)
for _, oldSid in ipairs(existing) do
  if redis.call('EXISTS', keyPrefix .. oldSid) == 0 then
    redis.call('ZREM', userSetKey, oldSid)
  end
end

local t = redis.call('TIME')
local score = tonumber(t[1]) * 1000000 + tonumber(t[2])

redis.call('SET', sessionKey, payload, 'EX', ttl)
redis.call('ZADD', userSetKey, score, sid)
redis.call('EXPIRE', userSetKey, ttl)

local total = redis.call('ZCARD', userSetKey)
if total > maxSessions then
  local overflow = total - maxSessions
  local evicted = redis.call('ZRANGE', userSetKey, 0, overflow - 1)
  for _, evSid in ipairs(evicted) do
    redis.call('ZREM', userSetKey, evSid)
    redis.call('DEL', keyPrefix .. evSid)
  end
end

return 1
`;

const GET_AND_TOUCH_SESSION_LUA = `
local sessionKey = KEYS[1]
local userSetKey = KEYS[2]
local sid = ARGV[1]
local nowMs = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local refreshIntervalMs = tonumber(ARGV[4])

local raw = redis.call('GET', sessionKey)
if not raw then
  return nil
end

local inIndex = redis.call('ZSCORE', userSetKey, sid)
if not inIndex then
  redis.call('DEL', sessionKey)
  return nil
end

local obj = cjson.decode(raw)
obj['lastActiveAt'] = nowMs
local lastCookieAt = tonumber(obj['cookieRefreshedAt'] or obj['createdAt'] or 0)
local shouldRefresh = 0
if (nowMs - lastCookieAt) >= refreshIntervalMs then
  obj['cookieRefreshedAt'] = nowMs
  shouldRefresh = 1
end

local updated = cjson.encode(obj)
local setOk = redis.call('SET', sessionKey, updated, 'EX', ttl, 'XX')
if not setOk then
  return nil
end
redis.call('EXPIRE', userSetKey, ttl)
return { updated, shouldRefresh }
`;

export function createRedisSessionStore(redis: RedisClient): SessionStorePort {
  return {
    async createSession(input) {
      const sid = randomBytes(32).toString('base64url');
      const now = Date.now();
      const ttl = SESSION_TTL_SECONDS[input.scope];
      const record: SessionRecord = {
        ...input,
        sid,
        createdAt: now,
        lastActiveAt: now,
        cookieRefreshedAt: now,
      };

      const sessionKey = RedisKeys.scopedSession(input.scope, sid);
      const userSetKey = RedisKeys.userSessions(input.scope, input.userId);
      const keyPrefix = RedisKeys.scopedSession(input.scope, '');

      await redis.eval(
        CREATE_SESSION_LUA,
        2,
        sessionKey,
        userSetKey,
        sid,
        JSON.stringify(record),
        String(ttl),
        String(MAX_CONCURRENT_SESSIONS),
        keyPrefix,
      );

      return record;
    },

    async getAndTouch(scope, sid) {
      const sessionKey = RedisKeys.scopedSession(scope, sid);
      const peekRaw = await redis.get(sessionKey);
      if (!peekRaw) return null;

      let parsedPeek: SessionRecord;
      try {
        parsedPeek = JSON.parse(peekRaw) as SessionRecord;
      } catch {
        return null;
      }

      const userSetKey = RedisKeys.userSessions(scope, parsedPeek.userId);
      const ttl = SESSION_TTL_SECONDS[scope];
      const refreshIntervalMs = getCookieRefreshIntervalMs(scope);

      const res = (await redis.eval(
        GET_AND_TOUCH_SESSION_LUA,
        2,
        sessionKey,
        userSetKey,
        sid,
        String(Date.now()),
        String(ttl),
        String(refreshIntervalMs),
      )) as [string, number] | null;

      if (!res || !res[0]) return null;
      return {
        session: JSON.parse(res[0]) as SessionRecord,
        shouldRefreshCookie: res[1] === 1,
      };
    },

    async revokeSession(scope, sid) {
      const sessionKey = RedisKeys.scopedSession(scope, sid);
      const raw = await redis.get(sessionKey);
      if (!raw) return false;

      const parsed = JSON.parse(raw) as SessionRecord;
      const userSetKey = RedisKeys.userSessions(scope, parsed.userId);

      await redis.multi().del(sessionKey).zrem(userSetKey, sid).exec();
      if ((await redis.zcard(userSetKey)) === 0) {
        await redis.del(userSetKey);
      }
      return true;
    },

    async revokeUserSessions(scope, userId) {
      const userSetKey = RedisKeys.userSessions(scope, userId);
      const sids = await redis.zrange(userSetKey, 0, -1);
      if (sids.length === 0) {
        await redis.del(userSetKey);
        return 0;
      }

      const pipeline = redis.multi();
      for (const sid of sids) {
        pipeline.del(RedisKeys.scopedSession(scope, sid));
      }
      pipeline.del(userSetKey);
      await pipeline.exec();
      return sids.length;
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

interface MemorySessionEntry {
  record: SessionRecord;
  expiresAt: number;
}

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
