# 948: 供评审的代码设计（CODE_DESIGN）

> 归属技术方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 需求来源：[spec/PRD.md](../spec/PRD.md) | 状态：设计示意（已按初评 F-01~F-08 修订，未写入生产源码，未运行测试）

本文仅提供用于架构与质量评审的核心类型、接口签名、状态转换与决定正确性的代表性逻辑骨架，不生成完整业务样板代码。

---

## 1. `packages/agent-runtime` 系统能力包底座与 A2UI 通道

### 1.1 `SystemCapabilityPack` 注册与权限+套餐前置剪枝

- **拟新增文件**：`packages/agent-runtime/src/core/system-capability-pack.ts`
- **审查关注点**：
  1. 是否严格执行「Turn 初始化前置剪枝 + 服务端工具执行层二次校验」双重防线（BR-01）；
  2. `async_hands` 轨工具是否强制校验 `executionMode === 'ASYNC_HANDS'`（FR-01）；
  3. 专项员工（`isOrchestrator === false`）是否 100% 不可见任何 `SystemCapabilityPack`（AC-01）。

```ts
// [设计示意] packages/agent-runtime/src/core/system-capability-pack.ts
import {
  PLAN_CODE_RANKS,
  hasAllPermissions,
  type PermissionCode,
  type PlanCode,
  type SystemCapabilityPackCode,
  type TenantContext,
  type A2UIV1Message,
} from '@lingshu/shared';
import type { ToolSpec } from './types.js';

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
  /** 加载后注入给模型的简明使用指南（含目标库防误写、禁止盲猜等规则） */
  readonly usageGuide: string;
  /** Pack 提供的工具集；单工具可声明比 Pack 更细粒度的 requiredPermission */
  readonly tools: readonly ToolSpec[];
}

export interface PrunedPackView {
  readonly preloadedTools: readonly ToolSpec[];
  readonly onDemandPacks: ReadonlyMap<SystemCapabilityPackCode, SystemCapabilityPack>;
  readonly catalogSummaryLines: readonly string[];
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
): PrunedPackView {
  const preloadedTools: ToolSpec[] = [];
  const onDemandPacks = new Map<SystemCapabilityPackCode, SystemCapabilityPack>();
  const catalogSummaryLines: string[] = [];

  for (const pack of allPacks) {
    if (PLAN_CODE_RANKS[tenantPlanCode] < PLAN_CODE_RANKS[pack.minPlanCode]) continue;
    if (pack.requiredPermissions.length > 0 && !hasAllPermissions(ctx.role, pack.requiredPermissions)) {
      continue;
    }

    // 单工具二次剪枝：确保无权单工具不进入模型可用列表（例如无 kb.manage 时剔除 sys_kb 写工具）
    // 同时自动打标 systemPackCode，供 step-loop-tools 写入 evidenceRefsJson 以支撑跨 Worker 恢复
    const allowedTools = pack.tools
      .filter((tool) => {
        if (pack.executionMode === 'async_hands' && tool.executionMode !== 'ASYNC_HANDS') {
          throw new Error(`Async pack ${pack.packCode} tool ${tool.name} must declare executionMode='ASYNC_HANDS'`);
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
```

### 1.2 防双重扣费（`billingOwnership`）、A2UI 落盘与按需 Pack 跨 Worker 恢复

- **拟修改文件**：
  - `packages/agent-runtime/src/core/types.ts`（`ToolSpec` 新增 `billingOwnership?: 'TOOL_PLANE' | 'DOWNSTREAM_SERVICE'` 与 `systemPackCode?: SystemCapabilityPackCode`；`ToolExecutionOutcome` 新增 `emittedA2uiCards`）
  - `packages/agent-runtime/src/core/tool-plane.ts`（Step 1 只读预检不变，Step 8 Hold / Step 10 Commit 按 `billingOwnership` 控制；剥离 `ToolA2uiResultMarker`）
  - `packages/agent-runtime/src/core/step-loop-tools.ts`（① `maybeMountToolsFromMetaOutput` 先于 `!capabilityProvider` 处理系统包挂载；② `extractDynamicToolEvidence` 写入 `systemPackCode`；③ `outcome.emittedA2uiCards` 同步 `sink.emitA2ui` + 写入 `a2ui/surface` 事件随 `commitMilestone` 落盘）
  - `packages/agent-runtime/src/core/turn-recovery-signals.ts`（`ensureDynamicToolLoaded` 按 `evidenceRefsJson.systemPackCode` 复核权限并重装按需 Pack 工具）
- **变更语义**：
  - 变更前：凡配置 `spec.meterKey` 的工具都会在 `ToolPlane` Step 8/10 实扣积分（与 `KbManagementService` 重叠）；普通工具无 A2UI 持久化通道；`ensureDynamicToolLoaded` 仅支持外部连接器 `connectorId`，按需系统 Pack 批准后跨 Worker 恢复会报 `TOOL_NOT_FOUND`。
  - 变更后：`billingOwnership: 'DOWNSTREAM_SERVICE'` 工具仅走 Step 1 只读预检（保逾额预检最前置），跳过 Step 8/10 实扣；工具产出卡片经 `a2ui/surface` 随 `commitMilestone` 持久化；按需 Pack 工具挂起时写入 `systemPackCode` 并在恢复期重装。

```ts
// [设计示意] packages/agent-runtime/src/core/tool-plane.ts (防双重扣费 + A2UI 剥离)
// Step 1：只要声明 spec.meterKey 即执行只读 preCheckQuota（不受 billingOwnership 影响，保 BR-04 最前置）
// Step 8 & Step 10：仅当 billingOwnership !== 'DOWNSTREAM_SERVICE' 时由 ToolPlane 预冻结与结算
const shouldBillInToolPlane =
  Boolean(spec.meterKey) &&
  spec.billingOwnership !== 'DOWNSTREAM_SERVICE' &&
  !params.dryRun &&
  ctx.tenantId !== PLATFORM_TENANT_ID &&
  Boolean(deps.toolBillingGate);

if (!activeHoldId && shouldBillInToolPlane && deps.toolBillingGate) {
  const hold = await deps.toolBillingGate.holdCredits({ /* ... */ });
  // ...
}
// Step 9 执行后：若命中 ToolA2uiResultMarker，剥离 __a2uiSurfaces 到 outcome.emittedA2uiCards，仅将 data 序列化给模型
const emittedA2uiCards = isToolA2uiResultMarker(rawResult) ? rawResult.__a2uiSurfaces : undefined;
const payloadForModel = isToolA2uiResultMarker(rawResult) ? rawResult.data : rawResult;
```

```ts
// [设计示意] packages/agent-runtime/src/core/step-loop-tools.ts (前置挂载 + 证据写入 + a2ui/surface 落盘)
async function maybeMountToolsFromMetaOutput(
  pluginCtx: RunPluginContext,
  capabilityProvider: CapabilityProviderPort | undefined,
  toolName: string,
  rawOutput: string,
): Promise<string> {
  if (toolName !== 'system_pack_load' && toolName !== 'connector_load' && toolName !== 'skill_load') {
    return rawOutput;
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawOutput) as Record<string, unknown>;
  } catch {
    return rawOutput;
  }
  if (parsed.ok !== true) return rawOutput;

  // 1) 系统能力包挂载位于 !capabilityProvider 判定之前，避免无连接器环境误跳过（F-07）
  let working = parsed;
  if (toolName === 'system_pack_load' || toolName === 'skill_load') {
    const withSystemPacks = await maybeMountSystemPacksFromMetaOutput(pluginCtx, toolName, working);
    if (withSystemPacks) working = withSystemPacks;
    if (toolName === 'system_pack_load') return JSON.stringify(working);
  }
  // 2) 后续 connector_load / skill_load 的外部连接器挂载仅在 capabilityProvider 存在时继续
  if (!capabilityProvider) return JSON.stringify(working);
  // ... 沿用既有 connector_load / skill_load 外部连接器逻辑（基于 working 合并输出）
  return JSON.stringify(working);
}

/** 挂起前提取动态工具元信息：同时覆盖外部连接器 connectorId 与按需系统能力包 systemPackCode */
const extractDynamicToolEvidence = (toolName: string): Record<string, unknown> | undefined => {
  const dynSpec = pluginCtx.runToolSession.get(toolName);
  if (!dynSpec) return undefined;
  if (dynSpec.connectorId) {
    return {
      connectorId: dynSpec.connectorId,
      rawToolName: dynSpec.rawToolName ?? dynSpec.name,
      ...(dynSpec.dynamicGovernance?.authScope === 'USER_PERSONAL' ? { personalOnly: true } : {}),
    };
  }
  if (dynSpec.systemPackCode) {
    return {
      systemPackCode: dynSpec.systemPackCode,
      rawToolName: dynSpec.name,
    };
  }
  return undefined;
};

// 工具成功产出 emittedA2uiCards 时：实时推送 + 写入 a2ui/surface 持久化事件（确保刷新不丢卡，F-06）
const a2uiDurableEvents: NewDurableEvent[] = [];
if (outcome.ok && outcome.emittedA2uiCards?.length) {
  for (const card of outcome.emittedA2uiCards) {
    await sink.emitA2ui(card);
    deps.pushEvent('a2ui/surface', { message: card }, { ignorable: true });
    a2uiDurableEvents.push({ type: 'a2ui/surface', payload: { message: card }, ignorable: true });
  }
}
// commitMilestone 时：events = [{ type: 'tool/result', ... }, ...a2uiDurableEvents]
// bindAppliedToEventIndex 仍为 0（精确绑定 tool/result 事件）
```

```ts
// [设计示意] packages/agent-runtime/src/core/turn-recovery-signals.ts (跨 Worker 恢复按需 SystemPack 工具)
export async function ensureDynamicToolLoaded(
  deps: TurnRecoveryDeps,
  toolName: string,
  evidenceRefsJson: Record<string, unknown> | null,
  recoveredDynamicTools: Map<string, ToolSpec>,
): Promise<void> {
  if (!toolName || deps.toolPlane.hasStaticTool(toolName) || recoveredDynamicTools.has(toolName)) return;
  if (deps.dynamicTools?.has(toolName)) {
    recoveredDynamicTools.set(toolName, deps.dynamicTools.get(toolName)!);
    return;
  }
  // 分支 A：按需 SystemCapabilityPack 跨 Worker 恢复（二次校验当前角色权限与套餐等级）
  const packCode = typeof evidenceRefsJson?.['systemPackCode'] === 'string'
    ? (evidenceRefsJson['systemPackCode'] as SystemCapabilityPackCode)
    : null;
  if (packCode && deps.resolveSystemPackTool) {
    const spec = await deps.resolveSystemPackTool(deps.ctx, packCode, toolName);
    if (spec) recoveredDynamicTools.set(spec.name, spec);
    return;
  }
  // 分支 B：既有外部连接器恢复
  const connectorId = typeof evidenceRefsJson?.['connectorId'] === 'string' ? evidenceRefsJson['connectorId'] : null;
  const rawToolName = typeof evidenceRefsJson?.['rawToolName'] === 'string' ? evidenceRefsJson['rawToolName'] : null;
  if (!connectorId || !rawToolName || !deps.capabilityProvider) return;
  const spec = await deps.capabilityProvider.resolveSingleTool(deps.ctx, connectorId, rawToolName);
  if (spec) recoveredDynamicTools.set(spec.name, spec);
}
```

---

## 2. 动静分离全局自省与 `kb_search` 范围收窄

### 2.1 `kb_search` 受控收窄纯函数与 `KbSearchService` 跨库越权修复（F-02）

- **拟修改文件**：
  - `packages/agent-runtime/src/adapters/builtin-tools.ts`
  - `packages/kb/src/services/kb-search.service.ts`（L205–210）
- **审查关注点**：
  1. 当模型恶意或误传未授权 `kbIds`（如 `kb_secret`）时，绝不回退为全库搜索，严格返回空集（AC-03 场景 ②）；
  2. 当员工为 `SCOPED` 且仅授权平台库（`bizScopes: []`, `platformKbIds: ['kb_p1']`）或 `reqBiz` 与授权域交集为空时，即使模型同时传了 `kbIds: ['kb_tenant_secret']`，`intersectKbSearchScope` 与 `KbSearchService` 双重拦截，绝不越权召回租户自有库。

```ts
// [设计示意] packages/agent-runtime/src/adapters/builtin-tools.ts
export type IntersectedKbScope =
  | { readonly empty: true; readonly reason: string }
  | {
      readonly empty: false;
      readonly kbIds?: readonly string[];
      readonly bizScopes?: readonly KbBizScopeCategory[];
      readonly platformKbIds?: readonly string[];
    };

/**
 * 服务端强制计算：有效检索范围 = 员工法定授权范围 ∩ 模型请求收窄范围
 * 绝不允许通过模型传参放大权限；若显式请求 kbIds 与法定集合交集为空，返回 empty=true 直接拦截。
 */
export function intersectKbSearchScope(
  authorized: EffectiveKbSearchScope,
  requestedKbIds?: readonly string[],
  requestedBizScopes?: readonly KbBizScopeCategory[],
): IntersectedKbScope {
  if (authorized.mode === 'NONE') {
    return { empty: true, reason: '当前员工未配置知识库检索权限' };
  }

  const reqIds = requestedKbIds?.length ? [...new Set(requestedKbIds)] : undefined;
  const reqBiz = requestedBizScopes?.length ? [...new Set(requestedBizScopes)] : undefined;

  if (authorized.mode === 'ALL') {
    return {
      empty: false,
      ...(reqIds ? { kbIds: reqIds } : {}),
      ...(reqBiz ? { bizScopes: reqBiz } : {}),
    };
  }

  if (authorized.mode === 'EXPLICIT_IDS') {
    const allowedSet = new Set(authorized.kbIds);
    const effectiveIds = reqIds ? reqIds.filter((id) => allowedSet.has(id)) : authorized.kbIds;
    if (effectiveIds.length === 0) {
      return { empty: true, reason: '指定的知识库不在当前员工授权范围内' };
    }
    return {
      empty: false,
      kbIds: effectiveIds,
      ...(reqBiz ? { bizScopes: reqBiz } : {}),
    };
  }

  // mode === 'SCOPED'（按 bizScopes + platformKbIds 授权）
  const allowedBizSet = new Set(authorized.bizScopes);
  const effectiveBiz = reqBiz ? reqBiz.filter((b) => allowedBizSet.has(b)) : authorized.bizScopes;

  // F-02 修复：当有效业务域为空时，绝不可放通租户自有库；若传了 reqIds 仅允许与 platformKbIds 取交集
  if (effectiveBiz.length === 0) {
    if (authorized.platformKbIds.length === 0) {
      return { empty: true, reason: '指定的知识库业务域不在当前员工授权范围内' };
    }
    if (reqIds) {
      const allowedPlatformSet = new Set(authorized.platformKbIds);
      const effectivePlatformIds = reqIds.filter((id) => allowedPlatformSet.has(id));
      if (effectivePlatformIds.length === 0) {
        return { empty: true, reason: '指定的知识库不在当前员工授权的平台知识库范围内' };
      }
      return {
        empty: false,
        kbIds: effectivePlatformIds,
        bizScopes: [],
        platformKbIds: effectivePlatformIds,
      };
    }
    return {
      empty: false,
      bizScopes: [],
      platformKbIds: authorized.platformKbIds,
    };
  }

  return {
    empty: false,
    ...(reqIds ? { kbIds: reqIds } : {}), // 下游 kbSearchService 仍强制叠加非空 effectiveBiz + storeId 过滤
    bizScopes: effectiveBiz,
    platformKbIds: authorized.platformKbIds,
  };
}
```

```ts
// [设计示意] packages/kb/src/services/kb-search.service.ts (L205-210 修复)
// 只要 bizScopes 显式为空数组，无论调用方是否传了 input.kbIds，一律跳过租户自有库检索（防 kb.repository.ts 空数组不过滤）
const skipOwnForScopedPlatformOnly =
  !isPlatformCaller &&
  input.bizScopes !== undefined &&
  input.bizScopes.length === 0;
```

### 2.2 动静分离上下文注入（保护 Prompt Cache）

- **拟新增文件**：`packages/agent-runtime/src/plugins/orchestrator-introspection.plugin.ts`
- **拟修改文件**：`packages/agent-runtime/src/core/context.ts`（`FiveLayerAssembleInput` 新增 `dynamicTailHints?: readonly string[]`，拼入 `layer5TailNote`）
- **审查关注点**：动态脉搏（待审批数、失败文档数、积分健康态）绝不进入 `pluginCtx.systemPromptExtras`（Layer 3），无 `billing.view` 权限时绝不注入积分信息。

```ts
// [设计示意] packages/agent-runtime/src/plugins/orchestrator-introspection.plugin.ts
export interface OrchestratorIntrospectionSnapshot {
  readonly staticContext: {
    readonly roleLabel: string;
    readonly storeTopology: 'SINGLE_STORE' | 'MULTI_STORE';
    readonly currentStoreName?: string;
    readonly planCode: PlanCode;
    readonly teamRosterLines: readonly string[]; // "获客官(INCLUDED) / 设计师(TEMP_HIRE_ALLOWED)"
  };
  readonly dynamicPulse: {
    readonly pendingApprovalCount?: number; // 仅具备审批权限时返回
    readonly failedKbDocCount?: number;     // 仅具备 kb.manage 时返回
    readonly creditHealthLabel?: '充足' | '偏低' | '已耗尽'; // 仅具备 billing.view 时返回
  };
}

// assembleContext 钩子核心逻辑：
// 1. 静态段（角色/门店形态/套餐/团队花名册/已剪枝 Pack 目录）→ push 到 pluginCtx.systemPromptExtras（Layer 3，<= 800 Token 截断）
// 2. 动态段（待审批数/失败文档数/积分健康态/未完成 plan_board 摘要）→ push 到 pluginCtx.dynamicTailHints（Layer 5，不破坏 stablePrefixHash）
```

---

## 3. 规划白板 CAS 持久化与 SSE 原位更新

- **拟新增文件**：`packages/agent-runtime/src/adapters/plan-board-tools.ts`
- **审查关注点**：
  1. 复用现有 `agent_thread_states`（`namespace = 'plan_board'`），不新建表；
  2. CAS revision 冲突重试上限 3 次，防并发覆盖；
  3. 同一 `planId` 使用稳定 `surfaceId = srf_plan_${planId}`，整轮完成时 `collapsedByDefault = true`（BR-08、UI-01）。

```ts
// [设计示意] packages/agent-runtime/src/adapters/plan-board-tools.ts
export const PLAN_BOARD_STATE_NAMESPACE = 'plan_board';

async function upsertPlanBoardWithCasRetry(
  deps: { db: DbPool; threadStateRepo: AgentThreadStateRepository },
  ctx: TenantContext,
  threadId: AgentThreadId,
  mutate: (current: PlanBoardState | null) => PlanBoardState,
): Promise<PlanBoardState> {
  const MAX_RETRIES = 3;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      return await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await deps.threadStateRepo.getByNamespace(
          tx,
          ctx.tenantId,
          threadId,
          PLAN_BOARD_STATE_NAMESPACE,
        );
        const current = existing ? PlanBoardStateSchema.parse(existing.stateJson) : null;
        const next = mutate(current);
        await deps.threadStateRepo.upsertCas(tx, ctx.tenantId, {
          threadId,
          namespace: PLAN_BOARD_STATE_NAMESPACE,
          expectedRevision: existing?.revision ?? 0,
          stateJson: next,
        });
        return next;
      });
    } catch (err) {
      if (isAppErrorCode(err, 'AGENT_THREAD_STATE_CONFLICT') && attempt < MAX_RETRIES - 1) {
        continue;
      }
      throw err;
    }
  }
  throw new AppError('AGENT_THREAD_STATE_CONFLICT', '任务计划状态更新冲突，请重试', 409);
}

/** 构造固定 surfaceId 的标准 A2UI v1.0 plan_board 业务卡帧，供前端原地刷新（F-06 校准） */
export function buildPlanBoardSurfaceMessages(state: PlanBoardState, isInitial: boolean): readonly A2UIV1Message[] {
  const allDone = state.steps.length > 0 && state.steps.every((s) => s.status === 'completed' || s.status === 'skipped');
  const surfaceId = `srf_plan_${state.planId}` as SurfaceId;
  const updateMsg: A2UIV1Message = {
    version: '1.0',
    updateComponents: {
      surfaceId,
      rootComponentId: 'plan_board_root',
      components: [
        {
          id: 'plan_board_root',
          component: 'plan_board',
          props: {
            planId: state.planId,
            goal: state.goal,
            steps: state.steps,
            collapsedByDefault: allDone,
          },
        },
      ],
    },
  };
  if (!isInitial) return [updateMsg];
  const createMsg: A2UIV1Message = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: 'lingshu.business',
      catalogVersion: '1.0',
      rootComponentId: 'plan_board_root',
    },
  };
  return [createMsg, updateMsg];
}
```

---

## 4. `sys_kb` `chat_attachment` 受控转接与切片 L2 HITL

### 4.1 `KbManagementService` `submitDocument` 与 `overrideDocument` 受控复用 `chat_attachment`（F-05）

- **拟修改文件**：`packages/kb/src/services/kb-management.service.ts`（L327–360 及 L427–473）
- **审查关注点**：
  1. 抽取统一 helper `resolveConfirmedKbUploadFile`，`submitDocument` 与 `overrideDocument`（当 `body.storageFileId` 非空时）共同调用，且仅接受服务端内部 `options?.allowChatAttachment === true`，HTTP 路由不透传该选项；
  2. 复用 `chat_attachment` 时严格校验同租户 `CONFIRMED` 状态、MIME 白名单与体积上限，以及既有 SHA-256 409 重复检测（绝不静默覆盖）。

```ts
// [设计示意] packages/kb/src/services/kb-management.service.ts (局部 diff)
export interface SubmitDocumentInternalOptions {
  /** 仅允许受信任服务端能力包（如总管家 sys_kb）受控转接同租户已确认对话附件 */
  readonly allowChatAttachment?: boolean;
}

async function resolveConfirmedKbUploadFile(
  fileQueryPort: FileQueryPort,
  ctx: TenantContext,
  storageFileId: FileId,
  sourceType: KbDocumentSourceType,
  internalOpts?: SubmitDocumentInternalOptions,
): Promise<ConfirmedFileInfo> {
  const expectedScene = sourceType === 'IMAGE' ? KB_FILE_SCENES.IMAGE : KB_FILE_SCENES.DOCUMENT;
  try {
    return await fileQueryPort.getConfirmedFile(ctx.tenantId, storageFileId, expectedScene);
  } catch (err) {
    if (!internalOpts?.allowChatAttachment || !isAppErrorCode(err, 'FILE_POLICY_VIOLATION')) {
      throw err;
    }
    // 受控降级：校验是否为同租户已确认的 agent/chat_attachment 且 MIME/体积符合知识库入库上限
    const fileInfo = await fileQueryPort.getConfirmedFile(ctx.tenantId, storageFileId, {
      bizDomain: 'agent',
      bizScene: 'chat_attachment',
    });
    assertSupportedKbFileMimeAndSize(fileInfo, sourceType);
    return fileInfo;
  }
}

// 1) submitDocument(ctx, kbId, body, internalOpts) 调用 resolveConfirmedKbUploadFile(...)
// 2) overrideDocument(ctx, kbId, docId, body, internalOpts) 在 body.storageFileId 非空时同样调用：
//    await resolveConfirmedKbUploadFile(deps.fileQueryPort, ctx, body.storageFileId, doc.sourceType, internalOpts);
//    彻底杜绝 409 转 L2 覆盖时传入非法/超限文件直接落库入队（F-05）
```

### 4.2 `sys_kb` 共享声明式治理、Worker 侧 `customCardBuilders` 与收敛回放闭环（F-01 / F-03 / F-04 / F-08）

- **拟新增/修改文件**：
  - 新增 `packages/agent-runtime/src/core/system-pack-governance.ts`（纯声明式，零 I/O，供 `apps/api` 与 `apps/agent-worker` 共用注册）
  - 修改 `packages/agent-runtime/src/adapters/db-hitl-gate.ts`（新增可选 `customCardBuilders` Map 注入；`buildHitlApprovalA2uiCard` 透传 `canDecide` / `cannotDecideReason`）
  - 修改 `apps/api/src/modules/agent/agent-hitl.service.ts`（L537 映射 `sys_kb.update_chunk` → `kb_chunk_edit_confirm`）
  - 修改 `apps/api/src/modules/agent/agent-session-snapshot.service.ts`（L113 纳入 `kb_chunk_edit_confirm`；L364 跨会话审批卡批量 `findByIds` 水合与 `canDecide` 回填）
  - 修改 `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`（L208 支持 `kb_chunk_edit_confirm` 原位收敛）
- **审查关注点**：
  1. `sys_kb_update_chunk` 声明 `meterKey: 'kb.ingest'` + `billingOwnership: 'DOWNSTREAM_SERVICE'` → Step 1 只读预检最前置，Step 8/10 跳过实扣，由 `updateChunk` 唯一扣费（F-01）；
  2. `sys_kb_delete_document`、`sys_kb_unmount_platform` 设 `isHardRedline: true` 禁止渐进降级（F-08）；
  3. 纯声明式 `AgentToolGovernanceSpec` 零依赖，与现有 `tool-governance-registry.ts` 字段 100% 一致；Worker 侧通过 `customCardBuilders` 注入依赖 `kbQueryPort` 的 `kb_chunk_edit_confirm` 卡片构造器，帧结构符合标准 A2UI v1.0（F-03 / F-06）。

```ts
// [设计示意] packages/agent-runtime/src/core/system-pack-governance.ts (跨 api/worker 共享纯声明式治理)
export const SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA = z.object({
  kbId: z.string().min(1),
  chunkId: z.string().min(1),
  content: z.string().min(1).max(8000),
  reason: z.string().max(200).optional(),
});

export const SYS_KB_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_kb_update_chunk',
    description: '更新知识库切片正文并重算向量',
    parameters: SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.update_chunk',
    editableFieldDefs: [{ key: 'content', label: '切片正文', multiline: true, maxLength: 8000 }],
    isHardRedline: false,
    meterKey: 'kb.ingest',
  },
  // sys_kb_override_document / sys_kb_create_kb 略
  // sys_kb_unmount_platform / sys_kb_delete_document 均声明 isHardRedline: true（禁止渐进降级，F-08）
];
```

```ts
// [设计示意] apps/agent-worker/src/system-packs/sys-kb.pack.ts (Worker 侧 customCardBuilders 注入，A2UI v1.0)
export function createSysKbChunkEditCardBuilder(deps: { kbQueryPort: KbQueryPort }): HitlCustomCardBuilder {
  return async (ctx, hitlInput) => {
    const args = SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA.parse(hitlInput.args);
    const chunkDetail = await deps.kbQueryPort.getChunkContext(ctx.tenantId, args.kbId, args.chunkId);
    const canViewBilling = hasPermission(ctx.role, 'billing.view');
    const surfaceId = IdFactory.surface();
    return {
      version: '1.0',
      updateComponents: {
        surfaceId,
        components: [
          {
            id: `kb_chunk_edit_${hitlInput.approvalId}`,
            component: 'kb_chunk_edit_confirm',
            props: {
              approvalId: hitlInput.approvalId,
              kbId: args.kbId,
              kbName: chunkDetail.kbName,
              docTitle: chunkDetail.docTitle,
              chunkId: args.chunkId,
              chunkLocation: chunkDetail.locationLabel,
              beforeContent: chunkDetail.currentContent,
              afterContent: args.content,
              hitlLevel: 'L2_INLINE_CONFIRM',
              ...(canViewBilling && hitlInput.estimatedCreditPoints !== undefined
                ? { estimatedCredits: hitlInput.estimatedCreditPoints }
                : {}),
            },
          },
        ],
      },
    };
  };
}
```

```ts
// [设计示意] apps/api/src/modules/agent/agent-session-snapshot.service.ts (跨会话审批卡刷新水合，F-03/F-04)
// 1) 扫描窗口消息内 hitl_approval / kb_chunk_edit_confirm / temp_hire_confirm 的 approvalId
const existingApprovalIds = new Set(sessionApprovals.map((a) => a.id));
const extraApprovalIds = collectReferencedApprovalIds(rawMessages).filter((id) => !existingApprovalIds.has(id));
const crossSessionApprovals = extraApprovalIds.length > 0
  ? await hitlApprovalRepository.findByIds(tx, ctx.tenantId, extraApprovalIds)
  : [];
const allApprovals = [...sessionApprovals, ...crossSessionApprovals];
// 2) mergeReplayCardStates 中同时处理 hitl_approval / temp_hire_confirm / kb_chunk_edit_confirm：
//    - 对终态卡片写入标准 HitlApprovalResolvedState，刷新绝不复活按钮；
//    - 对 hitl_approval 同步按当前访问者经 evaluateCanDecideApproval 回填 canDecide / cannotDecideReason。
```

---

## 5. `packages/shared` 新增 A2UI 业务卡契约与深链白名单

- **拟新增/修改文件**：
  - `packages/shared/src/system-capability-pack.ts`（深链白名单注册表）
  - `packages/shared/src/a2ui-catalog.ts`（4 个 `.strict()` Business Card Schema）
- **审查关注点**：所有卡片动作均受 `LiquidActionKind` 5 类收口，所有主行展示均强制要求可读名称字段（`kbName`、`docTitle`、`pageTitle`），禁止仅传裸 ID（BR-06、BR-09）。

```ts
// [设计示意] packages/shared/src/a2ui-catalog.ts (新增 4 个 strict Schema)
export const PlanBoardCardPropsSchema = z.object({
  planId: z.string().min(1).max(64),
  goal: z.string().min(1).max(200),
  steps: z.array(PlanBoardStepSchema).min(1).max(12),
  collapsedByDefault: z.boolean().optional(),
}).strict();

export const KbIngestSummaryCardPropsSchema = z.object({
  status: z.enum(['INGESTED', 'PROCESSING']),
  kbId: z.string().min(1).max(64),
  kbName: z.string().min(1).max(120),
  sourceKind: z.enum(['QA', 'DOCUMENT']),
  itemCount: z.number().int().min(1),
  previewItems: z.array(z.object({ title: z.string().max(120), subtitle: z.string().max(240).optional() }).strict()).max(3),
  targetRoutePath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由'),
}).strict();

export const KbChunkEditConfirmCardPropsSchema = z.object({
  approvalId: z.string().startsWith('hitl_'),
  kbId: z.string().min(1).max(64),
  kbName: z.string().min(1).max(120),
  docTitle: z.string().min(1).max(200),
  chunkId: z.string().min(1).max(64),
  chunkLocation: z.string().max(120).optional(),
  beforeContent: z.string().min(1).max(8000),
  afterContent: z.string().min(1).max(8000),
  hitlLevel: z.literal('L2_INLINE_CONFIRM'),
  estimatedCredits: z.number().int().min(0).optional(),
  /** 直接复用全局 HitlApprovalResolvedStateSchema，与 card.state SSE 和刷新水合 100% 同构（F-03） */
  resolvedState: HitlApprovalResolvedStateSchema.optional(),
}).strict();

export const DeepLinkNavCardPropsSchema = z.object({
  pageKey: z.string().min(1).max(64),
  pageTitle: z.string().min(1).max(80),
  contextBadge: z.string().max(80).optional(),
  reason: z.string().min(1).max(240),
  ctaLabel: z.string().min(1).max(32),
  routePath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由'),
}).strict();
```

### 省略边界与待验证点
- 外围样板代码（Fastify/Worker 装配胶水、React 样式类名组装、`sys_overview` 各子查询字段映射、单元测试 fixture）已省略，实施时严格遵循对应模块既有风格。
- 待验证点：实施阶段需通过本地真机 PG + Redis 集成测试验证 `sys_kb_update_chunk` 逾额预检最前置、`chat_attachment` 409 防覆盖、角色权限矩阵与 `plan_board` CAS 并发重试，并执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线审计。
