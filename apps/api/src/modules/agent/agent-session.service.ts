import { hasPermission, redactInviteSecretsInText } from '@lingshu/shared';
import { checkAgentAccess, type PlanAgentAccessPolicy } from '@lingshu/billing';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  canReadAgentSession,
  canWriteAgentSession,
  hitlApprovalRepository,
  teamInviteRepository,
  userRepository,
  withTenantTransaction,
  type AgentSessionRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildImmediateSessionTitle,
  buildPlanBoardSurfaceMessages,
  PLAN_BOARD_STATE_NAMESPACE,
  type PresetResolverPort,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  PlanBoardStateSchema,
  RedisKeys,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type AgentSessionVisibility,
  type AgentThreadId,
  type CommittedSseFrame,
  type PlanBoardState,
  type PlanCode,
  type SessionHistoryPageDto,
  type SessionId,
  type SessionSnapshotPayload,
  type TenantContext,
  type ThreadIntakePolicy,
} from '@lingshu/shared';
import { resolveAgentDisplayNames, type AgentDisplayNameLookup } from './agent-projection.helpers.js';
import { createAgentSessionSnapshotService } from './agent-session-snapshot.service.js';

function toSessionDto(
  row: AgentSessionRow,
  extra?: {
    readonly tempHireRequired?: boolean;
    readonly lookup?: AgentDisplayNameLookup;
    readonly canWrite?: boolean;
    readonly hasActiveRun?: boolean;
    readonly hasPendingApproval?: boolean;
  },
): AgentSessionDto {
  return {
    id: row.id as SessionId,
    storeId: row.storeId,
    createdBy: row.createdBy,
    agentCode: row.agentCode,
    presetVersion: row.presetVersion,
    ...(extra?.tempHireRequired !== undefined ? { tempHireRequired: extra.tempHireRequired } : {}),
    title: redactInviteSecretsInText(row.title),
    titleSource: row.titleSource,
    status: row.status,
    visibilityScope: row.visibilityScope,
    spawnSource: row.spawnSource,
    eventCount: row.eventCount,
    lastEventSeq: row.lastEventSeq,
    lastRunId: row.lastRunId,
    lastActiveAt: row.lastActiveAt.toISOString(),
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    ...(extra?.lookup
      ? {
          agentName: extra.lookup.agents.get(row.agentCode) ?? row.agentCode,
          createdByName: extra.lookup.users.get(row.createdBy) ?? '企业成员',
          storeName: row.storeId ? (extra.lookup.stores.get(row.storeId) ?? null) : null,
        }
      : {}),
    ...(extra?.canWrite !== undefined ? { canWrite: extra.canWrite } : {}),
    ...(extra?.hasActiveRun !== undefined ? { hasActiveRun: extra.hasActiveRun } : {}),
    ...(extra?.hasPendingApproval !== undefined ? { hasPendingApproval: extra.hasPendingApproval } : {}),
  };
}

function encodeCursor(row: AgentSessionRow): string {
  return Buffer.from(`${row.lastActiveAt.toISOString()}|${row.id}`, 'utf8').toString('base64url');
}

function decodeCursor(raw?: string): { readonly lastActiveAt: Date; readonly id: SessionId } | undefined {
  if (!raw) return undefined;
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const [iso, id] = decoded.split('|');
    if (!iso || !id) return undefined;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return undefined;
    return { lastActiveAt: d, id: id as SessionId };
  } catch {
    return undefined;
  }
}

export function actorOf(ctx: TenantContext) {
  return { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
}

/** 商家端 Agent 会话 CRUD 与可见性治理服务（H-08 / H-12 / H-15） */
export function createMerchantAgentSessionOperations(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly presetResolver?: PresetResolverPort;
  readonly resolvePresetVersion?: (tenantId: TenantContext['tenantId'], agentCode: string) => Promise<number>;
  readonly getPlanAgentPolicy?: (planCode: PlanCode) => Promise<PlanAgentAccessPolicy>;
}) {
  const snapshotService = createAgentSessionSnapshotService({
    db: deps.db,
    fileQueryPort: deps.fileQueryPort,
  });

  async function requireReadableSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionRow> {
    const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      agentSessionRepository.findById(tx, ctx.tenantId, sessionId),
    );
    if (!row || row.agentCode !== AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE) {
      throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '找不到这条对话' });
    }
    if (!canReadAgentSession(row, actorOf(ctx))) {
      throw AppError.forbidden('您无权查看该会话');
    }
    return row;
  }

  async function requireWritableSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionRow> {
    const row = await requireReadableSession(ctx, sessionId);
    if (!canWriteAgentSession(row, actorOf(ctx))) {
      throw AppError.forbidden('您仅对该会话具有只读权限');
    }
    return row;
  }

  return {
    requireReadableSession,
    requireWritableSession,

    async createSession(
      ctx: TenantContext,
      input: {
        readonly title?: string;
        readonly visibilityScope?: AgentSessionVisibility;
        readonly intakePolicy?: ThreadIntakePolicy;
      },
    ): Promise<AgentSessionDto> {
      const agentCode = AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      const validAgent = deps.presetResolver?.exists
        ? await deps.presetResolver.exists(ctx, agentCode)
        : agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      if (!validAgent) {
        throw AppError.of({
          code: 'AGENT_PRESET_INVALID',
          httpStatus: 422,
          message: `数字员工编码无效或未启用：${agentCode}`,
        });
      }

      // 商业化套餐正向准入校验（D3 / D7：INCLUDED 与 TEMP_HIRE_ALLOWED 均允许建会话，DENIED 抛 403）
      let tempHireRequired: boolean | undefined;
      if (ctx.entitlements && ctx.entitlements.canExecuteActiveAiTasks !== undefined) {
        const planPolicy =
          ctx.entitlements.planCode && deps.getPlanAgentPolicy
            ? await deps.getPlanAgentPolicy(ctx.entitlements.planCode).catch(() => undefined)
            : undefined;
        const access = checkAgentAccess(
          {
            canExecuteActiveAiTasks: ctx.entitlements.canExecuteActiveAiTasks,
            allowTempHire: ctx.entitlements.allowTempHire ?? false,
            enabledAgents: ctx.entitlements.enabledAgents ?? [],
            planCode: ctx.entitlements.planCode,
            customEnabledAgentsOverride: ctx.entitlements.customEnabledAgentsOverride,
          },
          agentCode,
          planPolicy,
        );
        if (access.decision === 'DENIED') {
          const isTrialOrchestrator =
            access.reasonCode === 'SUBSCRIPTION_INACTIVE' &&
            ctx.entitlements.planCode === 'TRIAL' &&
            agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
          if (!isTrialOrchestrator) {
            throw AppError.of({
              code: 'AUTH_FORBIDDEN',
              httpStatus: 403,
              message: `当前套餐无权使用数字员工 ${agentCode}（${access.reasonCode}）`,
              action: 'UPGRADE_PLAN',
            });
          }
        }
        tempHireRequired = access.decision === 'TEMP_HIRE_ALLOWED';
      }

      if (input.visibilityScope === 'TENANT_SHARED' && ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业主可创建全企业共享对话');
      }

      const presetVersion = deps.resolvePresetVersion
        ? await deps.resolvePresetVersion(ctx.tenantId, agentCode)
        : null;

      const sessionId = IdFactory.session();
      const row = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const created = await agentSessionRepository.create(tx, ctx.tenantId, {
          id: sessionId,
          storeId: ctx.storeId ?? null,
          createdBy: ctx.userId,
          agentCode,
          presetVersion,
          title: input.title ? buildImmediateSessionTitle(input.title) : '新对话',
          titleSource: input.title ? 'USER_RENAMED' : 'TRUNCATED',
          visibilityScope: input.visibilityScope ?? 'PRIVATE',
          spawnSource: 'USER_CHAT',
        });
        // D5：建会话同步创建主 Thread
        await agentThreadRepository.createPrimaryIfAbsent(tx, ctx.tenantId, {
          sessionId,
          agentCode,
          presetVersion,
          intakePolicy: input.intakePolicy,
        });
        return created;
      });
      return toSessionDto(row, { tempHireRequired, canWrite: true });
    },

    async listSessions(
      ctx: TenantContext,
      filter: {
        readonly cursor?: string;
        readonly limit?: number;
        readonly status?: AgentSessionStatus;
        readonly includeStoreShared?: boolean;
        readonly keyword?: string;
      },
    ): Promise<{ readonly items: AgentSessionDto[]; readonly nextCursor: string | null; readonly hasMore: boolean }> {
      const limit = Math.max(1, Math.min(50, filter.limit ?? 20));
      const { sliced, hasMore, nextCursor, lookup, pendingSessionSet } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const rows = await agentSessionRepository.listVisible(tx, ctx.tenantId, {
            ...actorOf(ctx),
            agentCode: AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE,
            status: filter.status,
            includeStoreShared: filter.includeStoreShared,
            keyword: filter.keyword,
            cursor: decodeCursor(filter.cursor),
            limit: limit + 1,
          });
          const more = rows.length > limit;
          const pageRows = more ? rows.slice(0, limit) : rows;
          const cursor = more && pageRows.length > 0 ? encodeCursor(pageRows[pageRows.length - 1]!) : null;
          const sessionIds = pageRows.map((r) => r.id as SessionId);
          const [displayLookup, pendingIds] = await Promise.all([
            resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
              userIds: pageRows.map((r) => r.createdBy),
              storeIds: pageRows.map((r) => r.storeId),
              agentCodes: pageRows.map((r) => r.agentCode),
            }),
            hitlApprovalRepository.listPendingBySessionIds(tx, ctx.tenantId, sessionIds),
          ]);
          return {
            sliced: pageRows,
            hasMore: more,
            nextCursor: cursor,
            lookup: displayLookup,
            pendingSessionSet: new Set<string>(pendingIds),
          };
        },
      );
      const actor = actorOf(ctx);
      const activeFlags = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) =>
        Promise.all(
          sliced.map((r) =>
            agentTurnRepository.findActiveBySession(tx, ctx.tenantId, r.id as SessionId).then(Boolean),
          ),
        ),
      );
      return {
        items: sliced.map((r, idx) =>
          toSessionDto(r, {
            lookup,
            canWrite: canWriteAgentSession(r, actor),
            hasActiveRun: activeFlags[idx] ?? false,
            hasPendingApproval: pendingSessionSet.has(r.id),
          }),
        ),
        nextCursor,
        hasMore,
      };
    },

    async getSessionDetail(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDetailDto> {
      const row = await requireReadableSession(ctx, sessionId);
      const { snapshot, lookup } = await snapshotService.buildSessionSnapshot(ctx, row);

      return {
        ...toSessionDto(row, {
          lookup,
          canWrite: canWriteAgentSession(row, actorOf(ctx)),
          hasActiveRun: Boolean(snapshot.activeTurn || snapshot.queuedTurns.length > 0),
          hasPendingApproval: snapshot.hasPendingApproval,
        }),
        primaryThreadId: snapshot.primaryThreadId,
        snapshotSeq: snapshot.snapshotSeq,
        oldestSeq: snapshot.oldestSeq,
        hasEarlier: snapshot.hasEarlier,
        messages: snapshot.messages,
        activeTurn: snapshot.activeTurn,
        queuedTurns: snapshot.queuedTurns,
        asyncInboxItems: snapshot.asyncInboxItems ?? [],
        asyncInboxCount: snapshot.asyncInboxCount ?? 0,
      };
    },

    async listSessionMessages(
      ctx: TenantContext,
      sessionId: SessionId,
      opts: { readonly beforeSeq: number; readonly limit?: number },
    ): Promise<SessionHistoryPageDto> {
      const row = await requireReadableSession(ctx, sessionId);
      return snapshotService.listSessionHistoryPage(ctx, row, opts);
    },

    async getSessionLastEventSeq(ctx: TenantContext, sessionId: SessionId): Promise<number> {
      const row = await requireReadableSession(ctx, sessionId);
      return row.lastEventSeq;
    },

    async getSessionSnapshot(ctx: TenantContext, sessionId: SessionId): Promise<SessionSnapshotPayload> {
      const row = await requireReadableSession(ctx, sessionId);
      const { snapshot } = await snapshotService.buildSessionSnapshot(ctx, row);
      return snapshot;
    },

    async loadCommittedFramesAfterSeq(
      ctx: TenantContext,
      sessionId: SessionId,
      afterSeq: number,
      limit: number,
    ): Promise<{
      readonly frames: readonly CommittedSseFrame[];
      readonly nextCursor: number;
      readonly hasMore: boolean;
    }> {
      const row = await requireReadableSession(ctx, sessionId);
      return snapshotService.loadCommittedFramesAfterSeq(ctx, row, afterSeq, limit);
    },

    async resolveLiveReaderContext(ctx: TenantContext): Promise<TenantContext | null> {
      const liveUser = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        userRepository.findById(tx, ctx.tenantId, ctx.userId),
      );
      if (!liveUser || liveUser.status !== 'ACTIVE' || !hasPermission(liveUser.role, 'workspace.chat')) return null;
      if (liveUser.role !== 'tenant_owner' && (!liveUser.storeId || liveUser.storeId !== ctx.storeId)) return null;
      // 保留该连接建连时已解析的窗口门店，禁止用 users.store_id 覆盖老板当前 X-Store-Id
      return { ...ctx, role: liveUser.role };
    },

    async listSessionRedactionTokens(ctx: TenantContext): Promise<readonly string[]> {
      const invites = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        teamInviteRepository.listRedactionKeys(tx, ctx.tenantId),
      );
      return invites.map(({ invite }) => invite.token).filter((t): t is string => Boolean(t));
    },

    async updateSession(
      ctx: TenantContext,
      sessionId: SessionId,
      patch: { readonly title?: string; readonly visibilityScope?: AgentSessionVisibility },
    ): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      // H-12：切换至 TENANT_SHARED 强制校验 tenant_owner 角色
      if (patch.visibilityScope === 'TENANT_SHARED' && ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业主可将对话设为全企业共享');
      }
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.updateMetadata(tx, ctx.tenantId, sessionId, patch),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      // BR-04：可见性变更后立即通过 Redis 唤醒所有 API 实例上的 SSE 连接复验权限并踢出失权读者
      if (patch.visibilityScope !== undefined) {
        await deps.redis
          .publish(RedisKeys.agentSessionCommittedChannel(ctx.tenantId, sessionId), 'access.reverify')
          .catch(() => {});
      }
      return toSessionDto(updated);
    },

    async archiveSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.updateArchiveStatus(tx, ctx.tenantId, sessionId),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      return toSessionDto(updated);
    },

    async unarchiveSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.unarchive(tx, ctx.tenantId, sessionId),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      return toSessionDto(updated);
    },

    async peekSessionPlan(
      ctx: TenantContext,
      sessionId: SessionId,
      planId?: string,
    ): Promise<PlanBoardState> {
      await requireWritableSession(ctx, sessionId);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const thread = await agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, sessionId);
        if (!thread) {
          throw AppError.notFound('未找到该会话的任务计划');
        }
        const existing = await agentThreadStateRepository.getByNamespace(
          tx,
          ctx.tenantId,
          thread.id as AgentThreadId,
          PLAN_BOARD_STATE_NAMESPACE,
        );
        const parsed = existing ? PlanBoardStateSchema.safeParse(existing.stateJson) : null;
        if (!existing || !parsed?.success) {
          throw AppError.notFound('当前会话暂无进行中的任务计划');
        }
        if (planId && parsed.data.planId !== planId) {
          throw AppError.notFound('未找到对应的任务计划');
        }
        return parsed.data;
      });
    },

    async cancelSessionPlan(
      ctx: TenantContext,
      sessionId: SessionId,
      input?: { readonly planId?: string; readonly reason?: string },
    ): Promise<{ readonly plan: PlanBoardState; readonly alreadyTerminal: boolean }> {
      await requireWritableSession(ctx, sessionId);
      const result = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const thread = await agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, sessionId);
        if (!thread) {
          throw AppError.notFound('未找到该会话的任务计划');
        }
        const threadId = thread.id as AgentThreadId;
        const existing = await agentThreadStateRepository.getByNamespace(
          tx,
          ctx.tenantId,
          threadId,
          PLAN_BOARD_STATE_NAMESPACE,
        );
        const parsed = existing ? PlanBoardStateSchema.safeParse(existing.stateJson) : null;
        if (!existing || !parsed?.success) {
          throw AppError.notFound('当前会话暂无进行中的任务计划');
        }
        const current = parsed.data;
        if (input?.planId && current.planId !== input.planId) {
          throw AppError.notFound('未找到对应的任务计划');
        }
        const allDone =
          current.steps.length > 0 &&
          current.steps.every((s) => s.status === 'completed' || s.status === 'skipped');
        if (current.status === 'CANCELLED' || current.status === 'COMPLETED' || allDone) {
          return { plan: current, alreadyTerminal: true as const, lastSeq: null as number | null };
        }
        const nowIso = new Date().toISOString();
        const next: PlanBoardState = {
          ...current,
          status: 'CANCELLED',
          updatedAtIso: nowIso,
          cancelledAtIso: nowIso,
          collapsedByDefault: true,
          cancelReason: input?.reason?.trim() || '已手动结束任务计划',
        };
        await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
          threadId,
          namespace: PLAN_BOARD_STATE_NAMESPACE,
          expectedRevision: existing.revision,
          stateJson: next as unknown as Record<string, unknown>,
        });
        const [surfaceFrame] = buildPlanBoardSurfaceMessages(next, false);
        const seqs = surfaceFrame
          ? await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
              sessionId,
              threadId,
              turnId: null,
              runId: null,
              events: [{ eventType: 'a2ui/surface', payloadJson: { message: surfaceFrame } }],
            })
          : [];
        return {
          plan: next,
          alreadyTerminal: false as const,
          lastSeq: seqs.length > 0 ? seqs[seqs.length - 1]! : null,
        };
      });

      if (result.lastSeq !== null) {
        await deps.redis
          .publish(RedisKeys.agentSessionCommittedChannel(ctx.tenantId, sessionId), String(result.lastSeq))
          .catch(() => {});
      }
      return { plan: result.plan, alreadyTerminal: result.alreadyTerminal };
    },

    async deleteSession(ctx: TenantContext, sessionId: SessionId): Promise<{ readonly deleted: true }> {
      await requireWritableSession(ctx, sessionId);
      const activeTurn = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentTurnRepository.findActiveBySession(tx, ctx.tenantId, sessionId),
      );
      if (activeTurn) {
        throw AppError.of({
          code: 'AGENT_SESSION_BUSY',
          httpStatus: 409,
          message: '当前会话有运行中的任务，请先中止后再删除',
        });
      }
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.softDelete(tx, ctx.tenantId, sessionId),
      );
      return { deleted: true };
    },
  };
}
