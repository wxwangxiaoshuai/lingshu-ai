import { checkAgentAccess, type PlanAgentAccessPolicy } from '@lingshu/billing';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentSessionRepository,
  canReadAgentSession,
  canWriteAgentSession,
  capabilityAuthRequestRepository,
  withTenantTransaction,
  type AgentSessionRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildImmediateSessionTitle,
  decodeSessionArchiveZstd,
  projectDisplayMessages,
  type PresetResolverPort,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  RedisKeys,
  type AgentRunId,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type AgentSessionVisibility,
  type FileId,
  type PlanCode,
  type ProjectedSessionMessage,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';

function toSessionDto(row: AgentSessionRow, tempHireRequired?: boolean): AgentSessionDto {
  return {
    id: row.id as SessionId,
    storeId: row.storeId,
    createdBy: row.createdBy,
    agentCode: row.agentCode,
    presetVersion: row.presetVersion,
    ...(tempHireRequired !== undefined ? { tempHireRequired } : {}),
    title: row.title,
    titleSource: row.titleSource,
    status: row.status,
    visibilityScope: row.visibilityScope,
    spawnSource: row.spawnSource,
    eventCount: row.eventCount,
    archiveVersion: row.archiveVersion,
    lastRunId: row.lastRunId,
    lastActiveAt: row.lastActiveAt.toISOString(),
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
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
  async function requireReadableSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionRow> {
    const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      agentSessionRepository.findById(tx, ctx.tenantId, sessionId),
    );
    if (!row) {
      throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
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
        readonly agentCode?: string;
      },
    ): Promise<AgentSessionDto> {
      const agentCode = input.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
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
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.create(tx, ctx.tenantId, {
          id: sessionId,
          storeId: ctx.storeId ?? null,
          createdBy: ctx.userId,
          agentCode,
          presetVersion,
          title: input.title ? buildImmediateSessionTitle(input.title) : '新对话',
          titleSource: input.title ? 'USER_RENAMED' : 'TRUNCATED',
          visibilityScope: input.visibilityScope ?? 'PRIVATE',
          spawnSource: 'USER_CHAT',
        }),
      );
      return toSessionDto(row, tempHireRequired);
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
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.listVisible(tx, ctx.tenantId, {
          ...actorOf(ctx),
          status: filter.status,
          includeStoreShared: filter.includeStoreShared,
          keyword: filter.keyword,
          cursor: decodeCursor(filter.cursor),
          limit: limit + 1,
        }),
      );
      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore && sliced.length > 0 ? encodeCursor(sliced[sliced.length - 1]!) : null;
      return { items: sliced.map((r) => toSessionDto(r)), nextCursor, hasMore };
    },

    async getSessionDetail(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDetailDto> {
      const row = await requireReadableSession(ctx, sessionId);
      const [activeRunRaw, rawMessages, authRequests] = await Promise.all([
        deps.redis.get(RedisKeys.agentSessionActive(ctx.tenantId, sessionId)),
        (async (): Promise<ProjectedSessionMessage[]> => {
          if (!row.archiveFileId) return [];
          const { buffer } = await deps.fileQueryPort.getObjectBuffer(
            ctx.tenantId,
            row.archiveFileId as FileId,
          );
          const decoded = await decodeSessionArchiveZstd(buffer);
          return projectDisplayMessages(decoded.events);
        })(),
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          capabilityAuthRequestRepository.listBySession(tx, ctx.tenantId, sessionId),
        ).catch(() => []),
      ]);

      // P1-4 回放态状态合并：按 DB connector_auth_requests 最新终态覆写历史冻结的 connector_auth 卡片 status（零 COS 写锁冲突）
      const authStatusMap = new Map(authRequests.map((r) => [r.id, r.status]));
      const messages =
        authStatusMap.size === 0
          ? rawMessages
          : rawMessages.map((msg) => {
              if (!msg.a2uiSurfaces?.length) return msg;
              const nextSurfaces = msg.a2uiSurfaces.map((surface) => {
                if (!('updateComponents' in surface)) return surface;
                const nextComps = surface.updateComponents.components.map((comp) => {
                  if (comp.component !== 'connector_auth') return comp;
                  const reqId = typeof comp.props.authRequestId === 'string' ? comp.props.authRequestId : '';
                  const latestStatus = authStatusMap.get(reqId);
                  if (!latestStatus || latestStatus === comp.props.status) return comp;
                  return { ...comp, props: { ...comp.props, status: latestStatus } };
                });
                return {
                  ...surface,
                  updateComponents: { ...surface.updateComponents, components: nextComps },
                };
              });
              return { ...msg, a2uiSurfaces: nextSurfaces };
            });

      return {
        ...toSessionDto(row),
        activeRunId: (activeRunRaw as AgentRunId | null) ?? null,
        messages,
      };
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

    async deleteSession(ctx: TenantContext, sessionId: SessionId): Promise<{ readonly deleted: true }> {
      await requireWritableSession(ctx, sessionId);
      const activeRun = await deps.redis.get(RedisKeys.agentSessionActive(ctx.tenantId, sessionId));
      if (activeRun) {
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
