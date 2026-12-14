import { z } from 'zod';

export const ASSET_ICONS = {
  product: '产品手册', price: '价目表', faq: '常见问答', service: '售后服务',
  policy: '规章制度', training: '培训资料', procedure: '操作流程', cases: '案例库',
  document: '文档', plug: '连接器', robot: '数字员工', book: '知识库',
  chart: '数据分析', store: '门店', cart: '电商', users: '客户管理',
  message: '客服', calendar: '日程', pen: '内容创作', image: '图片',
  globe: '网站', database: '数据库', mail: '邮件', campaign: '推广',
} as const;
export type AssetIconKey = keyof typeof ASSET_ICONS;
export const ICON_SIDE = 48;
export const ICON_PREFIX = 'rgba48:';
export const MECHA_ICON_PREFIX = 'mecha:';
export const MECHA_ICON_ROLES = [
  'orchestrator',
  'acquisition',
  'wecom_basic',
  'legal',
  'geo',
  'radar',
  'growth_trial',
  'voice_outbound',
  'live_host',
  'multi_store_brain',
  'private_skill',
] as const;
export type MechaIconRole = (typeof MECHA_ICON_ROLES)[number];
// 固定长度 RGBA 像素避免执行外部资源或任意图片载荷，48² × 4 字节恰好整除 3。
const pixels = z.string().length(ICON_PREFIX.length + ICON_SIDE ** 2 * 4 / 3 * 4)
  .regex(/^rgba48:[A-Za-z0-9+/]+$/);
const builtIn = z.string().refine((key) => Object.hasOwn(ASSET_ICONS, key), '不支持的内置图标');
const mechaPreset = z
  .string()
  .refine(
    (key) =>
      key.startsWith(MECHA_ICON_PREFIX) &&
      (MECHA_ICON_ROLES as readonly string[]).includes(key.slice(MECHA_ICON_PREFIX.length)),
    '不支持的机甲形象',
  );
export const AssetIconSchema = z.union([builtIn, mechaPreset, pixels]);
/** 已有预设和连接器允许保留短标识，展示端只解析白名单与像素。 */
export function optionalAssetIcon(legacyLimit?: number) {
  const schema = legacyLimit
    ? AssetIconSchema.or(z.string().trim().max(legacyLimit).refine((s) => !s.startsWith(ICON_PREFIX)))
    : AssetIconSchema;
  return schema.nullable().optional();
}

export interface AgentPresetDraft {
  readonly agentCode: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly category?: string;
  readonly description?: string;
  readonly systemPrompt: string;
  readonly modelProfileKey?: string;
  readonly allowedTools?: readonly string[];
  readonly boundSkillCodes?: readonly string[] | null;
  readonly hitlActionOverrides?: Readonly<Record<string, 'L1_AUTO' | 'L2_INLINE_CONFIRM' | 'L3_STRONG_APPROVAL'>>;
}

export interface AgentPresetListItem {
  readonly id?: string;
  readonly agentCode: string;
  readonly name: string;
  readonly description?: string;
  readonly icon: string | null;
  readonly category?: string;
  readonly isOfficial?: boolean;
  readonly isProtected?: boolean;
  readonly status?: 'ACTIVE' | 'DISABLED';
  readonly publishedVersion: number | null;
  readonly canaryVersion?: number | null;
  readonly canaryPercent?: number;
  readonly canaryTenantIds?: readonly string[];
  readonly updatedAt?: string;
}

export interface AgentPresetVersionDto {
  readonly id: string;
  readonly presetId: string;
  readonly agentCode: string;
  readonly version: number;
  readonly status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  readonly systemPrompt: string;
  readonly modelProfileKey: string;
  readonly allowedTools: readonly string[];
  readonly allowExternalConnectors: boolean;
  readonly boundSkillCodes: readonly string[] | null;
  readonly harnessPolicy?: Record<string, unknown>;
  readonly hitlActionOverrides: Readonly<Record<string, 'L1_AUTO' | 'L2_INLINE_CONFIRM' | 'L3_STRONG_APPROVAL'>>;
  readonly changeNote: string;
  readonly publishedAt: string | null;
  readonly createdAt: string;
}
