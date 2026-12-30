import { z } from 'zod';
import { isValidWecomWebhookUrl } from '@lingshu/shared';

const DEV_MODEL_CREDENTIAL_SECRET = 'lingshu-dev-model-credential-secret-32chars!';

const BooleanFromEnv = z.preprocess((val) => {
  if (val === 'true' || val === true || val === '1') return true;
  if (val === 'false' || val === false || val === '0') return false;
  return val;
}, z.boolean());

/**
 * apps/job-worker 启动期环境变量强校验（Fail-Fast）：
 * - 强制要求真实 DATABASE_URL 与 REDIS_URL（严禁回退内存实现）；
 * - 复用与 apps/api 同名的 COS / 微信支付 / 积分配置及 prod 强校验规则。
 */
export const JobWorkerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
    DATABASE_URL: z.string().trim().min(1, '必须配置 DATABASE_URL'),
    REDIS_URL: z.string().trim().min(1, '必须配置 REDIS_URL'),
    JOB_WORKER_HEALTH_HOST: z.string().default('0.0.0.0'),
    JOB_WORKER_HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(3100),
    JOB_SCHEDULERS_ENABLED: BooleanFromEnv.default(true),
    JOB_MAINTENANCE_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
    JOB_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(1_000).max(120_000).default(25_000),
    TENCENT_COS_MODE: z.enum(['mock', 'prod']).default('mock'),
    TENCENT_COS_SECRET_ID: z.string().optional(),
    TENCENT_COS_SECRET_KEY: z.string().optional(),
    TENCENT_COS_BUCKET: z.string().optional(),
    TENCENT_COS_REGION: z.string().optional(),
    TENCENT_COS_ENDPOINT: z.string().optional(),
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
    MODEL_RUNTIME_WEBHOOK_BASE_URL: z.string().trim().optional(),
    /** 任务进程回源控制面的内部地址。本地 mock 存储签发的是相对路径，必须补成这个源站才能下载文档。 */
    API_INTERNAL_BASE_URL: z.string().trim().url().optional(),
    /** 902 企业微信运维告警配置与巡检探活目标 */
    OPS_ALERT_WECOM_WEBHOOK_URL: z.string().trim().optional(),
    OPS_ALERT_DEDUP_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    OPS_ALERT_ENV_LABEL: z.string().trim().min(1).optional(),
    API_INTERNAL_HEALTH_URL: z.string().trim().url().optional(),
    AGENT_WORKER_INTERNAL_HEALTH_URL: z.string().trim().url().optional(),
  })
  .superRefine((data, ctx) => {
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

    if (data.TENCENT_COS_MODE === 'prod') {
      requireNonEmpty('TENCENT_COS_SECRET_ID', 'TENCENT_COS_MODE=prod');
      requireNonEmpty('TENCENT_COS_SECRET_KEY', 'TENCENT_COS_MODE=prod');
      requireNonEmpty('TENCENT_COS_BUCKET', 'TENCENT_COS_MODE=prod');
      requireNonEmpty('TENCENT_COS_REGION', 'TENCENT_COS_MODE=prod');
    }

    if (data.OPS_ALERT_WECOM_WEBHOOK_URL && !isValidWecomWebhookUrl(data.OPS_ALERT_WECOM_WEBHOOK_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['OPS_ALERT_WECOM_WEBHOOK_URL'],
        message: 'OPS_ALERT_WECOM_WEBHOOK_URL 必须为合法的企业微信群机器人地址（https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...）',
      });
    }

    if (
      data.NODE_ENV === 'production' &&
      (data.MODEL_CREDENTIAL_SECRET === DEV_MODEL_CREDENTIAL_SECRET ||
        data.MODEL_CREDENTIAL_SECRET.length < 32)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MODEL_CREDENTIAL_SECRET'],
        message: '生产环境严禁使用默认或短于 32 位的 MODEL_CREDENTIAL_SECRET',
      });
    }

    if (data.WECHAT_PAY_MODE === 'prod') {
      requireNonEmpty('WECHAT_PAY_MCH_ID', 'WECHAT_PAY_MODE=prod');
      requireNonEmpty('WECHAT_PAY_APP_ID', 'WECHAT_PAY_MODE=prod');
      requireNonEmpty('WECHAT_PAY_SERIAL_NO', 'WECHAT_PAY_MODE=prod');
      requireNonEmpty('WECHAT_PAY_PRIVATE_KEY', 'WECHAT_PAY_MODE=prod');
      requireNonEmpty('WECHAT_PAY_API_V3_KEY', 'WECHAT_PAY_MODE=prod');
      requireNonEmpty('WECHAT_PAY_PLATFORM_PUBLIC_KEY', 'WECHAT_PAY_MODE=prod');
      requireNonEmpty('WECHAT_PAY_NOTIFY_URL', 'WECHAT_PAY_MODE=prod');
      requireNonEmpty('WECHAT_PAY_REFUND_NOTIFY_URL', 'WECHAT_PAY_MODE=prod');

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
          if (new URL(raw).protocol !== 'https:') {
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
  });

export type JobWorkerEnv = z.infer<typeof JobWorkerEnvSchema>;

export function loadJobWorkerEnv(
  source: Record<string, string | undefined> = process.env,
): JobWorkerEnv {
  const parsed = JobWorkerEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`job-worker 环境变量校验失败: ${parsed.error.message}`);
  }
  return parsed.data;
}
