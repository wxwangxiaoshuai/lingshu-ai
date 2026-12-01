import { z } from 'zod';

const DEV_COOKIE_SECRET = 'lingshu-dev-cookie-secret-change-me';

/** 启动期环境变量强校验（Fail-Fast）：缺项或生产环境使用默认密钥直接阻断启动 */
export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
    API_HOST: z.string().default('0.0.0.0'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    COOKIE_SECRET: z.string().min(16).default(DEV_COOKIE_SECRET),
    DATABASE_URL: z.string().optional(),
    REDIS_URL: z.string().optional(),
    KYB_PROVIDER: z.enum(['mock', 'prod']).default('mock'),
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
  });

export type ApiEnv = z.infer<typeof EnvSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`环境变量校验失败: ${parsed.error.message}`);
  }
  return parsed.data;
}
