import { z } from 'zod';
import { isValidWecomWebhookUrl } from '@lingshu/shared';

const DEV_COOKIE_SECRET = 'lingshu-dev-cookie-secret-change-me';
const DEV_KYB_ID_HASH_SALT = 'lingshu-dev-kyb-id-hash-salt';
const DEV_HUIYAN_REDIRECT_URL = 'http://merchant.localhost:5173/settings/kyb/face-callback';
const DEV_MODEL_CREDENTIAL_SECRET = 'lingshu-dev-model-credential-secret-32chars!';
const DEV_AGENT_INTERNAL_TOKEN = 'dev-agent-internal-token-32-chars-min';

/** 启动期环境变量强校验（Fail-Fast）：缺项、生产环境使用默认密钥或生产误配 mock/dev 直接阻断启动 */
export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
    API_HOST: z.string().default('0.0.0.0'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    GEO_PUBLIC_BASE_URL: z.string().trim().url().default('http://localhost:3010'),
    GEO_PUBLIC_PORT: z.coerce.number().int().min(0).max(65535).default(3010),
    GEO_LEAD_API_BASE_URL: z.string().trim().url().optional(),
    COOKIE_SECRET: z.string().min(16).default(DEV_COOKIE_SECRET),
    COOKIE_SECURE: z.preprocess(
      (val) => (val === 'true' || val === true ? true : val === 'false' || val === false ? false : undefined),
      z.boolean().optional(),
    ),
    CORS_ALLOWED_ORIGINS: z.string().optional(),
    DATABASE_URL: z.string().optional(),
    REDIS_URL: z.string().optional(),
    STORAGE_PROVIDER: z.enum(['tencent_cos']).default('tencent_cos'),
    TENCENT_COS_MODE: z.enum(['mock', 'prod']).default('mock'),
    TENCENT_COS_SECRET_ID: z.string().optional(),
    TENCENT_COS_SECRET_KEY: z.string().optional(),
    TENCENT_COS_BUCKET: z.string().optional(),
    TENCENT_COS_REGION: z.string().optional(),
    TENCENT_COS_ENDPOINT: z.string().optional(),
    KYB_ENTERPRISE_PROVIDER: z.enum(['aliyun_four_factor_v2']).default('aliyun_four_factor_v2'),
    KYB_ENTERPRISE_MODE: z.enum(['mock', 'prod']).default('mock'),
    ALIYUN_KYB_APPCODE: z.string().optional(),
    ALIYUN_KYB_ENDPOINT: z.string().optional(),
    KYB_FACE_PROVIDER: z.enum(['tencent_huiyan']).default('tencent_huiyan'),
    KYB_FACE_MODE: z.enum(['mock', 'prod']).default('mock'),
    TENCENT_HUIYAN_SECRET_ID: z.string().optional(),
    TENCENT_HUIYAN_SECRET_KEY: z.string().optional(),
    TENCENT_HUIYAN_RULE_ID: z.string().optional(),
    TENCENT_HUIYAN_REGION: z.string().default('ap-guangzhou'),
    TENCENT_HUIYAN_REDIRECT_URL: z.string().default(DEV_HUIYAN_REDIRECT_URL),
    KYB_ID_HASH_SALT: z.string().min(16).default(DEV_KYB_ID_HASH_SALT),
    SMS_PROVIDER: z.enum(['dev', 'aliyun']).default('dev'),
    SMS_DEV_FIXED_CODE: z
      .string()
      .regex(/^\d{6}$/, 'SMS_DEV_FIXED_CODE 必须为 6 位数字')
      .default('123456'),
    ALIYUN_SMS_ACCESS_KEY_ID: z.string().optional(),
    ALIYUN_SMS_ACCESS_KEY_SECRET: z.string().optional(),
    ALIYUN_SMS_SIGN_NAME: z.string().optional(),
    ALIYUN_SMS_TEMPLATE_CODE: z.string().optional(),
    ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED: z.string().optional(),
    ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET: z.string().optional(),
    ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED: z.string().optional(),
    WECHAT_PAY_MODE: z.enum(['mock', 'prod']).default('mock'),
    WECHAT_PAY_MCH_ID: z.string().optional(),
    WECHAT_PAY_APP_ID: z.string().optional(),
    WECHAT_PAY_SERIAL_NO: z.string().optional(),
    WECHAT_PAY_PRIVATE_KEY: z.string().optional(),
    WECHAT_PAY_API_V3_KEY: z.string().optional(),
    WECHAT_PAY_PLATFORM_PUBLIC_KEY: z.string().optional(),
    WECHAT_PAY_NOTIFY_URL: z.string().optional(),
    WECHAT_PAY_REFUND_NOTIFY_URL: z.string().optional(),
    ORDER_SYNC_THROTTLE_MS: z.coerce.number().int().min(0).default(5000),
    CREDIT_REDIS_AVAIL_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).optional(),
    CREDIT_MAX_ACTIVE_HOLDS_PER_TENANT: z.coerce.number().int().min(1).optional(),
    CREDIT_MAX_SINGLE_HOLD_POINTS: z.coerce.number().int().min(1).optional(),
    CREDIT_LOW_BALANCE_THRESHOLD_POINTS: z.coerce.number().int().min(0).optional(),
    MODEL_CREDENTIAL_SECRET: z.string().min(16).default(DEV_MODEL_CREDENTIAL_SECRET),
    MODEL_RUNTIME_L1_TTL_MS: z.coerce.number().int().min(500).max(60_000).default(5000),
    MODEL_RUNTIME_WEBHOOK_BASE_URL: z.string().trim().optional(),
    MODEL_OPEN_CATALOG_URL: z.string().trim().url().default('https://models.dev/api.json'),
    MODEL_OPEN_CATALOG_MIRROR_URL: z.string().trim().optional(),
    AGENT_WORKER_INTERNAL_URL: z.string().url().default('http://127.0.0.1:4102'),
    AGENT_INTERNAL_TOKEN: z.string().min(16).default(DEV_AGENT_INTERNAL_TOKEN),
    AGENT_API_MAX_SSE_CONNECTIONS: z.coerce.number().int().min(1).max(100_000).default(1000),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().trim().url().optional(),
    OTEL_SERVICE_NAME: z.string().trim().min(1).optional(),
    WECOM_SIDEBAR_CNAME_TARGET: z.string().trim().default('localhost'),
    WECOM_SIDEBAR_STATE_SECRET: z.string().trim().optional(),
    WECOM_PUBLIC_MEDIA_SECRET: z.string().trim().optional(),
    WECOM_PUBLIC_MEDIA_BASE_URL: z.string().trim().default('http://localhost:5173'),
    /** Fastify trustProxy 配置：'false'|'0' / 跳数正整数如 '1' / 逗号分隔可信网段；生产默认 1，非生产默认 false */
    API_TRUST_PROXY: z.string().trim().optional(),
    /** 企业微信运维群机器人 Webhook URL（可选；配置时强校验官方域名白名单） */
    OPS_ALERT_WECOM_WEBHOOK_URL: z.string().trim().optional(),
    OPS_ALERT_DEDUP_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    OPS_5XX_ALERT_THRESHOLD: z.coerce.number().int().min(1).max(1000).default(10),
    OPS_ALERT_ENV_LABEL: z.string().trim().min(1).optional(),
    RATE_LIMIT_ENABLED: z.preprocess(
      (val) => (val === 'true' || val === true || val === '1' ? true : val === 'false' || val === false || val === '0' ? false : undefined),
      z.boolean().optional(),
    ),
    /** 桌面执行端安装包与 latest.json 的 CDN/COS 公共基准地址 */
    DESKTOP_RELEASE_BASE_URL: z.string().trim().url().default('https://cdn.cyjhub.com/desktop-releases'),
    /** 桌面端版本清单在 Redis 中的短缓存秒数（防穿透且保证发版 1 分钟内生效） */
    DESKTOP_RELEASE_CACHE_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  })
  .superRefine((data, ctx) => {
    // 任意 NODE_ENV 下只要配置 WECHAT_PAY_MODE=prod 即强制 fail-fast 校验全部 8 项凭证（严禁回退 mock）
    if (data.WECHAT_PAY_MODE === 'prod') {
      const requiredWechatFields: ReadonlyArray<{
        readonly key: keyof typeof data;
        readonly label: string;
      }> = [
        { key: 'WECHAT_PAY_MCH_ID', label: 'WECHAT_PAY_MCH_ID' },
        { key: 'WECHAT_PAY_APP_ID', label: 'WECHAT_PAY_APP_ID' },
        { key: 'WECHAT_PAY_SERIAL_NO', label: 'WECHAT_PAY_SERIAL_NO' },
        { key: 'WECHAT_PAY_PRIVATE_KEY', label: 'WECHAT_PAY_PRIVATE_KEY' },
        { key: 'WECHAT_PAY_API_V3_KEY', label: 'WECHAT_PAY_API_V3_KEY' },
        { key: 'WECHAT_PAY_PLATFORM_PUBLIC_KEY', label: 'WECHAT_PAY_PLATFORM_PUBLIC_KEY' },
        { key: 'WECHAT_PAY_NOTIFY_URL', label: 'WECHAT_PAY_NOTIFY_URL' },
        { key: 'WECHAT_PAY_REFUND_NOTIFY_URL', label: 'WECHAT_PAY_REFUND_NOTIFY_URL' },
      ];

      for (const field of requiredWechatFields) {
        const val = data[field.key];
        if (typeof val !== 'string' || val.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field.key],
            message: `WECHAT_PAY_MODE=prod 时必须配置 ${field.label}`,
          });
        }
      }

      const apiV3Key = data.WECHAT_PAY_API_V3_KEY?.trim();
      if (apiV3Key && Buffer.byteLength(apiV3Key, 'utf8') !== 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WECHAT_PAY_API_V3_KEY'],
          message: 'WECHAT_PAY_API_V3_KEY 必须为严格 32 字节密钥',
        });
      }

      const validateHttpsUrl = (key: 'WECHAT_PAY_NOTIFY_URL' | 'WECHAT_PAY_REFUND_NOTIFY_URL') => {
        const raw = data[key]?.trim();
        if (!raw) return;
        try {
          const parsed = new URL(raw);
          if (parsed.protocol !== 'https:') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [key],
              message: `${key} 必须为合法的 HTTPS URL`,
            });
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} 必须为合法的 HTTPS URL`,
          });
        }
      };

      validateHttpsUrl('WECHAT_PAY_NOTIFY_URL');
      validateHttpsUrl('WECHAT_PAY_REFUND_NOTIFY_URL');
    }

    const requireNonEmpty = (key: keyof typeof data, scopeLabel: string) => {
      const val = data[key];
      if (typeof val !== 'string' || val.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${scopeLabel} 时必须配置 ${String(key)}`,
        });
      }
    };

    // 任意 NODE_ENV 下只要启用对象存储或 KYB prod 模式，立即 Fail-Fast 强校验，严禁静默回退 mock
    if (data.TENCENT_COS_MODE === 'prod') {
      requireNonEmpty('TENCENT_COS_SECRET_ID', 'TENCENT_COS_MODE=prod');
      requireNonEmpty('TENCENT_COS_SECRET_KEY', 'TENCENT_COS_MODE=prod');
      requireNonEmpty('TENCENT_COS_BUCKET', 'TENCENT_COS_MODE=prod');
      requireNonEmpty('TENCENT_COS_REGION', 'TENCENT_COS_MODE=prod');
    }

    if (data.KYB_ENTERPRISE_MODE === 'prod') {
      requireNonEmpty('ALIYUN_KYB_APPCODE', 'KYB_ENTERPRISE_MODE=prod');
    }

    if (data.KYB_FACE_MODE === 'prod') {
      requireNonEmpty('TENCENT_HUIYAN_SECRET_ID', 'KYB_FACE_MODE=prod');
      requireNonEmpty('TENCENT_HUIYAN_SECRET_KEY', 'KYB_FACE_MODE=prod');
      requireNonEmpty('TENCENT_HUIYAN_RULE_ID', 'KYB_FACE_MODE=prod');
      const redirectRaw = data.TENCENT_HUIYAN_REDIRECT_URL?.trim();
      let validHttps = false;
      if (redirectRaw && redirectRaw !== DEV_HUIYAN_REDIRECT_URL) {
        try {
          validHttps = new URL(redirectRaw).protocol === 'https:';
        } catch {
          validHttps = false;
        }
      }
      if (!validHttps) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TENCENT_HUIYAN_REDIRECT_URL'],
          message: 'KYB_FACE_MODE=prod 时必须配置合法的 HTTPS TENCENT_HUIYAN_REDIRECT_URL',
        });
      }
    }

    if (data.OPS_ALERT_WECOM_WEBHOOK_URL && !isValidWecomWebhookUrl(data.OPS_ALERT_WECOM_WEBHOOK_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['OPS_ALERT_WECOM_WEBHOOK_URL'],
        message: 'OPS_ALERT_WECOM_WEBHOOK_URL 必须为合法的企业微信群机器人地址（https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...）',
      });
    }

    if (data.NODE_ENV !== 'production') return;

    // 生产环境强制校验 CORS_ALLOWED_ORIGINS 非空、合法且不含通配 * 或 localhost/127.0.0.1
    const corsOrigins = (data.CORS_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (corsOrigins.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_ALLOWED_ORIGINS'],
        message: '生产环境必须显式配置 CORS_ALLOWED_ORIGINS 白名单（如 https://merchant.cyjhub.com,https://admin.cyjhub.com）',
      });
    } else {
      for (const origin of corsOrigins) {
        if (origin === '*' || origin.includes('*')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CORS_ALLOWED_ORIGINS'],
            message: '生产环境 CORS_ALLOWED_ORIGINS 严禁包含通配符 *',
          });
          break;
        }
        try {
          const parsedOrigin = new URL(origin);
          if (
            (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') ||
            parsedOrigin.hostname === 'localhost' ||
            parsedOrigin.hostname === '127.0.0.1' ||
            parsedOrigin.hostname.endsWith('.localhost')
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['CORS_ALLOWED_ORIGINS'],
              message: `生产环境 CORS_ALLOWED_ORIGINS 严禁包含 localhost 或非法来源: ${origin}`,
            });
            break;
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CORS_ALLOWED_ORIGINS'],
            message: `生产环境 CORS_ALLOWED_ORIGINS 包含非法 URL: ${origin}`,
          });
          break;
        }
      }
    }

    if (!data.WECOM_SIDEBAR_STATE_SECRET || data.WECOM_SIDEBAR_STATE_SECRET.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WECOM_SIDEBAR_STATE_SECRET'],
        message: '生产环境必须配置不少于 32 位的 WECOM_SIDEBAR_STATE_SECRET',
      });
    }
    if (!data.WECOM_PUBLIC_MEDIA_SECRET || data.WECOM_PUBLIC_MEDIA_SECRET.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WECOM_PUBLIC_MEDIA_SECRET'],
        message: '生产环境必须配置不少于 32 位的 WECOM_PUBLIC_MEDIA_SECRET',
      });
    }

    if (data.KYB_ID_HASH_SALT === DEV_KYB_ID_HASH_SALT || data.KYB_ID_HASH_SALT.length < 16) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['KYB_ID_HASH_SALT'],
        message: '生产环境严禁使用默认或短于 16 位的 KYB_ID_HASH_SALT',
      });
    }

    if (data.COOKIE_SECRET === DEV_COOKIE_SECRET || data.COOKIE_SECRET.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECRET'],
        message: '生产环境严禁使用默认或短于 32 位的 COOKIE_SECRET',
      });
    }
    if (
      data.MODEL_CREDENTIAL_SECRET === DEV_MODEL_CREDENTIAL_SECRET ||
      data.MODEL_CREDENTIAL_SECRET.length < 32
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MODEL_CREDENTIAL_SECRET'],
        message: '生产环境严禁使用默认或短于 32 位的 MODEL_CREDENTIAL_SECRET',
      });
    }
    if (
      data.AGENT_INTERNAL_TOKEN === DEV_AGENT_INTERNAL_TOKEN ||
      data.AGENT_INTERNAL_TOKEN.length < 32
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['AGENT_INTERNAL_TOKEN'],
        message: '生产环境严禁使用默认或短于 32 位的 AGENT_INTERNAL_TOKEN',
      });
    }
    if (!data.DATABASE_URL?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: '生产环境必须配置 DATABASE_URL',
      });
    }
    if (!data.GEO_PUBLIC_BASE_URL || data.GEO_PUBLIC_BASE_URL.includes('localhost')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GEO_PUBLIC_BASE_URL'],
        message: '生产环境必须显式配置非 localhost 的 GEO_PUBLIC_BASE_URL（如 https://geo.cyjhub.com）',
      });
    }
    // R3-P2-4：生产环境强校验 WECOM_PUBLIC_MEDIA_BASE_URL 为非 localhost/127.0.0.1 的合法 https:// URL
    const publicMediaUrlRaw = data.WECOM_PUBLIC_MEDIA_BASE_URL?.trim() ?? '';
    let validPublicMediaUrl = false;
    try {
      const parsed = new URL(publicMediaUrlRaw);
      validPublicMediaUrl =
        parsed.protocol === 'https:' &&
        parsed.hostname !== 'localhost' &&
        parsed.hostname !== '127.0.0.1';
    } catch {
      validPublicMediaUrl = false;
    }
    if (!validPublicMediaUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WECOM_PUBLIC_MEDIA_BASE_URL'],
        message: '生产环境必须显式配置非 localhost 的合法 HTTPS WECOM_PUBLIC_MEDIA_BASE_URL',
      });
    }
    if (!data.REDIS_URL?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REDIS_URL'],
        message: '生产环境必须配置 REDIS_URL',
      });
    }
    if (data.SMS_PROVIDER !== 'aliyun') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMS_PROVIDER'],
        message: '生产环境 SMS_PROVIDER 必须配置为 aliyun，严禁使用 dev 固定验证码',
      });
    }
    if (!data.ALIYUN_SMS_ACCESS_KEY_ID?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALIYUN_SMS_ACCESS_KEY_ID'],
        message: '生产环境必须配置 ALIYUN_SMS_ACCESS_KEY_ID',
      });
    }
    if (!data.ALIYUN_SMS_ACCESS_KEY_SECRET?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALIYUN_SMS_ACCESS_KEY_SECRET'],
        message: '生产环境必须配置 ALIYUN_SMS_ACCESS_KEY_SECRET',
      });
    }
    if (!data.ALIYUN_SMS_SIGN_NAME?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALIYUN_SMS_SIGN_NAME'],
        message: '生产环境必须配置 ALIYUN_SMS_SIGN_NAME',
      });
    }
    if (!data.ALIYUN_SMS_TEMPLATE_CODE?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALIYUN_SMS_TEMPLATE_CODE'],
        message: '生产环境必须配置 ALIYUN_SMS_TEMPLATE_CODE',
      });
    }
  });

export type ApiEnv = z.infer<typeof EnvSchema>;

export function resolveCookieSecure(env: ApiEnv): boolean {
  return env.COOKIE_SECURE ?? env.NODE_ENV === 'production';
}

export function resolveRateLimitEnabled(env: ApiEnv): boolean {
  if (env.RATE_LIMIT_ENABLED !== undefined) return env.RATE_LIMIT_ENABLED;
  return env.NODE_ENV !== 'test';
}

export type FastifyTrustProxyValue =
  | boolean
  | string[]
  | ((address: string, hop: number) => boolean);

/**
 * 解析受控 Fastify trustProxy 配置：
 * - production 默认信任最近 1 跳（单机单层 Nginx 反代）；非 production 默认 false；
 * - 支持显式指定 'false'/'0'、正整数跳数如 '1'（转为 hop < N 函数以兼容 Fastify v5）、
 *   或逗号分隔的可信网段（如 'loopback,172.16.0.0/12'）。
 */
export function resolveTrustProxy(env: ApiEnv): FastifyTrustProxyValue {
  const raw = env.API_TRUST_PROXY?.trim();
  if (!raw) {
    return env.NODE_ENV === 'production' ? (_addr: string, hop: number) => hop < 1 : false;
  }
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0') return false;
  if (/^\d+$/.test(raw)) {
    const hops = Number.parseInt(raw, 10);
    return hops > 0 ? (_addr: string, hop: number) => hop < hops : false;
  }
  const cidrs = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return cidrs.length > 0 ? cidrs : false;
}

export function loadEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`环境变量校验失败: ${parsed.error.message}`);
  }
  return parsed.data;
}
