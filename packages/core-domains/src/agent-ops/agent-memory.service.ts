import {
  agentPresetRepository,
  storeRepository,
  tenantAgentMemoryRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type ProgressiveTrustState,
  type TenantAgentMemoryRow,
  type TenantTx,
} from '@lingshu/db';
import {
  AGENT_MEMORY_TOKEN_BUDGET,
  AGENT_PERSONAL_MEMORY_SOFT_LIMIT,
  AppError,
  BUSINESS_PROFILE_KEYS,
  BUSINESS_PROFILE_META,
  formatHitlActionTypeLabel,
  IdFactory,
  type BusinessProfileFields,
  type BusinessProfileFieldSource,
  type BusinessProfileKey,
  type BusinessProfileViewDto,
  type MemoryTokenBreakdownDto,
  type ProgressiveTrustViewDto,
  type StoreId,
  type TenantAgentMemoryCategory,
  type TenantAgentMemoryId,
  type TenantAgentMemoryScope,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import type { AgentOpsGovernancePort } from './ports.js';

const PROFILE_MEMORY_KEY_SET = new Set<string>(
  BUSINESS_PROFILE_KEYS.map((k) => BUSINESS_PROFILE_META[k].memoryKey),
);

function estimateTokens(text: string): number {
  const trimmed = text.trim();
  return trimmed.length > 0 ? Math.ceil(trimmed.length / 2) : 0;
}

function normalizeTopicKey(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\u4e00-\u9fa5-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  if (!cleaned) {
    throw AppError.validation({ topicKey: ['个人偏好主题键不能为空'] });
  }
  return cleaned.startsWith('pref.') ? cleaned : `pref.${cleaned}`;
}

export function assertMemoryWriteScope(
  ctx: TenantContext,
  scope: TenantAgentMemoryScope,
  targetStoreId?: StoreId | null,
  ownerUserId?: string | null,
): StoreId | null {
  if (scope === 'USER') {
    if (ownerUserId && ownerUserId !== ctx.userId) {
      throw AppError.forbidden('仅可维护本人名下的个人偏好');
    }
    return null;
  }
  if (scope === 'TENANT') {
    if (ctx.role !== 'tenant_owner') {
      throw AppError.forbidden('仅企业主可维护品牌级（TENANT）经营画像与团队规范');
    }
    return null;
  }
  const effectiveStoreId = targetStoreId ?? ctx.storeId ?? null;
  if (ctx.role === 'tenant_owner') {
    if (!effectiveStoreId) {
      throw AppError.validation({ storeId: ['门店级记忆必须指定目标门店'] });
    }
    return effectiveStoreId;
  }
  if (ctx.role === 'store_manager') {
    if (!ctx.storeId || (effectiveStoreId && effectiveStoreId !== ctx.storeId)) {
      throw AppError.forbidden('店长仅可维护所属门店的经营画像与团队规范');
    }
    return ctx.storeId;
  }
  throw AppError.forbidden('当前账号角色无权维护企业或门店记忆');
}

/** 单店老板写入折叠为品牌画像，并清掉同维门店覆写，避免设置页只回显品牌空值 */
async function writeBusinessProfileFields(
  tx: TenantTx,
  ctx: TenantContext,
  input: {
    readonly scope: 'TENANT' | 'STORE';
    readonly storeId?: StoreId | null;
    readonly fields: Partial<Record<BusinessProfileKey, string | null>>;
    readonly sourceType?: 'MANUAL' | 'CHAT_EXTRACTED';
  },
): Promise<StoreId | null> {
  const activeStores = await storeRepository.listActiveByTenant(tx, ctx.tenantId);
  const collapseSingleStore = ctx.role === 'tenant_owner' && activeStores.length <= 1;
  const writeScope: 'TENANT' | 'STORE' = collapseSingleStore ? 'TENANT' : input.scope;
  const writeStoreId = collapseSingleStore ? null : input.storeId;
  const effectiveStoreId = assertMemoryWriteScope(ctx, writeScope, writeStoreId);
  const collapseStoreId = collapseSingleStore
    ? ((activeStores[0]?.id as StoreId | undefined) ?? ctx.storeId ?? input.storeId ?? null)
    : null;
  const sourceType = input.sourceType ?? 'MANUAL';

  for (const [key, val] of Object.entries(input.fields) as Array<[BusinessProfileKey, string | null | undefined]>) {
    if (val === undefined) continue;
    const meta = BUSINESS_PROFILE_META[key];
    if (!meta) continue;
    await tenantAgentMemoryRepository.upsertBusinessProfileField(tx, ctx.tenantId, {
      id: IdFactory.tenantAgentMemory(),
      scope: writeScope,
      storeId: effectiveStoreId,
      memoryKey: meta.memoryKey,
      content: val,
      sourceType,
      actorUserId: ctx.userId,
    });
    if (!collapseStoreId) continue;
    await tenantAgentMemoryRepository.upsertBusinessProfileField(tx, ctx.tenantId, {
      id: IdFactory.tenantAgentMemory(),
      scope: 'STORE',
      storeId: collapseStoreId,
      memoryKey: meta.memoryKey,
      content: null,
      sourceType,
      actorUserId: ctx.userId,
    });
  }

  return collapseStoreId ?? effectiveStoreId;
}

function computeTokenBreakdown(rows: readonly TenantAgentMemoryRow[]): MemoryTokenBreakdownDto {
  let profile = 0;
  let team = 0;
  let personal = 0;
  for (const r of rows) {
    if (!r.enabled || r.deletedAt || r.category === 'PROGRESSIVE_TRUST') continue;
    const cost = estimateTokens(r.content);
    if (r.scope === 'USER') {
      personal += cost;
    } else if (r.category === 'PROFILE' && PROFILE_MEMORY_KEY_SET.has(r.memoryKey)) {
      profile += cost;
    } else {
      team += cost;
    }
  }
  return {
    profile,
    team,
    personal,
    total: profile + team + personal,
    budget: AGENT_MEMORY_TOKEN_BUDGET,
  };
}

/** L3 双层记忆（6 维经营画像 + 团队规范 + 个人偏好 USER）与门店级渐进授权配置服务 */
export function createAgentMemoryService(deps: {
  readonly db: LingShuDb;
  readonly toolGovernanceRegistry?: AgentOpsGovernancePort;
  readonly governancePort?: AgentOpsGovernancePort;
}) {
  const governance = deps.governancePort ?? deps.toolGovernanceRegistry;

  function isHardRedline(actionType: string): boolean {
    if (governance?.isHardRedlineAction?.(actionType)) return true;
    const spec = governance?.getSpecByActionType?.(actionType);
    return spec?.hitlLevel === 'L3_STRONG_APPROVAL';
  }

  return {
    async listMemories(
      ctx: TenantContext,
      filter?: {
        readonly scope?: TenantAgentMemoryScope;
        readonly storeId?: StoreId;
        readonly category?: Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;
      },
    ): Promise<{
      readonly items: TenantAgentMemoryRow[];
      readonly tokenBreakdown: MemoryTokenBreakdownDto;
    }> {
      const effectiveStoreId = ctx.role === 'tenant_owner' ? filter?.storeId : ctx.storeId;
      const allActive = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantAgentMemoryRepository.list(tx, ctx.tenantId, {
          excludeProgressiveTrust: true,
        }),
      );

      // 物理隔离：USER 仅本人可见（即使老板也不可查看他人 USER 偏好）；非老板过滤他店 STORE
      const visibleAll = allActive.filter((m) => {
        if (m.scope === 'USER') return m.ownerUserId === ctx.userId;
        if (m.scope === 'STORE') {
          if (ctx.role !== 'tenant_owner') return m.storeId === ctx.storeId;
          return effectiveStoreId ? m.storeId === effectiveStoreId : true;
        }
        return true;
      });

      const tokenBreakdown = computeTokenBreakdown(visibleAll);
      const filtered = visibleAll.filter((m) => {
        if (filter?.scope && m.scope !== filter.scope) return false;
        if (filter?.scope === 'STORE' && effectiveStoreId && m.storeId !== effectiveStoreId) return false;
        if (filter?.category && m.category !== filter.category) return false;
        return true;
      });

      return { items: filtered, tokenBreakdown };
    },

    /** 查询 6 维经营画像聚合视图（品牌通用 + 门店覆写 + 字段来源 + 最近更新溯源） */
    async getBusinessProfile(
      ctx: TenantContext,
      opts?: { readonly storeId?: StoreId | null },
    ): Promise<BusinessProfileViewDto> {
      const targetStoreId =
        ctx.role === 'tenant_owner'
          ? (opts?.storeId ?? ctx.storeId ?? null)
          : (ctx.storeId ?? null);

      const { rows, storeName, userNames } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const listRows = await tenantAgentMemoryRepository.list(tx, ctx.tenantId, {
          category: 'PROFILE',
          excludeProgressiveTrust: true,
        });
        const profileRows = listRows.filter(
          (r) =>
            (r.scope === 'TENANT' || (r.scope === 'STORE' && targetStoreId && r.storeId === targetStoreId)) &&
            PROFILE_MEMORY_KEY_SET.has(r.memoryKey) &&
            !r.agentCode &&
            !r.ownerUserId,
        );
        const storeRow = targetStoreId ? await storeRepository.findById(tx, ctx.tenantId, targetStoreId) : null;
        const updaterIds = Array.from(new Set(profileRows.map((r) => r.updatedBy).filter(Boolean))) as UserId[];
        const users = updaterIds.length > 0 ? await userRepository.findByIds(tx, ctx.tenantId, updaterIds) : [];
        return {
          rows: profileRows,
          storeName: storeRow?.name ?? null,
          userNames: new Map(users.map((u) => [u.id, u.displayName])),
        };
      });

      const brandMap = new Map<string, TenantAgentMemoryRow>();
      const storeMap = new Map<string, TenantAgentMemoryRow>();
      let latestRow: TenantAgentMemoryRow | null = null;

      for (const r of rows) {
        if (r.scope === 'TENANT') brandMap.set(r.memoryKey, r);
        else if (r.scope === 'STORE') storeMap.set(r.memoryKey, r);
        if (!latestRow || r.updatedAt.getTime() > latestRow.updatedAt.getTime()) {
          latestRow = r;
        }
      }

      const brandProfile: Record<BusinessProfileKey, string | null> = {} as Record<BusinessProfileKey, string | null>;
      const storeProfile: Record<BusinessProfileKey, string | null> = {} as Record<BusinessProfileKey, string | null>;
      const effectiveProfile: Record<BusinessProfileKey, string | null> = {} as Record<BusinessProfileKey, string | null>;
      const fieldSources: Record<BusinessProfileKey, BusinessProfileFieldSource> = {} as Record<
        BusinessProfileKey,
        BusinessProfileFieldSource
      >;

      for (const key of BUSINESS_PROFILE_KEYS) {
        const mk = BUSINESS_PROFILE_META[key].memoryKey;
        const bVal = brandMap.get(mk)?.content ?? null;
        const sVal = storeMap.get(mk)?.content ?? null;
        brandProfile[key] = bVal;
        storeProfile[key] = sVal;
        if (sVal) {
          effectiveProfile[key] = sVal;
          fieldSources[key] = 'STORE';
        } else if (bVal) {
          effectiveProfile[key] = bVal;
          fieldSources[key] = 'BRAND';
        } else {
          effectiveProfile[key] = null;
          fieldSources[key] = 'EMPTY';
        }
      }

      return {
        storeId: targetStoreId,
        storeName,
        brandProfile: brandProfile as BusinessProfileFields,
        storeProfile: storeProfile as BusinessProfileFields,
        effectiveProfile: effectiveProfile as BusinessProfileFields,
        fieldSources,
        lastUpdated: latestRow
          ? {
              byUserId: latestRow.updatedBy,
              byName: userNames.get(latestRow.updatedBy) ?? '企业成员',
              sourceType: latestRow.sourceType,
              updatedAt: latestRow.updatedAt.toISOString(),
            }
          : null,
        canEditBrand: ctx.role === 'tenant_owner',
        canEditStore:
          ctx.role === 'tenant_owner' || (ctx.role === 'store_manager' && Boolean(targetStoreId && targetStoreId === ctx.storeId)),
      };
    },

    /** 原子更新 6 维经营画像（null 表示门店恢复继承品牌或清空品牌字段） */
    async upsertBusinessProfile(
      ctx: TenantContext,
      input: {
        readonly scope: 'TENANT' | 'STORE';
        readonly storeId?: StoreId | null;
        readonly fields: Partial<Record<BusinessProfileKey, string | null>>;
        readonly sourceType?: 'MANUAL' | 'CHAT_EXTRACTED';
      },
    ): Promise<BusinessProfileViewDto> {
      const entries = Object.entries(input.fields) as Array<[BusinessProfileKey, string | null | undefined]>;
      for (const [key, val] of entries) {
        const meta = BUSINESS_PROFILE_META[key];
        if (!meta) continue;
        if (typeof val === 'string' && val.trim().length > meta.maxLength) {
          throw AppError.validation({
            [key]: [`「${meta.label}」字数不能超过 ${meta.maxLength} 字`],
          });
        }
      }

      let viewStoreId: StoreId | null = input.storeId ?? ctx.storeId ?? null;
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        viewStoreId = await writeBusinessProfileFields(tx, ctx, input);
      });

      return this.getBusinessProfile(ctx, { storeId: viewStoreId });
    },

    /** L1 个人偏好静默写入：同 topicKey 原位覆写，新主题校验 20 条活跃软上限 */
    async savePersonalPreference(
      ctx: TenantContext,
      input: {
        readonly topicKey: string;
        readonly content: string;
        readonly sourceType?: 'MANUAL' | 'CHAT_EXTRACTED';
      },
    ): Promise<{ readonly mode: 'CREATED' | 'UPDATED'; readonly memory: TenantAgentMemoryRow }> {
      const memoryKey = normalizeTopicKey(input.topicKey);
      const trimmed = input.content.trim();
      if (!trimmed || trimmed.length > 300) {
        throw AppError.validation({ content: ['个人偏好内容需为 1 ~ 300 字'] });
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await tenantAgentMemoryRepository.findActiveUserMemoryByKey(
          tx,
          ctx.tenantId,
          ctx.userId,
          memoryKey,
        );
        if (existing) {
          const updated = await tenantAgentMemoryRepository.update(
            tx,
            ctx.tenantId,
            existing.id as TenantAgentMemoryId,
            { content: trimmed, enabled: true, actorUserId: ctx.userId },
          );
          return { mode: 'UPDATED', memory: updated ?? existing };
        }

        const activeCount = await tenantAgentMemoryRepository.countActiveUserMemories(
          tx,
          ctx.tenantId,
          ctx.userId,
        );
        if (activeCount >= AGENT_PERSONAL_MEMORY_SOFT_LIMIT) {
          throw AppError.of({
            code: 'PERSONAL_MEMORY_LIMIT_REACHED',
            httpStatus: 422,
            message: `个人偏好已达 ${AGENT_PERSONAL_MEMORY_SOFT_LIMIT} 条上限，请先在「画像与偏好」中清理或合并旧偏好后再新增`,
          });
        }

        const created = await tenantAgentMemoryRepository.create(tx, ctx.tenantId, {
          id: IdFactory.tenantAgentMemory(),
          scope: 'USER',
          storeId: null,
          ownerUserId: ctx.userId,
          category: 'HABIT',
          agentCode: null,
          memoryKey,
          content: trimmed,
          weight: 100,
          sourceType: input.sourceType ?? 'CHAT_EXTRACTED',
          enabled: true,
          actorUserId: ctx.userId,
        });
        return { mode: 'CREATED', memory: created };
      });
    },

    /** L1 个人偏好一键撤销（幂等软删除，严格校验 ownerUserId === ctx.userId） */
    async undoPersonalPreference(
      ctx: TenantContext,
      memoryId: TenantAgentMemoryId,
    ): Promise<{ readonly undone: true; readonly memoryId: TenantAgentMemoryId }> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const rows = await tenantAgentMemoryRepository.listByIdsIncludeDeleted(tx, ctx.tenantId, [memoryId]);
        const target = rows[0] ?? null;
        if (!target || target.scope !== 'USER') {
          throw AppError.of({ code: 'AGENT_MEMORY_NOT_FOUND', httpStatus: 404, message: '个人偏好不存在' });
        }
        if (target.ownerUserId !== ctx.userId) {
          throw AppError.forbidden('仅可撤销本人名下的个人偏好');
        }
        if (target.deletedAt) {
          return;
        }
        await tenantAgentMemoryRepository.softDelete(tx, ctx.tenantId, memoryId, ctx.userId);
      });
      return { undone: true, memoryId };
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
        readonly sourceType?: 'MANUAL' | 'CHAT_EXTRACTED';
      },
    ): Promise<TenantAgentMemoryRow> {
      const storeId = assertMemoryWriteScope(ctx, input.scope, input.storeId);
      if (input.scope === 'USER') {
        const saved = await this.savePersonalPreference(ctx, {
          topicKey: input.memoryKey,
          content: input.content,
          sourceType: input.sourceType ?? 'MANUAL',
        });
        return saved.memory;
      }
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantAgentMemoryRepository.create(tx, ctx.tenantId, {
          id: IdFactory.tenantAgentMemory(),
          storeId,
          ownerUserId: null,
          scope: input.scope,
          category: input.category,
          agentCode: input.agentCode ?? null,
          memoryKey: input.memoryKey,
          content: input.content,
          weight: input.weight ?? 100,
          sourceType: input.sourceType ?? 'MANUAL',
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
        assertMemoryWriteScope(ctx, existing.scope, existing.storeId as StoreId | null, existing.ownerUserId);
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
        assertMemoryWriteScope(ctx, existing.scope, existing.storeId as StoreId | null, existing.ownerUserId);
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
      const { rows, userMap, storeMap, agentMap } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const listRows = await tenantAgentMemoryRepository.list(tx, ctx.tenantId, {
          scope: 'STORE',
          storeId: targetStoreId,
          category: 'PROGRESSIVE_TRUST',
        });
        const userIds = Array.from(
          new Set(listRows.map((r) => r.trustState?.upgradedBy).filter((v): v is string => Boolean(v))),
        ) as UserId[];
        const storeIds = Array.from(
          new Set(listRows.map((r) => r.storeId).filter((v): v is string => Boolean(v))),
        ) as StoreId[];
        const [users, stores, presets] = await Promise.all([
          userIds.length > 0 ? userRepository.findByIds(tx, ctx.tenantId, userIds) : Promise.resolve([]),
          storeIds.length > 0 ? storeRepository.findByIds(tx, ctx.tenantId, storeIds) : Promise.resolve([]),
          withPlatformAdminTransaction(deps.db, (ptx) => agentPresetRepository.listPresetsPlatform(ptx, {})),
        ]);
        return {
          rows: listRows,
          userMap: new Map(users.map((u) => [u.id, u.displayName])),
          storeMap: new Map(stores.map((s) => [s.id, s.name])),
          agentMap: new Map(presets.map((p) => [p.agentCode, p.name])),
        };
      });
      return {
        items: rows.map((row) => ({
          ...row,
          actionType: row.memoryKey,
          consecutiveApprovedCount: row.trustState?.consecutiveApprovedCount ?? 0,
          upgradedToAuto: row.trustState?.upgradedToAuto ?? false,
          upgradedAt: row.trustState?.upgradedAt ?? null,
          updatedAt: row.updatedAt.toISOString(),
          agentName: row.agentCode ? (agentMap.get(row.agentCode) ?? row.agentCode) : '全部数字员工',
          storeName: row.storeId ? (storeMap.get(row.storeId) ?? null) : null,
          actionLabel: formatHitlActionTypeLabel(row.memoryKey),
          upgradedByName: row.trustState?.upgradedBy
            ? (userMap.get(row.trustState.upgradedBy) ?? '企业成员')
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

      // BR-03 / BR-04：L3 强审批动作永久禁止降级为 L1 自动执行
      if (input.upgradedToAuto && isHardRedline(input.actionType)) {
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
          ownerUserId: null,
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
