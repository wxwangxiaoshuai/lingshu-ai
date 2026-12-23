import {
  AppError,
  SYSTEM_GEO_LEAD_USER_ID,
  type LeadAttributionRuleId,
  type LeadAttributionRuleType,
  type TenantId,
} from '@lingshu/shared';
import { leadConfigRepository, type TenantTx } from '@lingshu/db';
import type { LeadAttributionRuleSyncPort, SoftAttributionSourceChannel } from './ports.js';

function resolveSourceObjectType(sourceChannel: SoftAttributionSourceChannel): string {
  if (sourceChannel === 'GEO_PAGE') return 'GEO_ANCHOR_PAGE';
  if (sourceChannel === 'VIRAL_CONTENT') return 'VIRAL_WORK';
  if (sourceChannel === 'WECOM_PRIVATE') return 'WECOM_CHANNEL_ENTRY';
  return 'GEO_SYNDICATE_CONTENT';
}

function resolveRuleNamePrefix(sourceChannel: SoftAttributionSourceChannel): string {
  if (sourceChannel === 'WECOM_PRIVATE') return '企微私域 · ';
  return sourceChannel === 'VIRAL_CONTENT' ? '追爆归因 · ' : 'GEO 归因 · ';
}

/**
 * 944 归因规则同步适配器（供 GEO 名片页/寄生稿件与 931 追爆作品同步暗号/活码/页面参数归因规则，杜绝跨域直写表）
 */
export function createLeadAttributionRuleSyncService(): LeadAttributionRuleSyncPort {
  async function upsertSingleRule(
    tx: TenantTx,
    tenantId: TenantId,
    params: {
      readonly storeId?: import('@lingshu/shared').StoreId | null;
      readonly sourceChannel: SoftAttributionSourceChannel;
      readonly sourceObjectId: string;
      readonly sourceObjectName?: string | null;
      readonly ruleType: LeadAttributionRuleType;
      readonly matchValue: string;
      readonly intentTag?: string;
      readonly promisedOffer?: string | null;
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
    const sourceObjectType = resolveSourceObjectType(params.sourceChannel);
    const conflict = await leadConfigRepository.findConflictingEnabledRule(
      tx,
      tenantId,
      params.ruleType,
      trimmed,
    );
    if (conflict && conflict.id !== existing?.id) {
      if (params.sourceChannel === 'VIRAL_CONTENT' || params.sourceChannel === 'WECOM_PRIVATE') {
        throw AppError.conflict('归因标识已被其他作品或入口占用，请更换后重试', 'ATTRIBUTION_RULE_CONFLICT');
      }
      return;
    }

    const offerPatch =
      params.promisedOffer === undefined ? {} : { defaultPromisedOffer: params.promisedOffer };

    if (existing) {
      await leadConfigRepository.updateAttributionRule(tx, tenantId, existing.id as LeadAttributionRuleId, {
        storeId: params.storeId ?? null,
        matchValue: trimmed,
        targetChannel: params.sourceChannel,
        sourceObjectType,
        sourceObjectName: params.sourceObjectName ?? existing.sourceObjectName,
        defaultIntentTag: params.intentTag ?? existing.defaultIntentTag,
        ...offerPatch,
        isEnabled: true,
      });
      return;
    }

    const prefix = resolveRuleNamePrefix(params.sourceChannel);
    await leadConfigRepository.createAttributionRule(tx, tenantId, {
      storeId: params.storeId ?? null,
      name: params.sourceObjectName
        ? `${prefix}${params.sourceObjectName.slice(0, 60)}`
        : `${prefix}${trimmed.slice(0, 40)}`,
      ruleType: params.ruleType,
      matchValue: trimmed,
      targetChannel: params.sourceChannel,
      sourceObjectType,
      sourceObjectId: params.sourceObjectId,
      sourceObjectName: params.sourceObjectName ?? null,
      defaultIntentTag: params.intentTag ?? null,
      defaultPromisedOffer: params.promisedOffer ?? null,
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
          promisedOffer: input.promisedOffer,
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
          promisedOffer: input.promisedOffer,
          actorUserId: input.actorUserId,
        });
      }
      if (input.pageParamToken) {
        await upsertSingleRule(tx, tenantId, {
          storeId: input.storeId,
          sourceChannel: input.sourceChannel,
          sourceObjectId: input.sourceObjectId,
          sourceObjectName: input.sourceObjectName,
          ruleType: 'PAGE_PARAM',
          matchValue: input.pageParamToken,
          intentTag: input.intentTag,
          promisedOffer: input.promisedOffer,
          actorUserId: input.actorUserId,
        });
      }
    },

    async disableSoftAttributionRule(tx, tenantId, sourceObjectId): Promise<void> {
      await leadConfigRepository.disableAttributionRulesBySourceObject(tx, tenantId, sourceObjectId);
    },
  };
}
