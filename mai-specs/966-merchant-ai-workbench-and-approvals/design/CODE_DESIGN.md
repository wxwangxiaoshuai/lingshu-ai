# 967 供评审的代码设计附录（CODE_DESIGN）

> 所属方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：**设计示意（尚未写入生产源码，未运行测试）**
>
> 本附录展开核心架构、权限不变量、并发/幂等与双轨安全护栏的代表性代码骨架，供方案评审核查设计质量。外围 UI 布局样板与常规 CRUD 样板不在此展开。

---

## <a id="m1"></a>M1：后端批量可读投影、审批权限单一口径、偏好沉淀闭环与回放终态合并

**对应文件**：
- 拟新增：`apps/api/src/modules/agent/agent-projection.helpers.ts`
- 拟修改：`packages/db/src/repositories/user.repository.ts`、`packages/db/src/repositories/store.repository.ts`、`packages/db/src/repositories/hitl-approval.repo.ts`、`apps/api/src/modules/agent/agent-hitl.helpers.ts`、`apps/api/src/modules/agent/agent-hitl.service.ts`、`apps/api/src/modules/agent/agent-session.service.ts`

**审查重点**：
1. `users` / `stores` 是否经 `userRepository.findByIds` / `storeRepository.findByIds` 在 `TenantTx` 内批量查，而平台表 `agent_presets` 在 `OFFICIAL_AI_AGENT_CATALOG` 未命中时独立经 `withPlatformAdminTransaction` 查（严守铁律 7 与 T1/T2 隔离门禁，F-01）？
2. `listApprovals`、`getApproval`、`pending-count` 是否共用同一个 `evaluateCanDecideApproval` 判定函数，防止角标计数与列表/详情可操作性分叉？
3. `writeHitlPreferenceMemoryInTx` 是否在 `preferenceSummary` 为空时由 `editDiff.changes` 兜底生成摘要并返回 `TenantAgentMemoryId`，`decideApproval` 返回 `preferenceCreatedId`（F-03）？
4. `getSessionDetail` 合并 `hitl_approval` / `temp_hire_confirm` 终态时，是否对齐 `HitlEditDiff`（`{ changes: [...] }`，F-04）且零 COS 写锁冲突？

```ts
// [设计示意] apps/api/src/modules/agent/agent-projection.helpers.ts
import {
  agentPresetRepository,
  storeRepository,
  userRepository,
  withPlatformAdminTransaction,
  type DbClient,
  type HitlApprovalRow,
  type TenantTx,
} from '@lingshu/db';
import {
  hasPermission,
  OFFICIAL_AI_AGENT_CATALOG,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';

export interface AgentDisplayNameLookup {
  readonly users: ReadonlyMap<string, string>;
  readonly stores: ReadonlyMap<string, string>;
  readonly agents: ReadonlyMap<string, string>;
}

/**
 * 批量解析用户、门店与数字员工可读名称（严禁 N+1，严守 TenantTx / PlatformTx 互斥）：
 * - users / stores 在租户事务 tx 内单次 inArray 查询（需先补齐 userRepository/storeRepository.findByIds）
 * - agentCodes 优先命中静态 OFFICIAL_AI_AGENT_CATALOG，未命中时再走 withPlatformAdminTransaction 查平台表
 */
export async function resolveAgentDisplayNames(
  db: DbClient,
  tx: TenantTx,
  tenantId: TenantId,
  ids: {
    readonly userIds?: readonly (string | null | undefined)[];
    readonly storeIds?: readonly (string | null | undefined)[];
    readonly agentCodes?: readonly (string | null | undefined)[];
  },
): Promise<AgentDisplayNameLookup> {
  const uniqueUsers = [...new Set((ids.userIds ?? []).filter((v): v is string => Boolean(v)))];
  const uniqueStores = [...new Set((ids.storeIds ?? []).filter((v): v is string => Boolean(v)))];
  const uniqueAgents = [...new Set((ids.agentCodes ?? []).filter((v): v is string => Boolean(v)))];

  const [userRows, storeRows] = await Promise.all([
    uniqueUsers.length > 0 ? userRepository.findByIds(tx, tenantId, uniqueUsers as UserId[]) : [],
    uniqueStores.length > 0 ? storeRepository.findByIds(tx, tenantId, uniqueStores as StoreId[]) : [],
  ]);

  const users = new Map(userRows.map((u) => [u.id, u.displayName || u.mobile]));
  const stores = new Map(storeRows.map((s) => [s.id, s.name]));
  const agents = new Map<string, string>();
  const missingAgentCodes: string[] = [];

  for (const code of uniqueAgents) {
    const official = OFFICIAL_AI_AGENT_CATALOG[code as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
    if (official) {
      agents.set(code, official.name);
    } else {
      missingAgentCodes.push(code);
    }
  }

  if (missingAgentCodes.length > 0) {
    const presets = await withPlatformAdminTransaction(db, (ptx) =>
      agentPresetRepository.listPresetsPlatform(ptx, {}),
    );
    const presetMap = new Map(presets.map((p) => [p.agentCode, p.name]));
    for (const code of missingAgentCodes) {
      agents.set(code, presetMap.get(code) ?? code);
    }
  }

  return { users, stores, agents };
}

/**
 * 单一事实来源：判定当前登录用户是否有权裁决某条 PENDING 审批单。
 * 同时用于 listApprovals / getApproval / pending-count，确保三处口径 100% 一致。
 */
export function evaluateCanDecideApproval(
  ctx: Pick<TenantContext, 'userId' | 'role' | 'storeId'>,
  row: Pick<HitlApprovalRow, 'status' | 'storeId' | 'requestedBy' | 'requiredPermission' | 'checkpointRef' | 'expiresAt'>,
  nowMs: number = Date.now(),
): { readonly canDecide: boolean; readonly authScope: 'TENANT' | 'USER_PERSONAL'; readonly reason?: string } {
  const cpRef = (row.checkpointRef ?? null) as Record<string, unknown> | null;
  const authScope: 'TENANT' | 'USER_PERSONAL' =
    cpRef?.authScope === 'USER_PERSONAL' ? 'USER_PERSONAL' : 'TENANT';

  if (row.status !== 'PENDING' || row.expiresAt.getTime() <= nowMs) {
    return { canDecide: false, authScope, reason: '该审批单已处理或已过期' };
  }
  if (ctx.role !== 'tenant_owner' && row.storeId && row.storeId !== ctx.storeId) {
    return { canDecide: false, authScope, reason: '仅限所属门店负责人审批' };
  }
  if (authScope === 'USER_PERSONAL' && row.requestedBy !== ctx.userId) {
    return {
      canDecide: false,
      authScope,
      reason: '个人授权操作仅限发起人本人确认，不支持他人代批',
    };
  }
  if (!hasPermission(ctx.role, row.requiredPermission)) {
    return { canDecide: false, authScope, reason: '当前账号角色无权审批该操作' };
  }
  return { canDecide: true, authScope };
}
```

```ts
// [设计示意] apps/api/src/modules/agent/agent-session.service.ts（getSessionDetail 回放合并增量）
// 复用既有 connector_auth 回放态合并模式，并发拉取本会话 hitl_approvals，零 COS 写锁冲突：
function mergeApprovalReplayState(
  rawMessages: readonly ProjectedSessionMessage[],
  approvals: readonly HitlApprovalRow[],
  userNames: ReadonlyMap<string, string>,
): ProjectedSessionMessage[] {
  if (approvals.length === 0) return [...rawMessages];
  const byId = new Map(approvals.map((a) => [a.id, a]));
  const nowMs = Date.now();

  return rawMessages.map((msg) => {
    if (!msg.a2uiSurfaces?.length) return msg;
    const nextSurfaces = msg.a2uiSurfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      const nextComps = surface.updateComponents.components.map((comp) => {
        if (comp.component !== 'hitl_approval' && comp.component !== 'temp_hire_confirm') return comp;
        const approvalId = typeof comp.props.approvalId === 'string' ? comp.props.approvalId : '';
        const row = byId.get(approvalId);
        if (!row) return comp;
        const effectiveStatus =
          row.status === 'PENDING' && row.expiresAt.getTime() <= nowMs ? 'EXPIRED' : row.status;
        if (effectiveStatus === 'PENDING') return comp;
        return {
          ...comp,
          props: {
            ...comp.props,
            resolvedState: {
              status: effectiveStatus,
              decidedByName: row.decidedBy ? (userNames.get(row.decidedBy) ?? null) : null,
              decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
              decisionReason: row.decisionReason ?? null,
              editDiff: (row.editDiff as HitlEditDiff | null) ?? null,
            },
          },
        };
      });
      return { ...surface, updateComponents: { ...surface.updateComponents, components: nextComps } };
    });
    return { ...msg, a2uiSurfaces: nextSurfaces };
  });
}

// [设计示意] apps/api/src/modules/agent/agent-hitl.helpers.ts & agent-hitl.service.ts（F-03 偏好沉淀闭环）
export async function writeHitlPreferenceMemoryInTx(
  tx: TenantTx,
  ctx: TenantContext,
  approval: HitlApprovalRow,
  input: DecideHitlInput,
  editDiff: HitlEditDiff | null,
): Promise<TenantAgentMemoryId | null> {
  const fallbackSummary =
    editDiff?.changes
      .slice(0, 3)
      .map((c) => `将「${c.field}」调整为「${String(c.after ?? '').slice(0, 40)}」`)
      .join('；') ?? '';
  const summary = input.preferenceSummary?.trim() || fallbackSummary;
  if (!summary) return null;
  const created = await tenantAgentMemoryRepository.create(tx, ctx.tenantId, { /* ... */ content: summary });
  return created.id as TenantAgentMemoryId;
}
// decideApproval 返回：{ approval, progressiveTrust, resume, preferenceCreatedId }
```

---

## <a id="m2"></a>M2：A2UI v1.0 四层防漂移底座与 5 类预置操作组件（F-02 / F-03）

**对应文件**：
- 拟新增：`packages/shared/src/a2ui-actions.ts`、`packages/ui/src/ai/a2ui-renderer.tsx`、`packages/ui/src/ai/liquid-action-button.tsx`、`packages/ui/src/ai/hitl-approval-card.tsx`、`packages/ui/src/ai/compliance-rewrite-card.tsx`
- 拟修改：`scripts/constraints/ui-rules.mjs`（新增 U7 工作台零抽屉门禁、U8 A2UI 禁直调底层网络）

**审查重点**：
1. 5 类动作是否全部经 `@lingshu/shared` 的判别联合类型 `LiquidActionSpec` 与白名单 `A2UI_DIRECT_API_KEYS` 收口，且任何超出 5 类的场景必须先与用户讨论确认？
2. `LiquidSurfaceFrame` 是否通过唯一 `footerActions` 槽位从结构上杜绝卡片套卡片与双排操作栏？
3. `LiquidActionButton` + `useLiquidActionDispatch()` 是否统一托管 Track 检查、`evaluateA2UIActionGuard`、幂等键生成、防连点锁、409 刷新与角标刷新？
4. 968 能否通过受 `A2UIBusinessComponentName` 类型约束的 `registerA2UIBusinessCard('connector_auth', ...)` 零改动扩展？

```ts
// [设计示意] packages/shared/src/a2ui-actions.ts（第一层：SSOT 类型契约锁死）
export const LIQUID_ACTION_KINDS = [
  'LOCAL_UI',
  'INSPECT_NAV',
  'AGENT_CONTINUE',
  'DIRECT_API',
  'HITL_DECISION',
] as const;
export type LiquidActionKind = (typeof LIQUID_ACTION_KINDS)[number];

/** 白名单 DIRECT_API 动作键（新增直调动作须先在此登记评审，禁止组件私自 fetch） */
export const A2UI_DIRECT_API_KEYS = ['compliance.rewrite', 'compliance.check'] as const;
export type A2UIDirectApiKey = (typeof A2UI_DIRECT_API_KEYS)[number];

/** 站内白名单导航守卫（下沉至 @lingshu/shared，严禁外链与脚本协议） */
export const ALLOWED_MERCHANT_ROUTE_PREFIXES = [
  '/workbench',
  '/approvals',
  '/settings/',
  '/agents',
  '/knowledge',
] as const;

export function isAllowedMerchantPath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//')) return false;
  return ALLOWED_MERCHANT_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
}

export type LiquidActionSpec =
  | { readonly kind: 'LOCAL_UI'; readonly op: 'copy' | 'toggle' | 'tab' | 'anchor' | 'sort'; readonly payload?: unknown }
  | { readonly kind: 'INSPECT_NAV'; readonly target: { readonly modalKind: 'approval_diff' | 'preference_highlight' | 'image'; readonly refId: string } | { readonly routePath: string } }
  | { readonly kind: 'AGENT_CONTINUE'; readonly actionName: string; readonly readableIntent: string; readonly collectForm?: boolean; readonly formValues?: Record<string, unknown> }
  | { readonly kind: 'DIRECT_API'; readonly handlerKey: A2UIDirectApiKey; readonly payload: Record<string, unknown>; readonly idempotencyKey?: string }
  | {
      readonly kind: 'HITL_DECISION';
      readonly approvalId: string;
      readonly decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED';
      readonly editedArgs?: Record<string, unknown>;
      readonly reason?: string;
      readonly rememberPreference?: boolean;
      readonly preferenceSummary?: string; // F-03：显式透传，留空则后端由 editDiff.changes 兜底
      readonly autoApproveFuture?: boolean;
      readonly idempotencyKey: string;
    };
```

```tsx
// [设计示意] packages/ui/src/ai/a2ui-renderer.tsx（第二层：封闭式封装与统一分发器）
import {
  A2UI_LIMITS,
  evaluateA2UIActionGuard,
  isAllowedMerchantPath,
  validateA2UIMessage,
  type A2UIBusinessComponentName,
  type A2UICatalogId,
  type A2UIComponentNode,
  type A2UIDirectApiKey,
  type A2UIUserAction,
  type A2UIV1Message,
  type LiquidActionKind,
  type LiquidActionSpec,
} from '@lingshu/shared';
import type { ReactNode } from 'react';

/** 宿主注入的统一动作执行适配器（仅由 useLiquidActionDispatch 消费，卡片不得绕过） */
export interface LiquidActionHostAdapter {
  readonly onInspectModal?: (req: { modalKind: 'approval_diff' | 'preference_highlight' | 'image'; refId: string }) => void;
  readonly onSafeNavigate?: (path: string) => void;
  readonly onAgentContinue?: (action: A2UIUserAction, readableIntent: string) => Promise<void>;
  readonly directApiHandlers?: Readonly<Partial<Record<A2UIDirectApiKey, (payload: Record<string, unknown>) => Promise<unknown>>>>;
  readonly onHitlDecide?: (
    input: Extract<LiquidActionSpec, { kind: 'HITL_DECISION' }>,
  ) => Promise<{ resumeRunId?: string | null; preferenceCreatedId?: string | null }>;
}

/** 开放式业务卡注册表：编译期受 A2UIBusinessComponentName 与 allowedActionKinds 双重约束 */
export interface A2UIBusinessCardSpec {
  readonly allowedActionKinds: readonly LiquidActionKind[];
  readonly render: (ctx: {
    readonly surfaceId: string;
    readonly component: A2UIComponentNode;
    readonly dataModel: Record<string, unknown>;
    readonly dispatch: (action: LiquidActionSpec) => Promise<unknown>;
    readonly canDecide?: boolean;
    readonly readonlyMode?: boolean;
  }) => ReactNode;
}

const businessCardRegistry = new Map<A2UIBusinessComponentName, A2UIBusinessCardSpec>();

export function registerA2UIBusinessCard(
  name: A2UIBusinessComponentName,
  spec: A2UIBusinessCardSpec,
): void {
  businessCardRegistry.set(name, spec);
}

/** 增量归约单条消息内的 A2UI v1.0 帧序列，自动隔离不合规/主版本不兼容帧 */
export interface ReducedSurfaceState {
  readonly surfaceId: string;
  readonly catalogId: A2UICatalogId;
  readonly title?: string;
  readonly rootComponentId?: string;
  readonly components: ReadonlyMap<string, A2UIComponentNode>;
  readonly dataModel: Record<string, unknown>;
  readonly deleted: boolean;
  readonly fallbackText?: string;
}

export function reduceA2UISurfaces(
  frames: readonly A2UIV1Message[],
  allowBusinessFromServer = true,
): readonly ReducedSurfaceState[] {
  const surfaces = new Map<string, ReducedSurfaceState>();
  for (const frame of frames) {
    const check = validateA2UIMessage(frame, { allowServerBusinessCatalog: allowBusinessFromServer });
    if (!check.ok) {
      // 降级为纯文本摘要，绝不抛错白屏
      const sid = extractSurfaceId(frame) ?? `fallback_${surfaces.size}`;
      surfaces.set(sid, {
        surfaceId: sid,
        catalogId: 'lingshu.basic',
        components: new Map(),
        dataModel: {},
        deleted: false,
        fallbackText: check.fallbackText,
      });
      continue;
    }
    // 按 createSurface / updateComponents / updateDataModel / deleteSurface 增量归约...
    applyValidatedFrame(surfaces, check.message);
  }
  return [...surfaces.values()].filter((s) => !s.deleted);
}

/** HitlApprovalCard 互斥状态机：严格保证单卡单态单操作栏（BR-11） */
export type HitlCardViewMode = 'preview' | 'editing' | 'rejecting' | 'converged';
```

---

## <a id="m3"></a>M3：`fetch` ReadableStream SSE 客户端与智能粘底续流

**对应文件**：
- 拟新增：`apps/web-merchant/src/api/sse-stream.ts`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`

**审查重点**：
1. 携带 `credentials: 'include'`、`X-Store-Id` 与 `Last-Event-ID`，避免原生 `EventSource` 无法传 Header 的缺陷。
2. 401/403/404 立即终止重连并触发统一登出/无权限回调；**410 `AGENT_STREAM_EXPIRED` 立即短路触发 `onStreamExpired` 回拉 `getSessionDetail` 同步归档快照，不进入无效重连（F-05）**。
3. `parseSseFrame` 显式忽略 `: keepalive` 注释帧；网络异常后 ≤ 3s 自动退避重连，携带最新 `lastEventId` 续流不丢字、不重复；收到 `done.nextRunId` 自动无缝续订下一条流。

```ts
// [设计示意] apps/web-merchant/src/api/sse-stream.ts
import type { SseDonePayload, SseEventType } from '@lingshu/shared';
import { MERCHANT_STORE_STORAGE_KEY } from '../api-client';

export interface SseStreamOptions {
  readonly runId: string;
  readonly initialLastEventId?: string;
  readonly signal: AbortSignal;
  readonly onEvent: (event: { id: string; type: SseEventType; data: unknown }) => void;
  readonly onReconnecting?: (attempt: number) => void;
  readonly onReconnected?: () => void;
  readonly onStreamExpired: () => void; // F-05：HTTP 410 短路，立即回拉 getSessionDetail 快照
  readonly onFatalError: (err: { code: string; message: string; httpStatus?: number }) => void;
}

const RECONNECT_DELAYS_MS = [800, 1500, 2500] as const;

export async function consumeAgentRunSse(opts: SseStreamOptions): Promise<void> {
  let lastEventId = opts.initialLastEventId ?? '';
  let attempt = 0;

  while (!opts.signal.aborted) {
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      const storeId = globalThis.localStorage?.getItem(MERCHANT_STORE_STORAGE_KEY);
      if (storeId) headers.set('X-Store-Id', storeId);
      if (lastEventId) headers.set('Last-Event-ID', lastEventId);

      const res = await fetch(`/api/v1/merchant/agent/runs/${encodeURIComponent(opts.runId)}/stream`, {
        method: 'GET',
        credentials: 'include',
        headers,
        signal: opts.signal,
      });

      if (res.status === 410) {
        opts.onStreamExpired();
        return;
      }
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        opts.onFatalError({ code: `HTTP_${res.status}`, message: '会话连接无权限或已失效', httpStatus: res.status });
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`SSE_HTTP_${res.status}`);
      }

      if (attempt > 0) {
        attempt = 0;
        opts.onReconnected?.();
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamCompleted = false;

      while (!opts.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const rawFrame of frames) {
          const parsed = parseSseFrame(rawFrame);
          if (!parsed) continue;
          if (parsed.id) lastEventId = parsed.id;
          opts.onEvent(parsed);
          if (parsed.type === 'done' || parsed.type === 'error') {
            streamCompleted = true;
          }
        }
      }

      if (streamCompleted || opts.signal.aborted) return;
      throw new Error('SSE_EOF_BEFORE_DONE');
    } catch {
      if (opts.signal.aborted) return;
      attempt += 1;
      if (attempt > 6) {
        opts.onFatalError({ code: 'SSE_RECONNECT_EXHAUSTED', message: '流式连接多次中断，请点击重试或刷新页面' });
        return;
      }
      opts.onReconnecting?.(attempt);
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt - 1, RECONNECT_DELAYS_MS.length - 1)]!;
      await sleepWithAbort(delay, opts.signal);
    }
  }
}

/** 仅用于接收 done.nextRunId 时无缝续订下一条流的调用方编排示意；parseSseFrame 显式忽略 `: keepalive` 注释行 */
export type NextRunResolver = (done: SseDonePayload) => string | null;
```

---

## <a id="m4"></a>M4：单多店可见性 / 偏好权限防 403 与切店防呆纯函数

**对应文件**：
- 拟新增：`apps/web-merchant/src/pages/workbench/workbench-rules.ts`

**审查重点**：
1. 单店租户下非老板（店长/专员）选「团队共享」必须映射 `STORE_SHARED`，杜绝传 `TENANT_SHARED` 触发后端 403。
2. 偏好记忆写权限矩阵（老板 / 店长 / 执行专员 × 单店 / 多店）是否与后端 `assertMemoryWriteScope` 100% 对齐。
3. 多店顶栏切换门店时，是否仅在当前打开会话属于其他门店（`session.storeId !== null && session.storeId !== nextStoreId`）时自动切回空态，防止跨店误发指令。

```ts
// [设计示意] apps/web-merchant/src/pages/workbench/workbench-rules.ts
import type { AgentSessionVisibility, StoreId, TenantAgentMemoryScope } from '@lingshu/shared';
import type { MerchantRole } from '../../session/merchant-session';

/** 可见性选项（单多店自适应折叠，防止非老板传 TENANT_SHARED 报 403） */
export function getSessionVisibilityOptions(input: {
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
}): readonly { readonly value: AgentSessionVisibility; readonly label: string }[] {
  if (input.isSingleStore) {
    const teamValue: AgentSessionVisibility =
      input.role === 'tenant_owner' ? 'TENANT_SHARED' : 'STORE_SHARED';
    return [
      { value: 'PRIVATE', label: '仅自己可见' },
      { value: teamValue, label: '团队共享' },
    ];
  }
  const base: { readonly value: AgentSessionVisibility; readonly label: string }[] = [
    { value: 'PRIVATE', label: '仅自己可见' },
    { value: 'STORE_SHARED', label: '本店共享' },
  ];
  if (input.role === 'tenant_owner') {
    base.push({ value: 'TENANT_SHARED', label: '全企共享' });
  }
  return base;
}

/** 偏好记忆写权限与单店默认归属作用域（对齐后端 assertMemoryWriteScope） */
export function resolveMemoryPermission(input: {
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
}): {
  readonly canCreate: boolean;
  readonly canWriteTenantScope: boolean;
  readonly canWriteStoreScope: boolean;
  readonly defaultCreateScope: TenantAgentMemoryScope;
} {
  if (input.role === 'tenant_owner') {
    return {
      canCreate: true,
      canWriteTenantScope: true,
      canWriteStoreScope: true,
      defaultCreateScope: 'TENANT',
    };
  }
  if (input.role === 'store_manager') {
    return {
      canCreate: true,
      canWriteTenantScope: false,
      canWriteStoreScope: true,
      defaultCreateScope: 'STORE',
    };
  }
  return {
    canCreate: false,
    canWriteTenantScope: false,
    canWriteStoreScope: false,
    defaultCreateScope: 'STORE',
  };
}

/** 多店顶栏切换门店防呆：当前会话属于其他门店时返回 true（切回新门店空态） */
export function shouldResetWorkbenchOnStoreSwitch(
  activeSessionStoreId: string | null | undefined,
  nextStoreId: StoreId | null,
): boolean {
  if (!activeSessionStoreId || !nextStoreId) return false;
  return activeSessionStoreId !== nextStoreId;
}

/** 前端多模态附件即时校验（不消耗预签名请求） */
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOC_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/markdown',
  'text/plain',
]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DOC_BYTES = 20 * 1024 * 1024;
export const MAX_CHAT_ATTACHMENTS = 10;

export function validateChatAttachmentFile(
  file: Pick<File, 'name' | 'type' | 'size'>,
  currentCount: number,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (currentCount >= MAX_CHAT_ATTACHMENTS) {
    return { ok: false, reason: `单条消息最多上传 ${MAX_CHAT_ATTACHMENTS} 个附件` };
  }
  if (IMAGE_MIMES.has(file.type)) {
    return file.size <= MAX_IMAGE_BYTES
      ? { ok: true }
      : { ok: false, reason: `图片「${file.name}」超过 10MB 限制` };
  }
  if (DOC_MIMES.has(file.type)) {
    return file.size <= MAX_DOC_BYTES
      ? { ok: true }
      : { ok: false, reason: `文档「${file.name}」超过 20MB 限制` };
  }
  return { ok: false, reason: `不支持的文件格式「${file.name}」，仅支持图片与常见办公文档` };
}
```
