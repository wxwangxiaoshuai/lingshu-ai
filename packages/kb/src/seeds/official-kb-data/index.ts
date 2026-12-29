import type { OfficialKbSeedSpec } from '../official-kb-types.js';
import { COMPLIANCE_REDLINES_KB } from './compliance-redlines.js';
import { IND_B2B_SERVICE_KB } from './ind-b2b-service.js';
import { IND_BEAUTY_HEALTH_KB } from './ind-beauty-health.js';
import { IND_CULTURE_TOURISM_KB } from './ind-culture-tourism.js';
import { IND_EDUCATION_KB } from './ind-education.js';
import { IND_GENERAL_KB } from './ind-general.js';
import { IND_HOME_SERVICE_KB } from './ind-home-service.js';
import { IND_LOCAL_FOOD_KB } from './ind-local-food.js';
import { IND_RETAIL_KB } from './ind-retail.js';
import { SCRM_SALES_PLAYBOOK_KB } from './scrm-sales-playbook.js';
import { VIRAL_GEO_GUIDE_KB } from './viral-geo-guide.js';

/** 11 个平台级官方知识库完整种子清单（3 跨行业通用底盘库 + 8 大一级行业官方知识包） */
export const OFFICIAL_KB_SEEDS: readonly OfficialKbSeedSpec[] = [
  COMPLIANCE_REDLINES_KB,
  SCRM_SALES_PLAYBOOK_KB,
  VIRAL_GEO_GUIDE_KB,
  IND_LOCAL_FOOD_KB,
  IND_BEAUTY_HEALTH_KB,
  IND_RETAIL_KB,
  IND_EDUCATION_KB,
  IND_HOME_SERVICE_KB,
  IND_CULTURE_TOURISM_KB,
  IND_B2B_SERVICE_KB,
  IND_GENERAL_KB,
];
