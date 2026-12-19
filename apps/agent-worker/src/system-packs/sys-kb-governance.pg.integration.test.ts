import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  auditLogs,
  createDbPool,
  hitlApprovalRepository,
  kbDocumentRepository,
  kbRepository,
  tenantWhere,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createJiebaTokenizer, createKbManagementService } from '@lingshu/kb';
import {
  AppError,
  IdFactory,
  createLogger,
  type FileId,
  type HitlApprovalId,
  type KbDocumentId,
  type KbId,
  type KbParentChunkId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  AgentToolGovernanceRegistry,
  createCoreToolPlane,
  createDbHitlGateAdapter,
  ensureDynamicToolLoaded,
  isToolA2uiResultMarker,
  registerSystemPackGovernanceSpecs,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { assembleWorkerSystemPacks } from './index.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const describePg = describe;

describePg('sys_kb 真机 PG 治理闭环、图片入库、前置对象写权与跨 Worker 恢复（V-01 / V-02）', () => {
  let dbHandle: DbPoolHandle;
  const logger = createLogger('test-sys-kb-pg');
  const tenantId = IdFactory.tenant() as TenantId;
  const storeAId = IdFactory.store() as StoreId;
  const ownerId = IdFactory.user() as UserId;
  const managerId = IdFactory.user() as UserId;
  const sessionId = IdFactory.session() as SessionId;

  let globalKbId: KbId;
  let docId: KbDocumentId;
  let chunkId: KbParentChunkId;

  const pdfFileId = IdFactory.file() as FileId;
  const pngFileId = IdFactory.file() as FileId;
  const badExeFileId = IdFactory.file() as FileId;

  const ownerCtx: TenantContext = {
    tenantId,
    storeId: storeAId,
    userId: ownerId,
    role: 'tenant_owner',
    traceId: IdFactory.trace() as TraceId,
    entitlements: {
      planCode: 'PRO',
      canExecuteActiveAiTasks: true,
      allowTempHire: true,
      enabledAgents: ['orchestrator'],
    },
  };
  const managerCtx: TenantContext = { ...ownerCtx, userId: managerId, role: 'store_manager' };

  const enqueuedJobs: Array<Record<string, unknown>> = [];
  const downstreamHoldSpy = vi.fn().mockResolvedValue({ holdId: IdFactory.hold() });
  const downstreamCommitSpy = vi.fn().mockResolvedValue({ committedPoints: 2 });

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    const kb = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbRepository.create(tx, tenantId, {
        id: IdFactory.kb(),
        name: '品牌通用服务手册',
        bizScope: 'service_faq',
        scope: 'TENANT_GLOBAL',
        status: 'ACTIVE',
        embeddingModelKey: 'embedding.default',
        embeddingDimensions: 1024,
        createdBy: ownerId,
      }),
    );
    globalKbId = kb.id as KbId;

    docId = IdFactory.kbDocument() as KbDocumentId;
    chunkId = IdFactory.kbParentChunk() as KbParentChunkId;
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await kbDocumentRepository.createDocument(tx, tenantId, {
        id: docId,
        kbId: globalKbId,
        title: '退款与售后政策.md',
        sourceType: 'PLAIN_TEXT',
        sourceChannel: 'manual_upload',
        createdBy: ownerId,
      });
      await kbDocumentRepository.insertParentChunks(tx, tenantId, [
        {
          id: chunkId,
          kbId: globalKbId,
          documentId: docId,
          docVersion: 1,
          chunkType: 'TEXT',
          chunkIndex: 0,
          content: '原政策：支持 7 天无理由退款。',
          sectionPath: ['售后规则'],
        },
      ]);
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!dbHandle) return;
    try {
      // lingshu_app 受 RLS 限制，必须走平台事务才能删掉本次 QUEUED 文档，否则会打断 worker 冒烟。
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_chunk_vectors WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_child_chunks WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM hitl_approvals WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'`);
      });
    } finally {
      await dbHandle.close();
    }
  });

  function buildRealKbManagementService() {
    const fileMap = new Map<string, { originalFileName: string; mimeType: string; sizeBytes: number }>([
      [pdfFileId, { originalFileName: '春季菜单.pdf', mimeType: 'application/pdf', sizeBytes: 24_000 }],
      [pngFileId, { originalFileName: '活动价目表.png', mimeType: 'image/png', sizeBytes: 18_000 }],
      [badExeFileId, { originalFileName: 'bad.exe', mimeType: 'application/x-msdownload', sizeBytes: 4_000 }],
    ]);
    return createKbManagementService({
      db: dbHandle.db,
      jobQueue: {
        enqueue: async (_q: string, _name: string, payload: unknown) => {
          enqueuedJobs.push(payload as Record<string, unknown>);
          return 'job_mock';
        },
      } as never,
      fileService: {} as never,
      fileQueryPort: {
        getConfirmedFile: async (
          _tid: string,
          fileId: string,
          expectedScene?: { readonly bizDomain: string; readonly bizScene: string },
        ) => {
          if (expectedScene?.bizDomain === 'kb') {
            throw AppError.of({ code: 'FILE_POLICY_VIOLATION', httpStatus: 422, message: 'scene mismatch' });
          }
          const info = fileMap.get(fileId);
          if (!info) throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: 'not found' });
          return info;
        },
      } as never,
      modelRuntime: {
        moderation: {
          check: async () => ({
            decision: 'pass',
            meta: { invocationId: 'inv_mod', modelKey: 'mod.mock' },
            billingSummary: { points: 1, costCnyMicros: 10 },
          }),
        },
        embedding: {
          embedBatch: async (_ctx: unknown, req: { texts: string[]; dimensions: number }) => ({
            vectors: req.texts.map(() => Array.from({ length: req.dimensions }, () => 0.01)),
            dimensions: req.dimensions,
            meta: { invocationId: 'inv_emb', modelKey: 'emb.mock' },
            billingSummary: { points: 1, costCnyMicros: 20 },
          }),
        },
      } as never,
      meteringService: {
        estimateAndHold: downstreamHoldSpy,
        settleAggregatedCommit: downstreamCommitSpy,
        releaseHold: vi.fn().mockResolvedValue(undefined),
      } as never,
      tokenizer: createJiebaTokenizer(),
      logger,
    });
  }

  it('V-01: sys_kb_add_qa 与 sys_kb_ingest_attachment（PDF + 图片 + 409 重复 + 非法 MIME 422）全链路落库与写审计', async () => {
    const kbManagementService = buildRealKbManagementService();
    const { registry } = assembleWorkerSystemPacks({ db: dbHandle.db, kbManagementService });
    const kbPack = registry.getPack('sys_kb')!;

    // 1. sys_kb_add_qa 落库 + 审计
    const addQaTool = kbPack.tools.find((t) => t.name === 'sys_kb_add_qa')!;
    const qaRes = await addQaTool.execute(
      ownerCtx,
      { kbId: globalKbId, items: [{ question: '周末营业吗？', answer: '周六日 09:00-22:30 正常营业。' }] },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(qaRes)).toBe(true);

    // 2. PDF chat_attachment 入库成功，重复上传返回 409 KB_DUPLICATE_DOCUMENT
    const ingestTool = kbPack.tools.find((t) => t.name === 'sys_kb_ingest_attachment')!;
    const pdfRes = await ingestTool.execute(
      ownerCtx,
      { kbId: globalKbId, fileId: pdfFileId, title: '春季菜单' },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(pdfRes)).toBe(true);
    const dupRes = (await ingestTool.execute(
      ownerCtx,
      { kbId: globalKbId, fileId: pdfFileId, title: '春季菜单重复' },
      new AbortController().signal,
    )) as { ok: boolean; errorCode: string; existingDocumentTitle: string };
    expect(dupRes.ok).toBe(false);
    expect(dupRes.errorCode).toBe('KB_DUPLICATE_DOCUMENT');
    expect(dupRes.existingDocumentTitle).toBe('春季菜单');

    // 3. 图片 PNG chat_attachment 自动以 IMAGE 入库成功（CR-03）
    const imgRes = await ingestTool.execute(
      ownerCtx,
      { kbId: globalKbId, fileId: pngFileId, title: '活动价目表' },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(imgRes)).toBe(true);
    const imgDocId = (imgRes as { data: { docId: string } }).data.docId as KbDocumentId;
    const imgDoc = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantId, imgDocId),
    );
    expect(imgDoc?.sourceType).toBe('IMAGE');

    // 4. 不支持 MIME 仍被 422 FILE_POLICY_VIOLATION 拦截
    await expect(
      ingestTool.execute(
        ownerCtx,
        { kbId: globalKbId, fileId: badExeFileId, title: '恶意文件' },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'FILE_POLICY_VIOLATION', httpStatus: 422 });

    // 5. 核对 audit_logs 写入（通过租户事务 + tenantWhere 读取）
    const auditRows = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      tx.select({ action: auditLogs.action }).from(auditLogs).where(tenantWhere(auditLogs, tenantId)),
    );
    const sysKbAudits = auditRows.filter(
      (r) => r.action === 'sys_kb.add_qa' || r.action === 'sys_kb.ingest_attachment',
    );
    expect(sysKbAudits.length).toBeGreaterThanOrEqual(3);
  });

  it('CR-02 + V-01/V-02: 越权/余额不足零脏审批单；L2 挂起→行内微调→跨 Worker 重装恢复→防双重扣费', async () => {
    const kbManagementService = buildRealKbManagementService();
    const toolGovernanceRegistry = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(toolGovernanceRegistry);
    const { registry, customCardBuilders } = assembleWorkerSystemPacks({ db: dbHandle.db, kbManagementService });

    // 店长剪枝看不到仅老板可用的官方库挂/卸载工具
    const mgrTools = registry.pruneForContext(managerCtx, 'PRO').onDemandPacks.get('sys_kb')!.tools;
    expect(mgrTools.some((t) => t.name === 'sys_kb_mount_platform' || t.name === 'sys_kb_unmount_platform')).toBe(false);

    const hitlGate = createDbHitlGateAdapter({ db: dbHandle.db, toolGovernanceRegistry, customCardBuilders });
    const preCheckQuota = vi.fn().mockResolvedValue({ allowed: true });
    const toolPlaneHold = vi.fn().mockResolvedValue({ ok: true, holdId: 'hld_must_not_call' });
    const toolPlaneCommit = vi.fn().mockResolvedValue({ chargedPoints: 5 });

    const toolPlane = createCoreToolPlane({
      tools: [],
      hitlGate,
      toolBillingGate: {
        preCheckQuota,
        holdCredits: toolPlaneHold,
        commitHold: toolPlaneCommit,
        releaseHold: vi.fn().mockResolvedValue(undefined),
      },
      logger,
    });
    const dynamicTools = new Map<string, ToolSpec>(
      registry.pruneForContext(ownerCtx, 'PRO').onDemandPacks.get('sys_kb')!.tools.map((t) => [t.name, t]),
    );

    // 1. CR-02 负例：店长修改 TENANT_GLOBAL 库切片，Step 4 前置拦截，hitl_approvals 零新增
    const deniedOutcome = await toolPlane.executeTool({
      ctx: managerCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_mgr_denied',
      toolName: 'sys_kb_update_chunk',
      rawArgs: { kbId: globalKbId, chunkId, content: '店长越权修改' },
      dynamicTools,
      runSignal: new AbortController().signal,
    });
    expect(deniedOutcome.ok).toBe(false);
    expect(deniedOutcome.errorCode).toBe('AUTH_FORBIDDEN');
    const approvalsAfterDenied = await dbHandle.pool.query('SELECT id FROM hitl_approvals WHERE tenant_id = $1', [tenantId]);
    expect(approvalsAfterDenied.rows).toHaveLength(0);

    // 2. V-01 逾额最前置拦截：余额不足在 Step 1 拦截，hitl_approvals 零新增
    preCheckQuota.mockResolvedValueOnce({ allowed: false, blockReason: 'INSUFFICIENT_BALANCE', message: '余额不足' });
    const quotaOutcome = await toolPlane.executeTool({
      ctx: ownerCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_quota_block',
      toolName: 'sys_kb_update_chunk',
      rawArgs: { kbId: globalKbId, chunkId, content: '余额不足修改' },
      dynamicTools,
      runSignal: new AbortController().signal,
    });
    expect(quotaOutcome.ok).toBe(false);
    expect(quotaOutcome.errorCode).toBe('BILLING_INSUFFICIENT_CREDITS');
    const approvalsAfterQuota = await dbHandle.pool.query('SELECT id FROM hitl_approvals WHERE tenant_id = $1', [tenantId]);
    expect(approvalsAfterQuota.rows).toHaveLength(0);

    // 3. V-02 正例：老板发起 L2 切片修改 → 挂起生成 kb_chunk_edit_confirm 卡片
    const suspendOutcome = await toolPlane.executeTool({
      ctx: ownerCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_owner_l2',
      toolName: 'sys_kb_update_chunk',
      rawArgs: { kbId: globalKbId, chunkId, content: '新政策：15 天无理由退款。', reason: '政策更新' },
      dynamicTools,
      runSignal: new AbortController().signal,
    });
    expect(suspendOutcome.errorCode).toBe('HITL_SUSPENDED');
    const approvalId = suspendOutcome.suspendedHitl!.approvalId as HitlApprovalId;
    const cardJson = JSON.stringify(suspendOutcome.suspendedHitl?.a2uiCard ?? {});
    expect(cardJson).toContain('kb_chunk_edit_confirm');
    expect(cardJson).toContain('7 天无理由退款');

    // 4. 模拟用户行内微调批准（APPROVED_WITH_EDITS）+ 新 Worker 跨进程 ensureDynamicToolLoaded 重装 sys_kb 执行
    const editedContent = '新政策：30 天无理由退款（老板微调版）。';
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.transitionFromPending(tx, tenantId, approvalId, {
        status: 'APPROVED_WITH_EDITS',
        decidedBy: ownerId,
        decidedByRole: 'tenant_owner',
        decisionReason: null,
        decisionIdempotencyKey: `idem_v02_${approvalId}`,
        editedArgs: { kbId: globalKbId, chunkId, content: editedContent },
        editDiff: null,
        editDistanceBps: null,
      }),
    );

    const recoveredTools = new Map<string, ToolSpec>();
    await ensureDynamicToolLoaded(
      {
        ctx: ownerCtx,
        turn: {} as never,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        fencingToken: 1,
        durableStore: {} as never,
        llmRecovery: {} as never,
        toolPlane: { hasStaticTool: () => false } as never,
        resolveSystemPackTool: async (c, packCode, toolName) =>
          registry.resolveToolForContext(c, 'PRO', packCode, toolName),
        signal: new AbortController().signal,
        logger,
      },
      'sys_kb_update_chunk',
      { systemPackCode: 'sys_kb', rawToolName: 'sys_kb_update_chunk' },
      recoveredTools,
    );
    expect(recoveredTools.has('sys_kb_update_chunk')).toBe(true);

    downstreamHoldSpy.mockClear();
    downstreamCommitSpy.mockClear();
    const resumedOutcome = await toolPlane.executeApprovedTool({
      ctx: ownerCtx,
      requestedBy: ownerId,
      toolName: 'sys_kb_update_chunk',
      args: { kbId: globalKbId, chunkId, content: editedContent },
      dynamicTools: recoveredTools,
      signal: new AbortController().signal,
    });
    expect(resumedOutcome.ok, resumedOutcome.output).toBe(true);

    // 断言 PG 切片正文已更新为微调版，且仅下游扣费 1 笔、ToolPlane 零 Hold/Commit（防双重扣费）
    const updatedChunk = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.findParentChunkById(tx, tenantId, chunkId),
    );
    expect(updatedChunk?.content).toBe(editedContent);
    expect(toolPlaneHold).not.toHaveBeenCalled();
    expect(toolPlaneCommit).not.toHaveBeenCalled();
    expect(downstreamHoldSpy).toHaveBeenCalledTimes(1);
    expect(downstreamCommitSpy).toHaveBeenCalledTimes(1);
  });
});
