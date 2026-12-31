/**
 * 三层技能生效合并唯一真源（SSOT）：
 * - 统一供 agent-skill.service、agent-dossier.helpers 与 agent-runtime/db-skill-catalog 复用
 * - 语义不变量：
 *   1. 仅 enabled === true 的技能参与生效覆写；停用态 TENANT 技能绝不遮蔽启用态官方技能
 *   2. 仅启用态 PLATFORM 技能的 locked === true 阻止下层覆写（INDUSTRY/TENANT 的 locked 不生效）
 *   3. INDUSTRY 技能严格要求租户 industryCode 非空且完全相等，不匹配空行业租户
 *   4. 优先级：TENANT > INDUSTRY > PLATFORM（受 locked PLATFORM 保护）
 */

export interface SkillResolvableLike {
  readonly scope: 'PLATFORM' | 'INDUSTRY' | 'TENANT';
  readonly skillCode: string;
  readonly industryCode?: string | null;
  readonly enabled: boolean;
  readonly locked?: boolean;
}

export interface ResolveEffectiveSkillsInput<T extends SkillResolvableLike> {
  readonly platformSkills: readonly T[];
  readonly industrySkills: readonly T[];
  readonly tenantSkills: readonly T[];
  readonly industryCode?: string | null;
}

export function resolveEffectiveSkills<T extends SkillResolvableLike>(
  input: ResolveEffectiveSkillsInput<T>,
): T[] {
  const merged = new Map<string, T>();
  const lockedPlatformCodes = new Set<string>();

  for (const skill of input.platformSkills) {
    if (!skill.enabled) continue;
    merged.set(skill.skillCode, skill);
    if (skill.locked) lockedPlatformCodes.add(skill.skillCode);
  }

  const normalizedIndustry = input.industryCode?.trim() || null;
  if (normalizedIndustry) {
    for (const skill of input.industrySkills) {
      if (!skill.enabled) continue;
      if (!skill.industryCode || skill.industryCode !== normalizedIndustry) continue;
      if (lockedPlatformCodes.has(skill.skillCode)) continue;
      merged.set(skill.skillCode, skill);
    }
  }

  for (const skill of input.tenantSkills) {
    if (!skill.enabled) continue;
    if (lockedPlatformCodes.has(skill.skillCode)) continue;
    merged.set(skill.skillCode, skill);
  }

  return Array.from(merged.values());
}
