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
