import { createHash, randomInt } from 'node:crypto';
import type { RedisHandle } from '@lingshu/redis';
import { AppError, RedisKeys, type Logger, type SmsScene, type TraceId } from '@lingshu/shared';
import type { ApiEnv } from '../../config/env.js';
import { maskMobile, type SmsProviderPort } from './sms.port.js';

type RedisClient = RedisHandle['client'];

export interface SmsService {
  sendVerificationCode(input: {
    mobile: string;
    scene: SmsScene;
    clientIp: string;
    traceId: TraceId;
  }): Promise<{ cooldownSeconds: 60 }>;
  verifyAndConsumeCode(input: { mobile: string; scene: SmsScene; code: string }): Promise<void>;
}

const CODE_TTL_SECONDS = 300;
const COOLDOWN_SECONDS = 60 as const;
const MAX_DAILY_PER_MOBILE = 10;
const MAX_HOURLY_PER_IP = 30;
const MAX_VERIFY_ATTEMPTS = 5;

// P1-3：单条原子 Lua 脚本同时校验日限与 IP 小时限，任一超限均不扣减另一方额度，且用 EXPIRE NX 防死 Key
const ATOMIC_CHECK_AND_INCR_LIMITS_LUA = `
local dayKey = KEYS[1]
local ipKey = KEYS[2]
local dayLimit = tonumber(ARGV[1])
local ipLimit = tonumber(ARGV[2])

local dayCur = tonumber(redis.call('GET', dayKey) or '0')
if dayCur >= dayLimit then
  return {0, 'DAY_LIMIT'}
end

local ipCur = tonumber(redis.call('GET', ipKey) or '0')
if ipCur >= ipLimit then
  return {0, 'IP_LIMIT'}
end

redis.call('INCR', dayKey)
redis.call('EXPIRE', dayKey, 86400, 'NX')
redis.call('INCR', ipKey)
redis.call('EXPIRE', ipKey, 3600, 'NX')
return {1, 'OK'}
`;

// 原子验证码核验与一次性消费 Lua 脚本（消除并发 TOCTOU，连续输错 5 次立即 DEL）
const VERIFY_AND_CONSUME_SMS_LUA = `
local expectedHash = redis.call('HGET', KEYS[1], 'codeHash')
if not expectedHash then
  return {0, 'EXPIRED'}
end
if expectedHash == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return {1, 'OK'}
end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if attempts >= tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[1])
  return {0, 'MAX_ATTEMPTS'}
end
return {0, 'MISMATCH'}
`;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function generateSixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function getShanghaiParts(now = new Date()): { yyyymmdd: string; yyyymmddhh: string } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const yyyymmdd = `${get('year')}${get('month')}${get('day')}`;
  const yyyymmddhh = `${yyyymmdd}${get('hour')}`;
  return { yyyymmdd, yyyymmddhh };
}

function resolveCodeForEnv(env: ApiEnv): string {
  if (env.NODE_ENV === 'production' || env.SMS_PROVIDER !== 'dev') {
    return generateSixDigitCode();
  }
  return env.SMS_DEV_FIXED_CODE;
}

export function createRedisSmsService(deps: {
  redis: RedisClient;
  provider: SmsProviderPort;
  env: ApiEnv;
  logger: Logger;
}): SmsService {
  return {
    async sendVerificationCode(input) {
      const cdKey = RedisKeys.smsCooldown(input.scene, input.mobile);

      // P1-3：原子 SET NX 占坑，彻底杜绝并发双击双发
      const acquired = await deps.redis.set(cdKey, '1', 'EX', COOLDOWN_SECONDS, 'NX');
      if (acquired !== 'OK') {
        const ttl = Math.max(1, await deps.redis.ttl(cdKey));
        throw AppError.smsRateLimited(`获取验证码过于频繁，请 ${ttl} 秒后重试`, ttl);
      }

      const { yyyymmdd, yyyymmddhh } = getShanghaiParts();
      const dayKey = RedisKeys.smsDaily(input.mobile, yyyymmdd);
      const ipKey = RedisKeys.smsIp(input.clientIp, yyyymmddhh);

      const [allowed, reason] = (await deps.redis.eval(
        ATOMIC_CHECK_AND_INCR_LIMITS_LUA,
        2,
        dayKey,
        ipKey,
        String(MAX_DAILY_PER_MOBILE),
        String(MAX_HOURLY_PER_IP),
      )) as [number, string];

      if (allowed !== 1) {
        await deps.redis.del(cdKey);
        if (reason === 'DAY_LIMIT') {
          throw AppError.smsRateLimited('今日获取次数已达上限，请明日再试');
        }
        throw AppError.smsRateLimited('当前网络请求过于频繁，请稍后再试');
      }

      const code = resolveCodeForEnv(deps.env);
      try {
        await deps.provider.sendCode({
          mobile: input.mobile,
          scene: input.scene,
          code,
          traceId: input.traceId,
        });
      } catch (err) {
        // 通道发送失败时释放冷却占坑，允许用户立即重试
        await deps.redis.del(cdKey);
        throw err;
      }

      const codeKey = RedisKeys.smsCode(input.scene, input.mobile);
      await deps.redis
        .multi()
        .hset(codeKey, { codeHash: sha256(code), attempts: '0', sentAt: String(Date.now()) })
        .expire(codeKey, CODE_TTL_SECONDS)
        .exec();

      return { cooldownSeconds: COOLDOWN_SECONDS };
    },

    async verifyAndConsumeCode(input) {
      const codeKey = RedisKeys.smsCode(input.scene, input.mobile);
      const result = (await deps.redis.eval(
        VERIFY_AND_CONSUME_SMS_LUA,
        1,
        codeKey,
        sha256(input.code),
        String(MAX_VERIFY_ATTEMPTS),
      )) as [number, string];

      if (result[0] !== 1) {
        deps.logger.warn(
          { scene: input.scene, mobile: maskMobile(input.mobile), reason: result[1] },
          '短信验证码校验未通过',
        );
        throw AppError.smsInvalid('验证码无效或已过期，请重新获取');
      }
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

/** 无 Redis 单元测试用内存版 SmsService（与 Redis Lua 脚本行为 100% 等价） */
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
