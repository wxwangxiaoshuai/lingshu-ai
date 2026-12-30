import { checkAgentAccess } from '@lingshu/billing';
import type { ConnectorService } from '@lingshu/capability-hub';
import {
  agentPresetRepository,
  agentSkillRepository,
  capabilityConnectorRepository,
  kbRepository,
  storeRepository,
  tenantAgentBindingRepository,
  tenantAgentMemoryRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentPresetVersionRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_KERNEL_INVARIANTS,
  AGENT_ROLE_CATEGORY_LABELS,
  AgentWorkspaceEntrySchema,
  AppError,
  buildDefaultDelegationPrompt,
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  formatHitlActionTypeLabel,
  hasPermission,
  isSkillVisibleToAgent,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  PLATFORM_TENANT_ID,
  projectNativeAbilitiesForAgent,
  SKILL_CATEGORY_LABELS,
  TenantIndustrySchema,
  type AgentDossierDto,
  type AgentInteractionMode,
  type DossierKbItemDto,
  type DossierProgressiveTrustItemDto,
  type DossierSkillItemDto,
  type MerchantAgentTeamItemDto,
  type TenantContext,
} from '@lingshu/shared';
import { loadPlanAgentAccessPolicy } from '@lingshu/core-domains/catalog-pricing';
import {
  buildCollabSteps,
  buildKbPolicySummary,
  buildTab4BoundariesAndBilling,
  mergeVisibleSkillsForTenant,
  projectDossierExternalTools,
  resolveFeaturedSkillsForDossier,
} from './agent-dossier.helpers.js';

export interface AgentDossierServiceDeps {
  readonly db: LingShuDb;
  readonly connectorService: ConnectorService;
}

/** 商家端数字员工团队名录升级、4 Tab 职业档案聚合与精准知识库绑定服务（NFR-01：批量查询 ≤ 4 次 DB 往返） */
export function createAgentDossierService(deps: AgentDossierServiceDeps) {
  return {
    /** 商家端团队页名录：批量查询 presets/versions/skills/bindings（≤ 4 次 DB 往返） */
    async listTeamDirectoryForMerchant(
      ctx: TenantContext,
    ): Promise<{ readonly items: MerchantAgentTeamItemDto[] }> {
      const planCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const [platformData, tenantData, planPolicy] = await Promise.all([
        withPlatformAdminTransaction(deps.db, async (tx) => {
          const [presets, versions, platformSkills] = await Promise.all([
            agentPresetRepository.listPresetsPlatform(tx, { status: 'ACTIVE' }),
            agentPresetRepository.listVersionsByStatusPlatform(tx, 'PUBLISHED'),
            agentSkillRepository.listPlatformSkillsPlatform(tx, {}),
          ]);
          return { presets, versions, platformSkills };
        }),
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [tenant, tenantSkills, bindings] = await Promise.all([
            tenantRepository.findById(tx, ctx.tenantId),
            agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT' }),
            tenantAgentBindingRepository.listByTenant(tx, ctx.tenantId),
          ]);
          return { industryCode: tenant?.industry ?? null, tenantSkills, bindings };
        }),
        loadPlanAgentAccessPolicy({ db: deps.db, planCode }),
      ]);

      const versionByKey = new Map<string, AgentPresetVersionRow>();
      for (const v of platformData.versions) {
        versionByKey.set(`${v.agentCode}:${v.version}`, v);
      }
      const bindingByAgent = new Map(tenantData.bindings.map((b) => [b.agentCode, b]));
      const visibleSkillsByCode = mergeVisibleSkillsForTenant(
        tenantData.tenantSkills,
        platformData.platformSkills,
        tenantData.industryCode,
      );

      const ent = {
        canExecuteActiveAiTasks: true,
        allowTempHire: ctx.entitlements?.allowTempHire ?? false,
        enabledAgents: ctx.entitlements?.enabledAgents ?? planPolicy.enabledAgents,
        planCode,
        customEnabledAgentsOverride: ctx.entitlements?.customEnabledAgentsOverride,
      };

      const items: MerchantAgentTeamItemDto[] = [];
      for (const p of platformData.presets) {
        if (p.publishedVersion === null) continue;
        const ver = versionByKey.get(`${p.agentCode}:${p.publishedVersion}`);
        const access = checkAgentAccess(ent, p.agentCode, planPolicy);
        const interactionMode: AgentInteractionMode = p.interactionMode ?? 'orchestrator_delegated';
        const isOrchestrator =
          p.isProtected ||
          interactionMode === 'orchestrator_hub' ||
          p.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
        const binding = bindingByAgent.get(p.agentCode);
        const featuredSkills = resolveFeaturedSkillsForDossier({
          isOrchestrator,
          featuredSkillCodes: ver?.featuredSkillCodes ?? null,
          boundSkillCodes: ver?.boundSkillCodes ?? null,
          pinnedSkillCodes: binding?.pinnedSkillCodes?.filter(code => binding.assignedSkillCodes?.includes(code)) ?? [],
          visibleSkillsByCode,
          maxCount: 3,
        });
        const delegationPrompt =
          interactionMode === 'orchestrator_delegated'
            ? p.delegationPrompt?.trim() || buildDefaultDelegationPrompt(p.agentCode, p.name)
            : null;
        const parsedEntry =
          interactionMode === 'dedicated_workspace'
            ? AgentWorkspaceEntrySchema.safeParse(p.workspaceEntry)
            : null;
        items.push({
          agentCode: p.agentCode,
          name: p.name,
          icon: p.icon,
          description: p.description,
          category: p.category,
          roleCategory: p.category,
          roleCategoryLabel: AGENT_ROLE_CATEGORY_LABELS[p.category],
          featuredSkills,
          accessDecision: access.decision,
          interactionMode,
          delegationPrompt,
          workspaceEntry: parsedEntry?.success ? parsedEntry.data : null,
        });
      }
      return { items };
    },

    /** 商家端 4 Tab 职业档案聚合详情（过滤 system_ops & 按租户行业过滤官方库，≤ 4 次 DB 往返） */
    async getAgentDossierForMerchant(
      ctx: TenantContext,
      agentCode: string,
    ): Promise<AgentDossierDto> {
      const planCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const [platformData, tenantData, planPolicy, visibleConnectors] = await Promise.all([
        withPlatformAdminTransaction(deps.db, async (tx) => {
          const [presets, platformSkills] = await Promise.all([
            agentPresetRepository.listPresetsPlatform(tx, { status: 'ACTIVE' }),
            agentSkillRepository.listPlatformSkillsPlatform(tx, {}),
          ]);
          const target = presets.find((p) => p.agentCode === agentCode) ?? null;
          const version =
            target && target.publishedVersion !== null
              ? await agentPresetRepository.findVersionPlatform(tx, agentCode, target.publishedVersion)
              : null;
          return { presets, target, version, platformSkills };
        }),
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [tenant, tenantSkills, binding, ownKbs, mountedKbIds, stores, trustRows] =
            await Promise.all([
              tenantRepository.findById(tx, ctx.tenantId),
              agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT' }),
              tenantAgentBindingRepository.findByAgentCode(tx, ctx.tenantId, agentCode),
              kbRepository.listByTenant(tx, ctx.tenantId, { status: 'ACTIVE' }),
              kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId),
              storeRepository.listByTenant(tx, ctx.tenantId),
              tenantAgentMemoryRepository.list(tx, ctx.tenantId, {
                category: 'PROGRESSIVE_TRUST',
              }),
            ]);
          return {
            industryCode: tenant?.industry ?? null,
            tenantSkills,
            binding,
            ownKbs,
            mountedKbIds,
            stores,
            trustRows,
          };
        }),
        loadPlanAgentAccessPolicy({ db: deps.db, planCode }),
        deps.connectorService.listVisibleConnectors(ctx),
      ]);

      const { target, version, presets, platformSkills } = platformData;
      if (!target || !version) {
        throw AppError.of({
          code: 'AGENT_PRESET_NOT_FOUND',
          httpStatus: 404,
          message: `数字员工 ${agentCode} 不存在或尚未发布`,
        });
      }

      const parsedIndustry = TenantIndustrySchema.safeParse(tenantData.industryCode);
      const platformKbs = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        kbRepository.listPlatformKbsForTenant(tx, PLATFORM_TENANT_ID, {
          tenantIndustry: parsedIndustry.success ? parsedIndustry.data : null,
          mountedKbIds: tenantData.mountedKbIds,
        }),
      );

      const ent = {
        canExecuteActiveAiTasks: true,
        allowTempHire: ctx.entitlements?.allowTempHire ?? false,
        enabledAgents: ctx.entitlements?.enabledAgents ?? planPolicy.enabledAgents,
        planCode,
        customEnabledAgentsOverride: ctx.entitlements?.customEnabledAgentsOverride,
      };
      const access = checkAgentAccess(ent, target.agentCode, planPolicy);
      const interactionMode: AgentInteractionMode = target.interactionMode ?? 'orchestrator_delegated';
      const isOrchestrator =
        target.isProtected ||
        interactionMode === 'orchestrator_hub' ||
        target.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;

      const visibleSkillsByCode = mergeVisibleSkillsForTenant(
        tenantData.tenantSkills,
        platformSkills,
        tenantData.industryCode,
      );
      const pinnedSet = new Set(tenantData.binding?.pinnedSkillCodes ?? []);
      const assignedSet = new Set(tenantData.binding?.assignedSkillCodes ?? []);

      const featuredSkills = resolveFeaturedSkillsForDossier({
        isOrchestrator,
        featuredSkillCodes: version.featuredSkillCodes ?? null,
        boundSkillCodes: version.boundSkillCodes ?? null,
        pinnedSkillCodes: tenantData.binding?.pinnedSkillCodes?.filter(code => assignedSet.has(code)) ?? [],
        visibleSkillsByCode,
        maxCount: 4,
      });

      // Tab 2 技能列表：与运行期 DbSkillCatalogAdapter 共享 isSkillVisibleToAgent 唯一真源（BR-06）
      const assignedList = tenantData.binding?.assignedSkillCodes ?? [];
      const masteredSkills = [...visibleSkillsByCode.values()].filter((s) =>
        isSkillVisibleToAgent(s, {
          isOrchestrator,
          agentCode: target.agentCode,
          boundSkillCodes: version.boundSkillCodes ?? null,
          tenantAssignedSkillCodes: assignedList,
        }),
      );
      const dossierSkills: DossierSkillItemDto[] = masteredSkills.map((s) => ({
        id: s.id,
        skillCode: s.skillCode,
        title: s.title,
        summary: s.summary,
        scope: s.scope,
        category: s.category,
        categoryLabel: SKILL_CATEGORY_LABELS[s.category],
        isPinned: pinnedSet.has(s.skillCode),
        hasSampleOutput: Boolean(s.sampleOutputContent),
        requiredConnectors: s.requiredConnectors ?? [],
      }));

      // Tab 2 知识库列表（已挂载平台库 + 租户可见自有库，店长过滤他店私域库）
      const storeNameMap = new Map(tenantData.stores.map((s) => [s.id, s.name]));
      const mountedSet = new Set<string>(tenantData.mountedKbIds);
      const boundKbIdList = isOrchestrator ? [] : (tenantData.binding?.boundKbIds ?? []);
      const boundKbSet = new Set(boundKbIdList);
      const kbPolicy = version.kbPolicy ?? DEFAULT_AGENT_KB_POLICY;

      const visibleOwnKbs = tenantData.ownKbs.filter(
        (kb) => ctx.role === 'tenant_owner' || kb.scope !== 'STORE_SCOPED' || kb.storeId === ctx.storeId,
      );
      const mountedPlatformKbs = platformKbs.filter((kb) => mountedSet.has(kb.id));
      const availableKbs: DossierKbItemDto[] = [...visibleOwnKbs, ...mountedPlatformKbs].map((kb) => {
        const isRecommendedByPolicy =
          kbPolicy.mode === 'ALL' ||
          (kbPolicy.mode === 'SCOPED' &&
            (kbPolicy.recommendedBizScopes.includes(kb.bizScope) ||
              kbPolicy.recommendedPlatformKbIds.includes(kb.id) ||
              (kb.scope === 'PLATFORM_SHARED' &&
                tenantData.industryCode !== null &&
                kb.industry === tenantData.industryCode)));
        return {
          id: kb.id,
          name: kb.name,
          scope: kb.scope,
          storeId: kb.storeId ?? null,
          storeName: kb.storeId ? (storeNameMap.get(kb.storeId) ?? null) : null,
          bizScope: kb.bizScope,
          bizScopeLabel: KB_BIZ_SCOPE_CATEGORY_LABELS[kb.bizScope],
          docCount: kb.docCount,
          isBound: boundKbSet.has(kb.id),
          isRecommendedByPolicy,
        };
      });
      const availableKbIdSet = new Set(availableKbs.map((kb) => kb.id));
      const visibleBoundKbIds = boundKbIdList.filter((id) => availableKbIdSet.has(id));

      const nativeAbilities = projectNativeAbilitiesForAgent({
        isOrchestrator,
        systemPackBindings: version.harnessPolicy?.systemPackBindings,
        allowedTools: version.allowedTools,
      });

      const externalTools = projectDossierExternalTools({
        agentCode: target.agentCode,
        isOrchestrator,
        industry: parsedIndustry.success ? parsedIndustry.data : null,
        planCode,
        policy: version.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY,
        boundConnectorIds: tenantData.binding?.boundConnectorIds ?? null,
        visibleConnectors,
      });

      const presetNameMap = new Map(presets.map((p) => [p.agentCode, p.name]));
      const collab = buildCollabSteps({ preset: target, version, isOrchestrator, presetNameMap });
      const { billingNote, hitlBoundaries } = buildTab4BoundariesAndBilling(version, access.decision);

      const canManageConfig = hasPermission(ctx.role, 'agent.config.manage');
      const progressiveTrustItems: DossierProgressiveTrustItemDto[] = tenantData.trustRows
        .filter((row) => row.agentCode === agentCode && row.trustState?.upgradedToAuto === true)
        .filter((row) => ctx.role === 'tenant_owner' || row.scope === 'TENANT' || row.storeId === ctx.storeId)
        .map((row) => {
          const canRevoke =
            canManageConfig &&
            (ctx.role === 'tenant_owner' ||
              (ctx.role === 'store_manager' && row.scope === 'STORE' && row.storeId === ctx.storeId));
          return {
            id: row.id,
            scope: row.scope === 'STORE' ? 'STORE' : 'TENANT',
            storeId: row.storeId ?? null,
            storeName: row.storeId ? (storeNameMap.get(row.storeId) ?? null) : null,
            actionType: row.memoryKey,
            actionLabel: formatHitlActionTypeLabel(row.memoryKey),
            consecutiveApprovedCount: row.trustState?.consecutiveApprovedCount ?? 0,
            upgradedAt: row.trustState?.upgradedAt ?? null,
            canRevoke,
          };
        });
      const delegationPrompt =
        interactionMode === 'orchestrator_delegated'
          ? target.delegationPrompt?.trim() || buildDefaultDelegationPrompt(target.agentCode, target.name)
          : null;
      const parsedEntry =
        interactionMode === 'dedicated_workspace'
          ? AgentWorkspaceEntrySchema.safeParse(target.workspaceEntry)
          : null;

      return {
        header: {
          agentCode: target.agentCode,
          name: target.name,
          icon: target.icon ?? null,
          description: target.description,
          roleCategory: target.category,
          roleCategoryLabel: AGENT_ROLE_CATEGORY_LABELS[target.category],
          interactionMode,
          accessDecision: access.decision,
          isOrchestrator,
          delegationPrompt,
          workspaceEntry: parsedEntry?.success ? parsedEntry.data : null,
        },
        tab1_capabilities: {
          featuredSkills: featuredSkills.map(card => {
            const skill = visibleSkillsByCode.get(card.skillCode);
            return { ...card, guide: skill?.preparation ?? {} };
          }),
        },
        tab2_skillsAndData: {
          nativeAbilities,
          skills: dossierSkills,
          kbPolicyMode: kbPolicy.mode,
          kbPolicySummary: buildKbPolicySummary(kbPolicy, isOrchestrator),
          isUsingExplicitKbBinding: !isOrchestrator && visibleBoundKbIds.length > 0,
          canAdjustKbBinding: !isOrchestrator && canManageConfig,
          boundKbIds: visibleBoundKbIds,
          availableKbs,
          canAdjustConnectorBinding: !isOrchestrator && canManageConfig,
          boundConnectorIds: externalTools.boundConnectorIds,
          tenantConnectors: externalTools.tenantConnectors,
          personalConnectors: externalTools.personalConnectors,
          recommendedTemplates: externalTools.recommendedTemplates,
        },
        tab3_collaboration: collab,
        tab4_permissionsAndBilling: {
          accessDecision: access.decision,
          billingNote,
          hitlBoundaries,
          progressiveTrustItems,
        },
      };
    },

    /** 商家端 Tab 2：更新单员工知识库绑定与/或团队共享外部工具三态绑定（总管家锁定禁止修改） */
    async updateAgentBindingForMerchant(
      ctx: TenantContext,
      agentCode: string,
      input: {
        readonly boundKbIds?: readonly string[];
        readonly boundConnectorIds?: readonly string[] | null;
      },
    ): Promise<{
      readonly agentCode: string;
      readonly boundKbIds?: readonly string[];
      readonly boundConnectorIds?: readonly string[] | null;
    }> {
      const preset = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentPresetRepository.findByCodePlatform(tx, agentCode),
      );
      if (!preset || preset.status !== 'ACTIVE') {
        throw AppError.of({
          code: 'AGENT_PRESET_NOT_FOUND',
          httpStatus: 404,
          message: `数字员工 ${agentCode} 不存在或未启用`,
        });
      }
      if (
        preset.isProtected ||
        preset.interactionMode === 'orchestrator_hub' ||
        preset.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE
      ) {
        throw AppError.of({
          code: 'AGENT_ORCHESTRATOR_LOCKED',
          httpStatus: 422,
          message: 'AI 经营总管家全局视野已锁定，不支持单独调整知识库或外部工具绑定',
        });
      }

      let resultBoundKbIds: string[] | undefined;
      let resultBoundConnectorIds: string[] | null | undefined;

      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (input.boundKbIds !== undefined) {
          const deduped = Array.from(new Set(input.boundKbIds));
          const isOwner = ctx.role === 'tenant_owner';
          const needsKbLookup = deduped.length > 0 || !isOwner;
          let otherStoreKbIdSet = new Set<string>();
          let preservedOtherStoreKbIds: string[] = [];

          if (needsKbLookup) {
            const [ownKbs, mountedKbIds, existingBinding] = await Promise.all([
              kbRepository.listByTenant(tx, ctx.tenantId, { status: 'ACTIVE' }),
              kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId),
              isOwner
                ? Promise.resolve(null)
                : tenantAgentBindingRepository.findByAgentCode(tx, ctx.tenantId, agentCode),
            ]);
            const allowedIds = new Set<string>(mountedKbIds);
            for (const kb of ownKbs) {
              if (isOwner || kb.scope !== 'STORE_SCOPED' || kb.storeId === ctx.storeId) {
                allowedIds.add(kb.id);
              } else {
                otherStoreKbIdSet.add(kb.id);
              }
            }
            if (deduped.length > 0) {
              const invalidIds = deduped.filter((id) => !allowedIds.has(id));
              if (invalidIds.length > 0) {
                throw AppError.forbidden('包含无权访问、未挂载或已停用的知识库，无法绑定');
              }
            }
            if (!isOwner && existingBinding) {
              preservedOtherStoreKbIds = existingBinding.boundKbIds.filter((id) =>
                otherStoreKbIdSet.has(id),
              );
            }
          }

          const mergedBoundKbIds = Array.from(new Set([...preservedOtherStoreKbIds, ...deduped]));
          const updated = await tenantAgentBindingRepository.upsertBoundKbIds(tx, ctx.tenantId, {
            agentCode,
            boundKbIds: mergedBoundKbIds,
            actorUserId: ctx.userId,
          });
          resultBoundKbIds = isOwner
            ? updated.boundKbIds
            : updated.boundKbIds.filter((id) => !otherStoreKbIdSet.has(id));
        }

        if (input.boundConnectorIds !== undefined) {
          if (input.boundConnectorIds !== null && input.boundConnectorIds.length > 0) {
            const dedupedConns = Array.from(new Set(input.boundConnectorIds));
            const tenantMarketConns = await capabilityConnectorRepository.listByTenant(tx, ctx.tenantId, {
              ownerScope: 'TENANT',
              visibility: 'MARKETPLACE',
            });
            const allowedConnIds = new Set(tenantMarketConns.map((c) => c.id));
            const invalidConnIds = dedupedConns.filter((id) => !allowedConnIds.has(id));
            if (invalidConnIds.length > 0) {
              throw AppError.forbidden('仅允许绑定本企业已创建的团队共享外部工具');
            }
          }
          const updated = await tenantAgentBindingRepository.upsertBoundConnectorIds(tx, ctx.tenantId, {
            agentCode,
            boundConnectorIds: input.boundConnectorIds,
            actorUserId: ctx.userId,
          });
          resultBoundConnectorIds = updated.boundConnectorIds ?? null;
        }
      });

      return {
        agentCode,
        ...(resultBoundKbIds !== undefined ? { boundKbIds: resultBoundKbIds } : {}),
        ...(resultBoundConnectorIds !== undefined ? { boundConnectorIds: resultBoundConnectorIds } : {}),
      };
    },

    /** 向后兼容包装：仅更新知识库绑定 */
    async updateAgentKbBindingForMerchant(
      ctx: TenantContext,
      agentCode: string,
      boundKbIds: readonly string[],
    ): Promise<{ readonly agentCode: string; readonly boundKbIds: readonly string[] }> {
      const res = await this.updateAgentBindingForMerchant(ctx, agentCode, { boundKbIds });
      return { agentCode, boundKbIds: res.boundKbIds ?? [] };
    },
  };
}

export type AgentDossierService = ReturnType<typeof createAgentDossierService>;
