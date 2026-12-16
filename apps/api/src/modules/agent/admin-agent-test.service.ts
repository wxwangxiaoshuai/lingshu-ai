import { createRedisAgentCoordinator } from '@lingshu/agent-runtime';
import {
  agentEventRepository,
  agentPresetRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  hitlApprovalRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentPresetVersionRow,
  type AgentSessionRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  resolveHarnessRunPolicy,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  type AdminTestRunMetricDto,
  type AdminTestSessionDto,
  type AgentRunId,
  type AgentThinkingMode,
  type AgentTurnId,
  type HitlApprovalId,
  type PresetTestSnapshotDto,
  type SessionId,
  type TenantContext,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { AgentHitlService, DecideHitlInput } from './agent-hitl.service.js';
import type { ModelRoutingQueryPort } from './agent-preset-helpers.js';
import type { MerchantAgentService } from './agent.service.js';

export interface AdminAgentTestServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly agentService: MerchantAgentService;
  readonly hitlService: AgentHitlService;
  readonly modelRoutingQueryPort?: ModelRoutingQueryPort;
}

/** 构造物理隔离的平台试跑上下文（硬编码 PLATFORM_TENANT_ID，零商业租户字段） */
export function buildPlatformTestContext(adminUserId: UserId, traceId: TraceId): TenantContext {
  return {
    traceId,
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };
}

/** 校验平台试跑会话归属当前管理员、匹配员工且配置修订号未过期（PRD §11-3） */
async function assertTestSessionFreshAndOwned(
  tx: TenantTx,
  adminUserId: UserId,
  agentCode: string,
  sessionId: SessionId,
  currentVersion: AgentPresetVersionRow | null,
): Promise<AgentSessionRow> {
  const session = await agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, sessionId);
  if (!session || session.agentCode !== agentCode) {
    throw AppError.of({
      code: 'AGENT_SESSION_NOT_FOUND',
      httpStatus: 404,
      message: '平台试跑会话不存在',
    });
  }
  if (session.createdBy !== adminUserId) {
    throw AppError.forbidden('仅试跑会话创建者可继续操作或审批该会话');
  }
  if (
    !currentVersion ||
    session.presetConfigRevision === null ||
    session.presetConfigRevision !== currentVersion.configRevision
  ) {
    throw AppError.of({
      code: 'AGENT_TEST_SESSION_STALE',
      httpStatus: 409,
      message: '此会话使用旧配置，仅供查看。请新建会话重测。',
    });
  }
  return session;
}

function isSessionStale(
  session: AgentSessionRow,
  versionMap: ReadonlyMap<number, AgentPresetVersionRow>,
): boolean {
  if (session.presetVersion === null || session.presetConfigRevision === null) return true;
  const current = versionMap.get(session.presetVersion);
  if (!current) return true;
  return current.configRevision !== session.presetConfigRevision;
}

function toAdminTestSessionDto(
  session: AgentSessionRow,
  versionMap: ReadonlyMap<number, AgentPresetVersionRow>,
): AdminTestSessionDto {
  return {
    id: session.id,
    agentCode: session.agentCode,
    presetVersion: session.presetVersion ?? 0,
    presetConfigRevision: session.presetConfigRevision ?? null,
    title: session.title,
    isStale: isSessionStale(session, versionMap),
    presetSnapshot: session.presetSnapshotJson ?? null,
    lastActiveAt: session.lastActiveAt.toISOString(),
    createdAt: session.createdAt.toISOString(),
  };
}

/** 管理端平台租户真实对话试跑服务（物理独立入口，复用 Durable Turn + 双轨 SSE + 原位 HITL） */
export function createAdminAgentTestService(deps: AdminAgentTestServiceDeps) {
  const coordinator = createRedisAgentCoordinator(deps.redis);

  async function loadVersionMap(agentCode: string): Promise<Map<number, AgentPresetVersionRow>> {
    const rows = await withPlatformAdminTransaction(deps.db, (tx) =>
      agentPresetRepository.listVersionsPlatform(tx, agentCode),
    );
    return new Map(rows.map((r) => [r.version, r]));
  }

  return {
    /** 列出当前管理员在 PLATFORM_TENANT_ID 下该员工的试跑会话 */
    async listTestSessions(
      adminCtx: TenantContext,
      agentCode: string,
      presetVersion?: number,
    ): Promise<{ readonly items: readonly AdminTestSessionDto[] }> {
      const [sessions, versionMap] = await Promise.all([
        withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
          agentSessionRepository.listByAgentAndCreator(tx, PLATFORM_TENANT_ID, {
            agentCode,
            createdBy: adminCtx.userId,
            presetVersion,
            limit: 50,
          }),
        ),
        loadVersionMap(agentCode),
      ]);
      return { items: sessions.map((s) => toAdminTestSessionDto(s, versionMap)) };
    },

    /** 创建平台试跑会话，固化当前版本的 configRevision 与轻量只读配置快照 */
    async createTestSession(
      adminCtx: TenantContext,
      agentCode: string,
      input: { readonly presetVersion: number; readonly title?: string },
    ): Promise<AdminTestSessionDto> {
      const verRow = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_NOT_FOUND', httpStatus: 404, message: `数字员工 ${agentCode} 不存在` });
        }
        const ver = await agentPresetRepository.findVersionPlatform(tx, agentCode, input.presetVersion);
        if (!ver) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_NOT_FOUND',
            httpStatus: 404,
            message: `版本 v${input.presetVersion} 不存在或已被删除`,
          });
        }
        return ver;
      });

      const profile = deps.modelRoutingQueryPort
        ? await deps.modelRoutingQueryPort.findProfileByKey(verRow.modelProfileKey).catch(() => null)
        : null;
      const resolvedPolicy = resolveHarnessRunPolicy(verRow.harnessPolicy ?? {});
      const snapshot: PresetTestSnapshotDto = {
        agentCode,
        version: verRow.version,
        configRevision: verRow.configRevision,
        modelProfileKey: verRow.modelProfileKey,
        modelProfileDisplayName: profile?.displayName ?? verRow.modelProfileKey,
        allowedTools: Array.isArray(verRow.allowedTools) ? verRow.allowedTools : [],
        featuredSkillCodes: Array.isArray(verRow.featuredSkillCodes) ? verRow.featuredSkillCodes : null,
        connectorPolicy: verRow.connectorPolicy,
        kbPolicy: verRow.kbPolicy,
        profileGuide: verRow.profileGuide ?? null,
        delegateTargetCodes: Array.isArray(verRow.delegateTargetCodes) ? verRow.delegateTargetCodes : null,
        handoffTargetCodes: Array.isArray(verRow.handoffTargetCodes) ? verRow.handoffTargetCodes : null,
        boundSkillCodes: Array.isArray(verRow.boundSkillCodes) ? verRow.boundSkillCodes : null,
        harnessPolicy: resolvedPolicy,
        hitlOverrideCount: Object.keys(verRow.hitlActionOverrides ?? {}).length,
      };

      const sessionId = IdFactory.session();
      const title = input.title?.trim() || `v${verRow.version} 试跑会话`;
      const created = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        const session = await agentSessionRepository.create(tx, PLATFORM_TENANT_ID, {
          id: sessionId,
          createdBy: adminCtx.userId,
          agentCode,
          presetVersion: verRow.version,
          presetConfigRevision: verRow.configRevision,
          presetSnapshotJson: snapshot,
          title,
          visibilityScope: 'PRIVATE',
          spawnSource: 'USER_CHAT',
        });
        await agentThreadRepository.createPrimaryIfAbsent(tx, PLATFORM_TENANT_ID, {
          id: IdFactory.agentThread(),
          sessionId,
          agentCode,
          presetVersion: verRow.version,
          intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
        });
        return session;
      });

      return toAdminTestSessionDto(created, new Map([[verRow.version, verRow]]));
    },

    /** 删除本人创建的平台试跑会话 */
    async deleteTestSession(
      adminCtx: TenantContext,
      agentCode: string,
      sessionId: SessionId,
    ): Promise<{ readonly deleted: true }> {
      await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        const session = await agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, sessionId);
        if (!session || session.agentCode !== agentCode) {
          throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '平台试跑会话不存在' });
        }
        if (session.createdBy !== adminCtx.userId) {
          throw AppError.forbidden('仅试跑会话创建者可删除该会话');
        }
        await agentSessionRepository.softDelete(tx, PLATFORM_TENANT_ID, sessionId);
      });
      return { deleted: true };
    },

    /** 查询试跑会话消息历史、配置快照与只读失效状态 */
    async getTestSessionMessages(
      adminCtx: TenantContext,
      agentCode: string,
      sessionId: SessionId,
      opts?: { readonly beforeSeq?: number; readonly limit?: number },
    ) {
      const platformCtx = buildPlatformTestContext(adminCtx.userId, adminCtx.traceId);
      const [sessionRow, versionMap] = await Promise.all([
        withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
          agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, sessionId),
        ),
        loadVersionMap(agentCode),
      ]);
      if (!sessionRow || sessionRow.agentCode !== agentCode) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '平台试跑会话不存在' });
      }
      if (sessionRow.createdBy !== adminCtx.userId) {
        throw AppError.forbidden('仅试跑会话创建者可查看该试跑会话');
      }
      const [detail, runRows] = await Promise.all([
        deps.agentService.getSessionDetail(platformCtx, sessionId),
        withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
          agentRunRepository.listBySession(tx, PLATFORM_TENANT_ID, sessionId, 30),
        ),
      ]);
      const runMetrics: readonly AdminTestRunMetricDto[] = [...runRows]
        .reverse()
        .map((r) => ({
          runId: r.id,
          turnId: r.turnId,
          status: r.status,
          turnEndReason: r.turnEndReason ?? null,
          thinkingMode: r.thinkingMode,
          stepCount: r.stepCount,
          maxSteps: r.maxSteps,
          totalDurationMs: r.totalDurationMs ?? null,
          toolCallCount: r.toolCallCount,
          createdAt: r.createdAt.toISOString(),
          finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
        }));
      return {
        ...detail,
        presetConfigRevision: sessionRow.presetConfigRevision ?? null,
        presetSnapshot: sessionRow.presetSnapshotJson ?? null,
        isStale: isSessionStale(sessionRow, versionMap),
        runMetrics,
      };
    },

    /** 发起平台试跑对话轮次（校验未过期 + 写回 last_tested_at 不改 updated_at + 唤醒 Worker） */
    async sendTestMessage(
      adminCtx: TenantContext,
      agentCode: string,
      sessionId: SessionId,
      input: {
        readonly content: string;
        readonly thinkingMode?: AgentThinkingMode;
        readonly idempotencyKey?: string;
      },
    ): Promise<{ readonly turnId: AgentTurnId; readonly sessionId: SessionId }> {
      const platformCtx = buildPlatformTestContext(adminCtx.userId, adminCtx.traceId);
      const sessionPre = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, sessionId),
      );
      if (!sessionPre || sessionPre.agentCode !== agentCode) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '平台试跑会话不存在' });
      }
      const currentVersion =
        sessionPre.presetVersion !== null
          ? await withPlatformAdminTransaction(deps.db, (tx) =>
              agentPresetRepository.findVersionPlatform(tx, agentCode, sessionPre.presetVersion!),
            )
          : null;

      const now = new Date();
      const intakeResult = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        const session = await assertTestSessionFreshAndOwned(
          tx,
          adminCtx.userId,
          agentCode,
          sessionId,
          currentVersion,
        );
        const foundThread = await agentThreadRepository.findPrimaryBySession(tx, PLATFORM_TENANT_ID, sessionId);
        const thread =
          foundThread ??
          (await agentThreadRepository.createPrimaryIfAbsent(tx, PLATFORM_TENANT_ID, {
            id: IdFactory.agentThread(),
            sessionId,
            agentCode,
            presetVersion: session.presetVersion,
            intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
          }));

        const receipt = await agentTurnRepository.intakeMessage(tx, PLATFORM_TENANT_ID, {
          sessionId,
          thread,
          triggeredBy: adminCtx.userId,
          actorRole: 'platform_admin',
          storeId: null,
          traceId: platformCtx.traceId,
          clientRequestId: input.idempotencyKey ?? `admin_test:${sessionId}:${IdFactory.agentTurn()}`,
          content: input.content,
          fileIds: [],
          executionOptions: {
            ...(input.thinkingMode ? { thinkingMode: input.thinkingMode } : {}),
            ...(adminCtx.traceparent ? { traceparent: adminCtx.traceparent } : {}),
          },
          now,
        });

        const seqs = await agentEventRepository.appendEventsAtomic(tx, PLATFORM_TENANT_ID, {
          sessionId,
          threadId: thread.id as ReturnType<typeof IdFactory.agentThread>,
          turnId: receipt.turnId,
          events: [
            {
              eventType: 'turn/state',
              payloadJson: { turnId: receipt.turnId, threadId: thread.id, status: receipt.status },
              ignorable: true,
            },
          ],
          now,
        });
        return {
          turnId: receipt.turnId,
          lastSeq: seqs[seqs.length - 1] ?? null,
          presetVersion: session.presetVersion,
        };
      });

      // 独立写回 last_tested_at（显式不改 updated_at 与 config_revision，AC-11）
      if (intakeResult.presetVersion !== null) {
        await withPlatformAdminTransaction(deps.db, (tx) =>
          agentPresetRepository.touchVersionLastTestedAtPlatform(tx, agentCode, intakeResult.presetVersion!, now),
        );
      }

      if (intakeResult.lastSeq !== null) {
        await deps.redis
          .publish(
            RedisKeys.agentSessionCommittedChannel(PLATFORM_TENANT_ID, sessionId),
            String(intakeResult.lastSeq),
          )
          .catch(() => {});
      }
      await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), intakeResult.turnId).catch(() => {});

      return { turnId: intakeResult.turnId, sessionId };
    },

    /** 停止本人平台试跑轮次生成（按真实 agent_runs.id 通知取消并同步取消挂起审批） */
    async cancelTestTurn(
      adminCtx: TenantContext,
      agentCode: string,
      turnId: AgentTurnId,
    ): Promise<{ readonly cancelled: true }> {
      const now = new Date();
      const { turn, activeRunId } = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        const t = await agentTurnRepository.findByIdForUpdate(tx, PLATFORM_TENANT_ID, turnId);
        if (!t) throw AppError.of({ code: 'AGENT_TURN_NOT_FOUND', httpStatus: 404, message: '试跑轮次不存在' });
        const session = await agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, t.sessionId as SessionId);
        if (!session || session.agentCode !== agentCode) {
          throw AppError.of({ code: 'AGENT_TURN_NOT_FOUND', httpStatus: 404, message: '试跑轮次不存在' });
        }
        if (session.createdBy !== adminCtx.userId) {
          throw AppError.forbidden('仅试跑会话创建者可停止该轮次');
        }
        const runs = await agentRunRepository.listBySession(tx, PLATFORM_TENANT_ID, t.sessionId as SessionId, 30);
        const matchedRun =
          runs.find((r) => r.turnId === turnId && r.status === 'RUNNING') ??
          runs.find((r) => r.turnId === turnId) ??
          null;
        if (t.status === 'QUEUED' || t.status === 'WAITING' || t.status === 'PAUSED') {
          await hitlApprovalRepository.cancelPendingByTurnId(tx, PLATFORM_TENANT_ID, turnId, now);
          await agentTurnRepository.markCancelled(tx, PLATFORM_TENANT_ID, turnId, now);
        } else if (t.status === 'RUNNING') {
          await agentTurnRepository.markCancelling(tx, PLATFORM_TENANT_ID, turnId, now);
        }
        return { turn: t, activeRunId: (matchedRun?.id ?? null) as AgentRunId | null };
      });
      await deps.redis
        .publish(RedisKeys.agentTurnControlChannel(PLATFORM_TENANT_ID, turnId), JSON.stringify({ action: 'CANCEL' }))
        .catch(() => {});
      if (activeRunId) {
        await coordinator
          .requestCancel({
            tenantId: PLATFORM_TENANT_ID,
            sessionId: turn.sessionId as SessionId,
            runId: activeRunId,
          })
          .catch(() => {});
      }
      return { cancelled: true };
    },

    /** 原位提交平台试跑 HITL 审批决策（校验本人发起 + 会话未过期 + platformTestMode 无副作用分支） */
    async decideTestApproval(
      adminCtx: TenantContext,
      agentCode: string,
      approvalId: HitlApprovalId,
      input: DecideHitlInput,
    ) {
      const platformCtx = buildPlatformTestContext(adminCtx.userId, adminCtx.traceId);
      const approval = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        hitlApprovalRepository.findById(tx, PLATFORM_TENANT_ID, approvalId),
      );
      if (!approval || approval.agentCode !== agentCode) {
        throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '试跑审批单不存在' });
      }
      if (approval.requestedBy !== adminCtx.userId) {
        throw AppError.forbidden('仅试跑会话创建者可审批该请求');
      }

      const sessionPre = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, approval.sessionId as SessionId),
      );
      const currentVersion =
        sessionPre && sessionPre.presetVersion !== null
          ? await withPlatformAdminTransaction(deps.db, (tx) =>
              agentPresetRepository.findVersionPlatform(tx, agentCode, sessionPre.presetVersion!),
            )
          : null;

      await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        assertTestSessionFreshAndOwned(
          tx,
          adminCtx.userId,
          agentCode,
          approval.sessionId as SessionId,
          currentVersion,
        ),
      );

      return deps.hitlService.decideApproval(platformCtx, approvalId, input, { platformTestMode: true });
    },

    /** 校验试跑会话 SSE 订阅归属并返回给路由层复用的双轨加载回调 */
    async prepareTestSessionStream(
      adminCtx: TenantContext,
      agentCode: string,
      sessionId: SessionId,
    ) {
      const platformCtx = buildPlatformTestContext(adminCtx.userId, adminCtx.traceId);
      const session = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        agentSessionRepository.findById(tx, PLATFORM_TENANT_ID, sessionId),
      );
      if (!session || session.agentCode !== agentCode) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '平台试跑会话不存在' });
      }
      if (session.createdBy !== adminCtx.userId) {
        throw AppError.forbidden('仅试跑会话创建者可订阅该试跑会话流');
      }
      return {
        tenantId: PLATFORM_TENANT_ID,
        loadLastEventSeq: () => deps.agentService.getSessionLastEventSeq(platformCtx, sessionId),
        loadSnapshot: () => deps.agentService.getSessionSnapshot(platformCtx, sessionId),
        loadEventsAfterSeq: (afterSeq: number, limit: number) =>
          deps.agentService.loadCommittedFramesAfterSeq(platformCtx, sessionId, afterSeq, limit),
      };
    },
  };
}

export type AdminAgentTestService = ReturnType<typeof createAdminAgentTestService>;
