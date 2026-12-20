/**
 * 按生产源码定位租约边界。withLock 直接运行原回调，手动持锁的长流程单独执行其检查表达式。
 * 不提供后续业务依赖，若提前触发业务访问或吞掉失权，测试必须失败。完整流程另跑业务集成测试。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { Redis } from 'ioredis';
import { IdFactory, RedisKeys } from '@lingshu/shared';
import { requireTestEnv } from '@lingshu/shared/test-env';
import { createRedisLock, checkpointBatchWalkLock } from '../dist/index.js';
import { withTenantTransaction, createDbPool } from '../../db/dist/index.js';
import { assertKbIngestLease } from '../../kb/dist/services/kb-ingest-concurrency.js';
import * as kyb from '../../../apps/api/dist/modules/kyb/domain/kyb.domain.js';
import { mapKybUniqueConstraintError } from '../../../apps/api/dist/modules/kyb/kyb.store.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const env = requireTestEnv({ redis: true, database: true });
const redis = new Redis(env.redisUrl);
const pool = createDbPool(env.databaseUrl);
const tenantId = IdFactory.tenant();
const lock = createRedisLock(redis);
const entries = [];
const line = node => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;

function compile(expression, context = {}) {
  const code = ts.transpileModule('(' + expression + ')', {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
  }).outputText;
  return runInNewContext(code, {
    ...kyb, mapKybUniqueConstraintError, nowFn: () => new Date(), withTenantTransaction,
    input: { creditCode: 'TESTCODE', legalPersonIdNo: 'TEST' }, ctx: { tenantId },
    deps: { db: pool.db, env: { KYB_ID_HASH_SALT: 'fixture' } }, ...context,
  });
}

function collect(source) {
  const nodes = [];
  const variables = new Map();
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) variables.set(node.name.getText(), node.initializer);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ['withLock', 'acquire'].includes(node.expression.name.text)) nodes.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const node of nodes) {
    const target = node.expression.getText();
    // 底层包装函数由上层入口覆盖，主动运营的第二份资格单列在槽测试。
    if (['this.acquire', 'deps.concurrencySlot.acquire'].includes(target)) continue;
    const resolve = arg => ts.isIdentifier(arg) ? variables.get(arg.text) : arg;
    const options = resolve(node.arguments[0]).getText();
    const ttl = options.match(/ttlMs:\s*([\w]+)/)?.[1];
    const value = variables.get(ttl)?.getText() ?? ttl;
    const ttlMs = Number(value.replaceAll('_', ''));
    assert.ok(ttlMs > 0 && /autoRenew:\s*true/.test(options), source.fileName + ':' + line(node));
    const callback = node.arguments[1] && resolve(node.arguments[1]);
    const invoke = callback ? compile(callback.getText()) : manual(source, node);
    entries.push({ file: source.fileName, at: line(node), ttlMs, kind: callback ? '回调' : '检查点', invoke });
  }
}

function manual(source, node) {
  const name = source.fileName.split('/').pop();
  const rest = source.text.slice(node.end);
  if (name.startsWith('kb-')) {
    assert.match(rest, /assertKbIngestLease\(\w+, (?:slot\.guard|lease\?\.guard)\)/);
    return handle => assertKbIngestLease(handle);
  }
  if (name === 'lead-sla-sweep.handler.ts') {
    assert.match(rest, /guard: lockHandle/);
    const service = readFileSync(root + 'packages/core-domains/src/lead/lead-sla-sweep.service.ts', 'utf8');
    assert.match(service, /await opts\?\.guard\?\.checkpoint\('remote'\)/);
    return compile("async guard => { const opts = { guard }; " + service.match(/await opts\?\.guard\?\.checkpoint\('remote'\);/)[0] + " }");
  }
  if (name === 'batch-walk-lock.ts') return checkpointBatchWalkLock;
  if (name === 'batch-walk-serial-lock.ts') {
    assert.match(rest, /await handle\.release\(/);
    return handle => handle.checkpoint('remote');
  }
  const owner = node.parent.parent.name.getText();
  const call = owner + ".checkpoint('remote')";
  assert.ok(rest.includes(call), name + ':' + line(node));
  const check = rest.slice(rest.indexOf(call), rest.indexOf(call) + call.length);
  return compile('async ' + owner + ' => { await ' + check + '; }');
}

async function fault(entry) {
  const resource = 'lease-audit-' + IdFactory.trace();
  const opts = { target: { scope: 'tenant', tenantId, resource }, ttlMs: entry.ttlMs, autoRenew: true };
  const key = RedisKeys.tenant(tenantId, 'lock', resource);
  let successor;
  let reached = false;
  const start = async handle => {
    // 在检查点前让原持有者过期，由第二个真实持有者接管。
    assert.equal(await redis.pexpire(key, 0), 1);
    successor = await lock.acquire(opts);
    assert.ok(successor);
    await entry.invoke(handle);
    reached = true;
  };
  try {
    await assert.rejects(lock.withLock(opts, start), error =>
      error.code === 'LEASE_LOST' || error.cause?.code === 'LEASE_LOST' ||
      (entry.file.includes('/kb/') && error.code === 'RESOURCE_CONFLICT'));
    assert.equal(reached, false);
    await successor.checkpoint('remote');
    assert.equal(await lock.acquire(opts), null);
  } finally {
    await successor?.release();
    assert.equal(await redis.exists(key), 0);
  }
}

try {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'apps', 'packages'],
    { cwd: root, encoding: 'utf8', maxBuffer: 4_000_000 }).split('\n').sort();
  for (const file of files) {
    if (!file.endsWith('.ts') || /\.(test|spec)\.ts$|\/test\//.test(file) || !existsSync(root + file)) continue;
    const text = readFileSync(root + file, 'utf8');
    if (/\.(?:withLock|acquire)\s*\(/.test(text)) collect(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  for (const entry of entries) {
    try { await fault(entry); }
    catch (cause) { throw new Error(entry.file + ':' + entry.at, { cause }); }
    process.stdout.write('| ' + entry.file + ':' + entry.at + ' | ' + entry.ttlMs / 1000 + ' | ' + entry.kind + ' | 通过 |\n');
  }
  assert.ok(entries.length >= 43);
} finally {
  redis.disconnect();
  await pool.close();
}
