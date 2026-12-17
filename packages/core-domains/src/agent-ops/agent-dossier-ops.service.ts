import {
  agentPresetRepository,
  agentSkillRepository,
  kbRepository,
  tenantAgentBindingRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  type TenantContext,
} from '@lingshu/shared';
import type { AgentOpsConnectorQueryPort } from './ports.js';

export interface AgentDossierSummaryItem {
  readonly agentCode: string;
  readonly name: string;
  readonly description: string;
  readonly isOrchestrator: boolean;
  readonly boundKbs: readonly { readonly id: string; readonly name: string }[];
  readonly assignedSkillCodes: readonly string[];
  readonly pinnedSkillCodes: readonly string[];
  readonly assignedSkillTitles: readonly string[];
  readonly pinnedSkillTitles: readonly string[];
}

/** 跨进程共享的数字员工档案摘要与知识库绑定写入服务（零依赖 agent-runtime / capability-hub） */
export function createAgentDossierOpsService(deps: {
  readonly db: LingShuDb;
  readonly connectorQueryPort?: AgentOpsConnectorQueryPort;
}) {
  return {
    /** 列出商家端可见数字员工名录与当前绑定/技能摘要（供总管家 sys_agent_list_dossier 复用） */
    async listDossierSummaries(
      ctx: TenantContext,
      filter?: { readonly agentCode?: string },
    ): Promise<{
      readonly items: readonly AgentDossierSummaryItem[];
      readonly connectors?: readonly {
        readonly id: string;
        readonly code: string;
        readonly name: string;
        readonly authMode: string;
        readonly authScope: string;
        readonly authorized: boolean;
      }[];
    }> {
      const [presets, tenantData, connectors] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          agentPresetRepository.listPresetsPlatform(tx, { status: 'ACTIVE' }),
        ),
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [bindings, ownKbs, tenantSkills] = await Promise.all([
            tenantAgentBindingRepository.listByTenant(tx, ctx.tenantId),
            kbRepository.listByTenant(tx, ctx.tenantId, { status: 'ACTIVE' }),
            agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT' }),
          ]);
          return { bindings, ownKbs, tenantSkills };
        }),
        deps.connectorQueryPort ? deps.connectorQueryPort.listConnectorsSummary(ctx) : Promise.resolve(undefined),
      ]);

      const bindingByAgent = new Map(tenantData.bindings.map((b) => [b.agentCode, b]));
      const kbNameById = new Map(tenantData.ownKbs.map((k) => [k.id, k.name]));
      const skillTitleByCode = new Map(tenantData.tenantSkills.map((s) => [s.skillCode, s.title]));

      const targetPresets = presets.filter((p) => {
        if (p.publishedVersion === null) return false;
        if (filter?.agentCode) return p.agentCode === filter.agentCode;
        return true;
      });

      const items: AgentDossierSummaryItem[] = targetPresets.map((p) => {
        const isOrchestrator =
          p.isProtected ||
          p.interactionMode === 'orchestrator_hub' ||
          p.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
        const binding = bindingByAgent.get(p.agentCode);
        const boundKbIds = binding?.boundKbIds ?? [];
        const assignedSkillCodes = binding?.assignedSkillCodes ?? [];
        const pinnedSkillCodes = binding?.pinnedSkillCodes ?? [];
        return {
          agentCode: p.agentCode,
          name: p.name,
          description: p.description,
          isOrchestrator,
          boundKbs: boundKbIds.map((id) => ({ id, name: kbNameById.get(id) ?? id })),
          assignedSkillCodes,
          pinnedSkillCodes,
          assignedSkillTitles: assignedSkillCodes.map((c) => skillTitleByCode.get(c) ?? c),
          pinnedSkillTitles: pinnedSkillCodes.map((c) => skillTitleByCode.get(c) ?? c),
        };
      });

      return { items, connectors };
    },

    /** 更新单员工精准知识库绑定（多店店长自动保留他店私域绑定；总管家锁定禁止修改） */
    async updateAgentKbBindingForMerchant(
      ctx: TenantContext,
      agentCode: string,
      boundKbIds: readonly string[],
    ): Promise<{ readonly agentCode: string; readonly boundKbIds: readonly string[] }> {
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
          message: 'AI 经营总管家全局视野已锁定，不支持单独调整知识库绑定',
        });
      }

      const deduped = Array.from(new Set(boundKbIds));
      const resultBoundKbIds = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const isOwner = ctx.role === 'tenant_owner';
        const needsKbLookup = deduped.length > 0 || !isOwner;
        const otherStoreKbIdSet = new Set<string>();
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
        return isOwner
          ? updated.boundKbIds
          : updated.boundKbIds.filter((id) => !otherStoreKbIdSet.has(id));
      });

      return { agentCode, boundKbIds: resultBoundKbIds };
    },
  };
}

export type AgentDossierOpsService = ReturnType<typeof createAgentDossierOpsService>;
