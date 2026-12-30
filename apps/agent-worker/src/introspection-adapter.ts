import { checkAgentAccess } from '@lingshu/billing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  hitlApprovalRepository,
  kbDocumentRepository,
  kbRepository,
  storeRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type KnowledgeBaseRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  OFFICIAL_AI_AGENT_CATALOG,
  PLATFORM_TENANT_ID,
  hasPermission,
  type KbId,
  type TenantContext,
  type UserRole,
} from '@lingshu/shared';
import {
  KB_ROSTER_MAX_ITEMS,
  evaluateCanDecideApproval,
  type KbRosterItem,
  type KbRosterPort,
  type OrchestratorIntrospectionPort,
} from '@lingshu/agent-runtime';
import { loadPlanAgentAccessPolicy, type CatalogPricingCachePort } from '@lingshu/core-domains/catalog-pricing';
import { canActorWriteKb } from './system-packs/sys-kb.helpers.js';

const ROLE_LABELS: Readonly<Record<UserRole, { readonly label: string; readonly summary: string }>> = {
  tenant_owner: { label: '企业老板', summary: '全租户管理、审批拍板、知识库与账单权限' },
  store_manager: { label: '门店主管/店长', summary: '本店经营、发布审批、本店知识库与积分查看权限' },
  store_operator: { label: '门店执行专员', summary: '日常对话与线索跟进，无财务/删改/代批权限' },
  platform_admin: { label: '平台管理员', summary: '平台控制面权限' },
};

/** 创建 Worker 侧动静分离全局自省适配器（FR-02） */
export function createWorkerIntrospectionPort(deps: {
  readonly db: LingShuDb;
  readonly cache?: Pick<CatalogPricingCachePort, 'getActiveSkus' | 'setActiveSkus'>;
  readonly creditQueryPort?: CreditQueryPort;
}): OrchestratorIntrospectionPort {
  return {
    async collect(ctx: TenantContext) {
      const planCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const canViewBilling = hasPermission(ctx.role, 'billing.view');
      const canManageKb = hasPermission(ctx.role, 'kb.manage');
      const canApprove =
        hasPermission(ctx.role, 'content.publish') || hasPermission(ctx.role, 'lead.handoff');

      const [stores, planPolicy, pendingApprovals, creditSummary, failedKbDocCount] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          storeRepository.listActiveByTenant(tx, ctx.tenantId),
        ).catch(() => []),
        loadPlanAgentAccessPolicy({ db: deps.db, cache: deps.cache, planCode }),
        canApprove
          ? withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              hitlApprovalRepository.listActivePendingForCount(tx, ctx.tenantId, {
                ...(ctx.role !== 'tenant_owner' && ctx.storeId ? { storeId: ctx.storeId } : {}),
              }),
            ).catch(() => [])
          : Promise.resolve([]),
        canViewBilling && deps.creditQueryPort
          ? deps.creditQueryPort.getAccountSummary(ctx).catch(() => null)
          : Promise.resolve(null),
        canManageKb
          ? withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
              const kbs = await kbRepository.listByTenant(tx, ctx.tenantId, { status: 'ACTIVE' });
              let failed = 0;
              for (const kb of kbs.slice(0, 10)) {
                if (!canActorWriteKb(ctx, kb)) continue;
                const docs = await kbDocumentRepository.listDocuments(tx, ctx.tenantId, kb.id as KbId, {
                  status: 'FAILED',
                  page: 1,
                  pageSize: 10,
                });
                failed += docs.total;
              }
              return failed;
            }).catch(() => 0)
          : Promise.resolve(undefined),
      ]);

      const currentStore = ctx.storeId ? stores.find((s) => s.id === ctx.storeId) : undefined;
      const roleMeta = ROLE_LABELS[ctx.role] ?? { label: ctx.role, summary: '' };

      const teamRosterLines: string[] = [];
      for (const [code, meta] of Object.entries(OFFICIAL_AI_AGENT_CATALOG)) {
        if (code === 'orchestrator') continue;
        const access = checkAgentAccess(
          {
            canExecuteActiveAiTasks: ctx.entitlements?.canExecuteActiveAiTasks ?? true,
            allowTempHire: ctx.entitlements?.allowTempHire ?? false,
            enabledAgents: ctx.entitlements?.enabledAgents ?? [],
            planCode,
            customEnabledAgentsOverride: ctx.entitlements?.customEnabledAgentsOverride,
          },
          code,
          planPolicy,
        );
        teamRosterLines.push(`${meta.name}(${access.decision})`);
      }

      const nowMs = Date.now();
      const actionablePendingCount = canApprove
        ? pendingApprovals.filter((a) => evaluateCanDecideApproval(ctx, a, nowMs).canDecide).length
        : undefined;

      const creditHealthLabel: '充足' | '偏低' | '已耗尽' | undefined =
        canViewBilling && creditSummary
          ? creditSummary.availablePoints <= 0
            ? '已耗尽'
            : creditSummary.availablePoints < 200
              ? '偏低'
              : '充足'
          : undefined;

      return {
        staticContext: {
          roleLabel: roleMeta.label,
          permissionSummary: roleMeta.summary,
          storeTopology: stores.length <= 1 ? 'SINGLE_STORE' : 'MULTI_STORE',
          ...(currentStore ? { currentStoreName: currentStore.name } : {}),
          planCode,
          teamRosterLines,
        },
        dynamicPulse: {
          ...(actionablePendingCount !== undefined ? { pendingApprovalCount: actionablePendingCount } : {}),
          ...(failedKbDocCount !== undefined ? { failedKbDocCount } : {}),
          ...(creditHealthLabel ? { creditHealthLabel } : {}),
        },
      };
    },
  };
}

/** 创建全员可用知识库花名册适配器（零改表，直接投影自 knowledge_bases 现有字段，FR-03） */
export function createWorkerKbRosterPort(deps: { readonly db: LingShuDb }): KbRosterPort {
  return {
    async listAuthorizedKbs(ctx, kbScope, isOrchestrator) {
      const { ownKbs, mountedPlatformIds } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const own = await kbRepository.listByTenant(tx, ctx.tenantId, {
          status: 'ACTIVE',
          ...(kbScope.mode === 'EXPLICIT_IDS' ? { kbIds: kbScope.kbIds as readonly KbId[] } : {}),
          ...(kbScope.mode === 'SCOPED' && kbScope.bizScopes.length > 0 ? { bizScopes: kbScope.bizScopes } : {}),
        });
        const mounted = await kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId);
        return { ownKbs: own, mountedPlatformIds: mounted };
      });

      const visibleOwn =
        kbScope.mode === 'SCOPED' && kbScope.bizScopes.length === 0
          ? []
          : ownKbs.filter((kb) => {
              if (ctx.role === 'tenant_owner') return true;
              if (kb.scope === 'TENANT_GLOBAL') return true;
              return Boolean(ctx.storeId && kb.storeId === ctx.storeId);
            });

      let visiblePlatform: KnowledgeBaseRow[] = [];
      if (mountedPlatformIds.length > 0) {
        const platformRows = await withPlatformAdminTransaction(deps.db, (ptx) =>
          kbRepository.listPlatformKbsForTenant(ptx, PLATFORM_TENANT_ID, {
            tenantIndustry: null,
            mountedKbIds: mountedPlatformIds,
          }),
        ).catch(() => []);
        visiblePlatform = platformRows.filter((kb) => {
          if (kbScope.mode === 'EXPLICIT_IDS') return kbScope.kbIds.includes(kb.id);
          if (kbScope.mode === 'SCOPED') {
            return (
              kbScope.platformKbIds.includes(kb.id) ||
              (kbScope.bizScopes.length > 0 && kbScope.bizScopes.includes(kb.bizScope))
            );
          }
          return true;
        });
      }

      const combined = [...visibleOwn, ...visiblePlatform].sort((a, b) => {
        if (b.docCount !== a.docCount) return b.docCount - a.docCount;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

      const items: KbRosterItem[] = combined.slice(0, KB_ROSTER_MAX_ITEMS).map((kb) => ({
        id: kb.id,
        name: kb.name,
        bizScope: kb.bizScope,
        description: kb.description ?? null,
        docCount: kb.docCount,
        scope: kb.scope,
        storeId: kb.storeId ?? null,
        ...(isOrchestrator ? { canWrite: canActorWriteKb(ctx, kb) } : {}),
      }));

      return { items, totalCount: combined.length };
    },
  };
}
