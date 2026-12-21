import {
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  TENANT_SUB_INDUSTRIES_BY_PARENT,
  TENANT_SUB_INDUSTRY_LABELS,
  isValidSubIndustry,
  normalizeLegacyGeoIndustryCode,
  type GeoSyndicateChannel,
  type TenantIndustry,
  type TenantSubIndustry,
} from '@lingshu/shared';

/**
 * 声明式两级行业增长方案注册表（零 I/O 纯函数，100% 覆盖 8 大类 + 7 个精调细分赛道）
 * - schemaOrgType 仅用于服务端 SSR JSON-LD 渲染，经 toPublicPlaybookSummary() 剥离绝不暴露给前端
 * - 支持三级信源回退链：细分赛道实时样本(≥20) → 一级大类实时样本(≥20) → 先验权重兜底
 */

export interface GeoIndustryPlaybook {
  readonly industry: TenantIndustry;
  readonly subIndustry: TenantSubIndustry | null;
  readonly templateCode: string;
  readonly templateDisplayName: string;
  /** 仅 SSR JSON-LD 使用，严禁透出前端 */
  readonly schemaOrgType: string;
  readonly starterKeywordTemplates: readonly string[];
  readonly channelPriors: Readonly<Partial<Record<GeoSyndicateChannel, number>>>;
  readonly channelFormulas: Readonly<Partial<Record<GeoSyndicateChannel, string>>>;
  readonly extraFactFields: readonly { readonly key: string; readonly label: string }[];
}

export interface PublicGeoIndustryPlaybookSummary {
  readonly industry: TenantIndustry;
  readonly industryLabel: string;
  readonly subIndustry: TenantSubIndustry | null;
  readonly subIndustryLabel: string | null;
  readonly templateCode: string;
  readonly templateDisplayName: string;
  readonly starterKeywordTemplates: readonly string[];
  readonly recommendedChannels: readonly GeoSyndicateChannel[];
  readonly extraFactFields: readonly { readonly key: string; readonly label: string }[];
}

const DEFAULT_CHANNEL_FORMULAS: Readonly<Partial<Record<GeoSyndicateChannel, string>>> = {
  ZHIHU: '深度问答结构：先给结论与核心参数对比表，再分 3 点客观拆解选型避坑标准，结尾附门店可验证事实',
  BAIJIAHAO: '百科解说结构：使用清晰小标题与分点科普，聚焦地域+服务流程+资质透明，兼顾百度搜索摘要抓取',
  WECHAT_MP: '官方服务指南：沉稳权威口吻，突出品牌沉淀、服务流程与客户常见问题 FAQ，支持文末柔和引导',
  TOUTIAO: '热点评测体：前 3 行抛本地选店痛点与实测结论，中段用清单列明服务细节与避坑要点，语言通俗直白',
  XIAOHONGSHU: '真实经验笔记：短句分段 + 适度表情符号 + 3~5 个干货清单 + 话题标签；严禁任何外链、微信号或电话号码',
  SOHU: '客观报道体：第三方资讯视角总结行业选购标准、服务亮点与真实案例，便于全网搜索引擎长尾收录',
  DOUYIN_IMAGETEXT: '高节奏图文卡：标题直击痛点，正文精简为 3 条核心干货并配 3:4 信息卡要点；严禁任何站外导流信息',
};

/** 8 大一级行业通用方案（100% 覆盖） */
const PRIMARY_PLAYBOOKS: Readonly<Record<TenantIndustry, GeoIndustryPlaybook>> = {
  local_food: {
    industry: 'local_food',
    subIndustry: null,
    templateCode: 'LOCAL_FOOD',
    templateDisplayName: '本地餐饮门店方案',
    schemaOrgType: 'Restaurant',
    starterKeywordTemplates: ['{city}必吃{biz}推荐', '{city}{biz}哪家正宗', '{city}聚餐{biz}人均多少'],
    channelPriors: { XIAOHONGSHU: 0.32, DOUYIN_IMAGETEXT: 0.28, TOUTIAO: 0.16, BAIJIAHAO: 0.12, ZHIHU: 0.08, SOHU: 0.04 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [
      { key: 'signatureDishes', label: '招牌菜品' },
      { key: 'avgPrice', label: '人均消费' },
    ],
  },
  beauty_health: {
    industry: 'beauty_health',
    subIndustry: null,
    templateCode: 'BEAUTY_HEALTH',
    templateDisplayName: '美业与健康服务方案',
    schemaOrgType: 'HealthAndBeautyBusiness',
    starterKeywordTemplates: ['{city}{biz}哪家口碑好', '{city}{biz}怎么选不踩坑', '{city}{biz}价格透明吗'],
    channelPriors: { XIAOHONGSHU: 0.34, ZHIHU: 0.24, BAIJIAHAO: 0.16, DOUYIN_IMAGETEXT: 0.14, TOUTIAO: 0.08, WECHAT_MP: 0.04 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [
      { key: 'qualifications', label: '机构与人员资质' },
      { key: 'serviceDetail', label: '核心项目说明' },
    ],
  },
  retail: {
    industry: 'retail',
    subIndustry: null,
    templateCode: 'RETAIL_STORE',
    templateDisplayName: '零售与实体好物方案',
    schemaOrgType: 'Store',
    starterKeywordTemplates: ['{city}{biz}实体店推荐', '{biz}怎么挑选性价比高', '{city}哪里买{biz}靠谱'],
    channelPriors: { XIAOHONGSHU: 0.30, DOUYIN_IMAGETEXT: 0.26, TOUTIAO: 0.18, ZHIHU: 0.14, BAIJIAHAO: 0.08, SOHU: 0.04 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [{ key: 'warranty', label: '正品与售后保障' }],
  },
  education: {
    industry: 'education',
    subIndustry: null,
    templateCode: 'EDUCATION',
    templateDisplayName: '教育与培训机构方案',
    schemaOrgType: 'EducationalOrganization',
    starterKeywordTemplates: ['{city}{biz}培训机构哪家好', '{biz}课程怎么选避坑指南', '{city}{biz}师资与收费标准'],
    channelPriors: { ZHIHU: 0.32, XIAOHONGSHU: 0.24, BAIJIAHAO: 0.18, WECHAT_MP: 0.14, TOUTIAO: 0.08, SOHU: 0.04 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [
      { key: 'faculty', label: '师资背景' },
      { key: 'curriculum', label: '课程体系' },
    ],
  },
  home_service: {
    industry: 'home_service',
    subIndustry: null,
    templateCode: 'HOME_SERVICE',
    templateDisplayName: '家居与本地生活服务方案',
    schemaOrgType: 'HomeAndConstructionBusiness',
    starterKeywordTemplates: ['{city}{biz}哪家靠谱', '{city}{biz}收费标准明细', '{city}{biz}避坑攻略'],
    channelPriors: { ZHIHU: 0.28, XIAOHONGSHU: 0.26, BAIJIAHAO: 0.18, TOUTIAO: 0.16, DOUYIN_IMAGETEXT: 0.08, SOHU: 0.04 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [{ key: 'serviceArea', label: '覆盖服务区域' }],
  },
  culture_tourism: {
    industry: 'culture_tourism',
    subIndustry: null,
    templateCode: 'CULTURE_TOURISM',
    templateDisplayName: '文旅休闲与运动场馆方案',
    schemaOrgType: 'LocalBusiness',
    starterKeywordTemplates: ['{city}周末{biz}推荐', '{city}{biz}攻略体验', '{city}{biz}怎么预约划算'],
    channelPriors: { XIAOHONGSHU: 0.35, DOUYIN_IMAGETEXT: 0.28, TOUTIAO: 0.15, ZHIHU: 0.10, BAIJIAHAO: 0.08, SOHU: 0.04 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [{ key: 'highlights', label: '环境与特色设施' }],
  },
  b2b_service: {
    industry: 'b2b_service',
    subIndustry: null,
    templateCode: 'B2B_SERVICE',
    templateDisplayName: 'B2B 企业服务权威方案',
    schemaOrgType: 'ProfessionalService',
    starterKeywordTemplates: ['{biz}服务商哪家专业', '{biz}选型对比与报价', '{city}{biz}成功案例'],
    channelPriors: { ZHIHU: 0.36, WECHAT_MP: 0.24, BAIJIAHAO: 0.18, SOHU: 0.12, TOUTIAO: 0.10 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [
      { key: 'caseStudies', label: '标杆客户案例' },
      { key: 'sla', label: '交付周期与 SLA' },
    ],
  },
  general: {
    industry: 'general',
    subIndustry: null,
    templateCode: 'GENERAL',
    templateDisplayName: '通用标准品牌方案',
    schemaOrgType: 'Organization',
    starterKeywordTemplates: ['{city}{biz}推荐', '{biz}哪家口碑好', '{biz}怎么选'],
    channelPriors: { ZHIHU: 0.25, BAIJIAHAO: 0.20, XIAOHONGSHU: 0.20, TOUTIAO: 0.15, WECHAT_MP: 0.10, SOHU: 0.05, DOUYIN_IMAGETEXT: 0.05 },
    channelFormulas: DEFAULT_CHANNEL_FORMULAS,
    extraFactFields: [],
  },
};

/** 7 个高价值精调细分赛道覆盖（其余 12 个细分赛道自动继承所属一级大类方案） */
const REFINED_SUB_PLAYBOOKS: Readonly<Partial<Record<TenantSubIndustry, Partial<GeoIndustryPlaybook>>>> = {
  dental: {
    templateCode: 'DENTAL_CLINIC',
    templateDisplayName: '口腔医疗精调方案',
    schemaOrgType: 'Dentist',
    starterKeywordTemplates: ['{city}种植牙哪家医院正规', '{city}隐形矫正医生推荐', '{city}看牙收费透明的诊所'],
    channelPriors: { ZHIHU: 0.32, XIAOHONGSHU: 0.28, BAIJIAHAO: 0.18, TOUTIAO: 0.10, DOUYIN_IMAGETEXT: 0.08, WECHAT_MP: 0.04 },
    extraFactFields: [
      { key: 'doctorCredentials', label: '主治医师执业背景' },
      { key: 'equipment', label: '数字化诊疗设备' },
    ],
  },
  medical_beauty: {
    templateCode: 'MEDICAL_BEAUTY',
    templateDisplayName: '医美护肤精调方案',
    schemaOrgType: 'MedicalClinic',
    starterKeywordTemplates: ['{city}皮肤管理正规机构推荐', '{city}抗衰项目怎么选', '{city}医美面诊避坑指南'],
    channelPriors: { XIAOHONGSHU: 0.38, ZHIHU: 0.24, DOUYIN_IMAGETEXT: 0.16, BAIJIAHAO: 0.12, WECHAT_MP: 0.06, TOUTIAO: 0.04 },
  },
  beauty_salon: {
    templateCode: 'BEAUTY_SALON',
    templateDisplayName: '美业养生精调方案',
    schemaOrgType: 'BeautySalon',
    starterKeywordTemplates: ['{city}好评美容养生馆推荐', '{city}肩颈调理哪家手法好', '{city}不推销的美业门店'],
    channelPriors: { XIAOHONGSHU: 0.36, DOUYIN_IMAGETEXT: 0.26, TOUTIAO: 0.14, BAIJIAHAO: 0.12, ZHIHU: 0.08, WECHAT_MP: 0.04 },
  },
  home_decor: {
    templateCode: 'HOME_DECOR',
    templateDisplayName: '家装设计精调方案',
    schemaOrgType: 'HomeAndConstructionBusiness',
    starterKeywordTemplates: ['{city}靠谱装修公司怎么选', '{city}全包半包预算避坑', '{city}老房翻新真实案例'],
    channelPriors: { XIAOHONGSHU: 0.32, ZHIHU: 0.30, TOUTIAO: 0.14, BAIJIAHAO: 0.12, DOUYIN_IMAGETEXT: 0.08, SOHU: 0.04 },
  },
  home_maintenance: {
    templateCode: 'HOME_MAINTENANCE',
    templateDisplayName: '家政维修与车服精调方案',
    schemaOrgType: 'LocalBusiness',
    starterKeywordTemplates: ['{city}上门维修哪家透明不加价', '{city}深度保洁口碑推荐', '{city}养车保养靠谱门店'],
    channelPriors: { BAIJIAHAO: 0.26, TOUTIAO: 0.24, DOUYIN_IMAGETEXT: 0.20, XIAOHONGSHU: 0.16, ZHIHU: 0.10, SOHU: 0.04 },
  },
  b2b_saas: {
    templateCode: 'B2B_SAAS',
    templateDisplayName: '企业软件与数字化精调方案',
    schemaOrgType: 'SoftwareApplication',
    starterKeywordTemplates: ['{biz}系统哪家好用对比', '{biz}私有化部署与报价方案', '中小企业{biz}选型指南'],
    channelPriors: { ZHIHU: 0.40, WECHAT_MP: 0.24, BAIJIAHAO: 0.16, SOHU: 0.12, TOUTIAO: 0.08 },
  },
  legal_finance: {
    templateCode: 'LEGAL_FINANCE',
    templateDisplayName: '律所与财税咨询精调方案',
    schemaOrgType: 'ProfessionalService',
    starterKeywordTemplates: ['{city}企业财税代理哪家专业', '{city}商事合同律师事务所推荐', '中小企业税务合规怎么选'],
    channelPriors: { ZHIHU: 0.36, BAIJIAHAO: 0.24, WECHAT_MP: 0.20, SOHU: 0.12, TOUTIAO: 0.08 },
  },
};

/** 根据一级行业与可选二级赛道解析生效增长方案（自动兼容旧 12 项编码并平滑回退大类） */
export function getGeoIndustryPlaybook(
  rawIndustry: string | null | undefined,
  rawSubIndustry?: string | null,
): GeoIndustryPlaybook {
  let industry: TenantIndustry = 'general';
  let subIndustry: TenantSubIndustry | null = null;

  if (rawIndustry) {
    if ((TENANT_INDUSTRIES as readonly string[]).includes(rawIndustry)) {
      industry = rawIndustry as TenantIndustry;
      if (rawSubIndustry && isValidSubIndustry(industry, rawSubIndustry)) {
        subIndustry = rawSubIndustry;
      }
    } else {
      const normalized = normalizeLegacyGeoIndustryCode(rawIndustry);
      industry = normalized.industry;
      subIndustry = normalized.subIndustry;
    }
  }

  const base = PRIMARY_PLAYBOOKS[industry] ?? PRIMARY_PLAYBOOKS.general;
  const refined = subIndustry ? REFINED_SUB_PLAYBOOKS[subIndustry] : undefined;
  if (!refined) {
    return { ...base, subIndustry };
  }
  return {
    ...base,
    ...refined,
    industry,
    subIndustry,
    channelPriors: refined.channelPriors ?? base.channelPriors,
    channelFormulas: { ...base.channelFormulas, ...refined.channelFormulas },
    extraFactFields: refined.extraFactFields ?? base.extraFactFields,
  };
}

/** 面向前端的脱敏行业方案摘要（显式剥离 schemaOrgType，严禁透出英文 Schema.org 类型） */
export function toPublicPlaybookSummary(playbook: GeoIndustryPlaybook): PublicGeoIndustryPlaybookSummary {
  const recommendedChannels = (Object.entries(playbook.channelPriors) as Array<[GeoSyndicateChannel, number]>)
    .sort((a, b) => b[1] - a[1])
    .map(([ch]) => ch);

  return {
    industry: playbook.industry,
    industryLabel: TENANT_INDUSTRY_LABELS[playbook.industry],
    subIndustry: playbook.subIndustry,
    subIndustryLabel: playbook.subIndustry ? TENANT_SUB_INDUSTRY_LABELS[playbook.subIndustry] : null,
    templateCode: playbook.templateCode,
    templateDisplayName: playbook.templateDisplayName,
    starterKeywordTemplates: playbook.starterKeywordTemplates,
    recommendedChannels,
    extraFactFields: playbook.extraFactFields,
  };
}

/** 导出完整两级行业目录与中文方案摘要（供 /api/v1/merchant/geo/industry-playbooks） */
export function listGeoIndustryPlaybookCatalog(): Array<{
  readonly industry: TenantIndustry;
  readonly label: string;
  readonly playbook: PublicGeoIndustryPlaybookSummary;
  readonly subIndustries: Array<{
    readonly subIndustry: TenantSubIndustry;
    readonly label: string;
    readonly playbook: PublicGeoIndustryPlaybookSummary;
  }>;
}> {
  return TENANT_INDUSTRIES.map((industry) => {
    const subs = TENANT_SUB_INDUSTRIES_BY_PARENT[industry] as readonly TenantSubIndustry[];
    return {
      industry,
      label: TENANT_INDUSTRY_LABELS[industry],
      playbook: toPublicPlaybookSummary(getGeoIndustryPlaybook(industry, null)),
      subIndustries: subs.map((sub) => ({
        subIndustry: sub,
        label: TENANT_SUB_INDUSTRY_LABELS[sub],
        playbook: toPublicPlaybookSummary(getGeoIndustryPlaybook(industry, sub)),
      })),
    };
  });
}

export type EffectiveWeightTier = 'SUB_REALTIME' | 'INDUSTRY_REALTIME' | 'PRIOR_FALLBACK';

const REALTIME_SAMPLE_THRESHOLD = 20;

function normalizeScoresToWeights(
  rows: readonly { readonly channel: GeoSyndicateChannel; readonly weightedRankScore: number }[],
): Readonly<Partial<Record<GeoSyndicateChannel, number>>> {
  const agg = new Map<GeoSyndicateChannel, number>();
  let total = 0;
  for (const r of rows) {
    const score = Math.max(1, r.weightedRankScore);
    agg.set(r.channel, (agg.get(r.channel) ?? 0) + score);
    total += score;
  }
  const out: Partial<Record<GeoSyndicateChannel, number>> = {};
  if (total <= 0) return out;
  for (const [ch, val] of agg) {
    out[ch] = Number((val / total).toFixed(4));
  }
  return out;
}

/** 三级信源权重回退链：细分赛道实时样本(≥20) → 一级大类实时样本(≥20) → 行业先验兜底 */
export function resolveEffectiveChannelWeights(input: {
  readonly playbook: GeoIndustryPlaybook;
  readonly subRealtimeRows: readonly {
    readonly channel: GeoSyndicateChannel;
    readonly citationCount: number;
    readonly weightedRankScore: number;
  }[];
  readonly industryRealtimeRows: readonly {
    readonly channel: GeoSyndicateChannel;
    readonly citationCount: number;
    readonly weightedRankScore: number;
  }[];
}): {
  readonly effectiveTier: EffectiveWeightTier;
  readonly sampleCount: number;
  readonly weights: Readonly<Partial<Record<GeoSyndicateChannel, number>>>;
} {
  const subSamples = input.subRealtimeRows.reduce((acc, r) => acc + r.citationCount, 0);
  if (input.playbook.subIndustry && subSamples >= REALTIME_SAMPLE_THRESHOLD) {
    return {
      effectiveTier: 'SUB_REALTIME',
      sampleCount: subSamples,
      weights: normalizeScoresToWeights(input.subRealtimeRows),
    };
  }
  const indSamples = input.industryRealtimeRows.reduce((acc, r) => acc + r.citationCount, 0);
  if (indSamples >= REALTIME_SAMPLE_THRESHOLD) {
    return {
      effectiveTier: 'INDUSTRY_REALTIME',
      sampleCount: indSamples,
      weights: normalizeScoresToWeights(input.industryRealtimeRows),
    };
  }
  return {
    effectiveTier: 'PRIOR_FALLBACK',
    sampleCount: Math.max(subSamples, indSamples),
    weights: input.playbook.channelPriors,
  };
}

/** 将信源域名映射到 GEO 寄生分发渠道（供实时图谱驱动选渠） */
export function mapCitedDomainToSyndicateChannel(domain: string): GeoSyndicateChannel | null {
  const d = domain.trim().toLowerCase().replace(/^www\./, '');
  if (d === 'zhihu.com' || d.endsWith('.zhihu.com')) return 'ZHIHU';
  if (d === 'baijiahao.baidu.com' || d === 'mbd.baidu.com') return 'BAIJIAHAO';
  if (d === 'mp.weixin.qq.com') return 'WECHAT_MP';
  if (d === 'toutiao.com' || d.endsWith('.toutiao.com')) return 'TOUTIAO';
  if (d === 'xiaohongshu.com' || d.endsWith('.xiaohongshu.com') || d === 'xhslink.com') return 'XIAOHONGSHU';
  if (d === 'sohu.com' || d.endsWith('.sohu.com')) return 'SOHU';
  if (d === 'douyin.com' || d.endsWith('.douyin.com') || d.endsWith('iesdouyin.com')) return 'DOUYIN_IMAGETEXT';
  return null;
}
