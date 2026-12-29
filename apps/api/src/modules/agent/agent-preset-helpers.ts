import { boundFeaturedCodes } from '@lingshu/shared';
import type { AgentPresetVersionRow, ConnectorRow } from '@lingshu/db';
import {
  AGENT_KERNEL_INVARIANTS,
  AgentWorkspaceEntrySchema,
  AppError,
  BUILTIN_HITL_ACTION_CATALOG,
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  HITL_CATEGORY_WILDCARD_CATALOG,
  resolveHarnessRunPolicy,
  type AgentConnectorPolicy,
  type AgentInteractionMode,
  type AgentKbPolicy,
  type AgentPresetVersionDto,
  type AgentSystemPackBinding,
  type AgentWorkspaceEntry,
  type ChatRoutingProfileSummaryDto,
  type HarnessRunPolicyInput,
  type HitlActionCatalogDto,
  type HitlConnectorActionGroupDto,
  type HitlLevel,
} from '@lingshu/shared';

/** 只读模型路由查询窄端口（跨模块隔离，禁止 agent 模块直查 model_routing_profiles 表） */
export interface ModelRoutingQueryPort {
  listChatProfiles(): Promise<readonly ChatRoutingProfileSummaryDto[]>;
  findProfileByKey(profileKey: string): Promise<{
    readonly profileKey: string;
    readonly displayName: string;
    readonly taskType: string;
    readonly status: string;
  } | null>;
}

export interface PresetInteractionConfig {
  readonly interactionMode: AgentInteractionMode;
  readonly delegationPrompt: string | null;
  readonly workspaceEntry: AgentWorkspaceEntry | null;
}

/**
 * 校验并规范化数字员工的商家端交互模式配置：
 * 1) 受保护总管家锁定 orchestrator_hub，禁止修改；
 * 2) 非总管家禁止设为 orchestrator_hub（保证总管家主入口全系统唯一）；
 * 3) orchestrator_delegated 允许选填 delegationPrompt 并清空 workspaceEntry；
 * 4) dedicated_workspace 必填合法 workspaceEntry 并清空 delegationPrompt。
 */
export function normalizeAndValidatePresetInteractionConfig(
  target: { readonly agentCode: string; readonly isProtected: boolean },
  current: PresetInteractionConfig,
  patch: Partial<PresetInteractionConfig>,
): PresetInteractionConfig {
  const isOrchestrator =
    target.isProtected || target.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
  const nextMode = patch.interactionMode ?? current.interactionMode;

  if (isOrchestrator) {
    if (patch.interactionMode !== undefined && patch.interactionMode !== 'orchestrator_hub') {
      throw AppError.of({
        code: 'AGENT_PRESET_PROTECTED',
        httpStatus: 422,
        message: '系统核心总管家的交互模式锁定为总管家主入口，不可修改',
      });
    }
    return { interactionMode: 'orchestrator_hub', delegationPrompt: null, workspaceEntry: null };
  }

  if (nextMode === 'orchestrator_hub') {
    throw AppError.of({
      code: 'AGENT_PRESET_INVALID',
      httpStatus: 422,
      message: '仅系统总管家可使用总管家主入口模式',
    });
  }

  if (nextMode === 'dedicated_workspace') {
    const rawEntry =
      patch.workspaceEntry !== undefined ? patch.workspaceEntry : current.workspaceEntry;
    const parsed = AgentWorkspaceEntrySchema.safeParse(rawEntry);
    if (!parsed.success) {
      throw AppError.of({
        code: 'AGENT_PRESET_INVALID',
        httpStatus: 422,
        message: '岗位专属空间模式必须配置合法的站内路由与入口按钮文案',
      });
    }
    return {
      interactionMode: 'dedicated_workspace',
      delegationPrompt: null,
      workspaceEntry: parsed.data,
    };
  }

  const rawPrompt =
    patch.delegationPrompt !== undefined ? patch.delegationPrompt : current.delegationPrompt;
  const trimmedPrompt = rawPrompt?.trim() ?? '';
  return {
    interactionMode: 'orchestrator_delegated',
    delegationPrompt: trimmedPrompt.length > 0 ? trimmedPrompt : null,
    workspaceEntry: null,
  };
}

/**
 * 总管家全局视野与能力上界硬锁定校验（BR-10）：
 * 受保护总管家（isProtected / orchestrator_hub）必须保持 connectorPolicy=ALL、kbPolicy=ALL、boundSkillCodes=null。
 */
export function assertOrchestratorNotNarrowed(
  target: { readonly agentCode: string; readonly isProtected?: boolean; readonly interactionMode?: AgentInteractionMode },
  config: {
    readonly connectorPolicy?: AgentConnectorPolicy;
    readonly kbPolicy?: AgentKbPolicy;
    readonly boundSkillCodes?: readonly string[] | null;
  },
): void {
  const isOrchestrator =
    target.isProtected === true ||
    target.interactionMode === 'orchestrator_hub' ||
    target.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
  if (!isOrchestrator) return;

  if (config.connectorPolicy && config.connectorPolicy.mode !== 'ALL') {
    throw AppError.of({
      code: 'AGENT_ORCHESTRATOR_LOCKED',
      httpStatus: 422,
      message: 'AI 经营总管家的连接器策略锁定为「允许全部已启用连接器」，不可收窄',
    });
  }
  if (config.kbPolicy && config.kbPolicy.mode !== 'ALL') {
    throw AppError.of({
      code: 'AGENT_ORCHESTRATOR_LOCKED',
      httpStatus: 422,
      message: 'AI 经营总管家的知识库策略锁定为「允许检索全部可见知识库」，不可收窄',
    });
  }
  if (config.boundSkillCodes !== undefined && config.boundSkillCodes !== null) {
    throw AppError.of({
      code: 'AGENT_ORCHESTRATOR_LOCKED',
      httpStatus: 422,
      message: 'AI 经营总管家锁定为全局自动发现全部可用技能，不可收窄为技能白名单',
    });
  }
}

export interface DraftVersionPatchFields {
  readonly systemPrompt?: string;
  readonly modelProfileKey?: string;
  readonly allowedTools?: readonly string[];
  readonly featuredSkillCodes?: readonly string[] | null;
  readonly connectorPolicy?: AgentConnectorPolicy;
  readonly kbPolicy?: AgentKbPolicy;
  readonly delegateTargetCodes?: readonly string[] | null;
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly changeNote?: string;
}

function areOrderedArraysEqual(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function areConnectorPoliciesEqual(a: AgentConnectorPolicy, b: AgentConnectorPolicy): boolean {
  return (
    a.mode === b.mode &&
    areStringSetsEqual(a.allowedCategories, b.allowedCategories) &&
    areStringSetsEqual(a.allowedConnectorIds, b.allowedConnectorIds)
  );
}

function areKbPoliciesEqual(a: AgentKbPolicy, b: AgentKbPolicy): boolean {
  return (
    a.mode === b.mode &&
    areStringSetsEqual(a.recommendedBizScopes, b.recommendedBizScopes) &&
    areStringSetsEqual(a.recommendedPlatformKbIds, b.recommendedPlatformKbIds)
  );
}

function normalizeStringSet(arr: readonly string[] | null | undefined): string[] | null {
  if (arr === null || arr === undefined) return null;
  return [...new Set(arr)].sort();
}

function areStringSetsEqual(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  const na = normalizeStringSet(a);
  const nb = normalizeStringSet(b);
  if (na === null && nb === null) return true;
  if (na === null || nb === null) return false;
  if (na.length !== nb.length) return false;
  return na.every((v, i) => v === nb[i]);
}

function areSystemPackBindingsEqual(
  a: readonly AgentSystemPackBinding[] | undefined,
  b: readonly AgentSystemPackBinding[] | undefined,
): boolean {
  if (a === undefined && b === undefined) return true;
  if (!a || !b || a.length !== b.length) return false;
  const sortKey = (x: AgentSystemPackBinding) => x.packCode;
  const sa = [...a].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  const sb = [...b].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  return sa.every(
    (item, idx) =>
      item.packCode === sb[idx]!.packCode &&
      (item.access ?? 'FULL') === (sb[idx]!.access ?? 'FULL') &&
      item.preload === sb[idx]!.preload &&
      areStringSetsEqual(item.allowedToolNames, sb[idx]!.allowedToolNames),
  );
}

function areRecordsEqual(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const ka = Object.keys(a ?? {}).sort();
  const kb = Object.keys(b ?? {}).sort();
  if (ka.length !== kb.length) return false;
  return ka.every((k, i) => k === kb[i] && (a ?? {})[k] === (b ?? {})[k]);
}

/** 语义深比较：判断草稿 PATCH 与数据库现有快照是否存在实质变更（无变更时不递增 configRevision 与 updatedAt） */
export function isPresetVersionConfigEqual(
  row: AgentPresetVersionRow,
  patch: DraftVersionPatchFields,
): boolean {
  if (patch.systemPrompt !== undefined && patch.systemPrompt !== row.systemPrompt) return false;
  if (patch.modelProfileKey !== undefined && patch.modelProfileKey !== row.modelProfileKey) return false;
  if (
    patch.featuredSkillCodes !== undefined &&
    !areOrderedArraysEqual(row.featuredSkillCodes, patch.featuredSkillCodes)
  ) {
    return false;
  }
  if (
    patch.connectorPolicy !== undefined &&
    !areConnectorPoliciesEqual(row.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY, patch.connectorPolicy)
  ) {
    return false;
  }
  if (
    patch.kbPolicy !== undefined &&
    !areKbPoliciesEqual(row.kbPolicy ?? DEFAULT_AGENT_KB_POLICY, patch.kbPolicy)
  ) {
    return false;
  }
  if (patch.changeNote !== undefined && patch.changeNote !== row.changeNote) return false;
  if (patch.allowedTools !== undefined && !areStringSetsEqual(row.allowedTools, patch.allowedTools)) {
    return false;
  }
  if (
    patch.delegateTargetCodes !== undefined &&
    !areStringSetsEqual(row.delegateTargetCodes, patch.delegateTargetCodes)
  ) {
    return false;
  }
  if (
    patch.handoffTargetCodes !== undefined &&
    !areStringSetsEqual(row.handoffTargetCodes, patch.handoffTargetCodes)
  ) {
    return false;
  }
  if (
    patch.boundSkillCodes !== undefined &&
    !areStringSetsEqual(row.boundSkillCodes, patch.boundSkillCodes)
  ) {
    return false;
  }
  if (patch.harnessPolicy !== undefined) {
    const { systemPackBindings: curBindings, ...curScalars } = resolveHarnessRunPolicy(row.harnessPolicy ?? {});
    const { systemPackBindings: nextBindings, ...nextScalars } = resolveHarnessRunPolicy(patch.harnessPolicy);
    if (
      !areRecordsEqual(curScalars as unknown as Record<string, unknown>, nextScalars as unknown as Record<string, unknown>) ||
      !areSystemPackBindingsEqual(curBindings, nextBindings)
    ) {
      return false;
    }
  }
  if (
    patch.hitlActionOverrides !== undefined &&
    !areRecordsEqual(row.hitlActionOverrides ?? {}, patch.hitlActionOverrides)
  ) {
    return false;
  }
  return true;
}

/** 将 DB 行投影为 SSOT AgentPresetVersionDto */
export function toAgentPresetVersionDto(row: AgentPresetVersionRow): AgentPresetVersionDto {
  return {
    id: row.id,
    presetId: row.presetId,
    agentCode: row.agentCode,
    version: row.version,
    status: row.status,
    systemPrompt: row.systemPrompt,
    modelProfileKey: row.modelProfileKey,
    allowedTools: Array.isArray(row.allowedTools) ? row.allowedTools : [],
    featuredSkillCodes: boundFeaturedCodes(row.featuredSkillCodes, row.boundSkillCodes),
    connectorPolicy: row.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY,
    kbPolicy: row.kbPolicy ?? DEFAULT_AGENT_KB_POLICY,
    delegateTargetCodes: Array.isArray(row.delegateTargetCodes) ? row.delegateTargetCodes : null,
    handoffTargetCodes: Array.isArray(row.handoffTargetCodes) ? row.handoffTargetCodes : null,
    boundSkillCodes: Array.isArray(row.boundSkillCodes) ? row.boundSkillCodes : null,
    harnessPolicy: row.harnessPolicy ?? {},
    hitlActionOverrides: row.hitlActionOverrides ?? {},
    changeNote: row.changeNote,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    configRevision: row.configRevision,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 聚合平台已启用连接器的 toolsSnapshot 与内置/全局动作，构造分级 HITL 可选动作目录 */
export function buildHitlActionCatalogFromConnectors(
  connectors: readonly ConnectorRow[],
): HitlActionCatalogDto {
  const connectorGroups: HitlConnectorActionGroupDto[] = [];
  for (const conn of connectors) {
    if (conn.status !== 'ACTIVE') continue;
    const tools = Array.isArray(conn.toolsSnapshot) ? conn.toolsSnapshot : [];
    const wildcardKey = `connector.${conn.id}.*`;
    connectorGroups.push({
      connectorId: conn.id,
      connectorSlug: conn.slug,
      connectorName: conn.name,
      wildcardKey,
      actions: tools.map((t) => ({
        actionKey: `connector.${conn.id}.${t.rawToolName}`,
        label: t.displayName || t.rawToolName,
        description: t.description || '',
        defaultLevel: t.hitlLevel,
        isExternalWrite: Boolean(t.isWriteExternal),
        isHardRedline: t.hitlLevel === 'L3_STRONG_APPROVAL',
        matchScope: 'EXACT' as const,
      })),
    });
  }

  return {
    builtinActions: BUILTIN_HITL_ACTION_CATALOG,
    connectorGroups,
    categoryWildcards: HITL_CATEGORY_WILDCARD_CATALOG,
  };
}
