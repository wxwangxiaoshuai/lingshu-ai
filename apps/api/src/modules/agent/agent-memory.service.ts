import type { AgentToolGovernanceRegistry } from '@lingshu/agent-runtime';
import {
  tenantAgentMemoryRepository,
  withTenantTransaction,
  type LingShuDb,
  type ProgressiveTrustState,
  type TenantAgentMemoryRow,
} from '@lingshu/db';
import {
  AppError,
  formatHitlActionTypeLabel,
  IdFactory,
  type ProgressiveTrustViewDto,
  type StoreId,
  type TenantAgentMemoryCategory,
  type TenantAgentMemoryId,
  type TenantAgentMemoryScope,
  type TenantContext,
} from '@lingshu/shared';
import { resolveAgentDisplayNames } from './agent-projection.helpers.js';

function assertMemoryWriteScope(
  ctx: TenantContext,
  scope: TenantAgentMemoryScope,
  targetStoreId?: StoreId | null,
): StoreId | null {
  if (scope === 'TENANT') {
    if (ctx.role !== 'tenant_owner') {
      throw AppError.forbidden('仅企业主可维护品牌级（TENANT）偏好记忆');
    }
    return null;
  }
  const effectiveStoreId = targetStoreId ?? ctx.storeId ?? null;
  if (ctx.role === 'tenant_owner') {
    return effectiveStoreId;
  }
  if (ctx.role === 'store_manager') {
    if (!ctx.storeId || (effectiveStoreId && effectiveStoreId !== ctx.storeId)) {
      throw AppError.forbidden('店长仅可维护所属门店的偏好记忆');
    }
    return ctx.storeId;
  }
  throw AppError.forbidden('当前账号角色无权维护偏好记忆');
}

/** L3 租户偏好记忆与门店级渐进授权配置服务 */
export function createAgentMemoryService(deps: {
  readonly db: LingShuDb;
  readonly toolGovernanceRegistry: AgentToolGovernanceRegistry;
}) {
  return {
    async listMemories(
      ctx: TenantContext,
      filter?: {
        readonly scope?: TenantAgentMemoryScope;
        readonly storeId?: StoreId;
        readonly category?: Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;
      },
    ): Promise<{ readonly items: TenantAgentMemoryRow[] }> {
      const effectiveStoreId =
        ctx.role === 'tenant_owner' ? filter?.storeId : ctx.storeId;
      const items = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantAgentMemoryRepository.list(tx, ctx.tenantId, {
          scope: filter?.scope,
          storeId: filter?.scope === 'STORE' ? effectiveStoreId : undefined,
          category: filter?.category,
          excludeProgressiveTrust: true,
        }),
      );
      // 非老板角色过滤掉其他门店的 STORE 记忆
      const visible =
        ctx.role === 'tenant_owner'
          ? items
          : items.filter((m) => m.scope === 'TENANT' || m.storeId === ctx.storeId);
      return { items: visible };
    },

    async createMemory(
      ctx: TenantContext,
      input: {
        readonly scope: TenantAgentMemoryScope;
        readonly storeId?: StoreId;
        readonly category: Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;
        readonly agentCode?: string | null;
        readonly memoryKey: string;
        readonly content: string;
        readonly weight?: number;
        readonly enabled?: boolean;
      },
    ): Promise<TenantAgentMemoryRow> {
      const storeId = assertMemoryWriteScope(ctx, input.scope, input.storeId);
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantAgentMemoryRepository.create(tx, ctx.tenantId, {
          id: IdFactory.tenantAgentMemory(),
          storeId,
          scope: input.scope,
          category: input.category,
          agentCode: input.agentCode ?? null,
          memoryKey: input.memoryKey,
          content: input.content,
          weight: input.weight ?? 100,
          sourceType: 'MANUAL',
          enabled: input.enabled ?? true,
          actorUserId: ctx.userId,
        }),
      );
    },

    async updateMemory(
      ctx: TenantContext,
      memoryId: TenantAgentMemoryId,
      input: {
        readonly content?: string;
        readonly weight?: number;
        readonly enabled?: boolean;
      },
    ): Promise<TenantAgentMemoryRow> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await tenantAgentMemoryRepository.findById(tx, ctx.tenantId, memoryId);
        if (!existing || existing.category === 'PROGRESSIVE_TRUST') {
          throw AppError.of({ code: 'AGENT_MEMORY_NOT_FOUND', httpStatus: 404, message: '偏好记忆不存在' });
        }
        assertMemoryWriteScope(ctx, existing.scope, existing.storeId as StoreId | null);
        const updated = await tenantAgentMemoryRepository.update(tx, ctx.tenantId, memoryId, {
          ...input,
          actorUserId: ctx.userId,
        });
        if (!updated) {
          throw AppError.of({ code: 'AGENT_MEMORY_NOT_FOUND', httpStatus: 404, message: '偏好记忆不存在' });
        }
        return updated;
      });
    },

    async deleteMemory(ctx: TenantContext, memoryId: TenantAgentMemoryId): Promise<{ readonly deleted: true }> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await tenantAgentMemoryRepository.findById(tx, ctx.tenantId, memoryId);
        if (!existing || existing.category === 'PROGRESSIVE_TRUST') {
          throw AppError.of({ code: 'AGENT_MEMORY_NOT_FOUND', httpStatus: 404, message: '偏好记忆不存在' });
        }
        assertMemoryWriteScope(ctx, existing.scope, existing.storeId as StoreId | null);
        await tenantAgentMemoryRepository.softDelete(tx, ctx.tenantId, memoryId, ctx.userId);
      });
      return { deleted: true };
    },

    /** 查询当前可见门店的渐进授权计数与降级状态（含可读名称批量投影） */
    async listProgressiveTrust(
      ctx: TenantContext,
      filter?: { readonly storeId?: StoreId },
    ): Promise<{ readonly items: Array<TenantAgentMemoryRow & ProgressiveTrustViewDto> }> {
      if (ctx.role === 'store_manager' && filter?.storeId && filter.storeId !== ctx.storeId) {
        throw AppError.forbidden('店长仅可查看所属门店的渐进授权配置');
      }
      const targetStoreId = ctx.role === 'tenant_owner' ? filter?.storeId : ctx.storeId;
      const { rows, lookup } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const listRows = await tenantAgentMemoryRepository.list(tx, ctx.tenantId, {
          scope: 'STORE',
          storeId: targetStoreId,
          category: 'PROGRESSIVE_TRUST',
        });
        const displayLookup = await resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
          userIds: listRows.map((r) => r.trustState?.upgradedBy),
          storeIds: listRows.map((r) => r.storeId),
          agentCodes: listRows.map((r) => r.agentCode),
        });
        return { rows: listRows, lookup: displayLookup };
      });
      return {
        items: rows.map((row) => ({
          ...row,
          actionType: row.memoryKey,
          consecutiveApprovedCount: row.trustState?.consecutiveApprovedCount ?? 0,
          upgradedToAuto: row.trustState?.upgradedToAuto ?? false,
          upgradedAt: row.trustState?.upgradedAt ?? null,
          updatedAt: row.updatedAt.toISOString(),
          agentName: row.agentCode ? (lookup.agents.get(row.agentCode) ?? row.agentCode) : '全部数字员工',
          storeName: row.storeId ? (lookup.stores.get(row.storeId) ?? null) : null,
          actionLabel: formatHitlActionTypeLabel(row.memoryKey),
          upgradedByName: row.trustState?.upgradedBy
            ? (lookup.users.get(row.trustState.upgradedBy) ?? '企业成员')
            : null,
        })) as Array<TenantAgentMemoryRow & ProgressiveTrustViewDto>,
      };
    },

    /** 显式确认或撤回门店级渐进授权降级（L3_STRONG_APPROVAL 永久禁止降级为 L1） */
    async setProgressiveTrust(
      ctx: TenantContext,
      input: {
        readonly storeId?: StoreId;
        readonly agentCode: string;
        readonly actionType: string;
        readonly upgradedToAuto: boolean;
      },
    ): Promise<TenantAgentMemoryRow> {
      const storeId = assertMemoryWriteScope(ctx, 'STORE', input.storeId);

      // BR-04：L3 强审批动作永久禁止降级为 L1 自动执行
      const spec = deps.toolGovernanceRegistry.getSpecByActionType(input.actionType);
      if (input.upgradedToAuto && spec?.hitlLevel === 'L3_STRONG_APPROVAL') {
        throw AppError.of({
          code: 'HITL_PROGRESSIVE_TRUST_FORBIDDEN',
          httpStatus: 422,
          message: `动作 ${input.actionType} 属于 L3 强审批等级，永久禁止降级为 L1 自动执行`,
        });
      }

      const nowIso = new Date().toISOString();
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await tenantAgentMemoryRepository.findProgressiveTrust(tx, ctx.tenantId, {
          storeId,
          agentCode: input.agentCode,
          actionType: input.actionType,
        });
        const prevCount = existing?.trustState?.consecutiveApprovedCount ?? 0;
        const nextState: ProgressiveTrustState = {
          consecutiveApprovedCount: prevCount,
          upgradedToAuto: input.upgradedToAuto,
          upgradedBy: input.upgradedToAuto ? ctx.userId : null,
          upgradedAt: input.upgradedToAuto ? nowIso : null,
          updatedAt: nowIso,
        };
        if (existing) {
          return (await tenantAgentMemoryRepository.update(tx, ctx.tenantId, existing.id as TenantAgentMemoryId, {
            trustState: nextState,
            actorUserId: ctx.userId,
          }))!;
        }
        return tenantAgentMemoryRepository.create(tx, ctx.tenantId, {
          id: IdFactory.tenantAgentMemory(),
          storeId,
          scope: 'STORE',
          category: 'PROGRESSIVE_TRUST',
          agentCode: input.agentCode,
          memoryKey: input.actionType,
          content: `渐进授权:${input.agentCode}:${input.actionType}`,
          weight: 0,
          trustState: nextState,
          sourceType: 'PROGRESSIVE_TRUST',
          actorUserId: ctx.userId,
        });
      });
    },
  };
}

export type AgentMemoryService = ReturnType<typeof createAgentMemoryService>;
