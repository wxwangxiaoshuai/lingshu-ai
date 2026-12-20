// 运行前显式传入三条真机连接串与 PLAYWRIGHT_MODULE（本机已安装的模块绝对路径）。
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildApp } from '../../../apps/api/src/app.ts';
import { loadEnv } from '../../../apps/api/src/config/env.ts';
import { hashPassword } from '../../../apps/api/src/infra/security/password.ts';
import { createRedisSessionStore } from '../../../apps/api/src/infra/session/session.store.ts';

const web = createRequire(new URL('../../../apps/web-merchant/package.json', import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE!);
const { createServer } = await import(web.resolve('vite'));
const { createLogger, IdFactory, MERCHANT_CONTEXT_HEADER } = await import('../../../packages/shared/dist/index.js');
const { createRedisClient } = await import('../../../packages/redis/dist/index.js');
const { createDbPool, tenants, stores, users, deleteCapabilityTestFixtures,
  withPlatformAdminTransaction, teamInvites, teamJoinRequests } = await import('../../../packages/db/dist/index.js');
const { TEST_DATABASE_URL, TEST_RLS_DATABASE_URL, TEST_REDIS_URL } = process.env;
assert(TEST_DATABASE_URL && TEST_RLS_DATABASE_URL && TEST_REDIS_URL);
const logger = createLogger('merchant-browser-test', 'silent');
const db = createDbPool({ connectionString: TEST_DATABASE_URL, logger });
const redis = createRedisClient({ url: TEST_REDIS_URL, purpose: 'general', logger });
const sessions = createRedisSessionStore(redis.client);
const report = (message: string) => process.stdout.write(message + '\n');
const password = 'A9' + randomUUID().slice(0, 16);
const passwordHash = await hashPassword(password);
const accounts = ['甲回归', '乙回归'].map(name => ({
  name, tenantId: IdFactory.tenant(), owner: IdFactory.user(), storeId: IdFactory.store(),
  third: IdFactory.store(), branch: IdFactory.store(), inviteId: IdFactory.teamInvite(),
  joinRequestId: IdFactory.teamJoinRequest(), mobile: '139' + randomInt(10000000, 99999999),
}));
async function seed(a: typeof accounts[number]) {
  const { tenantId, storeId, owner, name, mobile, inviteId } = a;
  await withPlatformAdminTransaction(db.db, async tx => {
    await tx.insert(tenants).values({ id: tenantId, name: name + tenantId, status: 'TRIAL', kybStatus: 'APPROVED' });
    await tx.insert(stores).values([{ id: storeId, tenantId, name: '总店' },
      { id: a.third, tenantId, name: '三店', createdAt: new Date(Date.now() + 2000) },
      { id: a.branch, tenantId, name: '分店', createdAt: new Date(Date.now() + 1000) }]);
    await tx.insert(users).values({ id: owner, tenantId, storeId, mobile, displayName: name + '老板',
      role: 'tenant_owner', passwordHash });
    await tx.insert(teamInvites).values({ id: inviteId, tenantId, storeId, role: 'store_operator',
      token: randomUUID(), expiresAt: new Date(Date.now() + 600000), createdBy: owner });
    await tx.insert(teamJoinRequests).values({ id: a.joinRequestId, tenantId, storeId, inviteId,
      mobile: '138' + randomInt(10000000, 99999999), displayName: name + '申请', role: 'store_operator', passwordHash });
  });
}
async function cleanup(a: typeof accounts[number]) {
  await sessions.revokeUserSessions('merchant', a.owner);
  const tables = ['team_join_requests', 'team_invites', 'audit_logs', 'users', 'stores', 'tenants'];
  await deleteCapabilityTestFixtures(db.db, tables.map(table => ({
    table, column: table === 'tenants' ? 'id' : 'tenant_id', value: a.tenantId,
  })));
  const pattern = 'ls:' + a.tenantId + ':*';
  const keys = await redis.client.keys(pattern);
  if (keys.length) await redis.client.del(...keys);
  assert.equal((await redis.client.keys(pattern)).length, 0);
  report('已清理' + a.name);
}

let app, vite, browser;
try {
  app = await buildApp({ db, redis, sessionStore: sessions, env: loadEnv({
    NODE_ENV: 'test', LOG_LEVEL: 'silent', SMS_PROVIDER: 'dev', SMS_DEV_FIXED_CODE: '123456',
    COOKIE_SECRET: randomUUID(), WECHAT_PAY_MODE: 'mock',
  }) });
  const target = await app.listen({ host: '127.0.0.1', port: 0 });
  vite = await createServer({ root: 'apps/web-merchant', server: { host: '127.0.0.1', port: 29139,
    hmr: false, strictPort: true, proxy: { '/api': target } } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const account of accounts) await seed(account);
  await exercise(await browser.newContext({ baseURL: 'http://merchant.localhost:29139' }));
} finally {
  await browser?.close();
  await vite?.close();
  try {
    const results = await Promise.allSettled(accounts.map(cleanup));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    await app?.close();
    await redis.close();
    await db.close();
  }
}

async function exercise(context) {
  const page = await context.newPage();
  const other = await context.newPage();
  context.setDefaultTimeout(6000);
  context.on('page', p => p.on('pageerror', err => report(err.name)));
  page.on('pageerror', err => report(err.name));
  const menu = p => p.getByRole('button', { name: /账号菜单/ });
  const store = p => p.getByRole('button', { name: /切换门店，当前为/ });
  const waitName = (p, a) => p.getByText(a.name + '老板', {exact:true}).last().waitFor();
  const login = async a => {
    await page.getByPlaceholder('请输入 11 位手机号').fill(a.mobile);
    await page.getByPlaceholder('请输入密码').fill(password);
    await page.getByRole('button', {name:'登录', exact:true}).click();
  };
  const logout = async () => {
    await menu(page).click();
    await page.getByText('退出登录', {exact:true}).click();
    await page.waitForURL('**/login**');
  };
  const [a,b] = accounts;
  await page.goto('/login?redirect=/settings/team');
  await login(a);
  await waitName(page,a);
  await page.getByText(/加入申请 · 1/).click();
  await page.getByText('甲回归申请',{exact:true}).waitFor();
  await page.getByText('成员列表',{exact:true}).click();
  await page.getByRole('button',{name:'邀请成员'}).click();
  await page.getByText('历史邀请链接').waitFor();
  await page.keyboard.press('Escape');
  await other.goto('/settings/team');
  await waitName(other,a);
  await store(page).click();
  await page.getByRole('button',{name:'分店',exact:true}).click();
  await page.getByRole('button',{name:/当前为 分店/}).waitFor();
  const members = '**/api/v1/merchant/team/members**';
  const req = page.waitForRequest(members);
  await page.reload();
  await waitName(page,a);
  const oldHeaders = (await req).headers();
  assert.equal(oldHeaders['x-store-id'],a.branch);
  const oldId = oldHeaders[MERCHANT_CONTEXT_HEADER];
  assert(oldId);
  assert.match(await store(other).getAttribute('aria-label'), /总店/);
  report('TC-02 双页分店与刷新请求通过');
  // 延迟的是服务器真实响应，避免客户端取消被误判为没有发起旧请求。
  const releaseOld = Promise.withResolvers<void>();
  const releaseNew = Promise.withResolvers<void>();
  const oldReady = Promise.withResolvers<void>();
  const newReady = Promise.withResolvers<void>();
  let old = true;
  await page.route(members, async route => {
    const first = old;
    old = false;
    const response = await route.fetch();
    (first ? oldReady : newReady).resolve();
    await (first ? releaseOld : releaseNew).promise;
    await route.fulfill({response}).catch(() => {});
  });
  await page.reload();
  await Promise.race([oldReady.promise,page.waitForTimeout(9000).then(()=>{throw Error('甲请求未到达')})]);
  // TC-06：换号期间监控是否误发任何取消/撤销/删除甲已受理业务的请求。
  const cancelCalls: string[] = [];
  const onRequest = (request: { method(): string; url(): string }) => {
    const method = request.method();
    const url = request.url();
    if (method !== 'GET' && !url.includes('/auth/') && /cancel|revoke|reject|delete/i.test(url)) {
      cancelCalls.push(method + ' ' + url);
    }
  };
  page.on('request', onRequest);
  await other.getByRole('button',{name:'添加成员'}).click();
  await other.getByRole('dialog').waitFor();
  await logout();
  await other.getByRole('dialog').waitFor({state:'hidden'});
  await menu(other).waitFor({state:'hidden'});
  await page.evaluate(`(() => {
    window.framesSeen = 0;
    window.leaked = false;
    function sample() {
      window.framesSeen++;
      if (document.body.innerText.includes('甲回归')) window.leaked = true;
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  })()`);
  await page.evaluate(() => {
    history.pushState({},'', '/login?redirect=/settings/team');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await login(b);
  await page.waitForURL(/workbench|settings/);
  if (!page.url().includes('settings')) await page.evaluate(() => {
    history.pushState({},'', '/settings/team');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await Promise.race([newReady.promise,page.waitForTimeout(9000).then(()=>{throw Error('乙请求未到达')})]);
  releaseOld.resolve();
  await page.waitForTimeout(350);
  releaseNew.resolve();
  await waitName(page,b);
  const result = await page.evaluate(() => [window.framesSeen,window.leaked]);
  assert(result[0]>0 && result[1]===false);
  report('TC-01 未见甲回显，采样帧数 ' + result[0]);
  page.off('request', onRequest);
  assert.equal(cancelCalls.length, 0, '换号不应误发业务取消请求: ' + cancelCalls.join(', '));
  await page.unroute(members);
  const headers = { [MERCHANT_CONTEXT_HEADER]: oldId };
  const prefix = '/api/v1/merchant/';
  const write = await context.request.post(prefix+'stores/'+b.branch+'/freeze', {headers});
  assert.equal(write.status(),401);
  const stale = await context.request.post(prefix+'auth/logout', {headers});
  assert.equal(stale.status(),401);
  assert(!stale.headers()['set-cookie']);
  const current = await context.request.get(prefix+'auth/me', {
    headers: { Origin: 'http://merchant.localhost:29139' },
  });
  assert.equal(current.status(),200);
  const exposed = current.headers()['access-control-expose-headers'] ?? '';
  assert(exposed.toLowerCase().includes(MERCHANT_CONTEXT_HEADER), 'CORS 需暴露 ' + MERCHANT_CONTEXT_HEADER);
  const data = (await current.json()).data;
  assert(data.tenant.id===b.tenantId && data.stores.some(s => s.id===b.branch));
  // TC-06：乙不能接手、审批或撤销甲已受理的加入申请/邀请。
  const hijackApprove = await context.request.post(prefix+'team/join-requests/'+a.joinRequestId+'/approve');
  assert([403, 404].includes(hijackApprove.status()), '乙不应能审批甲的加入申请: ' + hijackApprove.status());
  const hijackRevoke = await context.request.post(prefix+'team/invites/'+a.inviteId+'/revoke');
  assert([403, 404].includes(hijackRevoke.status()), '乙不应能撤销甲的邀请: ' + hijackRevoke.status());
  report('TC-06 换号未发业务取消，乙不可接手甲已受理任务');
  report('TC-04/05 旧身份写入与退出被拒绝，乙门店和会话仍有效');
  await page.goBack();
  await page.waitForTimeout(250);
  assert.equal(await page.getByText(/甲回归/).count(), 0);
  await page.goto('/settings/team');
  await waitName(page,b);
  await context.setOffline(true);
  await logout();
  await page.getByText(/服务器退出状态尚未确认/).waitFor();
  await context.setOffline(false);
  await page.reload();
  await page.getByPlaceholder('请输入密码').waitFor();
  await page.getByRole('button',{name:/重试/}).first().click();
  await menu(page).waitFor({state:'hidden'});
  await page.getByRole('button',{name:/重试/}).first().waitFor({state:'hidden'});
  const auth = await context.request.get('/api/v1/merchant/auth/me');
  assert.equal(auth.status(),401);
  report('TC-05 离线登出刷新及重试，服务端确认失效');
  await page.goto('/login?redirect=/settings/team');
  await login(a);
  await waitName(page,a);
  assert.match(await store(page).getAttribute('aria-label'), /总店/);
  report('TC-02 重登恢复默认门店');
  const freeze = async id => {
    const res = await context.request.post('/api/v1/merchant/stores/'+id+'/freeze');
    assert.equal(res.status(),200);
    await page.reload();
  };
  await freeze(a.storeId);
  const prompt = page.getByText('原门店已不可用，请重新选择门店');
  await prompt.waitFor();
  await page.reload();
  await prompt.waitFor();
  await page.getByRole('button',{name:'分店',exact:true}).click();
  await waitName(page,a);
  const reload = page.waitForRequest(members);
  await freeze(a.branch);
  assert.equal((await reload).headers()['x-store-id'],a.third);
  await waitName(page,a);
  report('TC-03 失效待选、刷新、单店自动选择通过');
}
