import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  wecomActionJobRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  hasPermission,
  IdFactory,
  renderWelcomeTemplate,
  type CreateScrmChannelEntryBody,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type UpdateScrmChannelEntryBody,
  type WecomChannelEntryId,
  type WecomChannelEntryType,
} from '@lingshu/shared';
import type { LeadAttributionRuleSyncPort } from '../../lead/ports.js';
import type { WecomGatewayPort } from '../ports.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';
import type { WecomComplianceTextChecker } from './wecom-rules.service.js';

export interface WecomChannelEntryServiceDeps {
  readonly db: LingShuDb;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly attributionRuleSync: LeadAttributionRuleSyncPort;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
  readonly complianceChecker?: WecomComplianceTextChecker;
}

/** 企微活码与微信客服入口工坊服务（含四档配额、多门店路由校验、980 合规校验、944 归因同步与福利唯一维护源） */
export function createWecomChannelEntryService(deps: WecomChannelEntryServiceDeps) {
  function assertWritePermission(ctx: TenantContext, targetStoreId: StoreId): void {
    if (!hasPermission(ctx.role, 'connector.manage') && !hasPermission(ctx.role, 'lead.handoff')) {
      throw AppError.forbidden('缺少管理企微活码与入口的权限');
    }
    if (ctx.role !== 'tenant_owner' && ctx.storeId && ctx.storeId !== targetStoreId) {
      throw AppError.forbidden('仅允许管理本门店的企微活码与客服入口');
    }
  }

  async function assertPlanAllowsRealBinding(ctx: TenantContext) {
    const planCode = await deps.getTenantPlanCode(ctx);
    const ent = getWecomPlanEntitlements(planCode);
    if (!ent.allowRealBinding) {
      throw AppError.of({
        code: 'WECOM_PLAN_REQUIRED',
        httpStatus: 403,
        message: '体验版不支持管理真实企微活码与入口',
      });
    }
    return ent;
  }

  async function checkPromisedOfferCompliance(
    ctx: TenantContext,
    promisedOffer: string | null | undefined,
    welcomeTemplateText: string,
  ): Promise<void> {
    const offer = promisedOffer?.trim();
    if (!offer || !deps.complianceChecker) return;
    const offerChk = await deps.complianceChecker.checkWelcomeText(ctx, offer);
    if (offerChk.blocked) {
      throw AppError.of({
        code: 'COMPLIANCE_BLOCKED',
        httpStatus: 400,
        message: offerChk.reason ?? '预约福利文案触发合规限制，请修改后再保存',
      });
    }
    if (welcomeTemplateText.trim()) {
      const combined = renderWelcomeTemplate(welcomeTemplateText, {
        customerName: '客户',
        promisedOffer: offer,
        storeName: '门店',
      });
      const comboChk = await deps.complianceChecker.checkWelcomeText(ctx, combined);
      if (comboChk.blocked) {
        throw AppError.of({
          code: 'COMPLIANCE_BLOCKED',
          httpStatus: 400,
          message: comboChk.reason ?? '预约福利与欢迎语组合后触发合规限制，请修改后再保存',
        });
      }
    }
  }

  return {
    async listEntries(
      ctx: TenantContext,
      query?: { readonly entryType?: WecomChannelEntryType; readonly storeId?: StoreId; readonly enabledOnly?: boolean },
    ) {
      const storeIds =
        ctx.role !== 'tenant_owner' && ctx.storeId
          ? [ctx.storeId]
          : query?.storeId
            ? [query.storeId]
            : undefined;
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomChannelEntryRepository.list(tx, ctx.tenantId, {
          entryType: query?.entryType,
          storeIds,
          enabledOnly: query?.enabledOnly,
        }),
      );
    },

    async createEntry(ctx: TenantContext, input: CreateScrmChannelEntryBody) {
      assertWritePermission(ctx, input.storeId);
      const ent = await assertPlanAllowsRealBinding(ctx);

      const precheck = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        if (!connCtx) {
          throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
        }
        const existingEntries = await wecomChannelEntryRepository.list(tx, ctx.tenantId, {
          connectionId: connCtx.connection.id,
          enabledOnly: true,
        });
        if (existingEntries.length >= ent.maxChannelCodes) {
          throw AppError.of({
            code: 'WECOM_CHANNEL_CODE_QUOTA_EXCEEDED',
            httpStatus: 403,
            message: `当前套餐最多支持 ${ent.maxChannelCodes} 个活跃活码/客服入口，请停用旧入口或升级套餐`,
          });
        }
        if (!ent.allowMultiStoreRouting) {
          const existingStoreIds = new Set(existingEntries.map((e) => e.storeId));
          if (existingStoreIds.size > 0 && !existingStoreIds.has(input.storeId)) {
            throw AppError.of({
              code: 'WECOM_PLAN_REQUIRED',
              httpStatus: 403,
              message: '当前套餐仅支持单门店路由，多门店活码路由请升级套餐',
            });
          }
        }
        let openKfId: string | null = null;
        if (input.entryType === 'KF_LINK') {
          if (!input.kfAccountId) {
            throw AppError.validation({ kfAccountId: ['微信客服入口必须选择关联的微信客服账号'] });
          }
          const kf = await wecomConnectionRepository.findKfAccountById(tx, ctx.tenantId, input.kfAccountId);
          if (!kf) throw AppError.notFound('未找到指定的微信客服账号');
          openKfId = kf.openKfId;
        } else if (input.servicerWecomUserIds.length === 0) {
          throw AppError.validation({ servicerWecomUserIds: ['好友活码至少需要选择 1 位接待员工'] });
        }
        return { ...connCtx, openKfId };
      });

      await checkPromisedOfferCompliance(ctx, input.promisedOffer, precheck.connection.welcomeTemplateText);

      const shortRand = IdFactory.wecomChannelEntry().slice(-10);
      const stateCode = input.entryType === 'CONTACT_WAY' ? (input.stateCode ?? `ls_${shortRand}`).slice(0, 30) : null;
      const sceneCode = input.entryType === 'KF_LINK' ? (input.sceneCode ?? `kf_${shortRand}`).slice(0, 32) : null;

      let wecomConfigId: string | null = null;
      let qrCodeUrl: string | null = null;
      let kfUrl: string | null = null;

      if (input.entryType === 'CONTACT_WAY') {
        const res = await deps.gateway.createContactWay(ctx.tenantId, precheck.connection.id, precheck.creds, {
          state: stateCode!,
          userIds: input.servicerWecomUserIds,
          remark: input.name,
        });
        wecomConfigId = res.configId;
        qrCodeUrl = res.qrCodeUrl;
      } else {
        const res = await deps.gateway.createKfContactWay(ctx.tenantId, precheck.connection.id, precheck.creds, {
          openKfId: precheck.openKfId!,
          scene: sceneCode!,
        });
        kfUrl = res.url;
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        // P1-4：事务内行锁连接后复核配额与多门店约束，杜绝并发超配额
        const lockedConn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!lockedConn || lockedConn.id !== precheck.connection.id) {
          throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '企微连接状态已变更，请重试' });
        }
        const enabledCount = await wecomChannelEntryRepository.countEnabled(tx, ctx.tenantId, lockedConn.id);
        if (enabledCount >= ent.maxChannelCodes) {
          throw AppError.of({
            code: 'WECOM_CHANNEL_CODE_QUOTA_EXCEEDED',
            httpStatus: 403,
            message: `当前套餐最多支持 ${ent.maxChannelCodes} 个活跃活码/客服入口，请停用旧入口或升级套餐`,
          });
        }

        const created = await wecomChannelEntryRepository.create(tx, ctx.tenantId, {
          connectionId: lockedConn.id,
          entryType: input.entryType,
          name: input.name,
          storeId: input.storeId,
          sourceChannel: input.sourceChannel,
          kfAccountId: input.kfAccountId ?? null,
          servicerWecomUserIdsJson: [...input.servicerWecomUserIds],
          wecomConfigId,
          stateCode,
          sceneCode,
          sceneParam: input.sceneParam ?? null,
          qrCodeUrl,
          kfUrl,
          intentTag: input.intentTag ?? null,
          promisedOffer: input.promisedOffer?.trim() || null,
          secretCode: input.secretCode?.trim() || null,
        });

        await deps.attributionRuleSync.upsertSoftAttributionRule(tx, ctx.tenantId, {
          storeId: created.storeId,
          sourceChannel: 'WECOM_PRIVATE',
          sourceObjectId: created.id,
          sourceObjectName: created.name,
          keywordCode: created.secretCode ?? undefined,
          wecomStateTag: created.stateCode ?? created.sceneCode ?? undefined,
          intentTag: created.intentTag ?? undefined,
          promisedOffer: created.promisedOffer,
          actorUserId: ctx.userId,
        });

        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, lockedConn.id, {
          bumpVersion: true,
        });

        return created;
      });
    },

    async updateEntry(ctx: TenantContext, entryId: WecomChannelEntryId, input: UpdateScrmChannelEntryBody) {
      await assertPlanAllowsRealBinding(ctx);

      const preWelcome = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        return active?.welcomeTemplateText ?? '';
      });
      await checkPromisedOfferCompliance(ctx, input.promisedOffer, preWelcome);

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!active) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });

        const existing = await wecomChannelEntryRepository.findById(tx, ctx.tenantId, entryId);
        if (!existing || existing.connectionId !== active.id) {
          throw AppError.of({ code: 'WECOM_CHANNEL_ENTRY_NOT_FOUND', httpStatus: 404, message: '未找到指定企微入口' });
        }
        assertWritePermission(ctx, existing.storeId);
        if (input.storeId && input.storeId !== existing.storeId) {
          assertWritePermission(ctx, input.storeId);
        }

        const receiptKey = `entry:${entryId}:${ctx.userId}:${input.idempotencyKey}`;
        const replay = await wecomActionJobRepository.findByIdempotencyKey(
          tx,
          ctx.tenantId,
          active.id,
          'CONFIG_RECEIPT',
          receiptKey,
        );
        if (replay) return existing;

        const saved = await wecomChannelEntryRepository.updateWithVersionCheck(
          tx,
          ctx.tenantId,
          entryId,
          input.expectedVersion,
          {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
            ...(input.sourceChannel !== undefined ? { sourceChannel: input.sourceChannel } : {}),
            ...(input.servicerWecomUserIds !== undefined
              ? { servicerWecomUserIdsJson: [...input.servicerWecomUserIds] }
              : {}),
            ...(input.intentTag !== undefined ? { intentTag: input.intentTag } : {}),
            ...(input.promisedOffer !== undefined ? { promisedOffer: input.promisedOffer } : {}),
            ...(input.secretCode !== undefined ? { secretCode: input.secretCode } : {}),
          },
        );
        if (!saved) {
          throw AppError.of({
            code: 'WECOM_CONFIG_VERSION_CONFLICT',
            httpStatus: 409,
            message: '入口已被其他成员修改，请刷新后重试',
          });
        }

        // 以合并后的行同步 944，不让漏传的 PATCH 字段清空已有福利
        await deps.attributionRuleSync.upsertSoftAttributionRule(tx, ctx.tenantId, {
          storeId: saved.storeId,
          sourceChannel: 'WECOM_PRIVATE',
          sourceObjectId: saved.id,
          sourceObjectName: saved.name,
          keywordCode: saved.secretCode ?? undefined,
          wecomStateTag: saved.stateCode ?? saved.sceneCode ?? undefined,
          intentTag: saved.intentTag ?? undefined,
          promisedOffer: saved.promisedOffer,
          actorUserId: ctx.userId,
        });

        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, active.id, {
          bumpVersion: true,
        });
        await wecomActionJobRepository.createOrGet(tx, ctx.tenantId, {
          connectionId: active.id,
          subjectId: ctx.userId,
          kind: 'CONFIG_RECEIPT',
          idempotencyKey: receiptKey,
          status: 'DONE',
        });
        return saved;
      });
    },

    async disableEntry(ctx: TenantContext, entryId: WecomChannelEntryId) {
      await assertPlanAllowsRealBinding(ctx);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await wecomChannelEntryRepository.findById(tx, ctx.tenantId, entryId);
        if (!existing) {
          throw AppError.of({ code: 'WECOM_CHANNEL_ENTRY_NOT_FOUND', httpStatus: 404, message: '未找到指定企微入口' });
        }
        assertWritePermission(ctx, existing.storeId);
        const disabled = await wecomChannelEntryRepository.disable(tx, ctx.tenantId, entryId);
        await deps.attributionRuleSync.disableSoftAttributionRule(tx, ctx.tenantId, entryId);
        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, existing.connectionId, {
          bumpVersion: true,
        });
        return disabled!;
      });
    },

    async enableEntry(ctx: TenantContext, entryId: WecomChannelEntryId) {
      const ent = await assertPlanAllowsRealBinding(ctx);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await wecomChannelEntryRepository.findById(tx, ctx.tenantId, entryId);
        if (!existing) {
          throw AppError.of({ code: 'WECOM_CHANNEL_ENTRY_NOT_FOUND', httpStatus: 404, message: '未找到指定企微入口' });
        }
        assertWritePermission(ctx, existing.storeId);
        if (existing.isEnabled) return existing;
        const enabledCount = await wecomChannelEntryRepository.countEnabled(tx, ctx.tenantId, existing.connectionId);
        if (enabledCount >= ent.maxChannelCodes) {
          throw AppError.of({
            code: 'WECOM_CHANNEL_CODE_QUOTA_EXCEEDED',
            httpStatus: 403,
            message: `当前套餐最多支持 ${ent.maxChannelCodes} 个活跃活码/客服入口，请停用旧入口或升级套餐`,
          });
        }
        const enabled = await wecomChannelEntryRepository.enable(tx, ctx.tenantId, entryId);
        await deps.attributionRuleSync.upsertSoftAttributionRule(tx, ctx.tenantId, {
          storeId: existing.storeId,
          sourceChannel: 'WECOM_PRIVATE',
          sourceObjectId: existing.id,
          sourceObjectName: existing.name,
          keywordCode: existing.secretCode ?? undefined,
          wecomStateTag: existing.stateCode ?? existing.sceneCode ?? undefined,
          intentTag: existing.intentTag ?? undefined,
          promisedOffer: existing.promisedOffer,
          actorUserId: ctx.userId,
        });
        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, existing.connectionId, {
          bumpVersion: true,
        });
        return enabled!;
      });
    },
  };
}
