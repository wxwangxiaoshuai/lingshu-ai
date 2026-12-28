import {
  AppError,
  getLeadSourceChannelLabel,
  LEAD_ATTRIBUTION_MODE_LABELS,
  LEAD_ATTRIBUTION_RULE_TYPE_LABELS,
  LEAD_HANDOFF_STATE_LABELS,
  LEAD_INTENT_LEVEL_LABELS,
  LEAD_STATUS_LABELS,
  LeadIcebreakerAdvisorySchema,
  LeadMapProspectMetadataSchema,
  resolveLeadRangeDateFrom,
  type BatchLeadActionFailedItemDto,
  type BatchLeadActionResponseDto,
  type BatchUpdateLeadsBody,
  type CorrectLeadAttributionBody,
  type CreateAttributionRuleBody,
  type HandoffId,
  type LeadActivityDto,
  type LeadAttributionRuleDto,
  type LeadAttributionRuleId,
  type LeadDetailDto,
  type LeadIcebreakerAdvisory,
  type LeadId,
  type LeadListItemDto,
  type LeadMapProspectDetailDto,
  type LeadMapProspectSummaryDto,
  type LeadRoutingConfigDto,
  type LeadRoutingConfigId,
  type LeadTouchpointDto,
  type ListLeadsQuery,
  type StoreId,
  type TenantContext,
  type UpdateAttributionRuleBody,
  type UpdateLeadProgressBody,
  type UpsertLeadRoutingConfigBody,
  type UserId,
} from '@lingshu/shared';
import {
  agentPresetRepository,
  auditRepository,
  leadConfigRepository,
  leadRepository,
  storeRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type LeadActivityRow,
  type LeadRow,
} from '@lingshu/db';
import {
  decryptLeadPhone,
  hashLeadPhone,
  normalizeLeadPhone,
  resolveLeadPiiKey,
} from './domain/lead-identity.domain.js';
import {
  assertLeadStoreAccess,
  resolveScopedStoreIds,
  validateProgressMutation,
} from './domain/lead-lifecycle.domain.js';
import type { LeadDomainEventBus } from './lead-event-bus.js';

export interface LeadManagementServiceDeps {
  readonly db: LingShuDb;
  readonly eventBus?: LeadDomainEventBus;
  readonly piiKey?: Buffer;
}

function extractMapProspectMeta(row: LeadRow): LeadMapProspectDetailDto | null {
  if (row.firstTouchChannel !== 'MAP_PROSPECT' && row.lastTouchChannel !== 'MAP_PROSPECT') {
    return null;
  }
  const parsed = LeadMapProspectMetadataSchema.safeParse(row.metadataJson);
  if (!parsed.success) return null;
  return {
    districtLabel: parsed.data.districtLabel,
    distanceMeters: parsed.data.distanceMeters ?? null,
    lat: parsed.data.lat ?? null,
    lng: parsed.data.lng ?? null,
    noPublicPhone: parsed.data.noPublicPhone ?? false,
    callScript: parsed.data.callScript ?? null,
    visitScript: parsed.data.visitScript ?? null,
  };
}

function toLeadMapProspectSummary(meta: LeadMapProspectDetailDto | null): LeadMapProspectSummaryDto | null {
  if (!meta) return null;
  return {
    districtLabel: meta.districtLabel,
    distanceMeters: meta.distanceMeters,
    lat: meta.lat,
    lng: meta.lng,
    noPublicPhone: meta.noPublicPhone,
  };
}

function toLeadListItemDto(
  row: LeadRow,
  maps: {
    readonly storeMap: Map<string, string>;
    readonly userMap: Map<string, string>;
    readonly agentMap: Map<string, string>;
  },
): LeadListItemDto {
  return {
    id: row.id as LeadId,
    storeId: row.storeId as StoreId,
    storeName: maps.storeMap.get(row.storeId) ?? '默认门店',
    customerName: row.customerName,
    phoneMasked: row.phoneMasked,
    hasPhone: Boolean(row.phoneCiphertext),
    contactNote: row.contactNote,
    status: row.status,
    statusLabel: LEAD_STATUS_LABELS[row.status],
    intentLevel: row.intentLevel,
    intentLevelLabel: LEAD_INTENT_LEVEL_LABELS[row.intentLevel],
    assigneeUserId: (row.assigneeUserId as UserId | null) ?? null,
    assigneeName: row.assigneeUserId ? (maps.userMap.get(row.assigneeUserId) ?? '门店成员') : null,
    firstTouchChannel: row.firstTouchChannel,
    firstTouchChannelLabel: getLeadSourceChannelLabel(row.firstTouchChannel),
    firstTouchAttributionMode: row.firstTouchAttributionMode,
    firstTouchObjectName: row.firstTouchObjectName,
    firstTouchIntentTag: row.firstTouchIntentTag,
    lastTouchChannel: row.lastTouchChannel,
    lastTouchChannelLabel: getLeadSourceChannelLabel(row.lastTouchChannel),
    lastTouchIntentTag: row.lastTouchIntentTag,
    touchpointCount: row.touchpointCount,
    handoffState: row.handoffState,
    handoffStateLabel: LEAD_HANDOFF_STATE_LABELS[row.handoffState],
    latestHandoffId: (row.latestHandoffId as HandoffId | null) ?? null,
    handoffTargetAgentCode: row.handoffTargetAgentCode,
    handoffTargetAgentName: row.handoffTargetAgentCode
      ? (maps.agentMap.get(row.handoffTargetAgentCode) ?? row.handoffTargetAgentCode)
      : null,
    handoffDegradedReason: row.handoffDegradedReason,
    handoffDegradedCode: row.handoffDegradedCode,
    dealAmountCents: row.dealAmountCents,
    dealCount: row.dealCount,
    lostReason: row.lostReason,
    invalidReason: row.invalidReason,
    lastFollowedAt: row.lastFollowedAt?.toISOString() ?? null,
    nextFollowUpAt: row.nextFollowUpAt?.toISOString() ?? null,
    firstTouchAt: row.firstTouchAt.toISOString(),
    lastTouchAt: row.lastTouchAt.toISOString(),
    mapProspectMeta: toLeadMapProspectSummary(extractMapProspectMeta(row)),
  };
}

function extractLatestIcebreaker(activities: readonly LeadActivityRow[]): LeadIcebreakerAdvisory | null {
  for (const act of activities) {
    if (act.activityType !== 'HANDOFF_COMPLETED') continue;
    const raw = (act.payloadJson as Record<string, unknown> | null)?.icebreakerAdvisory;
    const parsed = LeadIcebreakerAdvisorySchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return null;
}

export function createLeadManagementService(deps: LeadManagementServiceDeps) {
  const piiKey = deps.piiKey ?? resolveLeadPiiKey();

  return {
    /** 923 批量加密防撞单（实现 LeadDedupePort）：仅在 944 域内用租户加盐 HMAC 批量匹配，不解密密文 */
    async findExistingMatches(
      ctx: TenantContext,
      input: {
        readonly phones: readonly string[];
        readonly normalizedCustomerNames: readonly string[];
      },
    ) {
      const hashToNormPhone = new Map<string, string>();
      for (const rawPhone of input.phones) {
        const norm = normalizeLeadPhone(rawPhone);
        if (!norm) continue;
        hashToNormPhone.set(hashLeadPhone(ctx.tenantId, norm, piiKey), norm);
      }
      const lowerNames = Array.from(
        new Set(
          input.normalizedCustomerNames
            .map((n) => n.trim().toLowerCase())
            .filter((n) => n.length > 0),
        ),
      );
      const res = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        leadRepository.findExistingDedupeMatches(tx, ctx.tenantId, {
          phoneHashes: Array.from(hashToNormPhone.keys()),
          normalizedNames: lowerNames,
        }),
      );
      const matchedNormalizedPhones = new Set<string>();
      for (const h of res.matchedPhoneHashes) {
        const norm = hashToNormPhone.get(h);
        if (norm) matchedNormalizedPhones.add(norm);
      }
      return {
        matchedNormalizedPhones,
        matchedNormalizedNames: res.matchedLowerNames,
      };
    },

    async listLeads(ctx: TenantContext, query: ListLeadsQuery) {
      const storeIds = resolveScopedStoreIds(ctx, query.storeId);
      const normalizedKwPhone = query.keyword ? normalizeLeadPhone(query.keyword) : null;
      const phoneHashExact = normalizedKwPhone ? hashLeadPhone(ctx.tenantId, normalizedKwPhone, piiKey) : null;
      const effectiveAssigneeId = query.assigneeScope === 'ME' ? ctx.userId : query.assigneeUserId;
      const dateFrom = resolveLeadRangeDateFrom(query.range);

      const presetRows = await withPlatformAdminTransaction(deps.db, (ptx) =>
        agentPresetRepository.listPresetsPlatform(ptx, { status: 'ACTIVE' }),
      );
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [{ items, total }, storeRows, userRows] = await Promise.all([
          leadRepository.list(tx, ctx.tenantId, {
            storeIds,
            status: query.status,
            statuses: query.statuses,
            intentLevel: query.intentLevel,
            sourceChannel: query.sourceChannel,
            viewFilter: query.viewFilter,
            handoffState: query.handoffState,
            assigneeUserId: effectiveAssigneeId,
            dateFrom,
            overdueOnly: query.overdueOnly,
            needsAttentionOnly: query.needsAttentionOnly,
            keyword: query.keyword,
            phoneHashExact,
            page: query.page,
            pageSize: query.pageSize,
          }),
          storeRepository.listByTenant(tx, ctx.tenantId),
          userRepository.listByTenant(tx, ctx.tenantId),
        ]);

        const maps = {
          storeMap: new Map(storeRows.map((s) => [s.id, s.name])),
          userMap: new Map(userRows.map((u) => [u.id, u.displayName])),
          agentMap: new Map(presetRows.map((p) => [p.agentCode, p.name])),
        };
        const scopedSet = storeIds ? new Set<string>(storeIds) : null;
        const assignees = userRows
          .filter((u) => {
            if (u.status !== 'ACTIVE') return false;
            if (!scopedSet) return true;
            if (u.role === 'tenant_owner') return true;
            return Boolean(u.storeId && scopedSet.has(u.storeId));
          })
          .map((u) => ({ id: u.id as UserId, displayName: u.displayName || '门店成员' }));
        return {
          items: items.map((r) => toLeadListItemDto(r, maps)),
          total,
          page: query.page,
          pageSize: query.pageSize,
          storeCount: storeRows.filter((s) => s.status === 'ACTIVE').length,
          assignees,
        };
      });
    },

    async getLeadDetail(ctx: TenantContext, leadId: LeadId): Promise<LeadDetailDto> {
      const presetRows = await withPlatformAdminTransaction(deps.db, (ptx) =>
        agentPresetRepository.listPresetsPlatform(ptx, { status: 'ACTIVE' }),
      );
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findById(tx, ctx.tenantId, leadId);
        if (!lead) {
          throw AppError.of({ code: 'LEAD_NOT_FOUND', httpStatus: 404, message: '线索不存在或已删除' });
        }
        assertLeadStoreAccess(ctx, lead.storeId as StoreId);

        const [touchpoints, activities, recentDealAmountsCents, storeRows, userRows] =
          await Promise.all([
            leadRepository.listTouchpoints(tx, ctx.tenantId, leadId),
            leadRepository.listActivities(tx, ctx.tenantId, leadId),
            leadRepository.listRecentDealAmounts(tx, ctx.tenantId, 3),
            storeRepository.listByTenant(tx, ctx.tenantId),
            userRepository.listByTenant(tx, ctx.tenantId),
          ]);

        const maps = {
          storeMap: new Map(storeRows.map((s) => [s.id, s.name])),
          userMap: new Map(userRows.map((u) => [u.id, u.displayName])),
          agentMap: new Map(presetRows.map((p) => [p.agentCode, p.name])),
        };
        const base = toLeadListItemDto(lead, maps);

        const touchpointDtos: LeadTouchpointDto[] = touchpoints.map((tp) => ({
          id: tp.id as import('@lingshu/shared').LeadTouchpointId,
          storeId: tp.storeId as StoreId,
          sourceChannel: tp.sourceChannel,
          sourceChannelLabel: getLeadSourceChannelLabel(tp.sourceChannel),
          attributionMode: tp.attributionMode,
          attributionModeLabel: LEAD_ATTRIBUTION_MODE_LABELS[tp.attributionMode],
          matchedRuleId: (tp.matchedRuleId as LeadAttributionRuleId | null) ?? null,
          rawCodeOrParam: tp.rawCodeOrParam,
          sourceObjectType: tp.sourceObjectType,
          sourceObjectId: tp.sourceObjectId,
          sourceObjectName: tp.sourceObjectName,
          sourceEngine: tp.sourceEngine,
          intentTag: tp.intentTag,
          promisedOffer: tp.promisedOffer,
          touchedAt: tp.touchedAt.toISOString(),
        }));

        const activityDtos: LeadActivityDto[] = activities.map((act) => ({
          id: act.id as import('@lingshu/shared').LeadActivityId,
          activityType: act.activityType,
          actorType: act.actorType,
          actorId: act.actorId,
          actorName: act.actorName,
          fromStatus: act.fromStatus,
          toStatus: act.toStatus,
          amountCents: act.amountCents,
          handoffId: (act.handoffId as HandoffId | null) ?? null,
          summary: act.summary,
          payloadJson: act.payloadJson,
          createdAt: act.createdAt.toISOString(),
        }));

        return {
          ...base,
          wecomExternalUserId: lead.wecomExternalUserId,
          externalPlatform: lead.externalPlatform,
          externalAccountId: lead.externalAccountId,
          firstTouchObjectType: lead.firstTouchObjectType,
          firstTouchObjectId: lead.firstTouchObjectId,
          firstTouchEngine: lead.firstTouchEngine,
          firstTouchRuleId: (lead.firstTouchRuleId as LeadAttributionRuleId | null) ?? null,
          lastTouchAttributionMode: lead.lastTouchAttributionMode,
          lastTouchObjectType: lead.lastTouchObjectType,
          lastTouchObjectId: lead.lastTouchObjectId,
          lastTouchObjectName: lead.lastTouchObjectName,
          lastTouchEngine: lead.lastTouchEngine,
          promisedOffer: lead.promisedOffer,
          wonAt: lead.wonAt?.toISOString() ?? null,
          closeNote: lead.closeNote,
          touchpoints: touchpointDtos,
          activities: activityDtos,
          recentDealAmountsCents,
          latestIcebreakerAdvisory: extractLatestIcebreaker(activities),
          mapProspectMeta: extractMapProspectMeta(lead),
        };
      });
    },

    /** 按需解密返回完整手机号并强制写入审计日志（BR-06） */
    async revealLeadPhone(ctx: TenantContext, leadId: LeadId): Promise<{ readonly phone: string }> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findById(tx, ctx.tenantId, leadId);
        if (!lead) {
          throw AppError.of({ code: 'LEAD_NOT_FOUND', httpStatus: 404, message: '线索不存在或已删除' });
        }
        assertLeadStoreAccess(ctx, lead.storeId as StoreId);
        if (!lead.phoneCiphertext) {
          throw AppError.validation({ phone: ['该线索未记录手机号'] });
        }
        const phone = decryptLeadPhone(lead.phoneCiphertext, piiKey);
        await auditRepository.append(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'lead.phone_revealed',
          targetType: 'lead',
          targetId: leadId,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: { storeId: lead.storeId, phoneMasked: lead.phoneMasked, actorRole: ctx.role },
        });
        return { phone };
      });
    },

    /** 核心写逻辑：区分人工跟进推进与批量管理操作，校验跟进人归属并避免批量操作误刷未首响 SLA */
    async mutateLeadProgressCore(
      ctx: TenantContext,
      leadId: LeadId,
      input: UpdateLeadProgressBody,
      mode: 'manual' | 'batch',
    ) {
      const eventPayload = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findByIdForUpdate(tx, ctx.tenantId, leadId);
        if (!lead) {
          throw AppError.of({ code: 'LEAD_NOT_FOUND', httpStatus: 404, message: '线索不存在或已删除' });
        }
        assertLeadStoreAccess(ctx, lead.storeId as StoreId);

        validateProgressMutation({
          currentStatus: lead.status,
          targetStatus: input.targetStatus,
          dealAmountDeltaCents: input.dealAmountDeltaCents,
          lostReason: input.lostReason,
          invalidReason: input.invalidReason,
        });

        let targetAssigneeName: string | null = null;
        if (input.assigneeUserId) {
          const targetUser = await userRepository.findById(tx, ctx.tenantId, input.assigneeUserId);
          if (!targetUser || targetUser.status !== 'ACTIVE') {
            throw AppError.validation(
              { assigneeUserId: ['指定的跟进人不存在或已停用'] },
              '指定的跟进人不存在或已停用',
            );
          }
          if (targetUser.role !== 'tenant_owner' && (!targetUser.storeId || targetUser.storeId !== lead.storeId)) {
            throw AppError.validation(
              { assigneeUserId: ['指定的跟进人不属于该线索归属门店'] },
              '指定的跟进人不属于该线索归属门店',
            );
          }
          targetAssigneeName = targetUser.displayName || '门店成员';
        }

        const actor = await userRepository.findById(tx, ctx.tenantId, ctx.userId);
        const actorName = actor?.displayName ?? '门店成员';
        const now = new Date();
        const nextStatus = input.targetStatus ?? lead.status;
        const statusChanged = nextStatus !== lead.status;
        const assigneeChanged =
          input.assigneeUserId !== undefined && input.assigneeUserId !== lead.assigneeUserId;
        const nextDealAmount =
          input.dealAmountDeltaCents != null
            ? (lead.dealAmountCents ?? 0) + input.dealAmountDeltaCents
            : lead.dealAmountCents;
        const nextDealCount =
          input.dealAmountDeltaCents != null ? lead.dealCount + 1 : lead.dealCount;

        // 人工单条推进首次未指派时自动绑定操作人；批量管理操作仅在显式传 assigneeUserId 时修改
        const nextAssignee =
          input.assigneeUserId !== undefined
            ? input.assigneeUserId
            : mode === 'manual'
              ? (lead.assigneeUserId ?? ctx.userId)
              : lead.assigneeUserId;

        const nextFollowUpAt =
          input.nextFollowUpAt !== undefined
            ? input.nextFollowUpAt
              ? new Date(input.nextFollowUpAt)
              : null
            : lead.nextFollowUpAt;

        const shouldTouchFollowTimestamp =
          mode === 'manual' || statusChanged || input.dealAmountDeltaCents != null || Boolean(input.note?.trim());

        await leadRepository.updateById(tx, ctx.tenantId, leadId, {
          status: nextStatus,
          intentLevel: input.intentLevel ?? lead.intentLevel,
          assigneeUserId: nextAssignee,
          dealAmountCents: nextDealAmount,
          dealCount: nextDealCount,
          wonAt: nextStatus === 'WON' ? (lead.wonAt ?? now) : lead.wonAt,
          lostReason:
            nextStatus === 'LOST'
              ? (input.lostReason !== undefined ? input.lostReason : lead.lostReason)
              : null,
          invalidReason:
            nextStatus === 'INVALID'
              ? (input.invalidReason !== undefined ? input.invalidReason : lead.invalidReason)
              : null,
          closeNote:
            nextStatus === 'LOST' || nextStatus === 'INVALID'
              ? (input.closeNote !== undefined ? input.closeNote : lead.closeNote)
              : lead.closeNote,
          ...(shouldTouchFollowTimestamp ? { lastFollowedAt: now, slaAlertedAt: null } : {}),
          nextFollowUpAt,
          followupAlertedAt: input.nextFollowUpAt !== undefined ? null : lead.followupAlertedAt,
          updatedAt: now,
        });

        if (statusChanged) {
          await leadRepository.createActivity(tx, ctx.tenantId, {
            leadId,
            activityType: 'STATUS_CHANGE',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName,
            fromStatus: lead.status,
            toStatus: nextStatus,
            summary: `${mode === 'batch' ? '批量将' : ''}状态从「${LEAD_STATUS_LABELS[lead.status]}」推进为「${LEAD_STATUS_LABELS[nextStatus]}」`,
            payloadJson: {
              lostReason: nextStatus === 'LOST' ? (input.lostReason ?? null) : null,
              invalidReason: nextStatus === 'INVALID' ? (input.invalidReason ?? null) : null,
              closeNote: input.closeNote ?? null,
            },
            createdAt: now,
          });
        }

        if (assigneeChanged) {
          await leadRepository.createActivity(tx, ctx.tenantId, {
            leadId,
            activityType: 'NOTE',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName,
            summary: input.assigneeUserId
              ? `${mode === 'batch' ? '批量' : ''}指派跟进人为「${targetAssigneeName ?? '门店成员'}」`
              : `${mode === 'batch' ? '批量' : ''}取消当前跟进人指派`,
            createdAt: now,
          });
        }

        if (input.dealAmountDeltaCents != null) {
          await leadRepository.createActivity(tx, ctx.tenantId, {
            leadId,
            activityType: 'DEAL_RECORDED',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName,
            amountCents: input.dealAmountDeltaCents,
            summary: `记录成交金额 ¥${(input.dealAmountDeltaCents / 100).toFixed(2)}${input.dealNote ? `（${input.dealNote}）` : ''}`,
            payloadJson: { dealNote: input.dealNote ?? null, totalDealAmountCents: nextDealAmount },
            createdAt: now,
          });
        }

        if (input.note?.trim()) {
          await leadRepository.createActivity(tx, ctx.tenantId, {
            leadId,
            activityType: 'NOTE',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName,
            summary: input.note.trim(),
            createdAt: now,
          });
        }

        if (statusChanged || input.dealAmountDeltaCents != null) {
          return {
            tenantId: ctx.tenantId,
            storeId: lead.storeId as StoreId,
            leadId,
            fromStatus: lead.status,
            toStatus: nextStatus,
            isConverted: nextStatus === 'WON',
            dealAmountDeltaCents: input.dealAmountDeltaCents ?? null,
            totalDealAmountCents: nextDealAmount,
            lostReason: nextStatus === 'LOST' ? (input.lostReason ?? lead.lostReason) : null,
            invalidReason: nextStatus === 'INVALID' ? (input.invalidReason ?? lead.invalidReason) : null,
            firstTouch: {
              channel: lead.firstTouchChannel,
              objectType: lead.firstTouchObjectType,
              objectId: lead.firstTouchObjectId,
              engine: lead.firstTouchEngine,
            },
            lastTouch: {
              channel: lead.lastTouchChannel,
              objectType: lead.lastTouchObjectType,
              objectId: lead.lastTouchObjectId,
              engine: lead.lastTouchEngine,
            },
            occurredAtIso: now.toISOString(),
          };
        }
        return null;
      });

      if (eventPayload && deps.eventBus) {
        await deps.eventBus.emitStatusChanged(eventPayload);
      }
    },

    /** 6 态轻量推进、追加成交额、设置预约与跟进备注 */
    async updateLeadProgress(
      ctx: TenantContext,
      leadId: LeadId,
      input: UpdateLeadProgressBody,
    ): Promise<LeadDetailDto> {
      await this.mutateLeadProgressCore(ctx, leadId, input, 'manual');
      return this.getLeadDetail(ctx, leadId);
    },

    /** 913 批量指派跟进人 / 批量变更状态或意向（单次最多 50 条，单条容错免回读详情） */
    async batchUpdateLeads(
      ctx: TenantContext,
      body: BatchUpdateLeadsBody,
    ): Promise<BatchLeadActionResponseDto> {
      const uniqueIds = Array.from(new Set(body.leadIds));
      let succeededCount = 0;
      const failedItems: BatchLeadActionFailedItemDto[] = [];

      for (const leadId of uniqueIds) {
        try {
          await this.mutateLeadProgressCore(
            ctx,
            leadId,
            {
              targetStatus: body.targetStatus,
              intentLevel: body.intentLevel,
              assigneeUserId: body.assigneeUserId,
              lostReason: body.lostReason,
              invalidReason: body.invalidReason,
              closeNote: body.closeNote,
            },
            'batch',
          );
          succeededCount += 1;
        } catch (err) {
          failedItems.push({
            leadId,
            reason: err instanceof Error ? err.message : '操作失败',
          });
        }
      }

      return {
        totalCount: uniqueIds.length,
        succeededCount,
        failedItems,
      };
    },

    async correctAttribution(
      ctx: TenantContext,
      leadId: LeadId,
      input: CorrectLeadAttributionBody,
    ): Promise<LeadDetailDto> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findByIdForUpdate(tx, ctx.tenantId, leadId);
        if (!lead) {
          throw AppError.of({ code: 'LEAD_NOT_FOUND', httpStatus: 404, message: '线索不存在或已删除' });
        }
        assertLeadStoreAccess(ctx, lead.storeId as StoreId);
        if (input.storeId) assertLeadStoreAccess(ctx, input.storeId);

        const actor = await userRepository.findById(tx, ctx.tenantId, ctx.userId);
        const now = new Date();
        await leadRepository.updateById(tx, ctx.tenantId, leadId, {
          ...(input.firstTouchChannel ? { firstTouchChannel: input.firstTouchChannel } : {}),
          ...(input.storeId ? { storeId: input.storeId } : {}),
          updatedAt: now,
        });
        await leadRepository.createActivity(tx, ctx.tenantId, {
          leadId,
          activityType: 'ATTRIBUTION_CORRECTED',
          actorType: 'USER',
          actorId: ctx.userId,
          actorName: actor?.displayName ?? '门店负责人',
          summary: `人工纠偏归因：${input.reason}`,
          payloadJson: {
            before: { firstTouchChannel: lead.firstTouchChannel, storeId: lead.storeId },
            after: {
              firstTouchChannel: input.firstTouchChannel ?? lead.firstTouchChannel,
              storeId: input.storeId ?? lead.storeId,
            },
            reason: input.reason,
          },
          createdAt: now,
        });
        await auditRepository.append(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'lead.attribution_corrected',
          targetType: 'lead',
          targetId: leadId,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: { reason: input.reason, actorRole: ctx.role },
        });
      });

      return this.getLeadDetail(ctx, leadId);
    },

    async listAttributionRules(ctx: TenantContext): Promise<LeadAttributionRuleDto[]> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [rules, storeRows] = await Promise.all([
          leadConfigRepository.listAttributionRules(tx, ctx.tenantId),
          storeRepository.listByTenant(tx, ctx.tenantId),
        ]);
        const storeMap = new Map(storeRows.map((s) => [s.id, s.name]));
        return rules.map((r) => ({
          id: r.id as LeadAttributionRuleId,
          storeId: (r.storeId as StoreId | null) ?? null,
          storeName: r.storeId ? (storeMap.get(r.storeId) ?? '默认门店') : null,
          name: r.name,
          ruleType: r.ruleType,
          ruleTypeLabel: LEAD_ATTRIBUTION_RULE_TYPE_LABELS[r.ruleType],
          matchValue: r.matchValue,
          targetChannel: r.targetChannel,
          targetChannelLabel: getLeadSourceChannelLabel(r.targetChannel),
          sourceObjectType: r.sourceObjectType,
          sourceObjectId: r.sourceObjectId,
          sourceObjectName: r.sourceObjectName,
          sourceEngine: r.sourceEngine,
          defaultIntentTag: r.defaultIntentTag,
          defaultIntentLevel: r.defaultIntentLevel,
          defaultPromisedOffer: r.defaultPromisedOffer,
          defaultAgentCode: r.defaultAgentCode,
          isEnabled: r.isEnabled,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        }));
      });
    },

    async createAttributionRule(
      ctx: TenantContext,
      input: CreateAttributionRuleBody,
    ): Promise<LeadAttributionRuleDto> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (input.storeId) assertLeadStoreAccess(ctx, input.storeId);
        if (input.isEnabled !== false) {
          const conflict = await leadConfigRepository.findConflictingEnabledRule(
            tx,
            ctx.tenantId,
            input.ruleType,
            input.matchValue,
          );
          if (conflict) {
            throw AppError.conflict(
              `已存在同类型且匹配值为「${input.matchValue}」的启用归因规则`,
              'LEAD_ATTRIBUTION_RULE_CONFLICT',
            );
          }
        }
        const row = await leadConfigRepository.createAttributionRule(tx, ctx.tenantId, {
          ...input,
          createdBy: ctx.userId,
        });
        const storeRow = row.storeId
          ? await storeRepository.findById(tx, ctx.tenantId, row.storeId as StoreId)
          : null;
        return {
          id: row.id as LeadAttributionRuleId,
          storeId: (row.storeId as StoreId | null) ?? null,
          storeName: storeRow?.name ?? null,
          name: row.name,
          ruleType: row.ruleType,
          ruleTypeLabel: LEAD_ATTRIBUTION_RULE_TYPE_LABELS[row.ruleType],
          matchValue: row.matchValue,
          targetChannel: row.targetChannel,
          targetChannelLabel: getLeadSourceChannelLabel(row.targetChannel),
          sourceObjectType: row.sourceObjectType,
          sourceObjectId: row.sourceObjectId,
          sourceObjectName: row.sourceObjectName,
          sourceEngine: row.sourceEngine,
          defaultIntentTag: row.defaultIntentTag,
          defaultIntentLevel: row.defaultIntentLevel,
          defaultPromisedOffer: row.defaultPromisedOffer,
          defaultAgentCode: row.defaultAgentCode,
          isEnabled: row.isEnabled,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
      });
    },

    async updateAttributionRule(
      ctx: TenantContext,
      ruleId: LeadAttributionRuleId,
      input: UpdateAttributionRuleBody,
    ): Promise<LeadAttributionRuleDto> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await leadConfigRepository.findAttributionRuleById(tx, ctx.tenantId, ruleId);
        if (!existing) {
          throw AppError.of({
            code: 'LEAD_ATTRIBUTION_RULE_NOT_FOUND',
            httpStatus: 404,
            message: '归因规则不存在或已删除',
          });
        }
        if (ctx.role !== 'tenant_owner') {
          if (!existing.storeId) {
            throw AppError.forbidden('仅企业老板可修改全租户通用归因规则');
          }
          assertLeadStoreAccess(ctx, existing.storeId as StoreId);
          if (input.storeId !== undefined) {
            if (!input.storeId) throw AppError.forbidden('仅企业老板可配置全租户通用归因规则');
            assertLeadStoreAccess(ctx, input.storeId);
          }
        }
        const nextType = input.ruleType ?? existing.ruleType;
        const nextMatch = input.matchValue ?? existing.matchValue;
        const nextEnabled = input.isEnabled ?? existing.isEnabled;
        if (nextEnabled) {
          const conflict = await leadConfigRepository.findConflictingEnabledRule(
            tx,
            ctx.tenantId,
            nextType,
            nextMatch,
            ruleId,
          );
          if (conflict) {
            throw AppError.conflict(
              `已存在同类型且匹配值为「${nextMatch}」的启用归因规则`,
              'LEAD_ATTRIBUTION_RULE_CONFLICT',
            );
          }
        }
        const updated = await leadConfigRepository.updateAttributionRule(tx, ctx.tenantId, ruleId, input);
        const row = updated!;
        const storeRow = row.storeId
          ? await storeRepository.findById(tx, ctx.tenantId, row.storeId as StoreId)
          : null;
        return {
          id: row.id as LeadAttributionRuleId,
          storeId: (row.storeId as StoreId | null) ?? null,
          storeName: storeRow?.name ?? null,
          name: row.name,
          ruleType: row.ruleType,
          ruleTypeLabel: LEAD_ATTRIBUTION_RULE_TYPE_LABELS[row.ruleType],
          matchValue: row.matchValue,
          targetChannel: row.targetChannel,
          targetChannelLabel: getLeadSourceChannelLabel(row.targetChannel),
          sourceObjectType: row.sourceObjectType,
          sourceObjectId: row.sourceObjectId,
          sourceObjectName: row.sourceObjectName,
          sourceEngine: row.sourceEngine,
          defaultIntentTag: row.defaultIntentTag,
          defaultIntentLevel: row.defaultIntentLevel,
          defaultPromisedOffer: row.defaultPromisedOffer,
          defaultAgentCode: row.defaultAgentCode,
          isEnabled: row.isEnabled,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
      });
    },

    async deleteAttributionRule(ctx: TenantContext, ruleId: LeadAttributionRuleId): Promise<void> {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await leadConfigRepository.findAttributionRuleById(tx, ctx.tenantId, ruleId);
        if (!existing) {
          throw AppError.of({
            code: 'LEAD_ATTRIBUTION_RULE_NOT_FOUND',
            httpStatus: 404,
            message: '归因规则不存在或已删除',
          });
        }
        if (ctx.role !== 'tenant_owner') {
          if (!existing.storeId) {
            throw AppError.forbidden('仅企业老板可删除全租户通用归因规则');
          }
          assertLeadStoreAccess(ctx, existing.storeId as StoreId);
        }
        await leadConfigRepository.softDeleteAttributionRule(tx, ctx.tenantId, ruleId);
      });
    },

    async getRoutingConfig(ctx: TenantContext, storeId?: StoreId | null): Promise<LeadRoutingConfigDto> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const effectiveStore =
          ctx.role === 'tenant_owner' ? (storeId ?? null) : (ctx.storeId ?? null);
        const cfg =
          (effectiveStore
            ? await leadConfigRepository.findRoutingConfig(tx, ctx.tenantId, effectiveStore)
            : null) ?? (await leadConfigRepository.findRoutingConfig(tx, ctx.tenantId, null));
        if (!cfg) {
          return {
            id: null,
            storeId: effectiveStore,
            autoHandoffEnabled: true,
            defaultAgentCode: null,
            highIntentSlaMinutes: 15,
            normalSlaMinutes: 120,
            updatedAt: null,
          };
        }
        return {
          id: cfg.id as LeadRoutingConfigId,
          storeId: (cfg.storeId as StoreId | null) ?? null,
          autoHandoffEnabled: cfg.autoHandoffEnabled,
          defaultAgentCode: cfg.defaultAgentCode,
          highIntentSlaMinutes: cfg.highIntentSlaMinutes,
          normalSlaMinutes: cfg.normalSlaMinutes,
          updatedAt: cfg.updatedAt.toISOString(),
        };
      });
    },

    async upsertRoutingConfig(
      ctx: TenantContext,
      input: UpsertLeadRoutingConfigBody,
    ): Promise<LeadRoutingConfigDto> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const targetStore = input.storeId ?? null;
        if (targetStore) assertLeadStoreAccess(ctx, targetStore);
        const cfg = await leadConfigRepository.upsertRoutingConfig(tx, ctx.tenantId, {
          storeId: targetStore,
          autoHandoffEnabled: input.autoHandoffEnabled,
          defaultAgentCode: input.defaultAgentCode ?? null,
          highIntentSlaMinutes: input.highIntentSlaMinutes,
          normalSlaMinutes: input.normalSlaMinutes,
          updatedBy: ctx.userId,
        });
        return {
          id: cfg.id as LeadRoutingConfigId,
          storeId: (cfg.storeId as StoreId | null) ?? null,
          autoHandoffEnabled: cfg.autoHandoffEnabled,
          defaultAgentCode: cfg.defaultAgentCode,
          highIntentSlaMinutes: cfg.highIntentSlaMinutes,
          normalSlaMinutes: cfg.normalSlaMinutes,
          updatedAt: cfg.updatedAt.toISOString(),
        };
      });
    },
  };
}

export type LeadManagementService = ReturnType<typeof createLeadManagementService>;
