import http from 'node:http';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { encodeSessionArchiveZstd, type LingshuSessionEvent, type LingshuSessionHeader } from '@lingshu/agent-runtime';
import {
  agentEventRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  hitlApprovalRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory, MERCHANT_CONTEXT_HEADER,
  type AgentRunId,
  type AgentTurnId,
  type FileId,
  type HitlApprovalId,
  type SessionId,
  type StoreId,
  type SurfaceId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from './helpers/batch-walk-serial-lock.js';

requireTestEnv({ database: true, redis: true });

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const describeIfLive = describe;

function extractSessionCookie(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const hit = list.find((c) => c.startsWith('ls_sid='));
  return hit ? hit.split(';')[0]! : '';
}

describeIfLive('商家端多会话 AI 工作台与审批中心后端增量契约真机 PG+Redis 集成测试', () => {
  const logger = createLogger('test-merchant-workbench-approvals', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let serial: BatchWalkSerialLock;
  let app: FastifyInstance;
  let workerStubServer: http.Server;
  let workerStubPort = 0;
  const dispatchedWorkerPayloads: Array<Record<string, unknown>> = [];

  let tenantId: TenantId;
  let storeId: StoreId;
  let ownerUserId: UserId;
  let ownerCookie = '';
  let operatorUserId: UserId;
  let operatorCookie = '';

  let sessionId: SessionId;
  let seedRunId: AgentRunId;
  let approvalUrgentId: HitlApprovalId;
  let approvalNormalId: HitlApprovalId;
  let approvalPersonalId: HitlApprovalId;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    serial = await acquireBatchWalkSerialLock(testRedisUrl!);
    // 启动本地轻桩接收 agent-worker 派发请求，验证 selectedSkillCodes 等透传字段
    workerStubServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          dispatchedWorkerPayloads.push(parsed);
        } catch {
          // 忽略非 JSON 请求体
        }
        res.statusCode = 202;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, accepted: true }));
      });
    });
    await new Promise<void>((resolve) => {
      workerStubServer.listen(0, '127.0.0.1', () => {
        const addr = workerStubServer.address();
        if (addr && typeof addr === 'object') workerStubPort = addr.port;
        resolve();
      });
    });

    const testEnv: ApiEnv = loadEnv({
      NODE_ENV: 'test',
      API_PORT: '3000',
      API_HOST: '127.0.0.1',
      DATABASE_URL: testDbUrl!,
      REDIS_URL: testRedisUrl!,
      MODEL_CREDENTIAL_SECRET: 'test-model-credential-secret-at-least-32-chars',
      AGENT_WORKER_INTERNAL_URL: `http://127.0.0.1:${workerStubPort}`,
      AGENT_WORKER_INTERNAL_TOKEN: 'test-internal-token-workbench',
    });

    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    app = await buildApp({
      env: testEnv,
      db: dbHandle,
      redis: redisHandle,
      complianceSemanticReviewPort: {
        review: async () => ({ decision: 'PASS', confidenceBps: 10000 }),
      },
    });

    // 1. 注册老板账号并获取 Cookie
    const ownerMobile = `138${String(Date.now()).slice(-8)}`;
    await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: ownerMobile, scene: 'register' },
    });
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: ownerMobile,
        code: '123456',
        password: 'Password123',
        companyName: `灵枢工作台验收_${Date.now().toString(36).slice(-4)}`,
        displayName: '验收老板',
        industry: 'retail',
      },
    });
    expect(regRes.statusCode).toBe(201);
    ownerCookie = extractSessionCookie(regRes.headers['set-cookie']);
    const regBody = regRes.json() as {
      data: {
        tenant: { id: TenantId };
        user: { id: UserId };
        stores: Array<{ id: StoreId }>;
      };
    };
    tenantId = regBody.data.tenant.id;
    ownerUserId = regBody.data.user.id;
    storeId = regBody.data.stores[0]!.id;

    // 1b. 为测试租户发放算力积分，使 POST /messages 正常通过余额前置门禁
    await app.creditCenter.creditService.grantCredits(
      {
        traceId: IdFactory.trace(),
        tenantId,
        userId: ownerUserId,
        role: 'tenant_owner',
      },
      {
        bucketCategory: 'TOPUP',
        priority: 20,
        points: 1000,
        unitValueMicros: 1000,
        sourceDomain: 'test_seed',
        sourceType: 'test_grant',
        sourceRefId: `seed_wb_${Date.now()}`,
        idempotencyKey: `seed_wb_${Date.now()}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    );

    // 2. 创建门店执行专员并登录获取 Cookie（验证角色分流与 pending-count 返 0）
    const opMobile = `137${String(Date.now() + 17).slice(-8)}`;
    const createOpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/team/members',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        mobile: opMobile,
        displayName: '李运营',
        role: 'store_manager',
        storeId,
      },
    });
    expect(createOpRes.statusCode).toBe(201);
    operatorUserId = (createOpRes.json() as { data: { member: { id: UserId } } }).data.member.id;

    await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: opMobile, scene: 'login' },
    });
    const opLoginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/sms',
      payload: { mobile: opMobile, code: '123456' },
    });
    expect(opLoginRes.statusCode).toBe(200);
    operatorCookie = extractSessionCookie(opLoginRes.headers['set-cookie']);

    // 同店降权保留原 SID，后续审批及权限断言必须以运营身份执行。
    const demotion = await app.inject({
      method: 'PATCH', url: `/api/v1/merchant/team/members/${operatorUserId}`,
      headers: { cookie: ownerCookie }, payload: { role: 'store_operator' },
    });
    expect(demotion.statusCode).toBe(200);
    expect(demotion.json().data.revokedSessions).toBe(0);
    const me = await app.inject({
      method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: operatorCookie },
    });
    expect(me.json().data.user.role).toBe('store_operator');

    // 3. 创建一条真实工作台会话，并在真实 PG 中种入 3 条不同临期与权限域的 PENDING 审批单
    const createSessRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/agent/sessions',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: { title: '周末促销策划会话', visibilityScope: 'TENANT_SHARED' },
    });
    expect(createSessRes.statusCode).toBe(201);
    sessionId = (createSessRes.json() as { data: { id: SessionId } }).data.id;

    seedRunId = IdFactory.agentRun();
    const runId = seedRunId;
    const now = Date.now();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentRunRepository.create(tx, tenantId, {
        id: runId,
        sessionId,
        threadId: IdFactory.agentThread(),
        turnId: IdFactory.agentTurn(),
        storeId,
        triggeredBy: operatorUserId,
        agentCode: 'orchestrator',
        traceId: IdFactory.trace(),
        idempotencyKey: `run_seed_${now}`,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 8,
        maxRunCredits: 1000,
      });

      approvalUrgentId = IdFactory.hitlApproval();
      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalUrgentId,
        storeId,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        actionType: 'content.publish',
        toolName: 'publish_xiaohongshu_note',
        toolCallId: `tc_urgent_${now}`,
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'content.publish',
        title: '临期笔记发布审批',
        summary: '确认发布小红书周末促销种草笔记',
        originalArgs: { title: '原促销标题', content: '周末到店享好礼' },
        checkpointRef: {
          connectorId: 'conn_test_xhs',
          rawJsonSchema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              content: { type: 'string' },
            },
          },
        },
        requestedBy: operatorUserId,
        expiresAt: new Date(now + 30 * 60_000),
      });

      approvalNormalId = IdFactory.hitlApproval();
      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalNormalId,
        storeId,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        actionType: 'lead.handoff',
        toolName: 'handoff_lead_to_store',
        toolCallId: `tc_normal_${now}`,
        level: 'L3_STRONG_APPROVAL',
        requiredPermission: 'lead.handoff',
        title: '高意向线索转人工',
        summary: '将高意向客户交接给门店跟进',
        originalArgs: { leadName: '张先生' },
        requestedBy: operatorUserId,
        expiresAt: new Date(now + 120 * 60_000),
      });

      approvalPersonalId = IdFactory.hitlApproval();
      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalPersonalId,
        storeId,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        actionType: 'connector.oauth_authorize',
        toolName: 'connector_oauth_authorize',
        toolCallId: `tc_personal_${now}`,
        level: 'L3_STRONG_APPROVAL',
        requiredPermission: 'content.publish',
        title: '运营个人企微授权确认',
        summary: '绑定个人账号，仅本人可确认',
        originalArgs: { authScope: 'USER_PERSONAL' },
        checkpointRef: { authScope: 'USER_PERSONAL' },
        requestedBy: operatorUserId,
        expiresAt: new Date(now + 10 * 60_000),
      });
    });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await app?.close().catch(() => undefined);
    await new Promise<void>((resolve) => {
      if (!workerStubServer) return resolve();
      workerStubServer.close(() => resolve());
    });

    // 严格零残留：清理本测试租户全部 PG 数据与 Redis Key（事务内注入 RLS 平台管理员上下文）
    if (tenantId) {
      const client = await dbHandle.pool.connect().catch(() => null);
      if (client) {
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
          for (const tbl of [
            'tenant_agent_memories',
            'hitl_approvals',
            'agent_thread_states',
            'agent_ledger_entries',
            'agent_events',
            'agent_runs',
            'agent_turns',
            'agent_threads',
            'agent_sessions',
            'agent_skills',
            'storage_files',
            'credit_ledger_allocations',
            'credit_ledger',
            'credit_holds',
            'credit_buckets',
            'credit_accounts',
            'team_join_requests',
            'team_invites',
            'user_stores',
            'stores',
            'users',
            'tenants',
          ]) {
            const col = tbl === 'tenants' ? 'id' : 'tenant_id';
            await client.query('SAVEPOINT sp_clean');
            await client.query(`DELETE FROM ${tbl} WHERE ${col} = $1`, [tenantId]).catch(async () => {
              await client.query('ROLLBACK TO SAVEPOINT sp_clean').catch(() => undefined);
            });
          }
          await client.query('COMMIT');
        } catch {
          await client.query('ROLLBACK').catch(() => undefined);
        } finally {
          client.release();
        }
      }
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`).catch(() => []);
      if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    }

    await serial?.release();
    await redisHandle?.close().catch(() => undefined);
    await dbHandle?.close().catch(() => undefined);
  });

  it('旧页面不能用新 Cookie 写团队、注销或续期新会话', async () => {
    const url = '/api/v1/merchant/auth/me';
    const old = await app.inject({ method: 'GET', url, headers: { cookie: operatorCookie } });
    const expected = String(old.headers[MERCHANT_CONTEXT_HEADER]);
    expect(expected).toHaveLength(43);
    const headers = { cookie: ownerCookie, [MERCHANT_CONTEXT_HEADER]: expected };
    for (const path of ['auth/logout', `team/members/${operatorUserId}/disable`]) {
      const stale = await app.inject({ method: 'POST', url: '/api/v1/merchant/' + path, headers });
      expect(stale.statusCode).toBe(401);
      expect(stale.headers['set-cookie']).toBeUndefined();
    }
    for (const cookie of [ownerCookie, operatorCookie]) {
      const current = await app.inject({ method: 'GET', url, headers: { cookie } });
      expect(current.statusCode).toBe(200);
    }
  });

  it('契约 1：GET /agent/approvals/pending-count 排除他人 USER_PERSONAL，且执行专员固定返 0', async () => {
    const ownerRes = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/agent/approvals/pending-count',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });
    expect(ownerRes.statusCode).toBe(200);
    // 3 条 PENDING 中有 1 条为运营的 USER_PERSONAL，老板可拍板数应为 2
    expect((ownerRes.json() as { data: { pendingCount: number } }).data.pendingCount).toBe(2);

    const opRes = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/agent/approvals/pending-count',
      headers: { cookie: operatorCookie, 'x-store-id': storeId },
    });
    expect(opRes.statusCode).toBe(200);
    expect((opRes.json() as { data: { pendingCount: number } }).data.pendingCount).toBe(0);
  });

  it('契约 2：GET /agent/approvals 支持筛选、临期排序（expires_asc）、分页与可读名称投影', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/agent/approvals?status=PENDING&sort=expires_asc&page=1&pageSize=2&storeId=${storeId}`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });
    expect(res.statusCode).toBe(200);
    const data = (
      res.json() as {
        data: {
          items: Array<{
            id: string;
            title: string;
            requestedByName: string;
            agentName: string;
            actionLabel: string;
            storeName: string | null;
            authScope: string;
            canDecide: boolean;
            cannotDecideReason?: string;
          }>;
          total: number;
          page: number;
          pageSize: number;
        };
      }
    ).data;

    expect(data.total).toBe(3);
    expect(data.page).toBe(1);
    expect(data.pageSize).toBe(2);
    expect(data.items).toHaveLength(2);
    // 临期置顶顺序：10min (personal) -> 30min (urgent)
    expect(data.items[0]!.id).toBe(approvalPersonalId);
    expect(data.items[0]!.authScope).toBe('USER_PERSONAL');
    expect(data.items[0]!.canDecide).toBe(false);
    expect(data.items[0]!.cannotDecideReason).toBeTruthy();

    expect(data.items[1]!.id).toBe(approvalUrgentId);
    expect(data.items[1]!.requestedByName).toBe('李运营');
    expect(data.items[1]!.agentName).toBe('AI 经营总管家');
    expect(data.items[1]!.actionLabel).toBeTruthy();
    expect(data.items[1]!.canDecide).toBe(true);

    // 关键词过滤
    const kwRes = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/agent/approvals?keyword=${encodeURIComponent('临期笔记')}`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });
    expect(kwRes.statusCode).toBe(200);
    const kwItems = (kwRes.json() as { data: { items: Array<{ id: string }> } }).data.items;
    expect(kwItems.map((i) => i.id)).toEqual([approvalUrgentId]);
  });

  it('契约 3：GET /agent/skills?includeOfficial=true&enabledOnly=true 合并官方与已启用企业技能', async () => {
    const enabledCode = `tn_skill_on_${Date.now().toString(36).slice(-4)}`;
    const disabledCode = `tn_skill_off_${Date.now().toString(36).slice(-4)}`;

    const createOn = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/agent/skills',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        skillCode: enabledCode,
        title: '门店爆款文案模板',
        summary: '用于生成社区团购种草文案',
        content: '# 模板\n突出邻里体验',
        enabled: true,
      },
    });
    expect(createOn.statusCode).toBe(201);

    const createOff = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/agent/skills',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        skillCode: disabledCode,
        title: '已停用旧模板',
        summary: '不应返回',
        content: '# 已停用',
        enabled: false,
      },
    });
    expect(createOff.statusCode).toBe(201);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/agent/skills?includeOfficial=true&enabledOnly=true',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { data: { items: Array<{ skillCode: string; enabled: boolean }> } }).data.items;
    const codes = items.map((i) => i.skillCode);
    expect(codes).toContain(enabledCode);
    expect(codes).not.toContain(disabledCode);
    expect(items.every((i) => i.enabled)).toBe(true);
  });

  it('契约 4 & 5：POST /messages 拦截越权 a2uiAction、透传 selectedSkillCodes，并支持 chat_attachment 预签名', async () => {
    // 4a. 越权 a2uiAction（特权裁决字段 approved: true）应被后端护栏拦截
    const badActionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        content: '绕过审批直接发布',
        a2uiAction: {
          surfaceId: 'sfc_malicious',
          componentId: 'btn_bad',
          actionName: 'publish_content',
          formValues: { approved: true },
          idempotencyKey: `a2ui_bad_${Date.now()}`,
        },
        idempotencyKey: `msg_bad_${Date.now()}`,
      },
    });
    expect([400, 403, 422]).toContain(badActionRes.statusCode);

    // 4b. 合法消息携带 selectedSkillCodes 与安全 a2uiAction，成功写入 PG agent_turns 并透传 executionOptionsJson
    const okRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        content: '按爆款模板生成周末活动方案',
        selectedSkillCodes: ['xiaohongshu_copywriting'],
        a2uiAction: {
          surfaceId: 'sfc_ok',
          componentId: 'btn_ok',
          actionName: 'generate_plan',
          formValues: { topic: '周末满减' },
          idempotencyKey: `a2ui_ok_${Date.now()}`,
        },
        idempotencyKey: `msg_ok_${Date.now()}`,
      },
    });
    expect(okRes.statusCode).toBe(202);
    const okReceipt = (okRes.json() as { data: { turnId: AgentTurnId; status: string } }).data;
    expect(okReceipt.turnId).toBeTruthy();
    expect(okReceipt.status).toBe('QUEUED');
    const createdTurn = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, okReceipt.turnId),
    );
    expect(createdTurn).not.toBeNull();
    expect((createdTurn?.executionOptionsJson as Record<string, unknown>)?.['selectedSkillCodes']).toEqual([
      'xiaohongshu_copywriting',
    ]);

    // 5. chat_attachment 附件预签名契约
    const presignRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/files/presign',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        bizDomain: 'agent',
        bizScene: 'chat_attachment',
        fileName: 'menu-poster.png',
        mimeType: 'image/png',
        declaredSizeBytes: 1024 * 128,
        idempotencyKey: `att_presign_${Date.now()}`,
      },
    });
    expect([200, 201]).toContain(presignRes.statusCode);
    const presignData = (presignRes.json() as { data: { fileId: string; uploadUrl?: string } }).data;
    expect(presignData.fileId).toBeTruthy();
  });

  it('契约 6 & 7：decideApproval 改稿沉淀偏好返回 preferenceCreatedId，且 getSessionDetail 合并 hitl_approval.resolvedState', async () => {
    // 6. 老板微调批准并勾选「记住本次修改偏好」
    const decideRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/agent/approvals/${approvalUrgentId}/decide`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        decision: 'APPROVED_WITH_EDITS',
        editedArgs: { title: '周末邻里专享好礼', content: '周末到店享好礼' },
        rememberPreference: true,
        preferenceSummary: '标题采用邻里亲切风格',
        idempotencyKey: `decide_edit_${Date.now()}`,
      },
    });
    expect(decideRes.statusCode).toBe(200);
    const decideData = (
      decideRes.json() as {
        data: {
          approval: { status: string };
          preferenceCreatedId: string | null;
        };
      }
    ).data;
    expect(decideData.approval.status).toBe('APPROVED_WITH_EDITS');
    expect(decideData.preferenceCreatedId).toBeTruthy();

    // 验证偏好记忆已真实落盘 PG
    const memRes = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/agent/memories',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });
    expect(memRes.statusCode).toBe(200);
    const memItems = (memRes.json() as { data: { items: Array<{ id: string }> } }).data.items;
    expect(memItems.some((m) => m.id === decideData.preferenceCreatedId)).toBe(true);

    // 7. 写入含 hitl_approval 卡片的 v4 zstd 会话归档，验证 getSessionDetail 实时合并 resolvedState
    const header: LingshuSessionHeader = {
      version: 4,
      id: sessionId,
      createdAt: Date.now(),
      isSeeded: false,
      agentPreset: 'orchestrator',
    };
    const events: LingshuSessionEvent[] = [
      {
        seq: 1,
        time: Date.now(),
        type: 'assistant/message',
        data: {
          text: '已为您准备好发布方案，请确认：',
          a2uiSurfaces: [
            {
              version: '1.0',
              createSurface: {
                surfaceId: 'sfc_replay_hitl' as SurfaceId,
                catalogId: 'lingshu.business',
                catalogVersion: '1.0',
              },
            },
            {
              version: '1.0',
              updateComponents: {
                surfaceId: 'sfc_replay_hitl' as SurfaceId,
                rootComponentId: 'h_replay',
                components: [
                  {
                    id: 'h_replay',
                    component: 'hitl_approval',
                    props: {
                      approvalId: approvalUrgentId,
                      level: 'L2_INLINE_CONFIRM',
                      title: '临期笔记发布审批',
                      summary: '确认发布小红书周末促销种草笔记',
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    ];
    const archiveBuf = await encodeSessionArchiveZstd(header, 0, events);

    // 通过真实文件服务预签名 + mockCos 上传并绑定至 session.archiveFileId
    const archPresign = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/files/presign',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        bizDomain: 'agent',
        bizScene: 'chat_attachment',
        fileName: 'session-archive.pdf',
        mimeType: 'application/pdf',
        declaredSizeBytes: archiveBuf.length,
        idempotencyKey: `arch_${Date.now()}`,
      },
    });
    expect([200, 201]).toContain(archPresign.statusCode);
    const { fileId, uploadUrl, headers: uploadHeaders } = (
      archPresign.json() as { data: { fileId: FileId; uploadUrl: string; headers?: Record<string, string> } }
    ).data;
    const parsedUploadUrl = new URL(uploadUrl, 'http://127.0.0.1');
    const putPath = parsedUploadUrl.pathname + parsedUploadUrl.search;
    const putRes = await app.inject({
      method: 'PUT',
      url: putPath,
      headers: { 'content-type': 'application/pdf', ...(uploadHeaders ?? {}) },
      payload: archiveBuf,
    });
    expect(putRes.statusCode).toBe(200);
    await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/files/${fileId}/confirm`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const thread = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
      });
      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: thread.id as never,
        runId: seedRunId,
        events: events.map((e) => ({
          eventType: e.type,
          payloadJson: e.data,
          ignorable: Boolean(e.ignorable),
        })),
      });
    });

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/agent/sessions/${sessionId}`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = (
      detailRes.json() as {
        data: {
          messages: Array<{
            a2uiSurfaces?: Array<{
              updateComponents?: {
                components: Array<{
                  component: string;
                  props: { resolvedState?: { status: string; decidedByName: string | null } };
                }>;
              };
            }>;
          }>;
        };
      }
    ).data;

    const hitlComp = detail.messages[0]?.a2uiSurfaces
      ?.find((s) => 'updateComponents' in s)
      ?.updateComponents?.components.find((c) => c.component === 'hitl_approval');
    expect(hitlComp?.props.resolvedState?.status).toBe('APPROVED_WITH_EDITS');
    expect(hitlComp?.props.resolvedState?.decidedByName).toBe('验收老板');

    // 8. 渐进授权规则查询与切换（AC-08）
    const putTrustRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/merchant/agent/progressive-trust',
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
      payload: {
        storeId,
        agentCode: 'orchestrator',
        actionType: 'content.publish',
        upgradedToAuto: true,
      },
    });
    expect(putTrustRes.statusCode).toBe(200);

    const listTrustRes = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/agent/progressive-trust?storeId=${storeId}`,
      headers: { cookie: ownerCookie, 'x-store-id': storeId },
    });
    expect(listTrustRes.statusCode).toBe(200);
    const trustItems = (
      listTrustRes.json() as { data: { items: Array<{ actionType: string; upgradedToAuto: boolean }> } }
    ).data.items;
    expect(trustItems.some((t) => t.actionType === 'content.publish' && t.upgradedToAuto)).toBe(true);
  });
});
