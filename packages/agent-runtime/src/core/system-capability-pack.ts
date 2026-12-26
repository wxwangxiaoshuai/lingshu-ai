import { z } from 'zod';
import {
  PLAN_CODE_RANKS,
  SystemCapabilityPackCodeSchema,
  hasAllPermissions,
  type A2UIV1Message,
  type PermissionCode,
  type PlanCode,
  type SystemCapabilityPackCode,
  type TenantContext,
} from '@lingshu/shared';
import type { ToolSpec } from './types.js';
import { isAllowedInUnattendedReadOnlyMode } from './tool-plane.js';

/** 存放在 pluginCtx.state 中，隔离保存当前 Turn 剪枝后的系统能力包视图 */
export const SYSTEM_PACK_PRUNED_VIEW_STATE_KEY = 'systemPackPrunedView';

/**
 * 商家端 AI 总管家代码级系统能力包（SystemCapabilityPack）契约：
 * - 支持 sync 同步直调与 async_hands 异步 Hands 双轨
 * - 仅总管家（orchestrator）可见，专项员工 100% 隔离
 */
export interface SystemCapabilityPack {
  readonly packCode: SystemCapabilityPackCode;
  readonly displayName: string;
  readonly description: string;
  readonly executionMode: 'sync' | 'async_hands';
  readonly preload: boolean;
  /** 整个 Pack 的最低权限门槛（全部满足才可见） */
  readonly requiredPermissions: readonly PermissionCode[];
  /** 整个 Pack 的最低套餐门槛 */
  readonly minPlanCode: PlanCode;
  /** 按需加载后注入给模型的简明使用指南 */
  readonly usageGuide: string;
  /** Pack 提供的工具集；单工具可声明比 Pack 更细粒度的 requiredPermission */
  readonly tools: readonly ToolSpec[];
}

export interface PrunedPackView {
  readonly preloadedTools: readonly ToolSpec[];
  readonly onDemandPacks: ReadonlyMap<SystemCapabilityPackCode, SystemCapabilityPack>;
  readonly catalogSummaryLines: readonly string[];
}

export interface PrunePackOptions {
  readonly unattendedReadOnlyMode?: boolean;
  /** 显式排除的能力包代码（如 webSearchMode='OFF' 时排除 open_web） */
  readonly excludePackCodes?: readonly SystemCapabilityPackCode[];
}

export interface SystemCapabilityPackRegistry {
  register(pack: SystemCapabilityPack): void;
  getPack(packCode: SystemCapabilityPackCode): SystemCapabilityPack | undefined;
  listAllPacks(): readonly SystemCapabilityPack[];
  pruneForContext(
    ctx: TenantContext,
    tenantPlanCode: PlanCode,
    options?: PrunePackOptions,
  ): PrunedPackView;
  /** 跨 Worker 恢复按需系统能力包单工具（二次强制校验角色权限与套餐等级） */
  resolveToolForContext(
    ctx: TenantContext,
    tenantPlanCode: PlanCode,
    packCode: SystemCapabilityPackCode,
    toolName: string,
  ): ToolSpec | null;
}

/** 服务端产出受信任 lingshu.business 卡片的统一标记（镜像 AsyncHandsDispatchMarker） */
export interface ToolA2uiResultMarker<TData = unknown> {
  readonly __a2uiSurfaces: readonly A2UIV1Message[];
  readonly data: TData;
}

export function isToolA2uiResultMarker(value: unknown): value is ToolA2uiResultMarker {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__a2uiSurfaces' in value &&
    Array.isArray((value as ToolA2uiResultMarker).__a2uiSurfaces)
  );
}

/** Turn 初始化前置剪枝：按操作人 ROLE_PERMISSIONS ∩ 套餐等级剔除无权 Pack 与单工具 */
export function prunePacksForContext(
  allPacks: readonly SystemCapabilityPack[],
  ctx: TenantContext,
  tenantPlanCode: PlanCode,
  options?: PrunePackOptions,
): PrunedPackView {
  const preloadedTools: ToolSpec[] = [];
  const onDemandPacks = new Map<SystemCapabilityPackCode, SystemCapabilityPack>();
  const catalogSummaryLines: string[] = [];

  const excludedSet = options?.excludePackCodes?.length ? new Set(options.excludePackCodes) : null;

  for (const pack of allPacks) {
    if (excludedSet?.has(pack.packCode)) {
      continue;
    }
    if (PLAN_CODE_RANKS[tenantPlanCode] < PLAN_CODE_RANKS[pack.minPlanCode]) {
      continue;
    }
    if (pack.requiredPermissions.length > 0 && !hasAllPermissions(ctx.role, pack.requiredPermissions)) {
      continue;
    }

    // 单工具二次剪枝：确保无权单工具不进入模型可用列表；同时打标 systemPackCode 供跨 Worker 恢复
    const allowedTools = pack.tools
      .filter((tool) => {
        // async_hands 包以异步派发工具为主，允许同包内声明只读同步辅助工具（如结果回查与卡片呈现）
        const isAllowedReadOnlySyncHelper = tool.executionMode === 'SYNC' && tool.isReadOnly === true;
        if (
          pack.executionMode === 'async_hands' &&
          tool.executionMode !== 'ASYNC_HANDS' &&
          !isAllowedReadOnlySyncHelper
        ) {
          throw new Error(
            `Async pack ${pack.packCode} tool ${tool.name} must declare executionMode='ASYNC_HANDS'`,
          );
        }
        if (tool.minPlanCode && PLAN_CODE_RANKS[tenantPlanCode] < PLAN_CODE_RANKS[tool.minPlanCode]) {
          return false;
        }
        if (tool.allowedRoles && tool.allowedRoles.length > 0 && !tool.allowedRoles.includes(ctx.role)) {
          return false;
        }
        if (options?.unattendedReadOnlyMode) {
          const effectiveLevel = tool.dynamicGovernance?.hitlLevel ?? tool.hitlLevel ?? 'L1_AUTO';
          if (!isAllowedInUnattendedReadOnlyMode(tool, effectiveLevel)) {
            return false;
          }
        }
        return !tool.requiredPermission || hasAllPermissions(ctx.role, [tool.requiredPermission]);
      })
      .map((tool) => ({ ...tool, systemPackCode: pack.packCode }));

    if (allowedTools.length === 0) continue;

    const prunedPack: SystemCapabilityPack = { ...pack, tools: allowedTools };
    if (pack.preload) {
      preloadedTools.push(...allowedTools);
      catalogSummaryLines.push(`- [${pack.packCode}] ${pack.displayName}（已预载）：${pack.description}`);
    } else {
      onDemandPacks.set(pack.packCode, prunedPack);
      catalogSummaryLines.push(
        `- [${pack.packCode}] ${pack.displayName}（按需加载，调 system_pack_load 解锁）：${pack.description}`,
      );
    }
  }

  return { preloadedTools, onDemandPacks, catalogSummaryLines };
}

/** 创建无状态系统能力包注册表 */
export function createSystemCapabilityPackRegistry(
  initialPacks: readonly SystemCapabilityPack[] = [],
): SystemCapabilityPackRegistry {
  const packs = new Map<SystemCapabilityPackCode, SystemCapabilityPack>();

  const register = (pack: SystemCapabilityPack): void => {
    if (pack.executionMode === 'async_hands') {
      for (const tool of pack.tools) {
        const isAllowedReadOnlySyncHelper = tool.executionMode === 'SYNC' && tool.isReadOnly === true;
        if (tool.executionMode !== 'ASYNC_HANDS' && !isAllowedReadOnlySyncHelper) {
          throw new Error(
            `Async pack ${pack.packCode} tool ${tool.name} must declare executionMode='ASYNC_HANDS'`,
          );
        }
      }
    }
    packs.set(pack.packCode, pack);
  };

  for (const p of initialPacks) {
    register(p);
  }

  return {
    register,
    getPack(packCode) {
      return packs.get(packCode);
    },
    listAllPacks() {
      return [...packs.values()];
    },
    pruneForContext(ctx, tenantPlanCode, options) {
      return prunePacksForContext([...packs.values()], ctx, tenantPlanCode, options);
    },
    resolveToolForContext(ctx, tenantPlanCode, packCode, toolName) {
      const pack = packs.get(packCode);
      if (!pack) return null;
      const pruned = prunePacksForContext([pack], ctx, tenantPlanCode);
      const candidates = pack.preload
        ? pruned.preloadedTools
        : (pruned.onDemandPacks.get(packCode)?.tools ?? []);
      return candidates.find((t) => t.name === toolName) ?? null;
    },
  };
}

const SYSTEM_PACK_LOAD_PARAMS_SCHEMA = z.object({
  packCodes: z.array(SystemCapabilityPackCodeSchema).min(1).max(4),
});

/**
 * 构造总管家专属元工具 system_pack_load：
 * 本身不直接变更工具表，而是校验并回传 packCodes，由 step-loop-tools.ts 统一合入本轮 runToolSession。
 */
export function createSystemPackLoadTool(prunedView: PrunedPackView): ToolSpec<typeof SYSTEM_PACK_LOAD_PARAMS_SCHEMA> {
  return {
    name: 'system_pack_load',
    displayName: '加载系统能力包',
    description:
      '按需解锁 AI 总管家的系统能力包（如 sys_kb、sys_approval）。仅在需要执行对应系统操作时调用。',
    parameters: SYSTEM_PACK_LOAD_PARAMS_SCHEMA,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 5_000,
    retryable: true,
    async execute(_ctx, args) {
      const uniqueCodes: SystemCapabilityPackCode[] = [...new Set(args.packCodes)];
      const requestedPacks: SystemCapabilityPackCode[] = [];
      const deniedPacks: Array<{ readonly packCode: SystemCapabilityPackCode; readonly reason: string }> = [];

      for (const code of uniqueCodes) {
        if (prunedView.onDemandPacks.has(code)) {
          requestedPacks.push(code);
        } else {
          deniedPacks.push({
            packCode: code,
            reason: '该能力包已预载、不存在，或当前账号角色/套餐无权使用',
          });
        }
      }

      return {
        ok: true,
        packCodes: requestedPacks,
        deniedPacks,
      };
    },
  };
}
