# 933 技术方案代码设计附录（for review check · R3 定稿版）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 风险分级：**L4** | 修订依据：[design_review.md](../review/design_review.md)（首轮 7 P0 + P1-1~P1-7 + R2 复评 2 新 P0 + 6 新 P1 全部闭环） | 状态：设计示意（尚未写入生产源码，未执行编译/测试）

本附录按模块给出决定架构正确性、权限隔离、资金/积分安全、并发幂等、离线字体渲染与合规硬闸门的核心类型签名与代表性逻辑，供 L4 三位独立评审者复评。外围路由样板与基础 CRUD 省略。

---

## 1. 共享契约、错误码与 A2UI 协议（`packages/shared`）

### 1.1 两级行业体系与兼容映射（拟修改 `packages/shared/src/enums.ts`）

> **审查要点（P1-1, P2-1）**：保留 `TENANT_INDUSTRIES` 8 项长度与编码零变更；19 个二级细分赛道中 7 个具备精调 Playbook、12 个走一级大类通用方案兜底；`normalizeLegacyGeoIndustryCode` 与迁移 `0052` 口径 100% 一致（`pet_service → retail/mom_baby_pet`、`fitness → culture_tourism/sports_fitness`）。

```ts
// [拟新增] packages/shared/src/enums.ts
export const TENANT_SUB_INDUSTRIES_BY_PARENT = {
  local_food: ['chinese_dining', 'hotpot_bbq', 'tea_bakery'],
  beauty_health: ['medical_beauty', 'dental', 'beauty_salon'],
  retail: ['brand_specialty', 'gift_tea_wine', 'mom_baby_pet'],
  education: ['vocational_exam', 'youth_quality', 'language_abroad'],
  home_service: ['home_decor', 'home_maintenance'],
  culture_tourism: ['hotel_homestay', 'scenic_camping', 'sports_fitness'],
  b2b_service: ['b2b_saas', 'legal_finance'],
  general: [],
} as const satisfies Record<TenantIndustry, readonly string[]>;

export type TenantSubIndustry =
  (typeof TENANT_SUB_INDUSTRIES_BY_PARENT)[TenantIndustry][number];

export const TENANT_SUB_INDUSTRY_LABELS: Readonly<Record<TenantSubIndustry, string>> = {
  chinese_dining: '正餐美食',
  hotpot_bbq: '火锅烧烤',
  tea_bakery: '茶饮烘焙',
  medical_beauty: '医美护肤',
  dental: '口腔医疗',
  beauty_salon: '美业养生',
  brand_specialty: '品牌专卖',
  gift_tea_wine: '烟酒茶礼',
  mom_baby_pet: '母婴宠物',
  vocational_exam: '职业考证',
  youth_quality: '少儿素质',
  language_abroad: '语言留学',
  home_decor: '家装设计',
  home_maintenance: '家政维修与车服',
  hotel_homestay: '民宿酒店',
  scenic_camping: '景区露营',
  sports_fitness: '运动健身',
  b2b_saas: '企业软件与数字化',
  legal_finance: '律所与财税咨询',
};

/** 严格校验二级细分赛道是否归属于指定一级大类（跨类错配返回 false → 业务层抛 422） */
export function isValidSubIndustry(
  industry: TenantIndustry,
  subIndustry: string | null | undefined,
): subIndustry is TenantSubIndustry {
  if (!subIndustry) return false;
  return (TENANT_SUB_INDUSTRIES_BY_PARENT[industry] as readonly string[]).includes(subIndustry);
}

/** 存量旧 GEO 12 项行业编码归一化映射（与 0052 迁移 SQL 严格同源） */
export function normalizeLegacyGeoIndustryCode(raw: string): {
  readonly industry: TenantIndustry;
  readonly subIndustry: TenantSubIndustry | null;
} {
  const LEGACY_MAP: Readonly<Record<string, { industry: TenantIndustry; subIndustry: TenantSubIndustry | null }>> = {
    catering: { industry: 'local_food', subIndustry: null },
    dental: { industry: 'beauty_health', subIndustry: 'dental' },
    medical_beauty: { industry: 'beauty_health', subIndustry: 'medical_beauty' },
    home_decor: { industry: 'home_service', subIndustry: 'home_decor' },
    auto_service: { industry: 'home_service', subIndustry: 'home_maintenance' },
    pet_service: { industry: 'retail', subIndustry: 'mom_baby_pet' },
    fitness: { industry: 'culture_tourism', subIndustry: 'sports_fitness' },
    b2b_saas: { industry: 'b2b_service', subIndustry: 'b2b_saas' },
    legal: { industry: 'b2b_service', subIndustry: 'legal_finance' },
    finance: { industry: 'b2b_service', subIndustry: 'legal_finance' },
  };
  if (raw in LEGACY_MAP) return LEGACY_MAP[raw]!;
  if ((TENANT_INDUSTRIES as readonly string[]).includes(raw)) {
    return { industry: raw as TenantIndustry, subIndustry: null };
  }
  return { industry: 'general', subIndustry: null };
}
```

### 1.2 扩展渠道、桌面端平台、错误码与 A2UI 完整契约（P0-3, P0-4, P0-7, P2-1）

> **审查要点**：① 新增 `packages/shared/src/desktop.ts` 并在 `packages/shared/src/index.ts` 导出 `DESKTOP_PLATFORMS`（供 `public-desktop.routes.ts` 与 `geo/adapters.ts` 共享）；② 在 `packages/shared/src/errors.ts` 与 `PORTAL_FORBIDDEN_KEEP_CODES` 登记 `GEO_PLAN_UPGRADE_REQUIRED`；③ 补全 `GeoMultiSyndicateCardPropsSchema` 与 `DesktopExecutionCardPropsSchema.actionCode`（含 4 发布 + 2 二次回查动作码）；④ 移除 `geo.schedule_delayed_dispatch` 的 `DIRECT_API` 键，统一收敛至 `HITL_DECISION`。

```ts
// [拟新增] packages/shared/src/desktop.ts（并在 packages/shared/src/index.ts 导出）
import { z } from 'zod';

export const DESKTOP_PLATFORMS = [
  'zhihu',
  'baijiahao',
  'wechat_mp',
  'toutiao',
  'xiaohongshu',
  'sohu',
  'douyin',
  'generic',
] as const;
export const DesktopPlatformSchema = z.enum(DESKTOP_PLATFORMS);
export type DesktopPlatform = z.infer<typeof DesktopPlatformSchema>;
```

```ts
// [拟修改] packages/shared/src/geo.ts
export const GEO_SYNDICATE_CHANNELS = [
  'ZHIHU', 'BAIJIAHAO', 'WECHAT_MP',
  'TOUTIAO', 'XIAOHONGSHU', 'SOHU', 'DOUYIN_IMAGETEXT',
  'MANUAL_PACK',
] as const;

export const GEO_SYNDICATE_PUBLISH_MODES = [
  'AUTO_PUBLISH',
  'AUTO_DRAFT',        // 933 新增：通用渠道存草稿模式
  'WECHAT_MASS_SEND',
  'WECHAT_DRAFT_ONLY',
  'MANUAL_COPY_PACK',
] as const;

export const GEO_SYNDICATE_PUBLISH_STATUSES = [
  'DRAFT', 'PENDING_APPROVAL', 'SCHEDULED', 'APPROVED',
  'DISPATCHING', 'PUBLISHED', 'DRAFT_SAVED', 'FAILED', 'CANCELLED', 'NEED_HUMAN',
] as const;

/** 933 补齐 4 发布 + 2 审核中回查动作码（均走 935 零积分不配 meterKey） */
export const GEO_DESKTOP_ACTION_CODES = [
  'geo.probe.doubao', 'geo.probe.deepseek', 'geo.probe.yuanbao',
  'zhihu.article', 'baijiahao.article', 'wechat_mp.article',
  'toutiao.article', 'xiaohongshu.note', 'sohu.article', 'douyin.imagetext',
  'xiaohongshu.backfill_url', 'douyin.backfill_url',
] as const;

export const GEO_CHANNEL_DAILY_SOFT_LIMITS: Readonly<Record<GeoSyndicateChannel, number>> = {
  XIAOHONGSHU: 2, DOUYIN_IMAGETEXT: 2,
  TOUTIAO: 5, SOHU: 5, ZHIHU: 5, BAIJIAHAO: 5,
  WECHAT_MP: 1, MANUAL_PACK: Number.MAX_SAFE_INTEGER,
};

// [拟修改] packages/shared/src/errors.ts
// PORTAL_FORBIDDEN_KEEP_CODES 追加：'GEO_PLAN_UPGRADE_REQUIRED'（403 留原位弹出升级引导，不跳转 /forbidden）
```

```ts
// [拟修改] packages/shared/src/a2ui-actions.ts & a2ui-catalog.ts & ids.ts
// A2UI_DIRECT_API_KEYS 仅追加审批前编辑辅助动作（错峰排队统一收敛至 HITL_DECISION，严禁绕过审批单）：
//   'geo.save_variant_edit', 'geo.regenerate_infocards'
// LIQUID_INSPECT_MODAL_KINDS 追加：'geo_variant_editor', 'geo_citation_evidence'
// A2UI_BUSINESS_COMPONENTS & A2UI_BUSINESS_COMPONENT_SCHEMAS 登记：'geo_multi_syndicate'
// packages/shared/src/ids.ts 补齐 IdFactory.geoSyndicateBatch()（前缀 'gbatch_'）
// compliance_rewrite .strict() Schema（a2ui-catalog.ts:492）增加可选透传字段：
//   channel: ComplianceChannelSchema.optional(), industry: TenantIndustrySchema.optional()
// DesktopExecutionCardPropsSchema.actionCode 同步扩充：
//   'toutiao.article', 'xiaohongshu.note', 'sohu.article', 'douyin.imagetext',
//   'xiaohongshu.backfill_url', 'douyin.backfill_url'

export const GeoMultiSyndicateVariantItemSchema = z.object({
  contentId: GeoSyndicateContentIdSchema,
  keywordId: GeoKeywordIdSchema,
  keywordText: z.string().min(1).max(120),
  channel: GeoSyndicateChannelSchema,
  channelLabel: z.string().min(1).max(32),
  title: z.string().min(1).max(160),
  summaryPreview: z.string().max(400),
  publishMode: GeoSyndicatePublishModeSchema,
  complianceState: GeoComplianceStateSchema,
  complianceReasons: z.array(z.string().max(200)).max(10),
  mediaSource: z.enum(['NONE', 'STORE_PHOTO', 'UPLOADED', 'INFOCARD_AUTO', 'AI_GENERATED']),
  mediaCount: z.number().int().min(0).max(9),
  coverPreviewUrl: z.string().optional(),
  slotId: z.string().startsWith('dslot_').nullable(),
  slotLabel: z.string().max(80).nullable(),
  slotOnline: z.boolean(),
  todayPublishedCount: z.number().int().min(0),
  dailySoftLimit: z.number().int().min(1),
  overDailyLimit: z.boolean(),
  expectedUpdatedAt: z.string().datetime(),
}).strict();

/** 服务端强事务多渠道审批卡 Props（lingshu.business，关联真实 hitl_approvals.id） */
export const GeoMultiSyndicateCardPropsSchema = z.object({
  approvalId: z.string().min(1),
  batchGroupId: z.string().min(1),
  storeName: z.string().min(1).max(80).optional(),
  recommendationReason: z.string().max(300),
  effectiveWeightTier: z.enum(['SUB_REALTIME', 'INDUSTRY_REALTIME', 'PRIOR_FALLBACK']),
  totalChargedPoints: z.number().int().min(0),
  variants: z.array(GeoMultiSyndicateVariantItemSchema).min(1).max(20),
  failedChannels: z.array(z.object({
    keywordId: GeoKeywordIdSchema,
    channel: GeoSyndicateChannelSchema,
    reason: z.string().max(200),
  })).max(20),
  canPublishFormal: z.boolean(), // store_operator 为 false，仅允许 AUTO_DRAFT
  canDecide: z.boolean(),
  cannotDecideReason: z.string().max(160).optional(),
  resolvedState: HitlApprovalResolvedStateSchema.optional(),
}).strict();
export type GeoMultiSyndicateCardProps = z.infer<typeof GeoMultiSyndicateCardPropsSchema>;
```

---

## 2. 领域纯函数与合规引擎（零 I/O）

### 2.1 声明式行业方案与三级信源回退链（拟新增 `packages/core-domains/src/geo/domain/geo-industry-playbook.ts`）

> **审查要点（P1-1）**：100% 覆盖 8 大主类 + 7 个精调细分赛道（其余 12 个细分赛道回落大类方案）；`schemaOrgType` 打通 `renderPublicAnchorHtml` 服务端 JSON-LD 渲染，`toPublicPlaybookSummary()` 显式剥离确保零暴露前端。

```ts
// [拟新增] packages/core-domains/src/geo/domain/geo-industry-playbook.ts
export interface GeoIndustryPlaybook {
  readonly industry: TenantIndustry;
  readonly subIndustry: TenantSubIndustry | null;
  readonly templateCode: string;
  readonly templateDisplayName: string; // 仅中文名暴露给前端
  readonly schemaOrgType: string;       // 仅 SSR JSON-LD 使用，严禁透出前端
  readonly starterKeywordTemplates: readonly string[];
  readonly channelPriors: Readonly<Partial<Record<GeoSyndicateChannel, number>>>;
  readonly channelFormulas: Readonly<Partial<Record<GeoSyndicateChannel, string>>>;
  readonly extraFactFields: readonly { readonly key: string; readonly label: string }[];
}

export type EffectiveWeightTier = 'SUB_REALTIME' | 'INDUSTRY_REALTIME' | 'PRIOR_FALLBACK';
const REALTIME_SAMPLE_THRESHOLD = 20;

export function resolveEffectiveChannelWeights(input: {
  readonly playbook: GeoIndustryPlaybook;
  readonly subRealtimeRows: readonly { readonly channel: GeoSyndicateChannel; readonly citationCount: number; readonly weightedRankScore: number }[];
  readonly industryRealtimeRows: readonly { readonly channel: GeoSyndicateChannel; readonly citationCount: number; readonly weightedRankScore: number }[];
}) {
  const subSamples = input.subRealtimeRows.reduce((acc, r) => acc + r.citationCount, 0);
  if (input.playbook.subIndustry && subSamples >= REALTIME_SAMPLE_THRESHOLD) {
    return { effectiveTier: 'SUB_REALTIME' as const, sampleCount: subSamples, weights: normalizeScoresToWeights(input.subRealtimeRows) };
  }
  const indSamples = input.industryRealtimeRows.reduce((acc, r) => acc + r.citationCount, 0);
  if (indSamples >= REALTIME_SAMPLE_THRESHOLD) {
    return { effectiveTier: 'INDUSTRY_REALTIME' as const, sampleCount: indSamples, weights: normalizeScoresToWeights(input.industryRealtimeRows) };
  }
  return { effectiveTier: 'PRIOR_FALLBACK' as const, sampleCount: Math.max(subSamples, indSamples), weights: input.playbook.channelPriors };
}
```

### 2.2 平台级内容 ID 等价归一化与域名校验（P0-6）

> **审查要点（P0-6）**：修复百家号 `?id=` 与微信公众号 `?__biz=&mid=&idx=` 剥离 query 导致的全域键碰撞；补齐头条 `m.toutiao.com/is/<id>`；新增 `assertUrlMatchesSyndicateChannel` 拦截人工补填跨平台假链。

```ts
// [拟新增] packages/core-domains/src/geo/domain/geo-citation-matcher.ts
export function extractCanonicalContentKey(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.replace(/\/+$/, '');

  // 1. 小红书：explore/<id> 与 discovery/item/<id> 等价归并
  if (host.endsWith('xiaohongshu.com')) {
    const m = path.match(/\/(?:explore|discovery\/item)\/([a-zA-Z0-9]{16,32})/);
    if (m?.[1]) return `xhs:${m[1].toLowerCase()}`;
  }
  // 2. 今日头条：article/<id>、i<id> 与移动端 m.toutiao.com/is/<id>
  if (host.endsWith('toutiao.com')) {
    const m = path.match(/\/(?:article\/|i|is\/)([a-zA-Z0-9]{6,24})/);
    if (m?.[1]) return `toutiao:${m[1]}`;
  }
  // 3. 抖音图文：note/<id>、video/<id>、share/note/<id>
  if (host.endsWith('douyin.com') || host.endsWith('iesdouyin.com')) {
    const m = path.match(/\/(?:note|video|share\/note)\/(\d{10,24})/);
    if (m?.[1]) return `douyin:${m[1]}`;
  }
  // 4. 搜狐号：a/<id>
  if (host.endsWith('sohu.com')) {
    const m = path.match(/\/a\/(\d+_\d+)/);
    if (m?.[1]) return `sohu:${m[1]}`;
  }
  // 5. 知乎专栏 / 回答
  if (host.endsWith('zhihu.com')) {
    const p = path.match(/\/p\/(\d+)/);
    if (p?.[1]) return `zhihu:p:${p[1]}`;
    const a = path.match(/\/answer\/(\d+)/);
    if (a?.[1]) return `zhihu:a:${a[1]}`;
  }
  // 6. 百家号（P0-6 修复：提取 query id，禁止退化为 url:baijiahao.baidu.com/s）
  if (host === 'baijiahao.baidu.com' || host === 'mbd.baidu.com') {
    const id = parsed.searchParams.get('id')?.trim();
    if (id && /^\d{10,24}$/.test(id)) return `baijiahao:${id}`;
    return null; // 缺文章 ID 的入口页不参与碰撞匹配
  }
  // 7. 微信公众号（P0-6 修复：区分 /s/<slug> 短链与 ?__biz=&mid=&idx= 长链）
  if (host === 'mp.weixin.qq.com') {
    const slug = path.match(/^\/s\/([a-zA-Z0-9_-]{12,64})$/);
    if (slug?.[1]) return `wxmp:s:${slug[1]}`;
    const biz = parsed.searchParams.get('__biz')?.trim();
    const mid = parsed.searchParams.get('mid')?.trim();
    const idx = parsed.searchParams.get('idx')?.trim() ?? '1';
    if (biz && mid) return `wxmp:${biz}:${mid}:${idx}`;
    return null;
  }
  // 8. 通用高权重静态文章页（要求具备非根路径，避免域名首页碰撞）
  if (!path || path === '/s') return null;
  return `url:${host}${path.toLowerCase()}`;
}

const CHANNEL_ALLOWED_HOSTS: Readonly<Partial<Record<GeoSyndicateChannel, readonly string[]>>> = {
  ZHIHU: ['zhihu.com'],
  BAIJIAHAO: ['baijiahao.baidu.com', 'mbd.baidu.com'],
  WECHAT_MP: ['mp.weixin.qq.com'],
  TOUTIAO: ['toutiao.com'],
  XIAOHONGSHU: ['xiaohongshu.com', 'xhslink.com'],
  SOHU: ['sohu.com'],
  DOUYIN_IMAGETEXT: ['douyin.com', 'iesdouyin.com'],
};

/** 人工补填回链时校验 URL 域名归属目标渠道（MANUAL_PACK 放行任意合法 http/https） */
export function assertUrlMatchesSyndicateChannel(channel: GeoSyndicateChannel, rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw AppError.validation({}, '回填链接格式无效，请填写完整的 http/https 链接');
  }
  const key = extractCanonicalContentKey(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const allowed = CHANNEL_ALLOWED_HOSTS[channel];
  if (allowed && !allowed.some((d) => host === d || host.endsWith(`.${d}`))) {
    throw AppError.validation({}, `回填链接域名与目标渠道 ${channel} 不匹配`);
  }
  if (!key) throw AppError.validation({}, '请填写具体文章/笔记详情页链接，不支持首页或无效路径');
  return key;
}
```

### 2.3 小红书/抖音反导流引擎（内聚至 `packages/compliance`，P0-2）

> **审查要点（P0-2）**：① 下沉至 `packages/compliance/src/domain/anti-diversion.ts` 并内聚进 `ComplianceGuardService.checkFields` / `rewriteFields`（当 `channel ∈ {'XIAOHONGSHU', 'DOUYIN'}` 时强制触发），彻底修复工作台 `compliance_rewrite` 复检漏杀；② 复用 `normalizeWithIndexMap` 保留原文精确 `[start, end]`，兼容 `ComplianceHighlightedText`；③ 双路扫描补全 `"微信号/加我微/v信/微*信"`、带分隔符手机号、座机/400 及常见短链域。

```ts
// [拟新增] packages/compliance/src/domain/anti-diversion.ts
import { normalizeWithIndexMap } from './normalizer.js';
import type { ComplianceChannel, ComplianceHit } from '@lingshu/shared';

export const ANTI_DIVERSION_COMPLIANCE_CHANNELS = new Set<ComplianceChannel>(['XIAOHONGSHU', 'DOUYIN']);

// 路径 A：保留分隔符的半角扫描（捕获 URL、400/座机、带横杠/空格手机号、常规微信号）
const URL_RE = /(?:https?:\/\/|www\.)[^\s\u4e00-\u9fa5]+|\b(?:p\.lingshu\.ai|bit\.ly|b23\.tv|t\.cn|dwz\.cn|[a-z0-9-]+\.(?:com|cn|net|org|io|ai|top|me|cc|tv|ly))\b/gi;
const PHONE_SEP_RE = /(?<!\d)(?:1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}|(?:400|800)[-\s]?\d{3}[-\s]?\d{4}|0\d{2,3}[-\s]\d{7,8})(?!\d)/g;
const WECHAT_RAW_RE = /(?:微信号|加我微信|加我微|加微|威信|微❤|v信|加v|➕v|\bvx\b|\bwx\b|wechat)[\s:：_-]{0,4}[a-zA-Z0-9_-]{4,24}/gi;

// 路径 B：经 normalizeWithIndexMap 剔除插空干扰符后的紧凑扫描（拦截 微*信abc12345 / 138*1234*5678）
const COMPACT_MOBILE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const COMPACT_WECHAT_RE = /(?:微信号|加我微信|加我微|加微|微信|威信|微❤|v信|加v|vx|wx|wechat)[:：]?[a-z0-9]{5,24}/gi;

function toHalfWidthPreserveLength(raw: string): string {
  return raw.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** 合规反导流规则固定 ComplianceWordId（满足 ComplianceWordIdSchema cword_ 前缀契约） */
const ANTI_DIVERSION_WORD_IDS = {
  url: 'cword_anti_diversion_url' as ComplianceWordId,
  phone: 'cword_anti_diversion_phone' as ComplianceWordId,
  wechat: 'cword_anti_diversion_wechat' as ComplianceWordId,
  mobile_obfuscated: 'cword_anti_diversion_mobile_obf' as ComplianceWordId,
  wechat_obfuscated: 'cword_anti_diversion_wechat_obf' as ComplianceWordId,
} as const;

export function scanAntiDiversionHits(channel: ComplianceChannel, original: string): readonly ComplianceHit[] {
  if (!ANTI_DIVERSION_COMPLIANCE_CHANNELS.has(channel) || !original) return [];
  const hits: ComplianceHit[] = [];
  const seen = new Set<string>();
  const pushHit = (ruleId: keyof typeof ANTI_DIVERSION_WORD_IDS, start: number, end: number, reason: string) => {
    const key = `${start}:${end}`;
    if (seen.has(key) || start >= end) return;
    seen.add(key);
    const matchedText = original.slice(start, end);
    hits.push({
      wordId: ANTI_DIVERSION_WORD_IDS[ruleId],
      word: matchedText,
      normalizedWord: normalizeWithIndexMap(matchedText).normalized,
      matchedText,
      start,
      end,
      severity: 'BLOCK',
      layer: 'PLATFORM_CHANNEL',
      category: 'ANTI_DIVERSION',
      legalBasis: `平台反导流规范：${reason}`,
      suggestedReplacement: null,
    });
  };

  // A. 保长半角扫描（start/end 与 original 下标 1:1 对齐）
  const half = toHalfWidthPreserveLength(original);
  for (const [ruleId, re, reason] of [
    ['url', URL_RE, '严禁出现外部链接或域名（含名片页链接与短链）'],
    ['phone', PHONE_SEP_RE, '严禁出现手机号、座机号或 400/800 电话'],
    ['wechat', WECHAT_RAW_RE, '严禁出现微信号或站外加微导流话术'],
  ] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(half)) !== null) {
      pushHit(ruleId, m.index, m.index + m[0].length, reason);
    }
  }

  // B. 去干扰符紧凑扫描（通过 normToOrigStart/End 精准回溯原文区间）
  const mapped = normalizeWithIndexMap(original);
  for (const [ruleId, re, reason] of [
    ['mobile_obfuscated', COMPACT_MOBILE_RE, '严禁出现变体/插空手机号'],
    ['wechat_obfuscated', COMPACT_WECHAT_RE, '严禁出现变体/插空微信号'],
  ] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(mapped.normalized)) !== null) {
      const origStart = mapped.normToOrigStart[m.index];
      const origEnd = mapped.normToOrigEnd[m.index + m[0].length - 1];
      if (origStart !== undefined && origEnd !== undefined) {
        pushHit(ruleId, origStart, origEnd, reason);
      }
    }
  }
  return hits;
}
```

### 2.4 3:4 干货信息卡纯函数排版 + Infra 渲染适配器（P0-1）

> **审查要点（P0-1）**：① 纯函数 `geo-infocard-layout.ts` 实现中英文视觉宽度折行（`<tspan>`）与字号自适应，零截断溢出、零 I/O；② `@resvg/resvg-js` 与字体加载下沉至 Infra Adapter `resvg-infocard-renderer.adapter.ts`；③ 加载官方未裁剪 `HarmonyOS_Sans_SC_Regular.ttf` + `HarmonyOS_Sans_SC_Bold.ttf`（位于 `packages/core-domains/assets/fonts/`，经 `import.meta.url` 解析绝对路径，支持 `GEO_INFOCARD_FONT_DIR` 覆盖），`defaultFontFamily: 'HarmonyOS Sans SC'` 与 SVG `font-family="HarmonyOS Sans SC"` 严格一致。

```ts
// [拟新增] packages/core-domains/src/geo/domain/geo-infocard-layout.ts（零 I/O 纯函数）
export interface InfoCardSlide {
  readonly heading: string;
  readonly bullets: readonly string[];
  readonly footerLabel: string;
}

const FONT_FAMILY = 'HarmonyOS Sans SC';
const CARD_W = 900;
const CARD_H = 1200;

function escapeXml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** 按视觉宽估算折行（CJK 1.0em，ASCII 0.56em），绝不静默硬截断事实 */
export function wrapTextByWidth(text: string, maxPx: number, fontSizePx: number, maxLines: number): string[] {
  const lines: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const ch of text.trim()) {
    const chWidth = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? fontSizePx : fontSizePx * 0.56;
    if (currentWidth + chWidth > maxPx && current.length > 0) {
      lines.push(current);
      if (lines.length >= maxLines) {
        lines[maxLines - 1] = `${lines[maxLines - 1]!.slice(0, -1)}…`;
        return lines;
      }
      current = ch;
      currentWidth = chWidth;
    } else {
      current += ch;
      currentWidth += chWidth;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function buildInfoCardSvg(slide: InfoCardSlide): string {
  const headingLines = wrapTextByWidth(slide.heading, 720, 42, 2);
  const headingNodes = headingLines
    .map((line, i) => `<tspan x="104" dy="${i === 0 ? 0 : 54}">${escapeXml(line)}</tspan>`)
    .join('');

  let cursorY = headingLines.length > 1 ? 260 : 220;
  const bulletBlocks: string[] = [];
  for (const rawBullet of slide.bullets.slice(0, 5)) {
    const fontSize = rawBullet.length > 36 ? 26 : 30;
    const lineHeight = fontSize + 12;
    const lines = wrapTextByWidth(rawBullet, 692, fontSize, 3);
    const boxH = Math.max(88, 36 + lines.length * lineHeight);
    if (cursorY + boxH > 1080) break;
    const tspans = lines
      .map((l, i) => `<tspan x="104" dy="${i === 0 ? 0 : lineHeight}">${escapeXml(l)}</tspan>`)
      .join('');
    bulletBlocks.push(
      `<rect x="72" y="${cursorY}" width="756" height="${boxH}" rx="12" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="1"/>` +
      `<text x="104" y="${cursorY + 46}" font-family="${FONT_FAMILY}" font-size="${fontSize}" fill="#0F172A">${tspans}</text>`,
    );
    cursorY += boxH + 24;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}">
    <rect width="${CARD_W}" height="${CARD_H}" fill="#FFFFFF"/>
    <rect x="72" y="72" width="12" height="${headingLines.length > 1 ? 104 : 56}" rx="6" fill="#0073EB"/>
    <text x="104" y="114" font-family="${FONT_FAMILY}" font-size="42" font-weight="700" fill="#0F172A">${headingNodes}</text>
    <line x1="72" y1="${headingLines.length > 1 ? 204 : 168}" x2="828" y2="${headingLines.length > 1 ? 204 : 168}" stroke="#E2E8F0" stroke-width="2"/>
    ${bulletBlocks.join('\n')}
    <text x="72" y="1142" font-family="${FONT_FAMILY}" font-size="24" fill="#64748B">${escapeXml(slide.footerLabel.slice(0, 36))}</text>
  </svg>`;
}
```

```ts
// [拟新增] packages/core-domains/src/geo/infra/resvg-infocard-renderer.adapter.ts（Infra Adapter）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { buildInfoCardSvg, type InfoCardSlide } from '../domain/geo-infocard-layout.js';

export interface GeoInfoCardRendererPort {
  renderSlidePng(slide: InfoCardSlide): Promise<Buffer>;
}

const DEFAULT_FONT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../assets/fonts',
);

export function createResvgInfoCardRenderer(fontDir = process.env.GEO_INFOCARD_FONT_DIR || DEFAULT_FONT_DIR): GeoInfoCardRendererPort {
  const fontFiles = [
    path.join(fontDir, 'HarmonyOS_Sans_SC_Regular.ttf'),
    path.join(fontDir, 'HarmonyOS_Sans_SC_Bold.ttf'),
  ];
  for (const file of fontFiles) {
    if (!fs.existsSync(file)) {
      throw new Error(`GEO_INFOCARD_FONT_MISSING: 离线字体文件缺失 ${file}（仅支持 .ttf/.otf，不支持 .woff2）`);
    }
  }
  return {
    async renderSlidePng(slide) {
      const svg = buildInfoCardSvg(slide);
      const resvg = new Resvg(svg, {
        fitTo: { mode: 'width', value: 900 },
        font: {
          fontFiles,
          loadSystemFonts: false, // 隔离宿主机环境差异
          defaultFontFamily: 'HarmonyOS Sans SC',
        },
      });
      return Buffer.from(resvg.render().asPng());
    },
  };
}
```

---

## 3. 核心应用服务与并发/幂等/计费防线（`packages/core-domains/src/geo`）

### 3.1 一稿多态真实模型改写（支持多词批量与竞品跟写，P0-2, P0-3, P0-5, P1-6）

> **审查要点**：
> 1. **幂等重放与同键异参 409（P0-5）**：最前置按 `idempotencyKey` 前缀查已落库行并校验请求指纹；重放复用原 `batchGroupId`，仅补跑未落库 `(keywordId, channel)`。
> 2. **套餐梯度 + 多词批量 + 竞品跟写（P0-3, P1-6）**：`TRIAL` 限 1 词 × 1 渠且严格校验并占位 `trialDraftUsed`；`LITE` 限 1 词 × 1~7 渠；`PRO`/`ENTERPRISE` 支持最多 5 词（`keywordIds.length × channels.length ≤ 20`）与 `competitorCitationContext`。
> 3. **动态余额上限预检 + 账户/订阅态校验（P0-3）**：按实际 `ModelTarget` 单次最大 Hold 估算（含 L3 JSON 修复 1.3× 冗余系数）× 待跑变体数预检，且校验积分账户非冻结、订阅活跃。
> 4. **真实 `modelRuntime.chat.invoke` + 先合规后生图（P0-2, P0-3）**：先过 980 行业 + 反导流合规，再渲染上传 3:4 信息卡至 COS（零违规图卡残留）；校验所有入参 `mediaFileIds` 属于本租户、已 `CONFIRMED` 且为白名单场景（P0-4）。

```ts
// [拟新增] packages/core-domains/src/geo/services/geo-syndicate.service.ts
const REWRITE_CONCURRENCY = 3;
const MAX_PRO_KEYWORDS_PER_BATCH = 5;
const MAX_TOTAL_VARIANTS_PER_BATCH = 20;
const GEO_ALLOWED_MEDIA_SCENES = new Set(['geo:infocards', 'geo:syndicate_media', 'geo:anchor_photos']);

export interface BatchGenerateVariantsInput {
  readonly keywordIds: readonly GeoKeywordId[]; // 兼容旧单值：路由层自动归一化 keywordId -> [keywordId]
  readonly channels: readonly GeoSyndicateChannel[];
  readonly storeId?: StoreId | null;
  readonly mediaFileIds?: readonly FileId[];
  readonly softAttributionCode?: string;
  readonly competitorCitationContext?: {
    readonly domain: string;
    readonly title?: string;
    readonly url?: string;
    readonly snippet?: string;
  };
  readonly idempotencyKey: string;
}

async function batchGenerateVariants(ctx: TenantContext, input: BatchGenerateVariantsInput) {
  const uniqueKeywords = [...new Set(input.keywordIds)];
  const uniqueChannels = [...new Set(input.channels)];
  const totalTasks = uniqueKeywords.length * uniqueChannels.length;
  if (uniqueKeywords.length === 0 || uniqueChannels.length === 0 || totalTasks > MAX_TOTAL_VARIANTS_PER_BATCH) {
    throw AppError.validation({}, `单批次最多生成 ${MAX_TOTAL_VARIANTS_PER_BATCH} 个渠道变体`);
  }

  // 1. 套餐梯度 + 订阅态校验（P0-3, P1-6）
  const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
  const entitlements = getGeoPlanEntitlements(sub.planCode);
  if (sub.status === 'SUSPENDED' || sub.status === 'CANCELLED') {
    throw AppError.of({ code: 'SUBSCRIPTION_NOT_ACTIVE', httpStatus: 403, message: '当前订阅状态不可生成新稿件' });
  }
  const isProOrAbove = sub.planCode === 'PRO' || sub.planCode === 'ENTERPRISE';
  if (sub.planCode === 'TRIAL' && (uniqueKeywords.length > 1 || uniqueChannels.length > 1)) {
    throw AppError.of({ code: 'GEO_PLAN_UPGRADE_REQUIRED', httpStatus: 403, message: '体验版仅支持单意图词单渠道试写，升级轻量获客组解锁一稿多态' });
  }
  if (!isProOrAbove && (uniqueKeywords.length > 1 || input.competitorCitationContext)) {
    throw AppError.of({ code: 'GEO_PLAN_UPGRADE_REQUIRED', httpStatus: 403, message: '多词批量矩阵与竞品跟写仅限专业版/企业版' });
  }
  if (uniqueKeywords.length > MAX_PRO_KEYWORDS_PER_BATCH) {
    throw AppError.validation({}, `单批次最多同时选择 ${MAX_PRO_KEYWORDS_PER_BATCH} 个意图词`);
  }

  // 2. 多门店归属校验 + 配图场景白名单校验（P0-3, P0-4）
  const keywords = await assertKeywordsOwnedAndStoreAccessible(ctx, uniqueKeywords, input.storeId);
  if (input.mediaFileIds && input.mediaFileIds.length > 0) {
    const confirmed = await deps.fileQueryPort.getConfirmedFilesBatch!(ctx.tenantId, input.mediaFileIds);
    if (confirmed.length !== new Set(input.mediaFileIds).size) {
      throw AppError.of({ code: 'FILE_NOT_CONFIRMED', httpStatus: 409, message: '存在未确认或无权访问的配图文件' });
    }
    for (const f of confirmed) {
      if (!GEO_ALLOWED_MEDIA_SCENES.has(`${f.bizDomain}:${f.bizScene}`)) {
        throw AppError.of({ code: 'FILE_POLICY_VIOLATION', httpStatus: 403, message: '禁止引用非内容配图场景文件' });
      }
    }
  }

  // 3. 最前置幂等重放检查（先排序防参数乱序误报 409，按精确列 batch_idempotency_key 查询，复用原 batchGroupId）
  const fingerprint = hashBatchFingerprint([...uniqueKeywords].sort(), [...uniqueChannels].sort(), input.competitorCitationContext);
  const existingRows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    geoRepository.listSyndicateContentsByBatchIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
  );
  if (existingRows.length > 0) {
    assertSameBatchFingerprintOrThrow409(existingRows[0]!, fingerprint);
  }
  const batchGroupId = existingRows[0]?.batchGroupId ?? IdFactory.geoSyndicateBatch();
  const existingKeySet = new Set(existingRows.map((r) => `${r.keywordId}:${r.channel}`));
  const pendingPairs = keywords.flatMap((kw) =>
    uniqueChannels
      .filter((ch) => !existingKeySet.has(`${kw.id}:${ch}`))
      .map((channel) => ({ kw, channel })),
  );
  if (pendingPairs.length === 0) {
    return assembleBatchResponse(ctx, batchGroupId, existingRows, []);
  }

  // 4. 最前置只读动态余额预检（经 creditQueryPort.getSpendableSummary(ctx) 同时校验账户未冻结与退款暂停桶 + 1.3x 冗余）或 TRIAL 占位
  let trialReserved = false;
  if (sub.planCode === 'TRIAL') {
    await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const state = await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId);
      if (state.trialDraftUsed >= entitlements.trialDraftLimit) {
        throw AppError.of({ code: 'GEO_TRIAL_DRAFT_EXHAUSTED', httpStatus: 403, message: '体验版免费试写配额已用完，请升级套餐' });
      }
      await geoProbeRepository.updateTenantState(tx, ctx.tenantId, { trialDraftUsed: state.trialDraftUsed + 1 });
      trialReserved = true;
    });
  } else {
    const maxHoldPerVariant = await deps.contentRewriter.estimateMaxHoldPointsPerVariant();
    await deps.creditPrecheck.assertSufficientPoints(
      ctx,
      Math.ceil(pendingPairs.length * maxHoldPerVariant * 1.3),
    );
  }

  // 5. 有界并发改写（经真实 modelRuntime.chat.invoke）+ 先合规后生图（P0-2, P0-3）
  const profile = await deps.businessProfileReader.getTenantProfile(ctx.tenantId);
  const playbook = getGeoIndustryPlaybook(profile.industry, profile.subIndustry);
  const settled = await runWithConcurrency(pendingPairs, REWRITE_CONCURRENCY, async ({ kw, channel }) => {
    const allowSoftCode = !ANTI_DIVERSION_CHANNELS.has(channel);
    const variant = await deps.contentRewriter.rewriteForChannel(ctx, {
      keyword: kw.keyword,
      channel,
      industry: profile.industry,
      subIndustry: profile.subIndustry,
      formula: playbook.channelFormulas[channel] ?? '',
      competitorCitationContext: input.competitorCitationContext,
      softAttributionCode: allowSoftCode ? input.softAttributionCode : undefined,
      // TRIAL 免费试写采用平台吸收边界，正式版走标准单次 Hold/Commit/Release
      billingMode: sub.planCode === 'TRIAL' ? 'TRIAL_WAIVED' : 'TENANT_METERED',
      idempotencyKey: `${input.idempotencyKey}:${kw.id}:${channel}`,
    });

    // 先跑 980 行业 + 反导流合规校验，违规稿件绝不预先渲染上传 COS（P0-2）
    const compliance = await deps.complianceCheck.checkFields(
      ctx,
      {
        title: variant.title,
        summary: variant.summary,
        bodyMarkdown: variant.bodyMarkdown,
        tags: variant.tags.join(' '),
        infoCards: variant.infoCardSlides.map((s) => `${s.heading} ${s.bullets.join(' ')}`).join('\n'),
      },
      { industry: profile.industry, channel },
    );

    let mediaFileIds = [...(input.mediaFileIds ?? [])];
    let mediaSource: GeoMediaSource = mediaFileIds.length > 0 ? 'UPLOADED' : 'NONE';
    if (compliance.passed && ANTI_DIVERSION_CHANNELS.has(channel) && mediaFileIds.length === 0) {
      mediaFileIds = await deps.infoCardService.renderAndStoreCardSet(ctx, {
        brandName: profile.brandName,
        slides: variant.infoCardSlides,
      });
      mediaSource = 'INFOCARD_AUTO';
    }

    return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      geoRepository.createSyndicateContent(tx, ctx.tenantId, {
        batchGroupId,
        batchIdempotencyKey: input.idempotencyKey,
        batchFingerprint: fingerprint,
        keywordId: kw.id as GeoKeywordId,
        channel,
        publishMode: defaultPublishModeForChannel(channel),
        title: variant.title,
        summary: variant.summary,
        bodyMarkdown: variant.bodyMarkdown,
        tagsJson: variant.tags,
        mediaFileIdsJson: mediaFileIds,
        mediaSource,
        infoCardSlidesJson: variant.infoCardSlides,
        softAttributionCode: allowSoftCode ? (input.softAttributionCode ?? null) : null,
        complianceState: compliance.passed ? 'PASS' : 'REJECTED',
        publishStatus: compliance.passed ? 'PENDING_APPROVAL' : 'DRAFT',
        idempotencyKey: `${input.idempotencyKey}:${kw.id}:${channel}`,
      }),
    );
  });

  // TRIAL 全部失败时回滚试写配额占位
  if (trialReserved && settled.every((r) => r.status === 'rejected')) {
    await rollbackTrialDraftUsed(deps.db, ctx.tenantId);
  }
  return assembleBatchResponse(ctx, batchGroupId, [...existingRows, ...extractFulfilled(settled)], extractFailed(settled));
}
```

```ts
// [拟新增适配器片段] @lingshu/model-runtime 真实调用（严格对齐 ModelTargetSchema & 扩展 SubCallBillingContext）
// 同步在 packages/model-runtime/src/types.ts 扩展 SubCallBillingContext：
//   | { readonly mode: 'PLATFORM_WAIVED'; readonly reason: string }
// 并在 packages/model-runtime/src/core/runtime-pipeline.ts:412 置 isCandidateCostOnly = true（仅记租户级 COGS、跳过用户 Hold）
const res = await modelRuntime.chat.invoke(ctx, {
  target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT },
  idempotencyKey: req.idempotencyKey,
  maxOutputTokens: 2048,
  outputSchema: GeoChannelVariantOutputSchema,
  billingContext: req.billingMode === 'TRIAL_WAIVED'
    ? { mode: 'PLATFORM_WAIVED', reason: 'geo_trial_free_draft' }
    : undefined,
  messages: buildChannelRewriteMessages(req),
});
```

### 3.2 批量派发、日频护栏、错峰 Nonce 防误消费与离线入队（P0-2, P0-3, P0-5, P1-3）

> **审查要点**：① 最前置 `allowAutoPublish` 校验拦截 `TRIAL`；② 循环内单渠道异常隔离，不阻断同批其他渠道；③ 二次合规检查覆盖 `title`/`summary`/`bodyMarkdown`/`tags`/`infoCardSlides`；④ 错峰写 `schedule_nonce` 并由消费端 CAS 校验 + 5 分钟过期扫表补偿；⑤ 离线选择 `allowOfflineQueue: true` 真实对接 `desktopRepository.enqueueOfflineExecution`。

```ts
// [拟新增逻辑] batchDispatch 核心守卫与异常隔离片段
const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
if (!getGeoPlanEntitlements(sub.planCode).allowAutoPublish) {
  throw AppError.of({ code: 'GEO_AUTO_PUBLISH_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持自动发布，请升级至轻量获客组' });
}

const dispatched = [], scheduled = [], queuedOffline = [], failed = [];
for (const item of input.items) {
  try {
    const isFormalPublish = item.publishMode === 'AUTO_PUBLISH' || item.publishMode === 'WECHAT_MASS_SEND';
    if (isFormalPublish && ctx.role === 'store_operator') {
      throw AppError.forbidden('门店运营仅可保存草稿，正式发布需由老板或店长审批');
    }
    const content = await assertContentAndSlotStoreAccessible(ctx, item.contentId, item.targetSlotId);
    // 服务端二次全字段合规 + 反导流强检（含 summary 与 infoCardSlides）
    const recheck = await deps.complianceCheck.checkFields(
      ctx,
      {
        title: content.title,
        summary: content.summary,
        bodyMarkdown: content.bodyMarkdown,
        tags: content.tagsJson.join(' '),
        infoCards: extractInfoCardTexts(content),
      },
      { industry: profile.industry, channel: content.channel },
    );
    if (!recheck.passed) {
      throw AppError.of({ code: 'GEO_CONTENT_COMPLIANCE_BLOCKED', httpStatus: 422, message: recheck.reasons.join('；') });
    }

    if (item.scheduleAt && item.scheduleAt.getTime() > Date.now()) {
      const scheduleNonce = IdFactory.trace();
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const locked = await geoRepository.lockSyndicateContentById(tx, ctx.tenantId, item.contentId);
        assertCanTransitionToScheduled(locked);
        await geoRepository.updateSyndicateContent(tx, ctx.tenantId, item.contentId, {
          publishMode: item.publishMode,
          targetSlotId: item.targetSlotId,
          scheduledAt: item.scheduleAt,
          scheduleNonce,
          publishStatus: 'SCHEDULED',
        });
      });
      await deps.jobEnqueue.enqueueDelayedSyndicateDispatch({
        tenantId: ctx.tenantId,
        contentId: item.contentId,
        scheduleNonce,
        delayMs: Math.max(0, item.scheduleAt.getTime() - Date.now()),
        idempotencyKey: `geo_sched:${ctx.tenantId}:${item.contentId}:${scheduleNonce}`,
      });
      scheduled.push({ contentId: item.contentId, scheduledAt: item.scheduleAt.toISOString() });
      continue;
    }

    // 立即派发（在线 WSS / 离线按 allowOfflineQueue 走 enqueueOfflineExecution）
    const outcome = await dispatchOneImmediately(ctx, content, item);
    (outcome.queuedOffline ? queuedOffline : dispatched).push(outcome);
  } catch (err) {
    // 单渠道隔离：记录失败明细但不中断同批次其余渠道（P0-5）
    failed.push({ contentId: item.contentId, code: err instanceof AppError ? err.code : 'DISPATCH_FAILED', message: err instanceof Error ? err.message : '派发失败' });
  }
}
```

### 3.3 工作台 `HITL_DECISION` 事务链注册（`apps/agent-worker/src/system-packs/geo-approvals.ts`，P0-7）

> **审查要点（P0-7）**：在 `geo-approvals.ts` 注册 `geo_batch_syndicate_dispatch`（`L2_INLINE_CONFIRM`）与 `HitlCustomCardBuilder`；「确认派发」「全部存草稿」「错峰排队」统一通过 `HITL_DECISION`（`editedArgs`）收口，绝不悬空审批单。

```ts
// [拟新增至] apps/agent-worker/src/system-packs/geo-approvals.ts
const batchDispatchTool: ToolSpec<typeof GeoBatchSyndicateApprovalSchema> = {
  name: 'geo_batch_syndicate_dispatch',
  description: '提交一稿多态多渠道分发审批（支持正式发布、存草稿与错峰排队）',
  parameters: GeoBatchSyndicateApprovalSchema,
  minPlanCode: 'LITE',
  requiredPermission: 'content.generate', // 正式发布由 batchDispatch 内按角色再校验 content.publish
  hitlLevel: 'L2_INLINE_CONFIRM',
  async execute(ctx, args) {
    return deps.syndicateService!.batchDispatch(ctx, {
      items: args.items,
      idempotencyKey: `hitl_batch:${args.batchGroupId}`,
    });
  },
};

// builders.set('geo_batch_syndicate_dispatch', async (ctx, input) => { ... 构造 GeoMultiSyndicateCardPropsSchema（含 approvalId）返回 geo_multi_syndicate 业务卡 })
```

---

## 4. 桌面端安全下载、本地去重与驱动骨架（`apps/desktop-agent` & `apps/api`）

### 4.1 设备端白名单预签名下载（拟修改 `apps/api/src/modules/desktop/public-desktop.routes.ts`，P0-4）

> **审查要点（P0-4）**：① 真实路由前缀 `/api/v1/public/desktop/...`；② 复用 `deps.desktopService.assertExecutionOwnedByDevice`（兼容 `aldg_*` 与 `dexec_*`，放行 `DISPATCHING`/`RUNNING`/`NEED_HUMAN`）；③ 校验 `fileId` 在执行参数白名单且 `fileQueryPort.getConfirmedFile` 属于内容配图场景；④ 调用 `fileQueryPort.getSignedReadUrl(device.tenantId, fileId, 120)`。

```ts
// [拟新增路由] POST /api/v1/public/desktop/executions/:executionId/files/:fileId/presign-download
app.post('/api/v1/public/desktop/executions/:executionId/files/:fileId/presign-download', async (req) => {
  const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
  const { executionId, fileId } = req.params as { executionId: string; fileId: string };
  if (!deps.fileQueryPort) throw AppError.internal('文件查询端口未装配');

  const ownership = await deps.desktopService.assertExecutionOwnedByDevice(device, executionId);
  if (!['DISPATCHING', 'RUNNING', 'NEED_HUMAN'].includes(ownership.status)) {
    throw AppError.forbidden('当前执行任务非活跃运行态，禁止拉取配图');
  }
  const allowedIds = extractAllowedFileIdsFromArgs(ownership.argsJson);
  if (!allowedIds.has(fileId)) {
    throw AppError.forbidden('请求文件不在当前执行授权白名单内');
  }
  const confirmed = await deps.fileQueryPort.getConfirmedFile(device.tenantId, fileId as FileId);
  if (!GEO_ALLOWED_MEDIA_SCENES.has(`${confirmed.bizDomain}:${confirmed.bizScene}`)) {
    throw AppError.forbidden('目标文件场景不允许设备端下载');
  }
  const signed = await deps.fileQueryPort.getSignedReadUrl(device.tenantId, fileId as FileId, 120);
  return ApiResult.ok({ ...signed, mimeType: confirmed.mimeType, originalFileName: confirmed.originalFileName }, IdFactory.trace());
});
```

### 4.2 槽位管理器同步幂等去重与 `runPromise` 顶层 `finally` 清理（`slot-manager.ts`，P0-5, P1-4, R2-P1-2）

> **审查要点**：① `acceptDispatch` 保持真实**同步签名**（供 `wss-client.ts` 立即回发 `hands.ack`），初始化时同步加载 `userDataDir/idempotency-cache.json` 至内存 Map（写入时异步落盘）；② 命中 `inFlightKeys` 返回 `{ accepted: false, errorCode: 'DESKTOP_EXECUTION_DUPLICATE_IN_FLIGHT' }`（严禁 `throw`）；命中已完成缓存返回 `{ accepted: true }` 并在微任务中补发 `deps.onResult(...)`；`*.backfill_url` 不写 24h 去重缓存；③ `execTempDir` 清零与 `inFlightKeys.delete` 置于 `runPromise` 的 `finally` 块中。

```ts
// [拟增强] apps/desktop-agent/src/main/slot-manager.ts（同步 acceptDispatch + 异步 runPromise）
acceptDispatch(dispatch: DesktopDispatchMessage): { accepted: boolean; errorCode?: string; errorMessage?: string } {
  const { executionId, idempotencyKey, actionCode } = dispatch;
  const cached = this.idempotencyMap.get(idempotencyKey);
  if (cached && cached.expiresAt > Date.now()) {
    queueMicrotask(() => this.deps.onResult(executionId, cached.result));
    return { accepted: true };
  }
  if (this.inFlightKeys.has(idempotencyKey)) {
    return { accepted: false, errorCode: 'DESKTOP_EXECUTION_DUPLICATE_IN_FLIGHT', errorMessage: '相同幂等键任务正在执行中' };
  }
  this.inFlightKeys.add(idempotencyKey);
  const execTempDir = path.join(os.tmpdir(), `lingshu-exec-${safeId(executionId)}`);

  const runPromise = (async () => {
    try {
      await fs.mkdir(execTempDir, { recursive: true });
      const ctx: DesktopDriverContext = {
        ...baseCtx,
        downloadTempFile: (fileId) => this.downloadAuthorizedFileToDir(executionId, fileId, execTempDir),
      };
      const result = await driver.execute(ctx, dispatch.args);
      if (!actionCode.endsWith('.backfill_url')) {
        this.recordCompletedIdempotency(idempotencyKey, result, 24 * 3600_000); // 写内存 Map + 异步落盘
      }
      await this.deps.onResult(executionId, result);
    } finally {
      this.inFlightKeys.delete(idempotencyKey);
      await fs.rm(execTempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  })();
  this.trackRunPromise(executionId, runPromise);
  return { accepted: true };
}
```

### 4.3 真实 `DesktopActionDriver` 驱动骨架（4 发布 + 2 二次回查，P0-4, P0-6）

> **审查要点（P0-4, P0-6）**：严格对齐 `apps/desktop-agent/src/drivers/types.ts`：`scope: 'BROWSER_SLOT'`、两参数 `execute(ctx, args)`、`ctx.page`、`ctx.requestHumanTakeover(reason, hint)`、返回 `{ summary, data, evidenceFileIds }`；同步提供小红书/抖音审核中作品列表二次回查驱动骨架。

```ts
// [拟新增] apps/desktop-agent/src/drivers/xiaohongshu-note.driver.ts
// toutiao.article / sohu.article / douyin.imagetext 遵循完全同构的 DesktopActionDriver 契约
export const xiaohongshuNoteDriver: DesktopActionDriver<XhsNoteArgs, SyndicatePublishOutput> = {
  actionCode: 'xiaohongshu.note',
  scope: 'BROWSER_SLOT',
  async execute(ctx, args) {
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');
    if (!ctx.downloadTempFile) throw new Error('DESKTOP_TEMP_DOWNLOAD_UNAVAILABLE');
    if (args.mediaFileIds.length === 0 || args.mediaFileIds.length > 9) {
      throw new Error('XHS_MEDIA_REQUIRED: 小红书图文需提供 1~9 张 3:4 图片');
    }

    const localPaths: string[] = [];
    for (const fileId of args.mediaFileIds) {
      localPaths.push(await ctx.downloadTempFile(fileId));
    }

    await ctx.reportProgress('RUNNING', '正在打开小红书创作者图文发布页');
    await page.goto('https://creator.xiaohongshu.com/publish/publish?target=image', { waitUntil: 'domcontentloaded' });
    if (await detectLoginOrCaptcha(page)) {
      const takeover = await ctx.requestHumanTakeover('CAPTCHA_REQUIRED', '请在桌面端完成小红书扫码或滑块验证后点击继续');
      if (takeover !== 'RESUMED') throw new Error('DESKTOP_HUMAN_TAKEOVER_TIMEOUT');
    }

    await uploadImagesWithRetry(page, localPaths);
    await humanTypeTitleAndBody(page, args.title, args.bodyMarkdown, args.tags);
    const result = args.mode === 'DRAFT'
      ? await clickSaveDraftAndConfirm(page)
      : await clickPublishAndExtractUrl(page);

    const evidence = await ctx.captureAndUploadEvidence('xiaohongshu_publish_result');
    return {
      summary: args.mode === 'DRAFT' ? '已保存至小红书草稿箱' : (result.publishedUrl ? '已发布小红书图文笔记' : '已提交小红书发布（审核中，待自动回查直链）'),
      data: {
        draftSaved: args.mode === 'DRAFT',
        publishedUrl: result.publishedUrl ?? null,
        needsBackfillUrl: args.mode === 'PUBLISH' && !result.publishedUrl,
      },
      evidenceFileIds: [evidence.fileId],
    };
  },
};

// [拟新增] apps/desktop-agent/src/drivers/xiaohongshu-backfill-url.driver.ts（抖音 douyin.backfill_url 同构）
// 回调经 GeoDesktopSettledEnqueuePayload 透传 actionCode/contentId/backfillAttempt/errorCode 独立路由至 onBackfillUrlSettled
export const xiaohongshuBackfillUrlDriver: DesktopActionDriver<
  { readonly contentId: string; readonly expectedTitle: string; readonly backfillAttempt: 1 | 2 | 3 },
  { readonly found: boolean; readonly publishedUrl: string | null; readonly skippedReason?: 'LOGIN_EXPIRED' }
> = {
  actionCode: 'xiaohongshu.backfill_url',
  scope: 'BROWSER_SLOT',
  async execute(ctx, args) {
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');
    await page.goto('https://creator.xiaohongshu.com/new/note-manager', { waitUntil: 'domcontentloaded' });
    if (await detectLoginOrCaptcha(page)) {
      // 正常静默返回（不抛异常不报 FAILED，避免槽位停留在 BUSY），交由 onBackfillUrlSettled 推进下一档重试
      return {
        summary: '创作者后台登录态过期，已静默跳过本次直链回查',
        data: { found: false, publishedUrl: null, skippedReason: 'LOGIN_EXPIRED' },
        evidenceFileIds: [],
      };
    }
    const publishedUrl = await matchPublishedNoteUrlByTitle(page, args.expectedTitle);
    const evidenceFileIds = publishedUrl ? [(await ctx.captureAndUploadEvidence('xhs_backfill_hit')).fileId] : [];
    return {
      summary: publishedUrl ? '已回查到小红书审核通过笔记链接' : '作品仍在审核中，暂未暴露直链',
      data: { found: Boolean(publishedUrl), publishedUrl },
      evidenceFileIds,
    };
  },
};
```
