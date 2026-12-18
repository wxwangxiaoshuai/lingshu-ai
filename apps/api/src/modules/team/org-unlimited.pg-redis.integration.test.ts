import { randomInt, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createDbPool, deleteCapabilityTestFixtures, stores, teamInvites, teamJoinRequests, tenants, users,
  userRepository, withPlatformAdminTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createLogger, IdFactory } from '@lingshu/shared';
import { assertTestPing, requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { buildApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { createRedisSessionStore } from '../../infra/session/session.store.js';

it('体验企业可并发扩店和审批超过原人数限制，同一申请只能成功一次', async () => {
  const live = requireTestEnv({ database: true, redis: true });
  const logger = createLogger('org-unlimited-test', 'silent');
  const db = createDbPool({ connectionString: requiredDatabaseUrl(live), logger });
  const redis = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
  const tenantId = IdFactory.tenant();
  const storeId = IdFactory.store();
  const ownerId = IdFactory.user();
  const inviteId = IdFactory.teamInvite();
  const requests = Array.from({ length: 12 }, () => IdFactory.teamJoinRequest());
  const sessions = createRedisSessionStore(redis.client);
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let seeded = false;
  try {
    await assertTestPing(await db.ping(), 'PostgreSQL');
    await assertTestPing(await redis.ping(), 'Redis');
    const mobileSuffix = String(randomInt(10_000_000, 90_000_000));
    await withPlatformAdminTransaction(db.db, async tx => {
      await tx.insert(tenants).values({ id: tenantId, name: '组织不限量测试_' + tenantId, industry: 'retail' });
      await tx.insert(stores).values({ id: storeId, tenantId, name: '总店' });
      await tx.insert(users).values({ id: ownerId, tenantId, storeId, mobile: '139' + mobileSuffix,
        displayName: '测试主理人', role: 'tenant_owner', passwordHash: 'test_only' });
      await tx.insert(teamInvites).values({ id: inviteId, tenantId, storeId, role: 'store_operator',
        token: randomUUID(), expiresAt: new Date(Date.now() + 60_000), createdBy: ownerId });
      await tx.insert(teamJoinRequests).values(requests.map((id, index) => ({
        id, tenantId, storeId, inviteId, role: 'store_operator' as const,
        mobile: '138' + String(Number(mobileSuffix) + index), displayName: '申请人' + index, passwordHash: 'test_only',
      })));
    });
    seeded = true;
    app = await buildApp({ db, redis, sessionStore: sessions, env: loadEnv({
      NODE_ENV: 'test', LOG_LEVEL: 'silent', SMS_PROVIDER: 'dev', SMS_DEV_FIXED_CODE: '123456',
      COOKIE_SECRET: 'test-cookie-secret-123456', WECHAT_PAY_MODE: 'mock',
    }) });
    const session = await sessions.createSession({ tenantId, userId: ownerId, role: 'tenant_owner', scope: 'merchant' });
    const headers = { cookie: 'ls_sid=' + session.sid };
    const create = (index: number) => app!.inject({ method: 'POST', url: '/api/v1/merchant/stores', headers,
      payload: { name: '分店' + index } });
    const created = await Promise.all([0, 1, 2, 3].map(create));
    expect(created.map((res) => res.statusCode)).toEqual([201, 201, 201, 201]);
    const approve = (id: string) => app!.inject({ method: 'POST', url: '/api/v1/merchant/team/join-requests/' + id + '/approve', headers, payload: {} });
    const results = await Promise.all(requests.map(approve).concat(approve(requests[0]!)));
    expect(results.filter(res => res.statusCode === 200)).toHaveLength(12);
    expect(results.filter(res => res.statusCode === 409)).toHaveLength(1);
    const listed = await app.inject({ method: 'GET', url: '/api/v1/merchant/stores', headers });
    expect(listed.json().data).toMatchObject({ activeCount: 5 });
    const members = await withPlatformAdminTransaction(db.db, tx => userRepository.listByTenant(tx, tenantId));
    expect(members).toHaveLength(13);
  } finally {
    try {
      if (seeded) {
        await sessions.revokeUserSessions('merchant', ownerId);
        await deleteCapabilityTestFixtures(db.db, ['team_join_requests', 'team_invites', 'audit_logs', 'users', 'stores', 'tenants'].map(table => ({
          table, column: table === 'tenants' ? 'id' : 'tenant_id', value: tenantId,
        })));
        const keys = await redis.client.keys('ls:' + tenantId + ':*');
        if (keys.length) await redis.client.del(...keys);
      }
    } finally {
      await app?.close();
      await redis.close();
      await db.close();
    }
  }
}, 20_000);
