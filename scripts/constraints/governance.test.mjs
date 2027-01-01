import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect, ratchet } from './governance.mjs';

const file = 'apps/api/test/fixture.ts';
const repo = 'packages/db/src/repositories/example.repo.ts';

test('S1/S2 覆盖测试夹具、可选链、括号访问与清库命令，忽略注释、普通文本及外部模拟', () => {
  const items = inspect(file, [
    'await client?.flushdb();',
    'await redis["flushAll"]();',
    'await client.call("FLUSHDB");',
    'const lock = createInMemoryLock();',
    'class InMemorySessionStore {}',
    '// redis.flushdb()',
    'const help = "flushall()"; createMockSmsAdapter();',
  ].join('\n'));
  assert.deepEqual(items.map(i => i.line), [1, 2, 3, 4, 5]);
  assert.ok(items.every(i => i.key));
});

test('T3/T4 识别双重断言与租户可选参数，保留合法品牌工厂与平台方法', () => {
  const code = 'function read(tenantId?: TenantId) { return tx as unknown as TenantTx; }';
  assert.equal(inspect(repo, code).length, 2);
  assert.equal(inspect(repo, 'const tx = <PlatformTx>raw;').length, 1);
  assert.deepEqual(inspect('packages/db/src/client.ts', 'function withTenantTransaction(){fn(rawTx as TenantTx)}'), []);
  assert.deepEqual(inspect(repo, 'function listPlatform(tx: PlatformTx, tenantId?: TenantId) {}'), []);
});

test('Q2 只拦截在原键上继续追加 delay 的写法', () => {
  const bad = 'send({idempotencyKey: `${ctx.envelope.idempotencyKey}:delay:${Date.now()}`})';
  assert.equal(inspect(file, bad).length, 1);
  assert.deepEqual(inspect(file, bad.replace('.idempotencyKey}', '.documentId}')), []);
});

test('AC-22 五种旧写法分别失败并指出位置', () => {
  const delay = inspect('apps/job-worker/src/handlers/kb-handlers.ts', 'send({idempotencyKey: `${ctx.envelope.idempotencyKey}:delay:${Date.now()}`})');
  assert.equal(delay.some(item => item.message.includes('[Q2]')), true);
  const requeue = inspect('apps/job-worker/src/handlers/proactive/execute.handler.ts', 'const retryKey = `${idempotencyKey}_requeue_${Date.now()}`;');
  assert.equal(requeue.some(item => item.message.includes('[Q3]')), true);
  const naked = inspect('packages/redis/src/bullmq/queue-registry.ts', 'const jobId = sanitizeBullMqJobId(parsed.data.idempotencyKey);');
  assert.equal(naked.some(item => item.message.includes('[Q4]')), true);
  const replay = inspect('packages/kb/src/services/kb-management.service.ts', 'async function enqueueIngest() { await deps.jobQueue.enqueue(q, n, { payload }); }');
  assert.equal(replay.some(item => item.message.includes('[Q5]')), true);
  const retry = inspect('apps/web-merchant/src/pages/workbench/useWorkbenchController.ts', "retryLast: () => { void sendMessage({ content: lastSubmittedRef.current.content }); }, send({ idempotencyKey: makeClientKey('msg') })");
  assert.equal(retry.some(item => item.message.includes('[Q6]')), true);
});

test('棘轮不受插入空行影响，新增、同文件换作用域和超量被拒，删除可收紧', () => {
  const code = 'function clean() { redis.flushdb(); }';
  const [issue] = inspect(file, code);
  const baseline = { [issue.key]: 1 };
  assert.deepEqual(ratchet(inspect(file, '\n' + code), baseline).errors, []);
  assert.equal(ratchet([issue, issue], baseline).errors.length, 1);
  assert.equal(ratchet(inspect(file, code.replace('clean', 'other')), baseline).errors.length, 1);
  assert.equal(ratchet(inspect(repo, code), baseline).errors.length, 1);
  assert.deepEqual(ratchet([], baseline).stale, [issue.key]);
});

test('语义提示均不阻断交付', () => {
  const hints = inspect('apps/api/src/jobs.ts', [
    'query.limit(100); for(const x of rows) await save(x); try {} catch {}',
    'const opts = { queryKey: ["user"] }; interface ApiResult {}',
    'const points = amount / 100; getMeter().catch(() => 50); queue.enqueue();',
  ].join('\n'));
  assert.equal(hints.length, 8);
  assert.deepEqual(ratchet(hints, {}).errors, []);
});

test('数组清库命令与仅命名为 Platform 的租户方法不能绕过检查', () => {
  assert.equal(inspect(file, 'redis.sendCommand(["FLUSHALL"]);').length, 1);
  assert.equal(inspect(repo, 'function listPlatform(tx: TenantTx, tenantId?: TenantId) {}').length, 1);
});

// 工具资产保持上游原样；项目定制只能存在于 rules，且须保持可用。
test('项目 UI 门禁规则与离线双审入口可用，工具 Skill 不嵌入项目内容', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const gate = read('.agents/rules/12-ui-gate.md');
  assert.match(gate, /lingshu-ui-ux/);
  assert.match(gate, /web-design-guidelines/);
  assert.match(gate, /command\.md/);
  for (const stage of ['create-prd', 'create-design', 'review-design', 'implement-code', 'review-code']) {
    assert.doesNotMatch(read('.agents/skills/my-' + stage + '/SKILL.md'), /lingshu|项目 UI 门禁/, stage);
  }
  for (const path of ['.agents/skills/lingshu-ui-ux/SKILL.md',
    '.agents/skills/web-design-guidelines/references/command.md', 'docs/design/lingshu-design-v4.html']) {
    assert.ok(read(path).length > 0, path);
  }
});

test('L1 阻断私有续期、丢弃失权及槽 Lua，公共组合准入与会话索引可用', () => {
  const worker = 'apps/job-worker/src/handlers/dispatch.ts';
  const lua = "const command = `redis.call('ZADD', pool, expiry, id)`";
  for (const text of [lua, 'void lock.extend()', 'let h; h=lease; void h.extend()', 'const h=lease; void h.extend();', 'const h=lease; await h.extend();', 'await c.renewLockAndSlot({})', 'redis.zadd(slot, n, id)']) {
    assert.ok(inspect(worker, text).some(item => item.message.startsWith('[L1]')));
  }
  assert.deepEqual(inspect('packages/redis/src/lease-script.ts', lua), []);
  assert.deepEqual(inspect(worker, "await lease.checkpoint('remote')"), []);
  assert.deepEqual(inspect('packages/model-runtime/src/infra/redis-rate-limiter.ts',
    'return acquireModelSlot(redis, input, logger)'), []);
});

test('保留正常 schema.extend 和显式消费续期结果的调用', () => {
  for (const code of ['const next = schema.extend({})', 'const h=lease; if (!await h.extend()) throw Error()']) {
    assert.deepEqual(inspect('apps/api/src/demo.ts', code), []);
  }
});

test('M1 阻断商家端直读门店/上下文键与边界外新建 QueryClient，放行会话边界与单测', () => {
  const page = 'apps/web-merchant/src/pages/DemoPage.tsx';
  for (const code of [
    "localStorage.getItem('ls.merchant.currentStoreId')",
    'window.sessionStorage.getItem(MERCHANT_STORE_STORAGE_KEY)',
    "globalThis['localStorage'].getItem('ls.merchant.currentStoreId')",
    "localStorage.setItem('ls.merchant.context', 'abc')",
    'const qc = new QueryClient();',
  ]) {
    assert.ok(inspect(page, code).some(item => item.message.startsWith('[M1]')), code);
  }
  assert.deepEqual(inspect(page, 'localStorage.getItem(DEMO_CONTEXT_KEY)'), []);
  assert.deepEqual(inspect('apps/web-merchant/src/session/browser-context.ts',
    "localStorage.getItem('ls.merchant.context')"), []);
  assert.deepEqual(inspect('apps/web-merchant/src/session/context-boundary.tsx',
    'const qc = new QueryClient();'), []);
  assert.deepEqual(inspect('apps/web-merchant/src/App.test.tsx',
    "const qc = new QueryClient(); localStorage.getItem('ls.merchant.currentStoreId');"), []);
});

test('B3 阻断计费报价/策略静默兜底与重复 loadPlanAgentPolicy 定义，放行公共入口与单测', () => {
  const gate = 'packages/agent-runtime/src/adapters/db-hitl-gate.ts';
  const hitl = 'apps/api/src/modules/agent/agent-hitl.service.ts';
  const worker = 'apps/agent-worker/src/introspection-adapter.ts';
  assert.ok(inspect(gate, 'await deps.getTempHireUnitPoints().catch(() => 50)').some(i => i.message.startsWith('[B3]')));
  assert.ok(inspect(gate, 'await deps.getPlanAgentPolicy(p).catch(() => undefined)').some(i => i.message.startsWith('[B3]')));
  assert.ok(inspect(hitl, 'await deps.pricingService.getActiveMeterByKey(k).catch(() => null)').some(i => i.message.startsWith('[B3]')));
  assert.ok(inspect(worker, 'loadWorkerPlanAgentPolicy(db, p).catch(() => undefined)').some(i => i.message.startsWith('[B3]')));
  assert.ok(inspect('apps/api/src/modules/agent/agent-preset.service.ts', 'export async function loadPlanAgentPolicy() {}').some(i => i.message.startsWith('[B3]')));
  assert.ok(inspect('apps/agent-worker/src/plan-policy.ts', 'export const loadWorkerPlanAgentPolicy = async () => ({})').some(i => i.message.startsWith('[B3]')));
  assert.deepEqual(inspect('packages/core-domains/src/catalog-pricing/plan-agent-policy.ts', 'export async function loadPlanAgentAccessPolicy() {}'), []);
  assert.deepEqual(inspect('apps/api/test/demo.test.ts', 'await getPlanAgentPolicy(p).catch(() => undefined)'), []);
});

test('E1 rejects local error circuit failure, direct releaseHold, and missing phase guard', () => {
  assert.ok(
    inspect(
      'packages/model-runtime/src/domain/error-classifier.ts',
      "const x = { dispatchCategory: 'LOCAL_PERSISTENCE_FAILURE', countsAsCircuitFailure: true };",
    ).some(i => i.message.startsWith('[E1]')),
  );
  assert.deepEqual(
    inspect(
      'packages/model-runtime/src/domain/error-classifier.ts',
      "const x = { dispatchCategory: 'LOCAL_PERSISTENCE_FAILURE', countsAsCircuitFailure: false };",
    ),
    [],
  );
  assert.ok(
    inspect(
      'packages/model-runtime/src/core/async-job-engine.ts',
      'await deps.billingPort.releaseHold(ctx, { holdId, failureReason: "x", forceCancel: true });',
    ).some(i => i.message.startsWith('[E1]')),
  );
  assert.ok(
    inspect(
      'packages/db/src/repositories/model-async-job.repository.ts',
      "export const r = { async claimDispatch() { return \"in ('READY', 'REJECTED')\"; }, async transitionStatusPlatform() { return null; } };",
    ).some(i => i.message.startsWith('[E1]')),
  );
  assert.ok(
    inspect(
      'packages/model-runtime/src/domain/error-classifier.ts',
      "function f(phase) { if (phase === 'DISPATCH') { return { countsAsCircuitFailure: true }; } return {}; }",
    ).some(i => i.message.startsWith('[E1]')),
  );
  assert.deepEqual(
    inspect(
      'packages/model-runtime/src/domain/error-classifier.ts',
      "function f(phase) { if (phase === 'DISPATCH') { return { countsAsCircuitFailure: false }; } return {}; }",
    ),
    [],
  );
});

test('C3 拦截 BILLING/AUTH 非零覆写（含别名/下标/Object.assign/as const/简写）及多种持久 Map 写法，放行嵌套局部 Map', () => {
  const hasC3 = (file, code, detail) =>
    inspect(file, code).some((i) => i.key?.includes(`|C3|${detail}|`));

  // 1. spread + 表达式
  assert.equal(
    hasC3(
      'packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts',
      'const p = { ...DEFAULT_CACHE_POLICIES.BILLING, maxStaleMs: 30 * 1000 };',
      'forbidden_maxStaleMs',
    ),
    true,
  );
  // 2. 变量别名 + 下标访问
  assert.equal(
    hasC3(
      'packages/core-domains/src/auth/auth.cache.ts',
      "const base = DEFAULT_CACHE_POLICIES['AUTH']; const p = { ...base, maxEntries: 5 };",
      'forbidden_maxEntries',
    ),
    true,
  );
  // 3. Object.assign
  assert.equal(
    hasC3(
      'packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts',
      'const p = Object.assign({}, DEFAULT_CACHE_POLICIES.BILLING, { maxStaleMs: 5000 });',
      'forbidden_maxStaleMs',
    ),
    true,
  );
  // 4. as const + 简写属性
  assert.equal(
    hasC3(
      'packages/core-domains/src/auth/auth.cache.ts',
      "const sensitivity = 'AUTH' as const; const maxEntries = 10; const p = { sensitivity, maxEntries };",
      'forbidden_maxEntries',
    ),
    true,
  );
  // 5. 合法零值放行
  assert.equal(
    inspect(
      'packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts',
      'const p = { ...DEFAULT_CACHE_POLICIES.BILLING, maxStaleMs: 0, maxEntries: 0 };',
    ).some((i) => i.key?.includes('|C3|')),
    false,
  );
  // 6. function 工厂 / 箭头函数工厂 / class constructor
  assert.equal(
    hasC3(
      'packages/compliance/src/cache/versioned-snapshot.ts',
      'export function createVersionedSnapshotCache() { const snapshots = new Map(); return snapshots; }',
      'unboundedMapCache',
    ),
    true,
  );
  assert.equal(
    hasC3(
      'packages/compliance/src/cache/versioned-snapshot.ts',
      'export const makeSnapshotCache = () => { const snapshots = new Map(); return snapshots; };',
      'unboundedMapCache',
    ),
    true,
  );
  assert.equal(
    hasC3(
      'packages/compliance/src/cache/foo.cache.ts',
      'class FooCache { constructor() { this.map = new Map(); } }',
      'unboundedMapCache',
    ),
    true,
  );
  // 7. 嵌套函数局部构建 Map 放行
  assert.equal(
    inspect(
      'packages/model-runtime/src/infra/config-cache.ts',
      'export function createModelConfigCache() { async function loadFromDb() { const providersById = new Map(); return providersById; } return { loadFromDb }; }',
    ).some((i) => i.key?.includes('|C3|')),
    false,
  );
});

test('A1 拦截未挂载 preHandler 的商家端/管理端路由，放行显式 preHandler 路由', () => {
  const bad = inspect(
    'apps/api/src/modules/demo/merchant-demo.routes.ts',
    `export function register(app: any) {
      app.get('/demo/list', async () => ({ ok: true }));
      app.post('/demo/create', { schema: {} }, async () => ({ ok: true }));
    }`,
  );
  assert.equal(bad.filter((i) => i.key?.includes('|A1|')).length, 2);

  const ok = inspect(
    'apps/api/src/modules/demo/merchant-demo.routes.ts',
    `export function register(app: any, guards: any) {
      const auth = guards.requireMerchantAuth({ permission: 'lead.view' });
      app.get('/demo/list', { preHandler: [auth] }, async () => ({ ok: true }));
      app.post('/demo/create', { preHandler: auth }, async () => ({ ok: true }));
    }`,
  );
  assert.equal(ok.filter((i) => i.key?.includes('|A1|')).length, 0);
});
