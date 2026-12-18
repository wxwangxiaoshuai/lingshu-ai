/**
 * 测试连接与运行标记的唯一实现。
 * 只认显式 TEST_*，避免回退到开发库连接串；标记文本供 PostgreSQL 与 Redis 共用同一判断。
 */

export const TEST_RUN_STALE_MS = 15 * 60 * 1000;

const RUN_ID_PATTERN = /^[A-Za-z0-9-]{12,}$/;

export interface TestEnvNeeds {
  /** 需要 PostgreSQL 时，TEST_DATABASE_URL 与 TEST_RLS_DATABASE_URL 有一个即可。 */
  readonly database?: boolean;
  /** 必须是 RLS 角色连接，不能用普通应用库变量代替。 */
  readonly rls?: boolean;
  readonly redis?: boolean;
}

export interface ResolvedTestEnv {
  readonly databaseUrl?: string;
  readonly rlsDatabaseUrl?: string;
  readonly redisUrl?: string;
}

export function assertTestRunId(runId: string): void {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error('测试运行标识必须至少 12 位，且只能包含字母、数字和连字符');
  }
}

export function testRunMarker(runId: string): string {
  assertTestRunId(runId);
  return `lsit:${runId}:`;
}

export function isTestRunMarked(value: string | null, runId: string): boolean {
  if (value === null || !RUN_ID_PATTERN.test(runId)) return false;
  return value.startsWith(testRunMarker(runId));
}

/** 已登记且名称带本次标记才允许删除。名称不匹配时调用方必须跳过该行的全部子表。 */
export function canDeleteNamedRow(runId: string, labeled: string | null, registered: boolean): boolean {
  return registered && isTestRunMarked(labeled, runId);
}

function readExplicit(name: 'TEST_DATABASE_URL' | 'TEST_RLS_DATABASE_URL' | 'TEST_REDIS_URL'): string | undefined {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') return undefined;
  return value;
}

export function requireTestEnv(needs: TestEnvNeeds): ResolvedTestEnv {
  const databaseUrl = readExplicit('TEST_DATABASE_URL');
  const rlsDatabaseUrl = readExplicit('TEST_RLS_DATABASE_URL');
  const redisUrl = readExplicit('TEST_REDIS_URL');
  const missing: string[] = [];
  const machines: string[] = [];
  if (needs.database && !databaseUrl && !rlsDatabaseUrl) {
    missing.push('TEST_DATABASE_URL 或 TEST_RLS_DATABASE_URL');
    machines.push('PostgreSQL');
  }
  if (needs.rls && !rlsDatabaseUrl) {
    missing.push('TEST_RLS_DATABASE_URL');
    if (!machines.includes('PostgreSQL')) machines.push('PostgreSQL');
  }
  if (needs.redis && !redisUrl) {
    missing.push('TEST_REDIS_URL');
    machines.push('Redis');
  }
  if (missing.length > 0) {
    throw new Error(
      `缺少测试连接变量 ${missing.join('、')}。请启动本地 ${machines.join(' 与 ')} 后导出对应变量再运行。`,
    );
  }
  return { databaseUrl, rlsDatabaseUrl, redisUrl };
}

export function requiredDatabaseUrl(env: ResolvedTestEnv): string {
  const url = env.databaseUrl ?? env.rlsDatabaseUrl;
  if (!url) {
    throw new Error(
      '缺少测试连接变量 TEST_DATABASE_URL 或 TEST_RLS_DATABASE_URL。请启动本地 PostgreSQL 后导出对应变量再运行。',
    );
  }
  return url;
}

export async function assertTestPing(ok: boolean, machine: 'PostgreSQL' | 'Redis'): Promise<void> {
  if (!ok) throw new Error(`请启动本地 ${machine}`);
}

/**
 * 套件准备只跑一次，但挂在 beforeEach 上。
 * beforeAll 失败时 Vitest 会把同组尚未执行的用例标成 skipped，无法满足「缺连接不是 skipped」。
 */
export function runSuiteSetupOnce(setup: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= Promise.resolve().then(setup);
    return pending;
  };
}
