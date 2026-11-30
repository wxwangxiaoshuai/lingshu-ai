import { z } from 'zod';

/** 启动期环境变量强校验（Fail-Fast）：缺项或非法配置直接阻断启动 */
export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  COOKIE_SECRET: z.string().min(16).default('lingshu-dev-cookie-secret-change-me'),
  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().optional(),
  KYB_PROVIDER: z.enum(['mock', 'prod']).default('mock'),
});

export type ApiEnv = z.infer<typeof EnvSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`环境变量校验失败: ${parsed.error.message}`);
  }
  return parsed.data;
}
