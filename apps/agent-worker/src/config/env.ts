import { z } from 'zod';

const DEV_AGENT_INTERNAL_TOKEN = 'dev-agent-internal-token-32-chars-min';
const DEV_MODEL_CREDENTIAL_SECRET = 'lingshu-dev-model-credential-secret-32chars!';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  AGENT_WORKER_HOST: z.string().default('127.0.0.1'),
  AGENT_WORKER_PORT: z.coerce.number().int().min(0).max(65535).default(4102),
  AGENT_WORKER_INTERNAL_URL: z.string().url().default('http://127.0.0.1:4102'),
  AGENT_INTERNAL_TOKEN: z.string().min(16).default(DEV_AGENT_INTERNAL_TOKEN),
  AGENT_WORKER_MAX_INFLIGHT: z.coerce.number().int().min(1).max(1000).default(50),
  AGENT_WORKER_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(1000).default(20),
  AGENT_WORKER_LEASE_TTL_MS: z.coerce.number().int().min(2000).max(120_000).default(30_000),
  AGENT_WORKER_LEASE_RENEW_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
  AGENT_WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(30_000).default(2_500),
  AGENT_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  AGENT_TOOL_SPILL_THRESHOLD_CHARS: z.coerce.number().int().min(1000).max(100_000).default(8000),
  TENCENT_COS_MODE: z.enum(['mock', 'prod']).default('mock'),
  TENCENT_COS_SECRET_ID: z.string().optional(),
  TENCENT_COS_SECRET_KEY: z.string().optional(),
  TENCENT_COS_BUCKET: z.string().optional(),
  TENCENT_COS_REGION: z.string().optional(),
  TENCENT_COS_ENDPOINT: z.string().url().optional(),
  MODEL_CREDENTIAL_SECRET: z.string().min(16).default(DEV_MODEL_CREDENTIAL_SECRET),
  MODEL_RUNTIME_WEBHOOK_BASE_URL: z.string().url().optional(),
  SMS_PROVIDER: z.enum(['dev', 'aliyun']).default('dev'),
  SMS_DEV_FIXED_CODE: z.string().default('123456'),
  ALIYUN_SMS_ACCESS_KEY_ID: z.string().optional(),
  ALIYUN_SMS_ACCESS_KEY_SECRET: z.string().optional(),
  ALIYUN_SMS_SIGN_NAME: z.string().optional(),
  ALIYUN_SMS_TEMPLATE_CODE: z.string().optional(),
  ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED: z.string().optional(),
  ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET: z.string().optional(),
  ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED: z.string().optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().trim().url().optional(),
  OTEL_SERVICE_NAME: z.string().trim().min(1).optional(),
  WEB_SEARCH_PROVIDER: z.enum(['bocha', 'mock', 'disabled']).optional(),
  BOCHA_API_KEY: z.string().optional(),
  BOCHA_API_BASE_URL: z.string().default('https://api.bochaai.com/v1/web-search'),
  WEB_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(8_000).default(8_000),
});

export type AgentWorkerEnv = z.infer<typeof envSchema>;

export function loadAgentWorkerEnv(raw: NodeJS.ProcessEnv = process.env): AgentWorkerEnv {
  const parsed = envSchema.parse(raw);

  if (parsed.NODE_ENV === 'production') {
    if (
      parsed.AGENT_INTERNAL_TOKEN === DEV_AGENT_INTERNAL_TOKEN ||
      parsed.AGENT_INTERNAL_TOKEN.length < 32
    ) {
      throw new Error('生产环境严禁使用默认或长度 < 32 的 AGENT_INTERNAL_TOKEN');
    }
    if (
      parsed.MODEL_CREDENTIAL_SECRET === DEV_MODEL_CREDENTIAL_SECRET ||
      parsed.MODEL_CREDENTIAL_SECRET.length < 32
    ) {
      throw new Error('生产环境严禁使用默认或长度 < 32 的 MODEL_CREDENTIAL_SECRET');
    }
  }
  if (parsed.TENCENT_COS_MODE === 'prod') {
    if (
      !parsed.TENCENT_COS_SECRET_ID ||
      !parsed.TENCENT_COS_SECRET_KEY ||
      !parsed.TENCENT_COS_BUCKET ||
      !parsed.TENCENT_COS_REGION
    ) {
      throw new Error(
        'TENCENT_COS_MODE=prod 时必须配置 TENCENT_COS_SECRET_ID/SECRET_KEY/BUCKET/REGION',
      );
    }
  }
  if (parsed.SMS_PROVIDER === 'aliyun') {
    if (
      !parsed.ALIYUN_SMS_ACCESS_KEY_ID ||
      !parsed.ALIYUN_SMS_ACCESS_KEY_SECRET ||
      !parsed.ALIYUN_SMS_SIGN_NAME ||
      !parsed.ALIYUN_SMS_TEMPLATE_CODE ||
      !parsed.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED ||
      !parsed.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET ||
      !parsed.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED
    ) {
      throw new Error(
        'SMS_PROVIDER=aliyun 时必须完整配置 ALIYUN_SMS_ACCESS_KEY_ID/SECRET/SIGN_NAME/TEMPLATE_CODE 及 3 项 NOTIFY_TEMPLATE_CODE',
      );
    }
  }
  if (parsed.WEB_SEARCH_PROVIDER === 'bocha') {
    if (!parsed.BOCHA_API_KEY?.trim()) {
      throw new Error('WEB_SEARCH_PROVIDER=bocha 时必须配置 BOCHA_API_KEY');
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(parsed.BOCHA_API_BASE_URL);
    } catch {
      throw new Error('BOCHA_API_BASE_URL 格式无效');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('BOCHA_API_BASE_URL 仅允许 http 或 https 协议');
    }
  }
  return parsed;
}
