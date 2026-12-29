import type { SkillCategory, SystemCapabilityPackCode, TenantIndustry } from '@lingshu/shared';

/** 行业精选技能（INDUSTRY 层）种子定义 */
export interface OfficialIndustrySkillSeedSpec {
  readonly industryCode: TenantIndustry;
  readonly skillCode: string;
  readonly category: SkillCategory;
  readonly title: string;
  readonly summary: string;
  readonly content: string;
  readonly sampleOutputTitle: string;
  readonly sampleOutputContent: string;
  readonly starterPrompt: string;
  readonly targetAgentCodes: readonly string[];
  readonly requiredSystemPacks: readonly SystemCapabilityPackCode[];
  readonly requiredTools?: readonly string[];
}
