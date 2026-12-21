import {
  SYSTEM_GEO_LEAD_USER_ID,
  type LeadAttributionRuleId,
  type LeadAttributionRuleType,
  type TenantId,
} from '@lingshu/shared';
import { leadConfigRepository, type TenantTx } from '@lingshu/db';
import type { LeadAttributionRuleSyncPort } from './ports.js';

/**
 * 944 软归因规则同步适配器（供 GEO 名片页与寄生稿件同步暗号/活码归因规则，杜绝跨域直写表）
 */
export function createLeadAttributionRuleSyncService(): LeadAttributionRuleSyncPort {
  async function upsertSingleRule(
    tx: TenantTx,
    tenantId: TenantId,
    params: {
      readonly storeId?: import('@lingshu/shared').StoreId | null;
      readonly sourceChannel: 'GEO_PAGE' | 'GEO_CONTENT';
      readonly sourceObjectId: string;
      readonly sourceObjectName?: string | null;
      readonly ruleType: LeadAttributionRuleType;
      readonly matchValue: string;
      readonly intentTag?: string;
      readonly actorUserId?: import('@lingshu/shared').UserId;
    },
  ): Promise<void> {
    const trimmed = params.matchValue.trim();
    if (!trimmed) return;
    const existingList = await leadConfigRepository.listAttributionRulesBySourceObject(
      tx,
      tenantId,
      params.sourceObjectId,
    );
    const existing = existingList.find((r) => r.ruleType === params.ruleType);
    const sourceObjectType = params.sourceChannel === 'GEO_PAGE' ? 'GEO_ANCHOR_PAGE' : 'GEO_SYNDICATE_CONTENT';
    if (existing) {
      await leadConfigRepository.updateAttributionRule(tx, tenantId, existing.id as LeadAttributionRuleId, {
        storeId: params.storeId ?? null,
        matchValue: trimmed,
        targetChannel: params.sourceChannel,
        sourceObjectType,
        sourceObjectName: params.sourceObjectName ?? existing.sourceObjectName,
        defaultIntentTag: params.intentTag ?? existing.defaultIntentTag,
        isEnabled: true,
      });
      return;
    }
    const conflict = await leadConfigRepository.findConflictingEnabledRule(
      tx,
      tenantId,
      params.ruleType,
      trimmed,
    );
    if (conflict) return;

    await leadConfigRepository.createAttributionRule(tx, tenantId, {
      storeId: params.storeId ?? null,
      name: params.sourceObjectName
        ? `GEO 归因 · ${params.sourceObjectName.slice(0, 60)}`
        : `GEO 归因 · ${trimmed.slice(0, 40)}`,
      ruleType: params.ruleType,
      matchValue: trimmed,
      targetChannel: params.sourceChannel,
      sourceObjectType,
      sourceObjectId: params.sourceObjectId,
      sourceObjectName: params.sourceObjectName ?? null,
      defaultIntentTag: params.intentTag ?? null,
      isEnabled: true,
      createdBy: params.actorUserId ?? SYSTEM_GEO_LEAD_USER_ID,
    });
  }

  return {
    async upsertSoftAttributionRule(tx, tenantId, input): Promise<void> {
      if (input.keywordCode) {
        await upsertSingleRule(tx, tenantId, {
          storeId: input.storeId,
          sourceChannel: input.sourceChannel,
          sourceObjectId: input.sourceObjectId,
          sourceObjectName: input.sourceObjectName,
          ruleType: 'SECRET_CODE',
          matchValue: input.keywordCode,
          intentTag: input.intentTag,
          actorUserId: input.actorUserId,
        });
      }
      if (input.wecomStateTag) {
        await upsertSingleRule(tx, tenantId, {
          storeId: input.storeId,
          sourceChannel: input.sourceChannel,
          sourceObjectId: input.sourceObjectId,
          sourceObjectName: input.sourceObjectName,
          ruleType: 'QRCODE',
          matchValue: input.wecomStateTag,
          intentTag: input.intentTag,
          actorUserId: input.actorUserId,
        });
      }
    },

    async disableSoftAttributionRule(tx, tenantId, sourceObjectId): Promise<void> {
      await leadConfigRepository.disableAttributionRulesBySourceObject(tx, tenantId, sourceObjectId);
    },
  };
}
