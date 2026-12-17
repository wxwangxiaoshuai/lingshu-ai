import { z } from 'zod';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  kbDocumentRepository,
  kbRepository,
  storeRepository,
  userRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  hasPermission,
  type SystemCapabilityPackCode,
  type TenantContext,
} from '@lingshu/shared';
import type {
  DbSkillCatalogAdapter,
  SystemCapabilityPack,
  ToolSpec,
} from '@lingshu/agent-runtime';

const OVERVIEW_DIMENSION_SCHEMA = z.enum(['billing', 'kb', 'capabilities', 'org', 'desktop']);

const SYS_OVERVIEW_SNAPSHOT_PARAMS = z.object({
  dimensions: z.array(OVERVIEW_DIMENSION_SCHEMA).min(1).max(5).default(['kb', 'org']),
});

export interface SysOverviewPackDeps {
  readonly db: LingShuDb;
  readonly creditQueryPort?: CreditQueryPort;
  readonly skillCatalog?: DbSkillCatalogAdapter;
}

async function queryKbOverview(db: LingShuDb, ctx: TenantContext) {
  return withTenantTransaction(db, ctx.tenantId, async (tx) => {
    const kbs = await kbRepository.listByTenant(tx, ctx.tenantId, { status: 'ACTIVE' });
    const visibleKbs = kbs.filter((kb) => {
      if (ctx.role === 'tenant_owner') return true;
      if (kb.scope === 'TENANT_GLOBAL') return true;
      return Boolean(ctx.storeId && kb.storeId === ctx.storeId);
    });
    const failedDocs: Array<{ readonly kbName: string; readonly docId: string; readonly title: string }> = [];
    for (const kb of visibleKbs.slice(0, 10)) {
      const docs = await kbDocumentRepository.listDocuments(tx, ctx.tenantId, kb.id as never, {
        status: 'FAILED',
        page: 1,
        pageSize: 5,
      });
      for (const doc of docs.items) {
        failedDocs.push({ kbName: kb.name, docId: doc.id, title: doc.title });
      }
    }
    return {
      totalKbs: visibleKbs.length,
      kbs: visibleKbs.slice(0, 10).map((kb) => ({
        kbId: kb.id,
        name: kb.name,
        scope: kb.scope,
        docCount: kb.docCount,
      })),
      failedDocCount: failedDocs.length,
      failedDocs: failedDocs.slice(0, 10),
    };
  });
}

async function queryOrgOverview(db: LingShuDb, ctx: TenantContext) {
  return withTenantTransaction(db, ctx.tenantId, async (tx) => {
    const stores = await storeRepository.listActiveByTenant(tx, ctx.tenantId);
    const visibleStores =
      ctx.role === 'tenant_owner'
        ? stores
        : stores.filter((s) => s.id === ctx.storeId);
    const canViewTeam = hasPermission(ctx.role, 'team.manage');
    const members = canViewTeam ? await userRepository.listByTenant(tx, ctx.tenantId) : [];
    return {
      storeTopology: stores.length <= 1 ? 'SINGLE_STORE' : 'MULTI_STORE',
      visibleStoreCount: visibleStores.length,
      stores: visibleStores.map((s) => ({ storeId: s.id, name: s.name })),
      ...(canViewTeam
        ? {
            memberCount: members.length,
            members: members.slice(0, 20).map((m) => ({
              userId: m.id,
              displayName: m.displayName || m.mobile,
              role: m.role,
            })),
          }
        : { memberSummary: '当前账号无权查看企业全员通讯录' }),
    };
  });
}

/** 全域只读自省能力包（preload=true，L0 只读，子维度严格按权限裁剪） */
export function createSysOverviewPack(deps: SysOverviewPackDeps): SystemCapabilityPack {
  const snapshotTool: ToolSpec<typeof SYS_OVERVIEW_SNAPSHOT_PARAMS> = {
    name: 'sys_overview_snapshot',
    displayName: '查询企业经营与系统概况',
    description:
      '只读查询当前企业的积分健康态、知识库概况、可用技能、门店组织或桌面端在线状态。各子维度自动按当前账号权限裁剪。',
    parameters: SYS_OVERVIEW_SNAPSHOT_PARAMS,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 10_000,
    retryable: true,
    async execute(ctx, args) {
      const dims = new Set(args.dimensions);
      const result: Record<string, unknown> = { ok: true };

      if (dims.has('billing')) {
        if (!hasPermission(ctx.role, 'billing.view')) {
          result.billing = { omitted: true, reason: '当前账号无权查看积分与账单信息' };
        } else if (deps.creditQueryPort) {
          const summary = await deps.creditQueryPort.getAccountSummary(ctx).catch(() => null);
          result.billing = summary
            ? {
                availablePoints: summary.availablePoints,
                frozenPoints: summary.heldPoints,
                healthLabel:
                  summary.availablePoints <= 0
                    ? '已耗尽'
                    : summary.availablePoints < 200
                      ? '偏低'
                      : '充足',
              }
            : { status: 'NOT_CONNECTED_YET', label: '数据接入中' };
        } else {
          result.billing = { status: 'NOT_CONNECTED_YET', label: '数据接入中' };
        }
      }

      if (dims.has('kb')) {
        result.kb = await queryKbOverview(deps.db, ctx);
      }

      if (dims.has('capabilities')) {
        const skills = deps.skillCatalog
          ? await deps.skillCatalog.resolveForTenant(ctx, { isOrchestrator: true }).catch(() => [])
          : [];
        result.capabilities = {
          skillCount: skills.length,
          skills: skills.slice(0, 15).map((s) => ({
            skillCode: s.skillCode,
            title: s.title,
            category: s.category,
          })),
        };
      }

      if (dims.has('org')) {
        result.org = await queryOrgOverview(deps.db, ctx);
      }

      if (dims.has('desktop')) {
        result.desktop = { status: 'NOT_CONNECTED_YET', label: '数据接入中' };
      }

      return result;
    },
  };

  return {
    packCode: 'sys_overview' satisfies SystemCapabilityPackCode,
    displayName: '全域只读自省',
    description: '按权限查询知识库概况、门店组织、可用技能与积分健康态',
    executionMode: 'sync',
    preload: true,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    usageGuide: '回答企业现状、知识库失败文档、门店概况或积分余额时优先调用 sys_overview_snapshot，严禁编造数据。',
    tools: [snapshotTool],
  };
}
