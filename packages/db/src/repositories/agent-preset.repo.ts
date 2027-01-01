import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  AppError,
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  type AgentConnectorPolicy,
  type AgentInteractionMode,
  type AgentKbPolicy,
  type AgentPresetId,
  type AgentPresetStatus,
  type AgentPresetVersionId,
  type AgentRoleCategory,
  type AgentWorkspaceEntry,
  type HarnessRunPolicyInput,
  type HitlLevel,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx } from '../client.js';
import { agentPresets, agentPresetVersions } from '../schema/agent.js';

export type AgentPresetRow = typeof agentPresets.$inferSelect;
export type AgentPresetVersionRow = typeof agentPresetVersions.$inferSelect;

export interface CreateAgentPresetInput {
  readonly id: AgentPresetId;
  readonly agentCode: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: string | null;
  readonly category?: AgentRoleCategory;
  readonly isOfficial?: boolean;
  readonly isProtected?: boolean;
  readonly status?: AgentPresetStatus;
  readonly interactionMode?: AgentInteractionMode;
  readonly delegationPrompt?: string | null;
  readonly workspaceEntry?: AgentWorkspaceEntry | null;
}

export interface CreateAgentPresetVersionInput {
  readonly id: AgentPresetVersionId;
  readonly presetId: AgentPresetId;
  readonly agentCode: string;
  readonly version: number;
  readonly status?: 'DRAFT' | 'PUBLISHED' | 'CANARY' | 'ARCHIVED';
  readonly systemPrompt: string;
  readonly modelProfileKey?: string;
  readonly allowedTools: readonly string[];
  readonly featuredSkillCodes?: readonly string[] | null;
  readonly connectorPolicy?: AgentConnectorPolicy;
  readonly kbPolicy?: AgentKbPolicy;
  readonly delegateTargetCodes?: readonly string[] | null;
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly changeNote?: string;
  readonly createIdempotencyKey?: string | null;
  readonly createdBy: UserId;
  readonly publishedAt?: Date | null;
}

export interface UpdateDraftVersionInput {
  readonly agentCode: string;
  readonly version: number;
  readonly nextRevision: number;
  readonly systemPrompt?: string;
  readonly modelProfileKey?: string;
  readonly allowedTools?: readonly string[];
  readonly featuredSkillCodes?: readonly string[] | null;
  readonly connectorPolicy?: AgentConnectorPolicy;
  readonly kbPolicy?: AgentKbPolicy;
  readonly delegateTargetCodes?: readonly string[] | null;
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly changeNote?: string;
}

/** 平台级数字员工 Preset 与版本仓储（无 tenant_id，全部走 PlatformTx + *Platform 命名） */
export const agentPresetRepository = {
  async listPresetsPlatform(
    tx: PlatformTx,
    filter?: { readonly status?: AgentPresetStatus; readonly includeDeleted?: boolean },
  ): Promise<AgentPresetRow[]> {
    const conds = [];
    if (!filter?.includeDeleted) conds.push(isNull(agentPresets.deletedAt));
    if (filter?.status) conds.push(eq(agentPresets.status, filter.status));
    return tx
      .select()
      .from(agentPresets)
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(agentPresets.isOfficial), asc(agentPresets.createdAt));
  },

  /** 平台管理端分页查询数字员工主记录（支持状态/领域筛选与模糊搜索） */
  async listPresetsPagedPlatform(
    tx: PlatformTx,
    filter: {
      readonly status?: AgentPresetStatus;
      readonly category?: AgentRoleCategory;
      readonly keyword?: string;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: AgentPresetRow[]; readonly total: number }> {
    const conds = [isNull(agentPresets.deletedAt)];
    if (filter.status) conds.push(eq(agentPresets.status, filter.status));
    if (filter.category) conds.push(eq(agentPresets.category, filter.category));
    const kw = filter.keyword?.trim();
    if (kw) {
      const pattern = `%${kw}%`;
      conds.push(
        or(
          ilike(agentPresets.name, pattern),
          ilike(agentPresets.agentCode, pattern),
          ilike(agentPresets.description, pattern),
        )!,
      );
    }
    const whereClause = and(...conds);
    const [countRows, items] = await Promise.all([
      tx.select({ cnt: sql<number>`COUNT(*)::int` }).from(agentPresets).where(whereClause),
      tx
        .select()
        .from(agentPresets)
        .where(whereClause)
        .orderBy(desc(agentPresets.isOfficial), asc(agentPresets.createdAt))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },

  async findByCodePlatform(tx: PlatformTx, agentCode: string): Promise<AgentPresetRow | null> {
    const rows = await tx
      .select()
      .from(agentPresets)
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 行锁锁定数字员工主表记录，串行化同一员工并发版本写操作 */
  async lockPresetByCodePlatform(tx: PlatformTx, agentCode: string): Promise<AgentPresetRow | null> {
    const rows = await tx
      .select()
      .from(agentPresets)
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 在行锁内原子递增并分配下一个单调递增版本号（删除草稿后绝不回退复用） */
  async allocateNextVersionNumberPlatform(tx: PlatformTx, agentCode: string): Promise<number> {
    const rows = await tx
      .update(agentPresets)
      .set({ maxAllocatedVersion: sql`${agentPresets.maxAllocatedVersion} + 1` })
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .returning({ nextVersion: agentPresets.maxAllocatedVersion });
    if (!rows[0]) throw AppError.notFound(`数字员工 ${agentCode} 不存在`);
    return rows[0].nextVersion;
  },

  async createPresetPlatform(tx: PlatformTx, input: CreateAgentPresetInput): Promise<AgentPresetRow> {
    const now = new Date();
    const rows = await tx
      .insert(agentPresets)
      .values({
        id: input.id,
        agentCode: input.agentCode,
        name: input.name,
        description: input.description ?? '',
        icon: input.icon ?? null,
        category: input.category ?? 'CONTENT_GROWTH',
        isOfficial: input.isOfficial ?? false,
        isProtected: input.isProtected ?? false,
        status: input.status ?? 'ACTIVE',
        interactionMode: input.interactionMode ?? 'orchestrator_delegated',
        delegationPrompt: input.delegationPrompt ?? null,
        workspaceEntry: input.workspaceEntry ?? null,
        canaryPercent: 0,
        canaryTenantIds: [],
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async updatePresetPlatform(
    tx: PlatformTx,
    agentCode: string,
    patch: {
      readonly name?: string;
      readonly description?: string;
      readonly icon?: string | null;
      readonly category?: AgentRoleCategory;
      readonly status?: AgentPresetStatus;
      readonly interactionMode?: AgentInteractionMode;
      readonly delegationPrompt?: string | null;
      readonly workspaceEntry?: AgentWorkspaceEntry | null;
    },
  ): Promise<AgentPresetRow | null> {
    const setValues: Partial<typeof agentPresets.$inferInsert> = { updatedAt: new Date() };
    if (patch.name !== undefined) setValues.name = patch.name;
    if (patch.description !== undefined) setValues.description = patch.description;
    if (patch.icon !== undefined) setValues.icon = patch.icon;
    if (patch.category !== undefined) setValues.category = patch.category;
    if (patch.status !== undefined) setValues.status = patch.status;
    if (patch.interactionMode !== undefined) setValues.interactionMode = patch.interactionMode;
    if (patch.delegationPrompt !== undefined) setValues.delegationPrompt = patch.delegationPrompt;
    if (patch.workspaceEntry !== undefined) setValues.workspaceEntry = patch.workspaceEntry;
    const rows = await tx
      .update(agentPresets)
      .set(setValues)
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async softDeletePresetPlatform(tx: PlatformTx, agentCode: string): Promise<boolean> {
    const now = new Date();
    const rows = await tx
      .update(agentPresets)
      .set({ status: 'DISABLED', deletedAt: now, updatedAt: now })
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .returning({ id: agentPresets.id });
    return rows.length > 0;
  },

  async getNextVersionNumberPlatform(tx: PlatformTx, agentCode: string): Promise<number> {
    const rows = await tx
      .select({ maxVer: sql<number>`COALESCE(MAX(${agentPresetVersions.version}), 0)::int` })
      .from(agentPresetVersions)
      .where(eq(agentPresetVersions.agentCode, agentCode));
    return (rows[0]?.maxVer ?? 0) + 1;
  },

  async createVersionPlatform(
    tx: PlatformTx,
    input: CreateAgentPresetVersionInput,
  ): Promise<AgentPresetVersionRow> {
    const now = new Date();
    const rows = await tx
      .insert(agentPresetVersions)
      .values({
        id: input.id,
        presetId: input.presetId,
        agentCode: input.agentCode,
        version: input.version,
        status: input.status ?? 'DRAFT',
        systemPrompt: input.systemPrompt,
        modelProfileKey: input.modelProfileKey ?? 'chat.standard',
        allowedTools: [...input.allowedTools],
        featuredSkillCodes:
          input.featuredSkillCodes === undefined
            ? null
            : input.featuredSkillCodes
              ? [...input.featuredSkillCodes]
              : null,
        connectorPolicy: input.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY,
        kbPolicy: input.kbPolicy ?? DEFAULT_AGENT_KB_POLICY,
        delegateTargetCodes:
          input.delegateTargetCodes === undefined
            ? null
            : input.delegateTargetCodes
              ? [...input.delegateTargetCodes]
              : null,
        handoffTargetCodes:
          input.handoffTargetCodes === undefined
            ? null
            : input.handoffTargetCodes
              ? [...input.handoffTargetCodes]
              : null,
        boundSkillCodes:
          input.boundSkillCodes === undefined ? null : input.boundSkillCodes ? [...input.boundSkillCodes] : null,
        harnessPolicy: input.harnessPolicy ?? {},
        hitlActionOverrides: input.hitlActionOverrides ? { ...input.hitlActionOverrides } : {},
        changeNote: input.changeNote ?? '',
        configRevision: 1,
        createIdempotencyKey: input.createIdempotencyKey ?? null,
        createdBy: input.createdBy,
        publishedAt: input.publishedAt ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    // 同步维护主表 max_allocated_version 上界
    await tx
      .update(agentPresets)
      .set({
        maxAllocatedVersion: sql`GREATEST(${agentPresets.maxAllocatedVersion}, ${input.version})`,
      })
      .where(eq(agentPresets.agentCode, input.agentCode));
    return rows[0]!;
  },

  async findDraftVersionPlatform(tx: PlatformTx, agentCode: string): Promise<AgentPresetVersionRow | null> {
    const rows = await tx
      .select()
      .from(agentPresetVersions)
      .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.status, 'DRAFT')))
      .limit(1);
    return rows[0] ?? null;
  },

  async findVersionByCreateIdempotencyKeyPlatform(
    tx: PlatformTx,
    agentCode: string,
    createIdempotencyKey: string,
  ): Promise<AgentPresetVersionRow | null> {
    const rows = await tx
      .select()
      .from(agentPresetVersions)
      .where(
        and(
          eq(agentPresetVersions.agentCode, agentCode),
          eq(agentPresetVersions.createIdempotencyKey, createIdempotencyKey),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  /** 原地更新草稿配置并递增 config_revision */
  async updateDraftVersionPlatform(
    tx: PlatformTx,
    input: UpdateDraftVersionInput,
  ): Promise<AgentPresetVersionRow> {
    const setValues: Partial<typeof agentPresetVersions.$inferInsert> = {
      configRevision: input.nextRevision,
      updatedAt: new Date(),
    };
    if (input.systemPrompt !== undefined) setValues.systemPrompt = input.systemPrompt;
    if (input.modelProfileKey !== undefined) setValues.modelProfileKey = input.modelProfileKey;
    if (input.allowedTools !== undefined) setValues.allowedTools = [...input.allowedTools];
    if (input.featuredSkillCodes !== undefined) {
      setValues.featuredSkillCodes = input.featuredSkillCodes ? [...input.featuredSkillCodes] : null;
    }
    if (input.connectorPolicy !== undefined) {
      setValues.connectorPolicy = {
        mode: input.connectorPolicy.mode,
        allowedCategories: [...input.connectorPolicy.allowedCategories],
        allowedConnectorIds: [...input.connectorPolicy.allowedConnectorIds],
      };
    }
    if (input.kbPolicy !== undefined) {
      setValues.kbPolicy = {
        mode: input.kbPolicy.mode,
        recommendedBizScopes: [...input.kbPolicy.recommendedBizScopes],
        recommendedPlatformKbIds: [...input.kbPolicy.recommendedPlatformKbIds],
      };
    }
    if (input.delegateTargetCodes !== undefined) {
      setValues.delegateTargetCodes = input.delegateTargetCodes ? [...input.delegateTargetCodes] : null;
    }
    if (input.handoffTargetCodes !== undefined) {
      setValues.handoffTargetCodes = input.handoffTargetCodes ? [...input.handoffTargetCodes] : null;
    }
    if (input.boundSkillCodes !== undefined) {
      setValues.boundSkillCodes = input.boundSkillCodes ? [...input.boundSkillCodes] : null;
    }
    if (input.harnessPolicy !== undefined) setValues.harnessPolicy = { ...input.harnessPolicy };
    if (input.hitlActionOverrides !== undefined) {
      setValues.hitlActionOverrides = { ...input.hitlActionOverrides };
    }
    if (input.changeNote !== undefined) setValues.changeNote = input.changeNote;

    const rows = await tx
      .update(agentPresetVersions)
      .set(setValues)
      .where(
        and(
          eq(agentPresetVersions.agentCode, input.agentCode),
          eq(agentPresetVersions.version, input.version),
          eq(agentPresetVersions.status, 'DRAFT'),
        ),
      )
      .returning();
    if (!rows[0]) throw AppError.notFound(`草稿版本 v${input.version} 不存在或状态已变更`);
    return rows[0];
  },

  /** 物理删除未灰度草稿版本（不回退主表 max_allocated_version） */
  async deleteDraftVersionPlatform(
    tx: PlatformTx,
    agentCode: string,
    version: number,
  ): Promise<boolean> {
    const rows = await tx
      .delete(agentPresetVersions)
      .where(
        and(
          eq(agentPresetVersions.agentCode, agentCode),
          eq(agentPresetVersions.version, version),
          eq(agentPresetVersions.status, 'DRAFT'),
        ),
      )
      .returning({ id: agentPresetVersions.id });
    return rows.length > 0;
  },

  /** 仅写回平台试跑最近成功发起时间，显式不触碰 updated_at 与 config_revision（AC-11） */
  async touchVersionLastTestedAtPlatform(
    tx: PlatformTx,
    agentCode: string,
    version: number,
    testedAt: Date,
  ): Promise<void> {
    await tx
      .update(agentPresetVersions)
      .set({ lastTestedAt: testedAt })
      .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.version, version)));
  },

  async findVersionPlatform(
    tx: PlatformTx,
    agentCode: string,
    version: number,
  ): Promise<AgentPresetVersionRow | null> {
    const rows = await tx
      .select()
      .from(agentPresetVersions)
      .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.version, version)))
      .limit(1);
    return rows[0] ?? null;
  },

  async listVersionsPlatform(tx: PlatformTx, agentCode: string): Promise<AgentPresetVersionRow[]> {
    return tx
      .select()
      .from(agentPresetVersions)
      .where(eq(agentPresetVersions.agentCode, agentCode))
      .orderBy(desc(agentPresetVersions.version));
  },

  /** 原子发布或一键回滚：将原 PUBLISHED 置为 ARCHIVED，将目标版本置为 PUBLISHED 并同步主表 */
  async publishVersionPlatform(
    tx: PlatformTx,
    agentCode: string,
    version: number,
  ): Promise<{ readonly preset: AgentPresetRow; readonly versionRow: AgentPresetVersionRow } | null> {
    const now = new Date();
    await tx
      .update(agentPresetVersions)
      .set({ status: 'ARCHIVED', updatedAt: now })
      .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.status, 'PUBLISHED')));

    const verRows = await tx
      .update(agentPresetVersions)
      .set({ status: 'PUBLISHED', publishedAt: now, updatedAt: now })
      .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.version, version)))
      .returning();
    const versionRow = verRows[0];
    if (!versionRow) return null;

    // 若目标版本原先是 CANARY，一并清空主表灰度指针
    const current = await this.findByCodePlatform(tx, agentCode);
    const clearCanary = current?.canaryVersion === version;
    const presetRows = await tx
      .update(agentPresets)
      .set({
        publishedVersion: version,
        ...(clearCanary ? { canaryVersion: null, canaryPercent: 0, canaryTenantIds: [] } : {}),
        updatedAt: now,
      })
      .where(eq(agentPresets.agentCode, agentCode))
      .returning();
    if (!presetRows[0]) return null;
    return { preset: presetRows[0], versionRow };
  },

  /** 原子设置/更新唯一灰度版，或传入 version=null 下线灰度 */
  async configureCanaryPlatform(
    tx: PlatformTx,
    agentCode: string,
    input: {
      readonly version: number | null;
      readonly canaryPercent: number;
      readonly canaryTenantIds: readonly string[];
    },
  ): Promise<AgentPresetRow | null> {
    const now = new Date();
    await tx
      .update(agentPresetVersions)
      .set({ status: 'ARCHIVED', updatedAt: now })
      .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.status, 'CANARY')));

    if (input.version !== null) {
      await tx
        .update(agentPresetVersions)
        .set({ status: 'CANARY', updatedAt: now })
        .where(and(eq(agentPresetVersions.agentCode, agentCode), eq(agentPresetVersions.version, input.version)));
    }

    const rows = await tx
      .update(agentPresets)
      .set({
        canaryVersion: input.version,
        canaryPercent: input.version === null ? 0 : input.canaryPercent,
        canaryTenantIds: input.version === null ? [] : [...input.canaryTenantIds],
        updatedAt: now,
      })
      .where(and(eq(agentPresets.agentCode, agentCode), isNull(agentPresets.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  /** 批量列出指定状态（如 PUBLISHED）的数字员工版本（供团队页/档案零 N+1 读取） */
  async listVersionsByStatusPlatform(
    tx: PlatformTx,
    status: 'DRAFT' | 'PUBLISHED' | 'CANARY' | 'ARCHIVED',
  ): Promise<AgentPresetVersionRow[]> {
    return tx
      .select()
      .from(agentPresetVersions)
      .where(eq(agentPresetVersions.status, status));
  },

  /** 预检：查询在非 ARCHIVED 版本中引用指定平台技能的数字员工列表 */
  async listPresetsReferencingSkillCodePlatform(
    tx: PlatformTx,
    skillCode: string,
  ): Promise<Array<{ readonly agentCode: string; readonly agentName: string; readonly inFeatured: boolean }>> {
    const skillArr = JSON.stringify([skillCode]);
    const rows = await tx
      .select({
        agentCode: agentPresets.agentCode,
        agentName: agentPresets.name,
        featuredSkillCodes: agentPresetVersions.featuredSkillCodes,
      })
      .from(agentPresetVersions)
      .innerJoin(agentPresets, eq(agentPresetVersions.agentCode, agentPresets.agentCode))
      .where(
        and(
          isNull(agentPresets.deletedAt),
          inArray(agentPresetVersions.status, ['DRAFT', 'PUBLISHED', 'CANARY']),
          sql`(${agentPresetVersions.boundSkillCodes} @> ${skillArr}::jsonb
              OR ${agentPresetVersions.featuredSkillCodes} @> ${skillArr}::jsonb)`,
        ),
      );
    const byCode = new Map<string, { agentCode: string; agentName: string; inFeatured: boolean }>();
    for (const r of rows) {
      const inFeatured = Boolean(r.featuredSkillCodes?.includes(skillCode));
      const prev = byCode.get(r.agentCode);
      byCode.set(r.agentCode, {
        agentCode: r.agentCode,
        agentName: r.agentName,
        inFeatured: (prev?.inFeatured ?? false) || inFeatured,
      });
    }
    return Array.from(byCode.values());
  },

  /** 单条原子 SQL 批量从 agent_preset_versions 的 bound_skill_codes / featured_skill_codes 剔除指定 skillCode */
  async removeSkillCodeFromVersionsPlatform(tx: PlatformTx, skillCode: string): Promise<number> {
    const skillArr = JSON.stringify([skillCode]);
    const updated = await tx
      .update(agentPresetVersions)
      .set({
        boundSkillCodes: sql<string[] | null>`CASE
          WHEN ${agentPresetVersions.boundSkillCodes} IS NULL THEN NULL
          ELSE COALESCE(
            (SELECT jsonb_agg(elem) FROM jsonb_array_elements_text(${agentPresetVersions.boundSkillCodes}) AS elem WHERE elem <> ${skillCode}),
            '[]'::jsonb
          )
        END`,
        featuredSkillCodes: sql<string[] | null>`CASE
          WHEN ${agentPresetVersions.featuredSkillCodes} IS NULL THEN NULL
          ELSE COALESCE(
            (SELECT jsonb_agg(elem) FROM jsonb_array_elements_text(${agentPresetVersions.featuredSkillCodes}) AS elem WHERE elem <> ${skillCode}),
            '[]'::jsonb
          )
        END`,
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(agentPresetVersions.status, ['DRAFT', 'PUBLISHED', 'CANARY']),
          sql`(${agentPresetVersions.boundSkillCodes} @> ${skillArr}::jsonb
            OR ${agentPresetVersions.featuredSkillCodes} @> ${skillArr}::jsonb)`,
        ),
      )
      .returning({ id: agentPresetVersions.id });
    return updated.length;
  },

  /** 预检：查询在非 ARCHIVED 版本中通过 connector_policy.allowedConnectorIds 引用指定连接器的员工 */
  async listPresetsReferencingConnectorPlatform(
    tx: PlatformTx,
    connectorId: string,
    slug: string,
  ): Promise<Array<{ readonly agentCode: string; readonly agentName: string }>> {
    const idArr = JSON.stringify([connectorId]);
    const slugArr = JSON.stringify([slug]);
    const rows = await tx
      .select({
        agentCode: agentPresets.agentCode,
        agentName: agentPresets.name,
      })
      .from(agentPresetVersions)
      .innerJoin(agentPresets, eq(agentPresetVersions.agentCode, agentPresets.agentCode))
      .where(
        and(
          isNull(agentPresets.deletedAt),
          inArray(agentPresetVersions.status, ['DRAFT', 'PUBLISHED', 'CANARY']),
          sql`((${agentPresetVersions.connectorPolicy}->'allowedConnectorIds') @> ${idArr}::jsonb
              OR (${agentPresetVersions.connectorPolicy}->'allowedConnectorIds') @> ${slugArr}::jsonb)`,
        ),
      );
    const byCode = new Map<string, { agentCode: string; agentName: string }>();
    for (const r of rows) byCode.set(r.agentCode, r);
    return Array.from(byCode.values());
  },

  /** 单条原子 SQL 批量从 agent_preset_versions.connector_policy.allowedConnectorIds 剔除指定连接器 ID/slug */
  async removeConnectorFromVersionsPlatform(
    tx: PlatformTx,
    connectorId: string,
    slug: string,
  ): Promise<number> {
    const idArr = JSON.stringify([connectorId]);
    const slugArr = JSON.stringify([slug]);
    const updated = await tx
      .update(agentPresetVersions)
      .set({
        connectorPolicy: sql<AgentConnectorPolicy>`jsonb_set(
          ${agentPresetVersions.connectorPolicy},
          '{allowedConnectorIds}',
          COALESCE(
            (SELECT jsonb_agg(elem)
             FROM jsonb_array_elements_text(COALESCE(${agentPresetVersions.connectorPolicy}->'allowedConnectorIds', '[]'::jsonb)) AS elem
             WHERE elem <> ${connectorId} AND elem <> ${slug}),
            '[]'::jsonb
          )
        )`,
        updatedAt: new Date(),
      })
      .where(
        sql`(${agentPresetVersions.connectorPolicy}->'allowedConnectorIds') @> ${idArr}::jsonb
            OR (${agentPresetVersions.connectorPolicy}->'allowedConnectorIds') @> ${slugArr}::jsonb`,
      )
      .returning({ id: agentPresetVersions.id });
    return updated.length;
  },

  /** 预检：查询在非 ARCHIVED 版本中通过 kb_policy.recommendedPlatformKbIds 引用指定平台官方库的员工 */
  async listPresetsReferencingPlatformKbPlatform(
    tx: PlatformTx,
    kbId: string,
  ): Promise<Array<{ readonly agentCode: string; readonly agentName: string }>> {
    const idArr = JSON.stringify([kbId]);
    const rows = await tx
      .select({
        agentCode: agentPresets.agentCode,
        agentName: agentPresets.name,
      })
      .from(agentPresetVersions)
      .innerJoin(agentPresets, eq(agentPresetVersions.agentCode, agentPresets.agentCode))
      .where(
        and(
          isNull(agentPresets.deletedAt),
          inArray(agentPresetVersions.status, ['DRAFT', 'PUBLISHED', 'CANARY']),
          sql`(${agentPresetVersions.kbPolicy}->'recommendedPlatformKbIds') @> ${idArr}::jsonb`,
        ),
      );
    const byCode = new Map<string, { agentCode: string; agentName: string }>();
    for (const r of rows) byCode.set(r.agentCode, r);
    return Array.from(byCode.values());
  },

  /** 单条原子 SQL 批量从 agent_preset_versions.kb_policy.recommendedPlatformKbIds 剔除指定平台官方库 ID */
  async removePlatformKbFromVersionsPlatform(tx: PlatformTx, kbId: string): Promise<number> {
    const idArr = JSON.stringify([kbId]);
    const updated = await tx
      .update(agentPresetVersions)
      .set({
        kbPolicy: sql<AgentKbPolicy>`jsonb_set(
          ${agentPresetVersions.kbPolicy},
          '{recommendedPlatformKbIds}',
          COALESCE(
            (SELECT jsonb_agg(elem)
             FROM jsonb_array_elements_text(COALESCE(${agentPresetVersions.kbPolicy}->'recommendedPlatformKbIds', '[]'::jsonb)) AS elem
             WHERE elem <> ${kbId}),
            '[]'::jsonb
          )
        )`,
        updatedAt: new Date(),
      })
      .where(sql`(${agentPresetVersions.kbPolicy}->'recommendedPlatformKbIds') @> ${idArr}::jsonb`)
      .returning({ id: agentPresetVersions.id });
    return updated.length;
  },

  /** 单条分组聚合统计每个活跃数字员工当前生效版（已发布版优先，否则最新草稿）绑定的模型路由策略数 */
  async countActivePresetsByModelProfileKeyPlatform(
    tx: PlatformTx,
  ): Promise<Record<string, number>> {
    const rows = await tx.execute<{ model_profile_key: string; cnt: string }>(sql`
      WITH effective_versions AS (
        SELECT DISTINCT ON (p.id)
          p.id AS preset_id,
          v.model_profile_key
        FROM agent_presets p
        INNER JOIN agent_preset_versions v ON v.preset_id = p.id
        WHERE p.deleted_at IS NULL
          AND p.status = 'ACTIVE'
        ORDER BY
          p.id,
          CASE WHEN p.published_version IS NOT NULL AND v.version = p.published_version THEN 0 ELSE 1 END,
          v.version DESC
      )
      SELECT model_profile_key, COUNT(*)::text AS cnt
      FROM effective_versions
      GROUP BY model_profile_key
    `);
    const counts: Record<string, number> = {};
    for (const r of rows.rows) {
      counts[r.model_profile_key] = Number(r.cnt);
    }
    return counts;
  },
};
