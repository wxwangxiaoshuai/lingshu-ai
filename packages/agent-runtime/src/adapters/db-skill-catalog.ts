import { z } from 'zod';
import {
  agentSkillRepository,
  withTenantTransaction,
  type AgentSkillRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  PLATFORM_TENANT_ID,
  type AgentSkillScope,
  type SkillCategory,
  type TenantContext,
} from '@lingshu/shared';
import type { ToolSpec } from '../core/types.js';
import type {
  SkillCatalogPort,
  SkillResolveOptions,
  TenantProfilePort,
} from '../ports/extension-ports.js';

export interface EffectiveAgentSkill {
  readonly id: string;
  readonly skillCode: string;
  readonly scope: AgentSkillScope;
  readonly category: SkillCategory;
  readonly title: string;
  readonly summary: string;
  readonly content: string;
  readonly requiredConnectors: readonly string[];
  readonly requiredTools: readonly string[];
  readonly requiredSystemPacks?: readonly string[];
  readonly locked: boolean;
}

function toEffectiveSkill(row: AgentSkillRow): EffectiveAgentSkill {
  return {
    id: row.id,
    skillCode: row.skillCode,
    scope: row.scope,
    category: row.category ?? 'general',
    title: row.title,
    summary: row.summary,
    content: row.content,
    requiredConnectors: Array.isArray(row.requiredConnectors) ? row.requiredConnectors : [],
    requiredTools: Array.isArray(row.requiredTools) ? row.requiredTools : [],
    requiredSystemPacks: Array.isArray(row.requiredSystemPacks) ? row.requiredSystemPacks : [],
    locked: row.locked,
  };
}

/**
 * 员工级技能白名单与 system_ops 隔离过滤纯函数（P0-2 / BR-10）：
 * 1. 非总管家一律过滤 category='system_ops' 系统操作技能；
 * 2. boundSkillCodes 为 null/undefined 时放行全部可见技能；
 * 3. boundSkillCodes 为数组时仅放行「官方白名单 ∪ 门店归属给该员工的私有技能」。
 */
export function filterSkillsForAgent(
  mergedSkills: readonly EffectiveAgentSkill[],
  opts?: SkillResolveOptions,
): EffectiveAgentSkill[] {
  const isOrchestrator = opts?.isOrchestrator === true;
  const visibilityFiltered = isOrchestrator
    ? [...mergedSkills]
    : mergedSkills.filter((s) => s.category !== 'system_ops');

  if (opts?.boundSkillCodes === null || opts?.boundSkillCodes === undefined) {
    return visibilityFiltered;
  }

  const allowedSet = new Set<string>([
    ...opts.boundSkillCodes,
    ...(opts.tenantAssignedSkillCodes ?? []),
  ]);
  return visibilityFiltered.filter((s) => allowedSet.has(s.skillCode));
}

/**
 * 三层 Skill 合并纯函数（TENANT > INDUSTRY > PLATFORM，受 PLATFORM locked=true 保护）：
 * - 按 skillCode ASCII 升序稳定输出，保障层 2 Prompt Cache 字节级稳定。
 */
export function resolveEffectiveSkills(input: {
  readonly platformSkills: readonly AgentSkillRow[];
  readonly industrySkills: readonly AgentSkillRow[];
  readonly tenantSkills: readonly AgentSkillRow[];
  readonly boundSkillCodes?: readonly string[] | null;
  readonly tenantAssignedSkillCodes?: readonly string[];
  readonly isOrchestrator?: boolean;
}): EffectiveAgentSkill[] {
  const lockedCodes = new Set<string>();
  const merged = new Map<string, EffectiveAgentSkill>();

  for (const row of input.platformSkills) {
    if (!row.enabled || row.deletedAt) continue;
    if (row.locked) lockedCodes.add(row.skillCode);
    merged.set(row.skillCode, toEffectiveSkill(row));
  }
  for (const row of input.industrySkills) {
    if (!row.enabled || row.deletedAt || lockedCodes.has(row.skillCode)) continue;
    merged.set(row.skillCode, toEffectiveSkill(row));
  }
  for (const row of input.tenantSkills) {
    if (!row.enabled || row.deletedAt || lockedCodes.has(row.skillCode)) continue;
    merged.set(row.skillCode, toEffectiveSkill(row));
  }

  const filtered = filterSkillsForAgent([...merged.values()], {
    boundSkillCodes: input.boundSkillCodes,
    tenantAssignedSkillCodes: input.tenantAssignedSkillCodes,
    isOrchestrator: input.isOrchestrator,
  });
  return filtered.sort((a, b) => (a.skillCode < b.skillCode ? -1 : a.skillCode > b.skillCode ? 1 : 0));
}

export interface DbSkillCatalogAdapter extends SkillCatalogPort {
  resolveForTenant(
    ctx: TenantContext,
    opts?: SkillResolveOptions,
  ): Promise<EffectiveAgentSkill[]>;
  loadSkillContent(
    ctx: TenantContext,
    skillCode: string,
    opts?: SkillResolveOptions,
  ): Promise<EffectiveAgentSkill | null>;
}

/** 双事务强隔离查询（PLATFORM_TENANT_ID + ctx.tenantId）并合并三层 Skill */
export function createDbSkillCatalogAdapter(deps: {
  readonly db: LingShuDb;
  readonly tenantProfile?: TenantProfilePort;
}): DbSkillCatalogAdapter {
  async function resolveForTenant(
    ctx: TenantContext,
    opts?: SkillResolveOptions,
  ): Promise<EffectiveAgentSkill[]> {
    const [platformAll, tenantAll, profile] = await Promise.all([
      withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, { enabledOnly: true }),
      ),
      ctx.tenantId === PLATFORM_TENANT_ID
        ? Promise.resolve<AgentSkillRow[]>([])
        : withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT', enabledOnly: true }),
          ),
      deps.tenantProfile ? deps.tenantProfile.getProfile(ctx.tenantId, ctx.storeId) : Promise.resolve(null),
    ]);

    const industryCode = profile?.industry?.trim() || null;
    const platformSkills = platformAll.filter((r) => r.scope === 'PLATFORM');
    const industrySkills = industryCode
      ? platformAll.filter((r) => r.scope === 'INDUSTRY' && r.industryCode === industryCode)
      : [];

    return resolveEffectiveSkills({
      platformSkills,
      industrySkills,
      tenantSkills: tenantAll,
      boundSkillCodes: opts?.boundSkillCodes,
      tenantAssignedSkillCodes: opts?.tenantAssignedSkillCodes,
      isOrchestrator: opts?.isOrchestrator,
    });
  }

  return {
    resolveForTenant,

    async buildCatalogSummary(ctx, _agentCode, opts) {
      const skills = await resolveForTenant(ctx, opts);
      if (skills.length === 0) return undefined;
      const lines = ['[可用方法论技能目录（按需调用 skill_load 加载完整正文）]'];
      for (const s of skills) {
        lines.push(`- ${s.skillCode} | ${s.title} | ${s.summary}`);
      }
      return lines.join('\n');
    },

    async loadSkillContent(ctx, skillCode, opts) {
      const skills = await resolveForTenant(ctx, opts);
      return skills.find((s) => s.skillCode === skillCode) ?? null;
    },
  };
}

/** 构造按当前 Run 作用域绑定的 skill_load 工具（强制受白名单与 system_ops 约束，模型无法越权加载） */
export function createScopedSkillLoadTool(
  skillCatalog: Pick<SkillCatalogPort, 'loadSkillContent'>,
  opts?: SkillResolveOptions,
): ToolSpec {
  return {
    name: 'skill_load',
    description: '按需加载指定 skillCode 的完整方法论技能正文（先从层 2 技能目录中选择需要的 skillCode）。',
    parameters: z.object({
      skillCode: z.string().trim().min(1, 'skillCode 不能为空').max(64),
    }),
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 8_000,
    retryable: true,
    async execute(ctx, args) {
      const skill = skillCatalog.loadSkillContent
        ? await skillCatalog.loadSkillContent(ctx, args.skillCode, opts)
        : null;
      if (!skill) {
        return {
          ok: false,
          errorCode: 'AGENT_SKILL_NOT_FOUND',
          message: `未找到可用技能或当前员工无权加载该技能：${args.skillCode}`,
        };
      }
      return {
        ok: true,
        skillCode: skill.skillCode,
        scope: skill.scope,
        title: skill.title,
        content: skill.content,
        requiredConnectors: skill.requiredConnectors,
        requiredTools: skill.requiredTools,
        ...(skill.requiredSystemPacks && skill.requiredSystemPacks.length > 0
          ? { requiredSystemPacks: skill.requiredSystemPacks }
          : {}),
      };
    },
  };
}

/** 内置按需披露工具：skill_load（静态注册默认实例，运行期由 engine-prepare 按员工作用域覆写） */
export function createSkillLoadTool(skillCatalog: DbSkillCatalogAdapter): ToolSpec {
  return createScopedSkillLoadTool(skillCatalog);
}
