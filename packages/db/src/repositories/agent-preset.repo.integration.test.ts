import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { IdFactory, PLATFORM_TENANT_ID } from '@lingshu/shared';
import { createDbPool, withPlatformAdminTransaction, withTenantTransaction } from '../client.js';
import { agentPresets, agentPresetVersions, agentSessions, hitlApprovals } from '../schema/agent.js';
import { agentPresetRepository } from './agent-preset.repo.js';
import { agentSessionRepository } from './agent-session.repo.js';
import { hitlApprovalRepository } from './hitl-approval.repo.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const describeDb = describe;

describeDb('agentPresetRepository 单草稿并发与版本治理真机集成测试', () => {
  let handle: ReturnType<typeof createDbPool>;
  const agentCode = `test_preset_repo_${Date.now().toString(36)}`;
  const actorUserId = IdFactory.user();
  const createdSessionIds: string[] = [];
  const createdApprovalIds: string[] = [];

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    handle = createDbPool({ connectionString: TEST_DB_URL! });
    await assertTestPing(await handle.ping(), 'PostgreSQL');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      for (const approvalId of createdApprovalIds) {
        await tx.delete(hitlApprovals).where(eq(hitlApprovals.id, approvalId));
      }
      for (const sessionId of createdSessionIds) {
        await tx.delete(agentSessions).where(eq(agentSessions.id, sessionId));
      }
      await tx.delete(agentPresetVersions).where(eq(agentPresetVersions.agentCode, agentCode));
      await tx.delete(agentPresets).where(eq(agentPresets.agentCode, agentCode));
    });
    await handle.pool.end();
  });

  it('单调递增版本号、删除草稿不复用、单草稿唯一索引与 last_tested_at 不改 updated_at', async () => {
    const presetId = IdFactory.agentPreset();

    await withPlatformAdminTransaction(handle.db, async (tx) => {
      await agentPresetRepository.createPresetPlatform(tx, {
        id: presetId,
        agentCode,
        name: '仓储集成测试员工',
      });
    });

    // 1. 分配 v1 草稿并校验唯一索引拦截第二个草稿
    const v1 = await withPlatformAdminTransaction(handle.db, async (tx) => {
      const locked = await agentPresetRepository.lockPresetByCodePlatform(tx, agentCode);
      expect(locked?.agentCode).toBe(agentCode);
      const nextVer = await agentPresetRepository.allocateNextVersionNumberPlatform(tx, agentCode);
      expect(nextVer).toBe(1);
      return agentPresetRepository.createVersionPlatform(tx, {
        id: IdFactory.agentPresetVersion(),
        presetId,
        agentCode,
        version: nextVer,
        status: 'DRAFT',
        systemPrompt: 'v1 prompt',
        allowedTools: ['kb_search', 'delegate_to_agent'],
        connectorPolicy: { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] },
        delegateTargetCodes: ['geo'],
        handoffTargetCodes: null,
        createIdempotencyKey: 'idem-v1',
        createdBy: actorUserId,
      });
    });
    expect(v1.version).toBe(1);
    expect(v1.configRevision).toBe(1);
    expect(v1.delegateTargetCodes).toEqual(['geo']);
    expect(v1.connectorPolicy).toEqual({ mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] });

    // 幂等键查询命中
    const byIdem = await withPlatformAdminTransaction(handle.db, (tx) =>
      agentPresetRepository.findVersionByCreateIdempotencyKeyPlatform(tx, agentCode, 'idem-v1'),
    );
    expect(byIdem?.id).toBe(v1.id);

    // 重复插入 DRAFT 触发部分唯一索引冲突
    await expect(
      withPlatformAdminTransaction(handle.db, (tx) =>
        agentPresetRepository.createVersionPlatform(tx, {
          id: IdFactory.agentPresetVersion(),
          presetId,
          agentCode,
          version: 99,
          status: 'DRAFT',
          systemPrompt: 'dup draft',
          allowedTools: [],
          createdBy: actorUserId,
        }),
      ),
    ).rejects.toThrow();

    // 2. 更新草稿递增 configRevision
    const updatedV1 = await withPlatformAdminTransaction(handle.db, (tx) =>
      agentPresetRepository.updateDraftVersionPlatform(tx, {
        agentCode,
        version: 1,
        nextRevision: 2,
        systemPrompt: 'v1 prompt updated',
      }),
    );
    expect(updatedV1.configRevision).toBe(2);
    const updatedAtBeforeTouch = updatedV1.updatedAt.getTime();

    // 3. touchVersionLastTestedAtPlatform 不得触碰 updated_at 与 config_revision
    const testedAt = new Date(Date.now() + 2000);
    await withPlatformAdminTransaction(handle.db, (tx) =>
      agentPresetRepository.touchVersionLastTestedAtPlatform(tx, agentCode, 1, testedAt),
    );
    const afterTouch = await withPlatformAdminTransaction(handle.db, (tx) =>
      agentPresetRepository.findVersionPlatform(tx, agentCode, 1),
    );
    expect(afterTouch?.lastTestedAt?.getTime()).toBe(testedAt.getTime());
    expect(afterTouch?.updatedAt.getTime()).toBe(updatedAtBeforeTouch);
    expect(afterTouch?.configRevision).toBe(2);

    // 4. 创建平台试跑会话与 PENDING 审批，验证 cancelPendingByPresetVersionPlatform
    const sessionId = IdFactory.session();
    const approvalId = IdFactory.hitlApproval();
    createdSessionIds.push(sessionId);
    createdApprovalIds.push(approvalId);

    await withTenantTransaction(handle.db, PLATFORM_TENANT_ID, async (tx) => {
      await agentSessionRepository.create(tx, PLATFORM_TENANT_ID, {
        id: sessionId,
        createdBy: actorUserId,
        agentCode,
        presetVersion: 1,
        presetConfigRevision: 2,
        title: '试跑会话',
      });
      await hitlApprovalRepository.replacePendingAndCreate(tx, PLATFORM_TENANT_ID, {
        id: approvalId,
        sessionId,
        runId: IdFactory.agentRun(),
        agentCode,
        actionType: 'agent.handoff',
        toolName: 'handoff_to_agent',
        toolCallId: 'tc_1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'lead.handoff',
        title: '测试审批',
        summary: '测试审批摘要',
        originalArgs: {},
        requestedBy: actorUserId,
        expiresAt: new Date(Date.now() + 60_000),
      });
    });

    const cancelledCount = await withPlatformAdminTransaction(handle.db, (tx) =>
      hitlApprovalRepository.cancelPendingByPresetVersionPlatform(
        tx,
        PLATFORM_TENANT_ID,
        agentCode,
        1,
        '草稿已变更',
      ),
    );
    expect(cancelledCount).toBe(1);

    // 5. 删除草稿 v1 后再分配新版本号必须为 v2（不复用 v1）
    const deleted = await withPlatformAdminTransaction(handle.db, (tx) =>
      agentPresetRepository.deleteDraftVersionPlatform(tx, agentCode, 1),
    );
    expect(deleted).toBe(true);

    const nextVerAfterDelete = await withPlatformAdminTransaction(handle.db, (tx) =>
      agentPresetRepository.allocateNextVersionNumberPlatform(tx, agentCode),
    );
    expect(nextVerAfterDelete).toBe(2);
  });
});
