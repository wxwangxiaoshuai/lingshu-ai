// 仅使用本进程创建的无 TCP 监听临时 Redis，绝不修改共享实例的 ACL。
import { strict as assert } from 'node:assert';
import { fork, spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { stripTypeScriptTypes } from 'node:module';
import { Redis } from 'ioredis';
import { RedisKeys, IdFactory, createLogger } from '@lingshu/shared';
import { acquireModelSlot } from '@lingshu/redis';

const script = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = '88bb6910b3f591c519d9e7db9e2a922f8de2a351';
const tenantId = process.env.DRILL_TENANT ?? IdFactory.tenant();
const key = RedisKeys.agentTenantConcurrency(tenantId);

async function writer() {
  const [version, path, username, modulePath] = process.argv.slice(2);
  const options = { path, username, password: process.env.DRILL_PASSWORD, retryStrategy: () => null, lazyConnect: true };
  const redis = new Redis(options);
  redis.on('error', () => {});
  const { createRedisAgentCoordinator } = await import(modulePath);
  const coordinator = createRedisAgentCoordinator(redis);
  const input = { tenantId, runId: IdFactory.agentRun(), limit: 1, leaseMs: 1200 };
  let handle;
  await redis.connect();
  process.on('message', async op => {
    try {
      if (op === 'take') handle = await coordinator.acquireConcurrencySlot(input);
      if (op === 'drop') {
        if (version === 'old') await coordinator.releaseConcurrencySlot(tenantId, input.runId);
        else await handle.release();
      }
      if (op === 'late') await coordinator.renewLockAndSlot(input);
      if (op === 'reconnect') {
        const fresh = new Redis(options);
        let authError;
        fresh.on('error', error => { authError = error; });
        try {
          await fresh.connect();
          await createRedisAgentCoordinator(fresh).acquireConcurrencySlot(input);
        } catch (error) { throw authError ?? error; } finally { fresh.disconnect(); }
      }
      process.send(op === 'take' ? Boolean(handle) : 'ok');
    } catch (error) { process.send({ denied: String(error.message).match(/WRONGPASS|NOPERM|closed|ACLCAT/i)?.[0] }); }
  });
  process.send('ready');
}

async function startWriter(server, dir, version, username, children) {
  const password = randomUUID();
  await server.acl('SETUSER', username, 'on', '>' + password, '~*', '+@all', '-@admin', '-@dangerous', '+eval', '+info');
  const modulePath = version === 'old' ? dir + '/redis-coordinator.js' : root + 'dist/coordination/redis-coordinator.js';
  const child = fork(script, [version, server.options.path, username, modulePath], {
    env: { PATH: process.env.PATH, DRILL_PASSWORD: password, DRILL_TENANT: tenantId },
  });
  children.push(child);
  const reply = async () => (await once(child, 'message', { signal: AbortSignal.timeout(5000) }))[0];
  assert.equal(await reply(), 'ready');
  return { child, async call(op) { const response = reply(); child.send(op); return response; } };
}

async function isolate(server, writer, username) {
  writer.child.kill('SIGSTOP');
  try {
    await server.acl('SETUSER', username, 'off', 'resetpass', '-@all');
    assert.ok(await server.client('KILL', 'USER', username) >= 1);
  } finally { writer.child.kill('SIGCONT'); }
  assert.match((await writer.call('reconnect')).denied, /WRONGPASS/i);
}

async function exercise(server, dir, children) {
  const launch = (version, user) => startWriter(server, dir, version, user, children);
  const old = await launch('old', 'legacy');
  const current = await launch('new', 'current');
  assert.equal(await old.call('take'), true);
  assert.equal(await current.call('take'), false);
  assert.equal(await server.zcard(key), 1);
  await isolate(server, old, 'legacy');
  assert.ok((await old.call('late')).denied);
  // 等旧槽自然到期。仅在没有活跃成员后重新开放入口。
  await delay(1400);
  assert.equal(await server.zcount(key, Date.now(), '+inf'), 0);
  assert.equal(await current.call('take'), true);
  await delay(2700);
  assert.equal(await server.zcard(key), 1);
  assert.ok(await server.zcount(key, Date.now(), '+inf'));
  const probe = await launch('new', 'probe');
  assert.equal(await probe.call('take'), false);
  await isolate(server, probe, 'probe');
  assert.equal(await current.call('drop'), 'ok');
  await isolate(server, current, 'current');
  assert.equal(await server.dbsize(), 0);
  const rollback = await launch('old', 'rollback');
  assert.equal(await rollback.call('take'), true);
  assert.equal(await rollback.call('drop'), 'ok');
  assert.equal(await server.dbsize(), 0);
}

async function checkPending(server) {
  // 仍有持久任务时只启用兼容恢复者，禁止旧协议处理未决任务。
  const input = { tenantId, pool: 'media_async', minute: 'probe', limit: 1, rpm: 10, tpm: 100,
    tokens: 5, ttlMs: 30000, persistentJobId: IdFactory.modelAsyncJob() };
  const logger = createLogger('cutover', 'silent');
  const slot = RedisKeys.modelRuntimeConcurrency(tenantId, input.pool);
  const rpm = RedisKeys.modelRuntimeRpm(tenantId, input.pool, input.minute);
  const tpm = RedisKeys.modelRuntimeTpm(tenantId, input.pool, input.minute);
  await acquireModelSlot(server, input, logger);
  await assert.rejects(acquireModelSlot(server, input, logger), { code: 'MODEL_RATE_LIMITED' });
  assert.deepEqual(await server.zrange(slot, 0, -1), [input.persistentJobId]);
  assert.deepEqual(await server.mget(rpm, tpm), ['1', '5']);
}

async function main() {
  const dir = await mkdtemp(root + '.cutover-');
  const path = '/tmp/lease-' + randomUUID() + '.sock';
  const children = [];
  const instance = spawn('redis-server', ['--port', '0', '--unixsocket', path, '--unixsocketperm', '700',
    '--save', '', '--appendonly', 'no', '--dir', dir], { stdio: 'ignore' });
  const server = new Redis({ path, lazyConnect: true, retryStrategy: () => null });
  try {
    for (const file of ['redis-coordinator', 'lua-scripts']) {
      const source = execFileSync('git', ['show', baseline + ':packages/agent-runtime/src/coordination/' + file + '.ts'],
        { cwd: root, encoding: 'utf8' });
      await writeFile(dir + '/' + file + '.js', stripTypeScriptTypes(source));
    }
    for (let i = 0; i < 100 && !await access(path).then(() => true, () => false); i++) await delay(20);
    await server.connect();
    await exercise(server, dir, children);
    await checkPending(server);
    process.stdout.write('旧版隔离、自然排空、跨期独占、回滚及组合准入验证通过\n');
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    server.disconnect();
    instance.kill();
    if (instance.exitCode === null && !instance.signalCode) await once(instance, 'exit');
    await rm(path, { force: true });
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.send) await writer();
else await main();
