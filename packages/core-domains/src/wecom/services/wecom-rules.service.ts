import type { DistributedLockPort } from '@lingshu/redis';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  wecomActionJobRepository,
  wecomConnectionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  assertWecomTenantConfigPermission,
  hasPermission,
  normalizeHandoffTerm,
  validateWelcomeTemplate,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type UpdateScrmHandoffKeywordsBody,
  type UpdateScrmTagMappingsBody,
  type UpdateScrmTagPolicyBody,
  type UpdateScrmWelcomeRuleBody,
  type WecomTagPolicy,
} from '@lingshu/shared';

export interface WecomComplianceTextChecker {
  checkWelcomeText(ctx: TenantContext, text: string): Promise<{ readonly blocked: boolean; readonly reason?: string }>;
}

export interface WecomRulesServiceDeps {
  readonly db: LingShuDb;
  readonly lock?: DistributedLockPort;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
  readonly complianceChecker?: WecomComplianceTextChecker;
}

/** 企微接待规则服务：欢迎语模板、自定义转人工词、企业授权标签组与固定打标规则（v1.4 §2.3.7） */
export function createWecomRulesService(deps: WecomRulesServiceDeps) {
  async function assertTenantRuleManage(ctx: TenantContext): Promise<{ planCode: PlanCode; activeStoreCount: number }> {
    const planCode = await deps.getTenantPlanCode(ctx);
    const ent = getWecomPlanEntitlements(planCode);
    if (!ent.allowRealBinding) {
      throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持保存企业微信配置' });
    }
    const stores = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      storeRepository.listByTenant(tx, ctx.tenantId),
    );
    const activeStoreCount = stores.filter((s) => s.status === 'ACTIVE').length || 1;
    assertWecomTenantConfigPermission({ role: ctx.role, activeStoreCount });
    return { planCode, activeStoreCount };
  }

  return {
    async updateWelcomeRule(ctx: TenantContext, input: UpdateScrmWelcomeRuleBody) {
      await assertTenantRuleManage(ctx);
      const valid = validateWelcomeTemplate(input.welcomeTemplateText);
      if (!valid.valid) {
        throw AppError.validation({ welcomeTemplateText: [valid.error ?? '欢迎语模板格式不合法'] });
      }
      if (deps.complianceChecker && input.welcomeTemplateText.trim()) {
        const chk = await deps.complianceChecker.checkWelcomeText(ctx, input.welcomeTemplateText);
        if (chk.blocked) {
          throw AppError.of({
            code: 'COMPLIANCE_BLOCKED',
            httpStatus: 400,
            message: chk.reason ?? '欢迎语模板包含违规敏感词，请修改后再保存',
          });
        }
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!active) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });
        const receiptKey = `welcome:${ctx.userId}:${input.idempotencyKey}`;
        const existingReceipt = await wecomActionJobRepository.findByIdempotencyKey(
          tx,
          ctx.tenantId,
          active.id,
          'CONFIG_RECEIPT',
          receiptKey,
        );
        if (existingReceipt) {
          return { configVersion: active.configVersion, welcomeTemplateText: active.welcomeTemplateText, replayed: true };
        }
        if (active.configVersion !== input.expectedVersion) {
          throw AppError.of({
            code: 'WECOM_CONFIG_VERSION_CONFLICT',
            httpStatus: 409,
            message: '配置已被其他成员更新，请刷新后重试',
          });
        }
        const updated = await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, active.id, {
          welcomeTemplateText: input.welcomeTemplateText.trim(),
          bumpVersion: true,
        });
        await wecomActionJobRepository.createOrGet(tx, ctx.tenantId, {
          connectionId: active.id,
          subjectId: ctx.userId,
          kind: 'CONFIG_RECEIPT',
          idempotencyKey: receiptKey,
          status: 'DONE',
        });
        return {
          configVersion: updated!.configVersion,
          welcomeTemplateText: updated!.welcomeTemplateText,
          replayed: false,
        };
      });
    },

    async updateHandoffKeywords(ctx: TenantContext, input: UpdateScrmHandoffKeywordsBody) {
      const { planCode } = await assertTenantRuleManage(ctx);
      const ent = getWecomPlanEntitlements(planCode);

      // 规范化去重
      const deduped: string[] = [];
      const seen = new Set<string>();
      for (const raw of input.customKeywords) {
        const norm = normalizeHandoffTerm(raw);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        deduped.push(raw.trim());
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!active) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });
        if (active.configVersion !== input.expectedVersion) {
          throw AppError.of({ code: 'WECOM_CONFIG_VERSION_CONFLICT', httpStatus: 409, message: '配置版本冲突，请刷新' });
        }
        // 删除不受满额限制：仅在净增或超出配额且大于当前数量时拦截
        const currentLen = active.customHandoffKeywordsJson.length;
        if (deduped.length > ent.maxCustomHandoffKeywords && deduped.length > currentLen) {
          throw AppError.of({
            code: 'WECOM_KEYWORD_QUOTA_EXCEEDED',
            httpStatus: 403,
            message: `当前套餐最多支持 ${ent.maxCustomHandoffKeywords} 个自定义转人工关键词`,
          });
        }
        const updated = await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, active.id, {
          customHandoffKeywordsJson: deduped,
          bumpVersion: true,
        });
        return { configVersion: updated!.configVersion, customKeywords: updated!.customHandoffKeywordsJson };
      });
    },

    async listTagsAndRules(
      ctx: TenantContext,
      query: { readonly storeId?: StoreId; readonly q?: string; readonly full?: boolean },
    ) {
      // P1-1：非老板严禁跨店读取其他门店固定打标规则
      if (ctx.role !== 'tenant_owner' && query.storeId && ctx.storeId && query.storeId !== ctx.storeId) {
        throw AppError.forbidden('无权查看其他门店的固定打标规则');
      }
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!active) return null;
        const stores = await storeRepository.listByTenant(tx, ctx.tenantId);
        const activeStoreCount = stores.filter((s) => s.status === 'ACTIVE').length || 1;
        const policy = active.tagPolicyJson;
        // P1-1：单店具备 connector.manage 的 store_manager 与老板均可查 full=true
        const canSeeFull =
          Boolean(query.full) &&
          (ctx.role === 'tenant_owner' ||
            (activeStoreCount === 1 &&
              ctx.role === 'store_manager' &&
              hasPermission(ctx.role, 'connector.manage')));
        const groupIdsFilter = canSeeFull ? undefined : policy.groupIds;
        const tags =
          !canSeeFull && policy.groupIds.length === 0
            ? []
            : await wecomConnectionRepository.listCorpTags(tx, ctx.tenantId, active.id, {
                groupIds: groupIdsFilter,
                q: query.q,
              });
        const effectiveStoreId = ctx.role === 'tenant_owner' ? query.storeId : (query.storeId ?? ctx.storeId);
        const scopeKeys = effectiveStoreId ? ['TENANT', effectiveStoreId] : ['TENANT'];
        const mappings = await wecomConnectionRepository.listTagMappings(tx, ctx.tenantId, active.id, scopeKeys);
        return {
          configVersion: active.configVersion,
          tagPolicy: policy,
          tags,
          mappings,
        };
      });
    },

    async updateTagPolicy(ctx: TenantContext, input: UpdateScrmTagPolicyBody) {
      await assertTenantRuleManage(ctx);
      if (input.exclusiveGroupId && !input.groupIds.includes(input.exclusiveGroupId)) {
        throw AppError.of({
          code: 'WECOM_TAG_POLICY_CONFLICT',
          httpStatus: 400,
          message: '互斥标签组必须位于已授权标签组集合内',
        });
      }

      const activeSnapshot = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
      );
      if (!activeSnapshot) {
        throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });
      }

      // P0-8：与 executeTagJob 共用连接级撤权协调锁，避免撤权瞬间在途任务写入已撤销标签
      const policyLease = deps.lock
        ? await deps.lock.acquire({
            target: {
              scope: 'tenant',
              tenantId: ctx.tenantId,
              resource: `wecom:tag-policy:${activeSnapshot.id}`,
            },
            ttlMs: 15_000,
          })
        : null;
      if (deps.lock && !policyLease) {
        throw AppError.of({
          code: 'WECOM_CONFIG_VERSION_CONFLICT',
          httpStatus: 409,
          message: '当前有标签同步任务正在执行，请稍后重试修改授权组',
        });
      }

      try {
        return await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const active = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
          if (!active) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });
          if (active.configVersion !== input.expectedVersion) {
            throw AppError.of({ code: 'WECOM_CONFIG_VERSION_CONFLICT', httpStatus: 409, message: '配置版本冲突，请刷新' });
          }

          const allTags = await wecomConnectionRepository.listCorpTags(tx, ctx.tenantId, active.id);
          const tagToGroup = new Map(allTags.map((t) => [t.wecomTagId, t.wecomGroupId]));
          const allowedTagIds = allTags
            .filter((t) => input.groupIds.includes(t.wecomGroupId))
            .map((t) => t.wecomTagId);

          // 若新设互斥组，检查现有全部范围映射是否存在单条件在互斥组中多选（R3-06）
          if (input.exclusiveGroupId) {
            const allMappings = await wecomConnectionRepository.listTagMappings(tx, ctx.tenantId, active.id);
            const byKey = new Map<string, string[]>();
            for (const m of allMappings) {
              if (!allowedTagIds.includes(m.wecomTagId)) continue;
              if (tagToGroup.get(m.wecomTagId) !== input.exclusiveGroupId) continue;
              const k = `${m.scopeKey}:${m.matchKind}:${m.matchValue}`;
              const list = byKey.get(k) ?? [];
              list.push(m.wecomTagId);
              byKey.set(k, list);
            }
            const conflictEntry = [...byKey.entries()].find(([, list]) => list.length > 1);
            if (conflictEntry) {
              throw AppError.of({
                code: 'WECOM_TAG_POLICY_CONFLICT',
                httpStatus: 409,
                message: `存在条件 (${conflictEntry[0]}) 在该互斥组下多选了标签，请先调整固定规则`,
              });
            }
          }

          await wecomConnectionRepository.deleteTagMappingsNotInTagIds(
            tx,
            ctx.tenantId,
            active.id,
            allowedTagIds,
          );

          const nextPolicy: WecomTagPolicy = {
            groupIds: [...new Set(input.groupIds)],
            exclusiveGroupId: input.exclusiveGroupId,
            overrides: active.tagPolicyJson.overrides,
          };
          const updated = await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, active.id, {
            tagPolicyJson: nextPolicy,
            bumpVersion: true,
          });
          return { configVersion: updated!.configVersion, tagPolicy: updated!.tagPolicyJson };
        });
      } finally {
        await policyLease?.release().catch(() => undefined);
      }
    },

    async updateTagMappings(ctx: TenantContext, input: UpdateScrmTagMappingsBody) {
      const planCode = await deps.getTenantPlanCode(ctx);
      if (!getWecomPlanEntitlements(planCode).allowRealBinding) {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持配置打标规则' });
      }
      if (input.scope === 'TENANT') {
        if (ctx.role !== 'tenant_owner') {
          throw AppError.forbidden('企业默认固定打标规则仅限企业老板修改');
        }
      } else {
        if (!input.storeId) throw AppError.validation({ storeId: ['门店级规则必须指定 storeId'] });
        if (!hasPermission(ctx.role, 'connector.manage') && !hasPermission(ctx.role, 'lead.handoff')) {
          throw AppError.forbidden('缺少修改门店标签规则权限');
        }
        if (ctx.role !== 'tenant_owner' && ctx.storeId && ctx.storeId !== input.storeId) {
          throw AppError.forbidden('仅允许修改本门店的固定打标规则');
        }
      }

      const scopeKey = input.scope === 'TENANT' ? 'TENANT' : input.storeId!;
      const matchKind = input.trigger === 'HANDOFF' ? 'HANDOFF' : 'INTENT';

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!active) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });
        if (active.configVersion !== input.expectedVersion) {
          throw AppError.of({ code: 'WECOM_CONFIG_VERSION_CONFLICT', httpStatus: 409, message: '配置版本冲突，请刷新' });
        }

        const policy = active.tagPolicyJson;
        const authorizedTags =
          policy.groupIds.length === 0
            ? []
            : await wecomConnectionRepository.listCorpTags(tx, ctx.tenantId, active.id, {
                groupIds: policy.groupIds,
              });
        const tagToGroup = new Map(authorizedTags.map((t) => [t.wecomTagId, t.wecomGroupId]));
        const uniqueTagIds = [...new Set(input.tagIds)];

        for (const tagId of uniqueTagIds) {
          if (!tagToGroup.has(tagId)) {
            throw AppError.of({
              code: 'WECOM_TAG_POLICY_CONFLICT',
              httpStatus: 400,
              message: '所选标签不在企业已授权标签组范围内',
            });
          }
        }

        if (policy.exclusiveGroupId) {
          const exclusiveSelected = uniqueTagIds.filter(
            (id) => tagToGroup.get(id) === policy.exclusiveGroupId,
          );
          if (exclusiveSelected.length > 1) {
            throw AppError.of({
              code: 'WECOM_TAG_POLICY_CONFLICT',
              httpStatus: 409,
              message: '同一触发条件在互斥标签组内最多只能选择 1 个标签',
            });
          }
        }

        await wecomConnectionRepository.replaceTagMappingsForTrigger(tx, ctx.tenantId, {
          connectionId: active.id,
          scopeKey,
          matchKind,
          matchValue: input.trigger,
          tagIds: uniqueTagIds,
        });

        let nextOverrides = [...policy.overrides];
        if (input.scope === 'STORE' && input.storeId) {
          const exists = nextOverrides.some(
            (o) => o.storeId === input.storeId && o.trigger === input.trigger,
          );
          if (uniqueTagIds.length === 0 && !exists) {
            nextOverrides.push({ storeId: input.storeId, trigger: input.trigger });
          } else if (uniqueTagIds.length > 0 && exists) {
            nextOverrides = nextOverrides.filter(
              (o) => !(o.storeId === input.storeId && o.trigger === input.trigger),
            );
          }
        }

        const updated = await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, active.id, {
          tagPolicyJson: { ...policy, overrides: nextOverrides },
          bumpVersion: true,
        });
        return { configVersion: updated!.configVersion, scopeKey, trigger: input.trigger, tagIds: uniqueTagIds };
      });
    },
  };
}
