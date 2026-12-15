import { z } from 'zod';
import { HitlLevelSchema, type HitlLevel } from './hitl-handoff.js';

/**
 * 分级 HITL 动作覆写键校验、3 级优先级解析纯函数与内置动作目录（SSOT）
 */

const HITL_KEY_CHAR_PATTERN = /^[a-z][a-z0-9._*-]{1,127}$/;
const CONNECTOR_WILDCARD_PATTERN = /^connector\.([a-z0-9_-]+)\.\*$/;
const CONNECTOR_EXACT_PATTERN = /^connector\.([a-z0-9_-]+)\.([a-z0-9_.-]+)$/;

/**
 * 校验 HITL 覆写键格式：
 * - 允许小写字母开头、长度 2~128、仅含 `[a-z0-9._*-]`
 * - 若包含 `*`，则必须精确为 `connector.write.*` 或 `connector.<connectorId>.*`（禁止前置/中段/多星号通配）
 */
export function isValidHitlActionOverrideKey(key: string): boolean {
  if (!HITL_KEY_CHAR_PATTERN.test(key)) return false;
  if (!key.includes('*')) return true;
  return key === 'connector.write.*' || CONNECTOR_WILDCARD_PATTERN.test(key);
}

export const HitlActionOverrideKeySchema = z
  .string()
  .refine(
    isValidHitlActionOverrideKey,
    '审批动作键格式不合法，通配符仅支持 connector.<连接器ID>.* 或 connector.write.*',
  );

export const HitlActionOverrideMapSchema = z.record(HitlActionOverrideKeySchema, HitlLevelSchema);

/** HITL 规则命中来源（按优先级从高到低） */
export const HITL_OVERRIDE_MATCH_SOURCES = [
  'EXACT',
  'CONNECTOR_WILDCARD',
  'CATEGORY_WILDCARD',
  'TOOL_DEFAULT',
] as const;
export const HitlOverrideMatchSourceSchema = z.enum(HITL_OVERRIDE_MATCH_SOURCES);
export type HitlOverrideMatchSource = z.infer<typeof HitlOverrideMatchSourceSchema>;

/** 命中来源中文展示字典 */
export const HITL_MATCH_SOURCE_LABELS: Readonly<Record<HitlOverrideMatchSource, string>> = {
  EXACT: '精确规则',
  CONNECTOR_WILDCARD: '连接器范围',
  CATEGORY_WILDCARD: '全局范围',
  TOOL_DEFAULT: '工具默认',
};

export interface ResolvedHitlOverride {
  readonly level: HitlLevel;
  readonly matchSource: HitlOverrideMatchSource;
  readonly matchedKey: string | null;
}

const HITL_LEVEL_RANK: Readonly<Record<HitlLevel, number>> = {
  L1_AUTO: 1,
  L2_INLINE_CONFIRM: 2,
  L3_STRONG_APPROVAL: 3,
};

/**
 * 3 级优先级解析 HITL 审批等级（前后端与 Runtime 共享唯一真源）：
 * 1. 精确动作键（EXACT）
 * 2. 连接器级通配 `connector.<connectorId>.*`（CONNECTOR_WILDCARD）
 * 3. 外部写操作类别通配 `connector.write.*`（CATEGORY_WILDCARD，仅 isExternalWrite=true 且 connector.* 生效）
 * 4. 工具默认等级（TOOL_DEFAULT）
 *
 * 硬红线防降级（BR-06）：当 `isHardRedline === true` 时，覆写结果等级低于工具默认等级将被回退为工具默认。
 */
export function resolveHitlActionOverride(
  actionType: string,
  overrides: Readonly<Record<string, HitlLevel>> | undefined,
  opts: {
    readonly defaultLevel: HitlLevel;
    readonly isExternalWrite?: boolean;
    readonly isHardRedline?: boolean;
  },
): ResolvedHitlOverride {
  let candidate: ResolvedHitlOverride | null = null;

  if (overrides?.[actionType]) {
    candidate = {
      level: overrides[actionType],
      matchSource: 'EXACT',
      matchedKey: actionType,
    };
  }

  if (!candidate && overrides) {
    const connMatch = CONNECTOR_EXACT_PATTERN.exec(actionType);
    if (connMatch) {
      const connKey = `connector.${connMatch[1]}.*`;
      if (overrides[connKey]) {
        candidate = {
          level: overrides[connKey],
          matchSource: 'CONNECTOR_WILDCARD',
          matchedKey: connKey,
        };
      }
    }
  }

  if (!candidate && overrides && opts.isExternalWrite && actionType.startsWith('connector.')) {
    const catKey = 'connector.write.*';
    if (overrides[catKey]) {
      candidate = {
        level: overrides[catKey],
        matchSource: 'CATEGORY_WILDCARD',
        matchedKey: catKey,
      };
    }
  }

  if (!candidate) {
    return { level: opts.defaultLevel, matchSource: 'TOOL_DEFAULT', matchedKey: null };
  }

  if (opts.isHardRedline && HITL_LEVEL_RANK[candidate.level] < HITL_LEVEL_RANK[opts.defaultLevel]) {
    return { level: opts.defaultLevel, matchSource: 'TOOL_DEFAULT', matchedKey: null };
  }

  return candidate;
}

export interface HitlActionCatalogItemDto {
  readonly actionKey: string;
  readonly label: string;
  readonly description: string;
  readonly defaultLevel: HitlLevel;
  readonly isExternalWrite: boolean;
  readonly isHardRedline: boolean;
  readonly matchScope: 'EXACT' | 'CONNECTOR_WILDCARD' | 'CATEGORY_WILDCARD';
}

export interface HitlConnectorActionGroupDto {
  readonly connectorId: string;
  readonly connectorSlug: string;
  readonly connectorName: string;
  readonly wildcardKey: string;
  readonly actions: readonly HitlActionCatalogItemDto[];
}

export interface HitlActionCatalogDto {
  readonly builtinActions: readonly HitlActionCatalogItemDto[];
  readonly connectorGroups: readonly HitlConnectorActionGroupDto[];
  readonly categoryWildcards: readonly HitlActionCatalogItemDto[];
}

/** 平台内置治理动作目录 */
export const BUILTIN_HITL_ACTION_CATALOG: readonly HitlActionCatalogItemDto[] = [
  {
    actionKey: 'agent.handoff',
    label: '跨员工业务移交',
    description: '将线索或当前会话结构化移交给其他专职数字员工跟进',
    defaultLevel: 'L2_INLINE_CONFIRM',
    isExternalWrite: false,
    isHardRedline: false,
    matchScope: 'EXACT',
  },
];

/** 全局范围通配动作目录 */
export const HITL_CATEGORY_WILDCARD_CATALOG: readonly HitlActionCatalogItemDto[] = [
  {
    actionKey: 'connector.write.*',
    label: '全部外部连接器写操作',
    description: '对所有标记为外部写入的连接器工具生效（不覆盖只读查询工具，优先级低于精确与连接器规则）',
    defaultLevel: 'L2_INLINE_CONFIRM',
    isExternalWrite: true,
    isHardRedline: false,
    matchScope: 'CATEGORY_WILDCARD',
  },
];
