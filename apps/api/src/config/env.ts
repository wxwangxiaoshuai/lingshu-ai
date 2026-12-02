import { z } from 'zod';

const DEV_COOKIE_SECRET = 'lingshu-dev-cookie-secret-change-me';

/** 启动期环境变量强校验（Fail-Fast）：缺项、生产环境使用默认密钥或生产误配 dev 短信直接阻断启动 */
export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
    API_HOST: z.string().default('0.0.0.0'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    COOKIE_SECRET: z.string().min(16).default(DEV_COOKIE_SECRET),
    COOKIE_SECURE: z.preprocess(
      (val) => (val === 'true' || val === true ? true : val === 'false' || val === false ? false : undefined),
      z.boolean().optional(),
    ),
    CORS_ALLOWED_ORIGINS: z.string().optional(),
    DATABASE_URL: z.string().optional(),
    REDIS_URL: z.string().optional(),
    KYB_PROVIDER: z.enum(['mock', 'prod']).default('mock'),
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
    ORDER_TIMEOUT_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).default(0),
    CREDIT_REDIS_AVAIL_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).optional(),
    CREDIT_MAX_ACTIVE_HOLDS_PER_TENANT: z.coerce.number().int().min(1).optional(),
    CREDIT_MAX_SINGLE_HOLD_POINTS: z.coerce.number().int().min(1).optional(),
    CREDIT_LOW_BALANCE_THRESHOLD_POINTS: z.coerce.number().int().min(0).optional(),
    CREDIT_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).optional(),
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

    if (data.NODE_ENV !== 'production') return;

    if (data.COOKIE_SECRET === DEV_COOKIE_SECRET || data.COOKIE_SECRET.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECRET'],
        message: '生产环境严禁使用默认或短于 32 位的 COOKIE_SECRET',
      });
    }
    if (!data.DATABASE_URL?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: '生产环境必须配置 DATABASE_URL',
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

export function loadEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`环境变量校验失败: ${parsed.error.message}`);
  }
  return parsed.data;
}
