import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  IdFactory,
  type LeadAttributionRuleId,
  type LeadAttributionRuleType,
  type LeadIntentLevel,
  type LeadRoutingConfigId,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import {
  leadAttributionRules,
  leadRoutingConfigs,
  type LeadAttributionRuleRow,
  type LeadRoutingConfigRow,
} from '../schema/lead.js';

export type { LeadAttributionRuleRow, LeadRoutingConfigRow };

export interface CreateAttributionRuleInput {
  readonly id?: LeadAttributionRuleId;
  readonly storeId?: StoreId | null;
  readonly name: string;
  readonly ruleType: LeadAttributionRuleType;
  readonly matchValue: string;
  readonly targetChannel: string;
  readonly sourceObjectType?: string | null;
  readonly sourceObjectId?: string | null;
  readonly sourceObjectName?: string | null;
  readonly sourceEngine?: string | null;
  readonly defaultIntentTag?: string | null;
  readonly defaultIntentLevel?: LeadIntentLevel | null;
  readonly defaultPromisedOffer?: string | null;
  readonly defaultAgentCode?: string | null;
  readonly isEnabled?: boolean;
  readonly createdBy: UserId;
}

export interface UpsertRoutingConfigInput {
  readonly storeId?: StoreId | null;
  readonly autoHandoffEnabled: boolean;
  readonly defaultAgentCode?: string | null;
  readonly highIntentSlaMinutes: number;
  readonly normalSlaMinutes: number;
  readonly updatedBy: UserId;
}

/** 线索归因规则与自动交接路由配置仓储（强制显式 tenantId + TenantTx） */
export const leadConfigRepository = {
  async listAttributionRules(
    tx: TenantTx,
    tenantId: TenantId,
    opts?: { readonly enabledOnly?: boolean },
  ): Promise<LeadAttributionRuleRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(leadAttributionRules.deletedAt)];
    if (opts?.enabledOnly) {
      conds.push(eq(leadAttributionRules.isEnabled, true));
    }
    return scope
      .selectFrom(leadAttributionRules, ...conds)
      .orderBy(desc(leadAttributionRules.createdAt));
  },

  async findAttributionRuleById(
    tx: TenantTx,
    tenantId: TenantId,
    ruleId: LeadAttributionRuleId,
  ): Promise<LeadAttributionRuleRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        leadAttributionRules,
        eq(leadAttributionRules.id, ruleId),
        isNull(leadAttributionRules.deletedAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async findConflictingEnabledRule(
    tx: TenantTx,
    tenantId: TenantId,
    ruleType: LeadAttributionRuleType,
    matchValue: string,
    excludeRuleId?: LeadAttributionRuleId,
  ): Promise<LeadAttributionRuleRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const normalized = matchValue.trim().toLowerCase();
    const rows = await scope.selectFrom(
      leadAttributionRules,
      eq(leadAttributionRules.ruleType, ruleType),
      eq(leadAttributionRules.isEnabled, true),
      isNull(leadAttributionRules.deletedAt),
      sql`lower(btrim(${leadAttributionRules.matchValue})) = ${normalized}`,
    );
    return rows.find((r) => r.id !== excludeRuleId) ?? null;
  },

  async createAttributionRule(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateAttributionRuleInput,
  ): Promise<LeadAttributionRuleRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(leadAttributionRules)
      .values({
        id: input.id ?? IdFactory.leadAttributionRule(),
        tenantId,
        storeId: input.storeId ?? null,
        name: input.name,
        ruleType: input.ruleType,
        matchValue: input.matchValue.trim(),
        targetChannel: input.targetChannel,
        sourceObjectType: input.sourceObjectType ?? null,
        sourceObjectId: input.sourceObjectId ?? null,
        sourceObjectName: input.sourceObjectName ?? null,
        sourceEngine: input.sourceEngine ?? null,
        defaultIntentTag: input.defaultIntentTag ?? null,
        defaultIntentLevel: input.defaultIntentLevel ?? null,
        defaultPromisedOffer: input.defaultPromisedOffer ?? null,
        defaultAgentCode: input.defaultAgentCode ?? null,
        isEnabled: input.isEnabled ?? true,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async updateAttributionRule(
    tx: TenantTx,
    tenantId: TenantId,
    ruleId: LeadAttributionRuleId,
    patch: Partial<Omit<typeof leadAttributionRules.$inferInsert, 'id' | 'tenantId'>>,
  ): Promise<LeadAttributionRuleRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        leadAttributionRules,
        { ...patch, updatedAt: new Date() },
        eq(leadAttributionRules.id, ruleId),
        isNull(leadAttributionRules.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async softDeleteAttributionRule(
    tx: TenantTx,
    tenantId: TenantId,
    ruleId: LeadAttributionRuleId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        leadAttributionRules,
        { deletedAt: now, isEnabled: false, updatedAt: now },
        eq(leadAttributionRules.id, ruleId),
        isNull(leadAttributionRules.deletedAt),
      )
      .returning({ id: leadAttributionRules.id });
    return rows.length > 0;
  },

  async listAttributionRulesBySourceObject(
    tx: TenantTx,
    tenantId: TenantId,
    sourceObjectId: string,
  ): Promise<LeadAttributionRuleRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      leadAttributionRules,
      eq(leadAttributionRules.sourceObjectId, sourceObjectId),
      isNull(leadAttributionRules.deletedAt),
    );
  },

  async disableAttributionRulesBySourceObject(
    tx: TenantTx,
    tenantId: TenantId,
    sourceObjectId: string,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        leadAttributionRules,
        { isEnabled: false, updatedAt: now },
        eq(leadAttributionRules.sourceObjectId, sourceObjectId),
        isNull(leadAttributionRules.deletedAt),
      )
      .returning({ id: leadAttributionRules.id });
    return rows.length;
  },

  async listRoutingConfigs(tx: TenantTx, tenantId: TenantId): Promise<LeadRoutingConfigRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(leadRoutingConfigs);
  },

  async findRoutingConfig(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId | null,
  ): Promise<LeadRoutingConfigRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const cond = storeId
      ? eq(leadRoutingConfigs.storeId, storeId)
      : isNull(leadRoutingConfigs.storeId);
    const rows = await scope.selectFrom(leadRoutingConfigs, cond).limit(1);
    return rows[0] ?? null;
  },

  async upsertRoutingConfig(
    tx: TenantTx,
    tenantId: TenantId,
    input: UpsertRoutingConfigInput,
  ): Promise<LeadRoutingConfigRow> {
    const scope = createTenantScope(tx, tenantId);
    const storeId = input.storeId ?? null;
    const existing = await this.findRoutingConfig(tx, tenantId, storeId);
    const now = new Date();
    if (existing) {
      const rows = await scope
        .update(
          leadRoutingConfigs,
          {
            autoHandoffEnabled: input.autoHandoffEnabled,
            defaultAgentCode: input.defaultAgentCode ?? null,
            highIntentSlaMinutes: input.highIntentSlaMinutes,
            normalSlaMinutes: input.normalSlaMinutes,
            updatedBy: input.updatedBy,
            updatedAt: now,
          },
          eq(leadRoutingConfigs.id, existing.id),
        )
        .returning();
      return rows[0]!;
    }
    const id: LeadRoutingConfigId = IdFactory.leadRoutingConfig();
    const rows = await scope.tx
      .insert(leadRoutingConfigs)
      .values({
        id,
        tenantId,
        storeId,
        autoHandoffEnabled: input.autoHandoffEnabled,
        defaultAgentCode: input.defaultAgentCode ?? null,
        highIntentSlaMinutes: input.highIntentSlaMinutes,
        normalSlaMinutes: input.normalSlaMinutes,
        updatedBy: input.updatedBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },
};
