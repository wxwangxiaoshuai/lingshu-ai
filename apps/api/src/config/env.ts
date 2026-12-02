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
  })
  .superRefine((data, ctx) => {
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
