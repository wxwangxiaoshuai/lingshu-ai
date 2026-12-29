import type { OfficialIndustrySkillSeedSpec } from './types.js';
import { B2B_SERVICE_INDUSTRY_SKILLS } from './b2b-service.skills.js';
import { BEAUTY_HEALTH_INDUSTRY_SKILLS } from './beauty-health.skills.js';
import { CULTURE_TOURISM_INDUSTRY_SKILLS } from './culture-tourism.skills.js';
import { EDUCATION_INDUSTRY_SKILLS } from './education.skills.js';
import { GENERAL_INDUSTRY_SKILLS } from './general.skills.js';
import { HOME_SERVICE_INDUSTRY_SKILLS } from './home-service.skills.js';
import { LOCAL_FOOD_INDUSTRY_SKILLS } from './local-food.skills.js';
import { RETAIL_INDUSTRY_SKILLS } from './retail.skills.js';

export type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 八大一级行业 × 3 王牌 SOP = 24 个 INDUSTRY 层行业精选技能种子清单 */
export const OFFICIAL_INDUSTRY_SKILL_SEEDS: readonly OfficialIndustrySkillSeedSpec[] = [
  ...LOCAL_FOOD_INDUSTRY_SKILLS,
  ...BEAUTY_HEALTH_INDUSTRY_SKILLS,
  ...RETAIL_INDUSTRY_SKILLS,
  ...EDUCATION_INDUSTRY_SKILLS,
  ...HOME_SERVICE_INDUSTRY_SKILLS,
  ...CULTURE_TOURISM_INDUSTRY_SKILLS,
  ...B2B_SERVICE_INDUSTRY_SKILLS,
  ...GENERAL_INDUSTRY_SKILLS,
];
