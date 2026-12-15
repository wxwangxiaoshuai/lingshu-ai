import type { AgentPresetVersionRow, ConnectorRow } from '@lingshu/db';
import {
  AGENT_KERNEL_INVARIANTS,
  AgentWorkspaceEntrySchema,
  AppError,
  BUILTIN_HITL_ACTION_CATALOG,
  HITL_CATEGORY_WILDCARD_CATALOG,
  resolveHarnessRunPolicy,
  type AgentInteractionMode,
  type AgentPresetVersionDto,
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

export interface DraftVersionPatchFields {
  readonly systemPrompt?: string;
  readonly modelProfileKey?: string;
  readonly allowedTools?: readonly string[];
  readonly allowExternalConnectors?: boolean;
  readonly delegateTargetCodes?: readonly string[] | null;
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly changeNote?: string;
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
  if (patch.allowExternalConnectors !== undefined && patch.allowExternalConnectors !== row.allowExternalConnectors) {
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
    const currentResolved = resolveHarnessRunPolicy(row.harnessPolicy ?? {});
    const nextResolved = resolveHarnessRunPolicy(patch.harnessPolicy);
    if (!areRecordsEqual(currentResolved as unknown as Record<string, unknown>, nextResolved as unknown as Record<string, unknown>)) {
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
    allowExternalConnectors: row.allowExternalConnectors,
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
