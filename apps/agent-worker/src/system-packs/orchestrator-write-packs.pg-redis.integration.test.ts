import { Readable } from 'node:stream';
import {
  AgentToolGovernanceRegistry,
  createDbMemorySlotAdapter,
  registerSystemPackGovernanceSpecs,
} from '@lingshu/agent-runtime';
import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
} from '@lingshu/compliance';
import { createAgentMemoryService, createAgentSkillService } from '@lingshu/core-domains/agent-ops';
import {
  createComplianceMerchantService,
  registerComplianceFileScenePolicies,
} from '@lingshu/core-domains/compliance';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
} from '@lingshu/core-domains/infra/storage';
import {
  createDbPool,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  getAiAgentDisplay,
  IdFactory,
  type StoreId,
  type TenantAgentMemoryId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { assembleWorkerSystemPacks } from './index.js';
import { createSysAgentOpsCardBuilders, createSysAgentOpsPack } from './sys-agent-ops.pack.js';
import { createSysCompliancePack } from './sys-compliance.pack.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const PG_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;

describe('总管家系统写操作包与双层记忆 PG+Redis 集成测试', () => {
  const logger = createLogger('test-orchestrator-write-packs');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId = IdFactory.tenant();
  const storeAId = IdFactory.store();
  const storeBId = IdFactory.store();
  const ownerId = IdFactory.user();
  const managerAId = IdFactory.user();
  const operatorAId = IdFactory.user();
  const traceId = IdFactory.trace();

  function makeCtx(role: TenantContext['role'], userId: UserId, storeId: StoreId): TenantContext {
    return {
      tenantId,
      userId,
      role,
      storeId,
      traceId: traceId as TraceId,
      entitlements: { planCode: 'PRO', canExecuteActiveAiTasks: true, allowTempHire: true, enabledAgents: ['orchestrator'] },
    };
  }

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: PG_URL!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    const mobileSuffix = String(Date.now()).slice(-7);
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(
        `INSERT INTO tenants (id, name, industry, status, entitlements_snapshot)
         VALUES ($1, '947集成测试企业', 'beauty_medical', 'ACTIVE', '{"planCode":"PRO"}'::jsonb)`,
        [tenantId],
      );
      await client.query(
        `INSERT INTO stores (id, tenant_id, name, city, status)
         VALUES ($1, $3, '西湖旗舰店', '杭州', 'ACTIVE'), ($2, $3, '滨江分店', '杭州', 'ACTIVE')`,
        [storeAId, storeBId, tenantId],
      );
      await client.query(
        `INSERT INTO users (id, tenant_id, store_id, mobile, password_hash, display_name, role, status)
         VALUES
           ($1, $4, $5, $6, 'hash', '张老板', 'tenant_owner', 'ACTIVE'),
           ($2, $4, $5, $7, 'hash', '李店长', 'store_manager', 'ACTIVE'),
           ($3, $4, $5, $8, 'hash', '王专员', 'store_operator', 'ACTIVE')`,
        [ownerId, managerAId, operatorAId, tenantId, storeAId, `1390${mobileSuffix}`, `1391${mobileSuffix}`, `1392${mobileSuffix}`],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (dbHandle) {
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        await client.query(`DELETE FROM audit_logs WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM tenant_agent_bindings WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM agent_skills WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM tenant_agent_memories WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM compliance_word_entries WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM compliance_dictionaries WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM storage_files WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM users WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM stores WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
        await client.query('COMMIT');
      } catch {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      await dbHandle.close();
    }
    if (redisHandle) {
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
      if (keys.length > 0) await redisHandle.client.del(...keys);
      await redisHandle.close();
    }
  });

  it('同租户跨用户写入相同 topicKey 个人偏好零冲突，Layer 3 注入物理隔离且支持幂等撤销（AC-04 / AC-05）', async () => {
    const gov = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(gov);
    const memorySvc = createAgentMemoryService({ db: dbHandle.db, governancePort: gov });
    const memorySlot = createDbMemorySlotAdapter({ db: dbHandle.db });

    const ownerCtx = makeCtx('tenant_owner', ownerId, storeAId);
    const managerCtx = makeCtx('store_manager', managerAId, storeAId);

    // 1. 品牌画像 + 西湖店覆写客单价
    await memorySvc.upsertBusinessProfile(ownerCtx, {
      scope: 'TENANT',
      fields: { industry: '高端轻医美', priceBand: '3000-8000 元' },
      sourceType: 'CHAT_EXTRACTED',
    });
    await memorySvc.upsertBusinessProfile(managerCtx, {
      scope: 'STORE',
      storeId: storeAId,
      fields: { priceBand: '5000-12000 元' },
      sourceType: 'MANUAL',
    });

    // 2. 老板 A 与店长 B 先后写入相同 topicKey='report_format'，验证 0042 重建唯一索引零 23505 冲突
    const ownerPref = await memorySvc.savePersonalPreference(ownerCtx, {
      topicKey: 'report_format',
      content: '用表格输出数据',
    });
    const managerPref = await memorySvc.savePersonalPreference(managerCtx, {
      topicKey: 'report_format',
      content: '用简短 3 条要点输出',
    });
    expect(ownerPref.mode).toBe('CREATED');
    expect(managerPref.mode).toBe('CREATED');

    // 3. 同用户同 topicKey 原位覆写
    const updatedOwnerPref = await memorySvc.savePersonalPreference(ownerCtx, {
      topicKey: 'report_format',
      content: '优先用表格并附结论',
    });
    expect(updatedOwnerPref.mode).toBe('UPDATED');
    expect(updatedOwnerPref.memory.id).toBe(ownerPref.memory.id);

    // 4. Layer 3 注入：双方均命中合并后的西湖店画像，且个人偏好 100% 物理隔离
    const ownerPrompt = await memorySlot.buildMemorySummary(ownerCtx, 'copywriter');
    const managerPrompt = await memorySlot.buildMemorySummary(managerCtx, 'copywriter');

    expect(ownerPrompt).toContain('行业与品类：高端轻医美');
    expect(ownerPrompt).toContain('客单价区间：5000-12000 元');
    expect(ownerPrompt).toContain('优先用表格并附结论');
    expect(ownerPrompt).not.toContain('用简短 3 条要点输出');

    expect(managerPrompt).toContain('行业与品类：高端轻医美');
    expect(managerPrompt).toContain('客单价区间：5000-12000 元');
    expect(managerPrompt).toContain('用简短 3 条要点输出');
    expect(managerPrompt).not.toContain('优先用表格并附结论');

    // 5. 跨用户撤销拦截 + 本人幂等撤销
    await expect(
      memorySvc.undoPersonalPreference(managerCtx, ownerPref.memory.id as TenantAgentMemoryId),
    ).rejects.toThrow(/仅可撤销本人/);

    const undo1 = await memorySvc.undoPersonalPreference(ownerCtx, ownerPref.memory.id as TenantAgentMemoryId);
    const undo2 = await memorySvc.undoPersonalPreference(ownerCtx, ownerPref.memory.id as TenantAgentMemoryId);
    expect(undo1.undone).toBe(true);
    expect(undo2.undone).toBe(true);
  });

  it('系统能力包角色剪枝：sys_store_team 仅老板可见，sys_memory 写经营画像拦截专员，L3 硬红线禁止降级（AC-01）', () => {
    const gov = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(gov);
    expect(gov.getSpec('sys_store_freeze')?.isHardRedline).toBe(true);
    expect(gov.getSpec('sys_team_disable_member')?.isHardRedline).toBe(true);
    expect(gov.getSpec('sys_team_change_role')?.isHardRedline).toBe(true);
    expect(gov.getSpec('sys_team_reset_password')?.isHardRedline).toBe(true);
    expect(gov.getSpec('sys_agent_delete_skill')?.isHardRedline).toBe(true);

    const { registry } = assembleWorkerSystemPacks({ db: dbHandle.db });
    const ownerPruned = registry.pruneForContext(makeCtx('tenant_owner', ownerId, storeAId), 'PRO');
    const managerPruned = registry.pruneForContext(makeCtx('store_manager', managerAId, storeAId), 'PRO');
    const operatorPruned = registry.pruneForContext(makeCtx('store_operator', operatorAId, storeAId), 'PRO');

    expect(ownerPruned.onDemandPacks.has('sys_store_team')).toBe(true);
    expect(managerPruned.onDemandPacks.has('sys_store_team')).toBe(false);
    expect(operatorPruned.onDemandPacks.has('sys_store_team')).toBe(false);

    const opMemoryPack = operatorPruned.onDemandPacks.get('sys_memory');
    expect(opMemoryPack).toBeDefined();
    expect(opMemoryPack?.tools.some((t) => t.name === 'sys_memory_save_personal')).toBe(true);
    expect(opMemoryPack?.tools.some((t) => t.name === 'sys_memory_propose_business_profile')).toBe(false);
  });

  it('合规批量黑名单去重与聊图附件受控转存为 compliance/qualification_doc（AC-03）', async () => {
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(createMockTencentCosAdapter().adapter);
    const policyRegistry = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(policyRegistry);
    registerComplianceFileScenePolicies(policyRegistry);
    const fileStore = createPgFileStore(dbHandle.db);
    const fileService = createFileService({ fileStore, policyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

    const snapshotCache = createVersionedSnapshotCache({
      redis: redisHandle.client,
      logger,
      loader: {
        load: async () => ({
          rules: [],
          activeWhitelist: new Set<string>(),
          evolvedReplacements: new Map(),
          reachStartMinute: 480,
          reachEndMinute: 1260,
        }),
      },
    });
    const guardService = createComplianceGuardService({ snapshotCache, logger });
    const compSvc = createComplianceMerchantService({
      db: dbHandle.db,
      snapshotCache,
      guardService,
      fileQueryPort,
      fileService,
      logger,
    });

    const ownerCtx = makeCtx('tenant_owner', ownerId, storeAId);

    // 1. 批量新增黑名单（含批内重复与库内重复自动跳过）
    const batch1 = await compSvc.batchCreateBlacklistEntries(ownerCtx, {
      words: ['绝对第一', '全网最低', '绝对第一'],
    });
    expect(batch1.createdCount).toBe(2);
    expect(batch1.skippedDuplicates.length).toBe(1);

    const batch2 = await compSvc.batchCreateBlacklistEntries(ownerCtx, {
      words: ['绝对第一', '百分百有效'],
    });
    expect(batch2.createdCount).toBe(1);
    expect(batch2.skippedDuplicates).toContain('绝对第一');

    // 2. 模拟上传聊天图片附件（agent/chat_attachment），验证 promoteChatAttachmentToScene 受控转存
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const chatFile = await fileService.ingestServerStream(ownerCtx, {
      bizDomain: 'agent',
      bizScene: 'chat_attachment',
      fileName: 'trademark-cert.png',
      mimeType: 'image/png',
      stream: Readable.from(fakePng),
      contentLength: fakePng.byteLength,
      idempotencyKey: `chat_att_${tenantId}`,
    });
    const promoted = await fileService.promoteChatAttachmentToScene(ownerCtx, {
      sourceFileId: chatFile.fileId,
      targetBizDomain: 'compliance',
      targetBizScene: 'qualification_doc',
      idempotencyKey: `promote_${chatFile.fileId}`,
    });
    expect(promoted.fileId).not.toBe(chatFile.fileId);
    expect(promoted.originalName).toBe('trademark-cert.png');
    const verified = await fileQueryPort.getConfirmedFile(tenantId as TenantId, promoted.fileId, {
      bizDomain: 'compliance',
      bizScene: 'qualification_doc',
    });
    expect(verified.fileId).toBe(promoted.fileId);

    // 3. CR-02：模拟并发批量新增黑名单存在交集词，验证 ON CONFLICT DO NOTHING 不会触发 PG 25P02 事务中止
    const [raceA, raceB] = await Promise.all([
      compSvc.batchCreateBlacklistEntries(ownerCtx, { words: ['并发冲突词', '并发独立词A'] }),
      compSvc.batchCreateBlacklistEntries(ownerCtx, { words: ['并发冲突词', '并发独立词B'] }),
    ]);
    expect(raceA.createdCount + raceB.createdCount).toBe(3);
    expect([...raceA.createdWords, ...raceB.createdWords]).toEqual(
      expect.arrayContaining(['并发冲突词', '并发独立词A', '并发独立词B']),
    );

    // 4. CR-03：sys_compliance_submit_whitelist.beforeHitlGuard 前置校验非法 chatFileId（不存在 / 非图片 MIME）
    const compliancePack = createSysCompliancePack({
      db: dbHandle.db,
      complianceMerchantService: {
        ...compSvc,
        // 放行测试词以聚焦校验 chatFileId 前置门禁
        listWhitelistableWords: async () => [
          {
            word: '专利技术',
            normalizedWord: '专利技术',
            category: '资质声明',
            legalBasis: '广告法',
            suggestedReplacement: null,
            industry: null,
          },
        ],
      },
    });
    const submitWhitelistTool = compliancePack.tools.find((t) => t.name === 'sys_compliance_submit_whitelist');
    expect(submitWhitelistTool?.beforeHitlGuard).toBeDefined();

    await expect(
      submitWhitelistTool!.beforeHitlGuard!(ownerCtx, {
        word: '专利技术',
        qualificationNote: '国家发明专利证书',
        chatFileId: IdFactory.file(),
      }),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });

    const txtFile = await fileService.ingestServerStream(ownerCtx, {
      bizDomain: 'agent',
      bizScene: 'chat_attachment',
      fileName: 'note.txt',
      mimeType: 'text/plain',
      stream: Readable.from(Buffer.from('not-an-image')),
      contentLength: 12,
      idempotencyKey: `chat_txt_${tenantId}`,
    });
    await expect(
      submitWhitelistTool!.beforeHitlGuard!(ownerCtx, {
        word: '专利技术',
        qualificationNote: '国家发明专利证书',
        chatFileId: txtFile.fileId,
      }),
    ).rejects.toMatchObject({ code: 'FILE_POLICY_VIOLATION' });

    // 合法已确认聊天图片通过前置预检
    await expect(
      submitWhitelistTool!.beforeHitlGuard!(ownerCtx, {
        word: '专利技术',
        qualificationNote: '国家发明专利证书',
        chatFileId: chatFile.fileId,
      }),
    ).resolves.toBeUndefined();
  });

  it('CR-03/CR-05：sys_agent_upsert_private_skill 前置拦截单员工置顶超 2 席，且确认卡展示中文员工名', async () => {
    const ownerCtx = makeCtx('tenant_owner', ownerId, storeAId);
    const skillSvc = createAgentSkillService({ db: dbHandle.db });
    const targetAgentCode = 'acquisition';

    // 先为目标员工创建并置顶 2 个私有技能（达到 TENANT_AGENT_PINNED_SKILL_MAX = 2 上限）
    await skillSvc.createTenantSkill(ownerCtx, {
      skillCode: 'pin_test_1',
      title: '测试置顶技能1',
      summary: '简介1',
      content: '内容1',
      category: 'general',
      enabled: true,
      assignedAgentCodes: [targetAgentCode],
      pinnedAgentCodes: [targetAgentCode],
    });
    await skillSvc.createTenantSkill(ownerCtx, {
      skillCode: 'pin_test_2',
      title: '测试置顶技能2',
      summary: '简介2',
      content: '内容2',
      category: 'general',
      enabled: true,
      assignedAgentCodes: [targetAgentCode],
      pinnedAgentCodes: [targetAgentCode],
    });

    const agentOpsPack = createSysAgentOpsPack({
      db: dbHandle.db,
      agentSkillService: skillSvc,
    });
    const upsertTool = agentOpsPack.tools.find((t) => t.name === 'sys_agent_upsert_private_skill');
    expect(upsertTool?.beforeHitlGuard).toBeDefined();

    // 第 3 个置顶在 beforeHitlGuard 阶段即被前置拦截，不生成确认卡
    await expect(
      upsertTool!.beforeHitlGuard!(ownerCtx, {
        title: '测试置顶技能3',
        summary: '简介3',
        content: '内容3',
        assignedAgentCodes: [targetAgentCode],
        pinnedAgentCodes: [targetAgentCode],
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PINNED_SKILL_LIMIT_EXCEEDED' });

    // CR-05：确认卡应展示中文员工名，严禁裸露英文 agentCode
    const builders = createSysAgentOpsCardBuilders({ db: dbHandle.db, agentSkillService: skillSvc });
    const cardBuilder = builders.get('sys_agent_upsert_private_skill');
    expect(cardBuilder).toBeDefined();
    const built = await cardBuilder!(ownerCtx, {
      approvalId: IdFactory.hitlApproval(),
      toolName: 'sys_agent_upsert_private_skill',
      level: 'L2_INLINE_CONFIRM',
      args: {
        title: '测试私有技能',
        summary: '用于验证中文名展示',
        assignedAgentCodes: [targetAgentCode],
      },
    });
    const serialized = JSON.stringify(built);
    expect(serialized).toContain(getAiAgentDisplay(targetAgentCode).name);
    expect(serialized).not.toContain(targetAgentCode);
  });
});
