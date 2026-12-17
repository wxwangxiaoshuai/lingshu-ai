# Feature 946 供评审代码设计附录（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 状态：**设计示意（仅供方案评审，尚未写入生产源码，未编译或执行测试）**

本附录聚焦 Feature 946 中决定正确性、安全性与多租户隔离的核心模块代码骨架与不变量，供 `my-review-design` 逐项审查。外围路由样板与标准 CRUD 映射从略。

---

## 1. SSOT 契约与 A2UI 五类动作增量（`packages/shared`）

**拟新增文件**：`packages/shared/src/proactive-routine.ts`  
**拟修改文件**：`packages/shared/src/a2ui-actions.ts`、`packages/ui/src/ai/liquid-action-button.tsx`

```ts
// [设计示意] packages/shared/src/proactive-routine.ts
import { z } from 'zod';

export const ROUTINE_KINDS = ['SCHEDULED', 'THRESHOLD'] as const;
export const RoutineKindSchema = z.enum(ROUTINE_KINDS);
export type RoutineKind = z.infer<typeof RoutineKindSchema>;

export const ROUTINE_TYPES = [
  'BUSINESS_BRIEF',
  'CUSTOM_ROUTINE',
  'CREDIT_LOW_ALERT',
  'APPROVAL_EXPIRY_ALERT',
  'DESKTOP_OFFLINE_ALERT',
] as const;
export const RoutineTypeSchema = z.enum(ROUTINE_TYPES);
export type RoutineType = z.infer<typeof RoutineTypeSchema>;

export const ROUTINE_SCOPES = ['TENANT', 'STORE', 'USER'] as const;
export const RoutineScopeSchema = z.enum(ROUTINE_SCOPES);
export type RoutineScope = z.infer<typeof RoutineScopeSchema>;

export const ROUTINE_RECIPIENT_POLICIES = ['CREATOR_ONLY', 'SCOPE_MANAGERS'] as const;
export const RoutineRecipientPolicySchema = z.enum(ROUTINE_RECIPIENT_POLICIES);
export type RoutineRecipientPolicy = z.infer<typeof RoutineRecipientPolicySchema>;

export const ROUTINE_STATUSES = [
  'ACTIVE',
  'PAUSED_MANUAL',
  'PAUSED_INSUFFICIENT_CREDITS',
  'PAUSED_ERROR',
  'PAUSED_PERMISSION_REVOKED',
] as const;
export const RoutineStatusSchema = z.enum(ROUTINE_STATUSES);
export type RoutineStatus = z.infer<typeof RoutineStatusSchema>;

export const PROACTIVE_ROUTINE_LIMITS = {
  /** 周期 AI 任务只读余额最低准入门槛（低于该值跳过且不扣费） */
  MIN_CREDIT_ENTRY_POINTS: 50,
  /** 连续余额不足自动暂停次数 */
  MAX_CONSECUTIVE_CREDIT_SKIPS: 3,
  /** 连续系统异常自动暂停次数 */
  MAX_CONSECUTIVE_ERRORS: 3,
  /** 系统防滥用软上限（本期不按 PlanCode 硬拦截） */
  TENANT_SOFT_MAX: 200,
  USER_SOFT_MAX: 50,
  /** 阈值探针最小冷却期（分钟） */
  MIN_COOLDOWN_MINUTES: 60,
  /** 东八区法定触达边界（分钟：08:00–21:00）与默认窗口（08:30–20:00） */
  LEGAL_REACH_START_MINUTE: 480,
  LEGAL_REACH_END_MINUTE: 1260,
  DEFAULT_REACH_START_MINUTE: 510,
  DEFAULT_REACH_END_MINUTE: 1200,
} as const;

/** 周期配置：严格禁止裸 Cron，仅接受东八区结构化频次 */
export const RoutineScheduleConfigSchema = z
  .object({
    cadence: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
    /** 周几：1=周一 .. 7=周日（cadence='WEEKLY' 时必填） */
    dayOfWeek: z.number().int().min(1).max(7).optional(),
    /** 每月几号：1..31（cadence='MONTHLY' 时必填；小月自动顺齐至月末） */
    dayOfMonth: z.number().int().min(1).max(31).optional(),
    /** 东八区 HH:mm */
    timeHm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式须为 HH:mm'),
    /** 仅 BUSINESS_BRIEF 使用：日报/周报/月报自然周期口径 */
    briefPeriod: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.cadence === 'WEEKLY' && val.dayOfWeek == null) {
      ctx.addIssue({ code: 'custom', path: ['dayOfWeek'], message: '按周任务必须指定周几' });
    }
    if (val.cadence === 'MONTHLY' && val.dayOfMonth == null) {
      ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: '按月任务必须指定日期' });
    }
  });

export const RoutineThresholdConfigSchema = z.object({
  thresholdValue: z.number().int().positive(),
  /** 积分预警支持 POINTS（点数）或 PERCENT_OF_GRANT（月赠额百分比）；其余探针按场景固定单位 */
  thresholdUnit: z.enum(['POINTS', 'PERCENT_OF_GRANT', 'HOURS', 'MINUTES']).optional(),
  cooldownMinutes: z.number().int().min(PROACTIVE_ROUTINE_LIMITS.MIN_COOLDOWN_MINUTES).max(10_080),
});
```

```ts
// [设计示意] packages/shared/src/a2ui-actions.ts 局部增量 diff
// 1. A2UI_DIRECT_API_KEYS 新增 2 项白名单动作：
//    'routine.pause',
//    'routine.resume',
// 2. LOCAL_UI.op 新增 'draft_chat'（用户已批准，严格零网络请求，限定仅 lingshu.business 轨道可用）：
//    op: z.enum(['copy', 'toggle', 'tab', 'anchor', 'sort', 'draft_chat'])

// [设计示意] packages/ui/src/ai/liquid-action-button.tsx（LiquidActionProvider.dispatch 局部增量）
// case 'LOCAL_UI': {
//   if (action.op === 'copy' && typeof action.payload === 'string') {
//     await navigator.clipboard?.writeText(action.payload).catch(() => {});
//     return { ok: true };
//   }
//   if (action.op === 'draft_chat') {
//     if (catalogId !== 'lingshu.business') {
//       throw new Error('开放液态组件禁止发起带上下文的新会话草稿');
//     }
//     const parsed = DraftChatPayloadSchema.parse(action.payload); // 仅允许受控 { broadcastId, briefTitle, briefSummary, routineId? }
//     adapter.onDraftChat?.(parsed);
//     return { ok: true };
//   }
//   return { ok: true };
// }
```

**审查要点**：
- `LOCAL_UI.op = 'draft_chat'` 已获用户批准，且由 `LiquidActionProvider` 强制校验 `catalogId === 'lingshu.business'` + `DraftChatPayloadSchema`，杜绝 `lingshu.basic` 自由卡片诱导用户输入。

---

## 2. 东八区调度纯函数与月末顺齐（`packages/core-domains/src/agent-ops`）

**拟新增文件**：`packages/core-domains/src/agent-ops/proactive-schedule.domain.ts`

```ts
// [设计示意] packages/core-domains/src/agent-ops/proactive-schedule.domain.ts
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface ReachWindowMinutes {
  readonly startMinute: number; // e.g. 510 (08:30)
  readonly endMinute: number;   // e.g. 1200 (20:00)
}

export interface ReachWindowCheckResult {
  readonly inWindow: boolean;
  readonly originTimeHm: string;
  readonly adjustedTimeHm: string;
  readonly windowStartHm: string;
  readonly windowEndHm: string;
}

/** 将 UTC Date 转为东八区日历分量（消除宿主机 TZ 差异） */
export function toChinaCalendar(utcDate: Date): {
  year: number;
  month: number; // 1..12
  day: number;   // 1..31
  weekday: number; // 1=Mon .. 7=Sun
  hour: number;
  minute: number;
} {
  const shifted = new Date(utcDate.getTime() + CN_OFFSET_MS);
  const rawDay = shifted.getUTCDay();
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: rawDay === 0 ? 7 : rawDay,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/** 东八区日历分量转回 UTC Date */
export function fromChinaCalendar(year: number, month: number, day: number, hour: number, minute: number): Date {
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - CN_OFFSET_MS;
  return new Date(utcMs);
}

/** 计算某公历年月天数（处理闰年 2 月） */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 校验东八区时刻是否在租户触达时段内；越界时建议调整至窗口起始时刻 */
export function evaluateReachWindow(timeHm: string, window: ReachWindowMinutes): ReachWindowCheckResult {
  const [h, m] = timeHm.split(':').map(Number);
  const totalMinutes = (h ?? 0) * 60 + (m ?? 0);
  const inWindow = totalMinutes >= window.startMinute && totalMinutes <= window.endMinute;
  return {
    inWindow,
    originTimeHm: timeHm,
    adjustedTimeHm: inWindow ? timeHm : formatMinuteHm(window.startMinute),
    windowStartHm: formatMinuteHm(window.startMinute),
    windowEndHm: formatMinuteHm(window.endMinute),
  };
}

/**
 * 计算下一次东八区计划执行 UTC 时间：
 * - MONTHLY 设 29/30/31 号在小月自动顺齐至当月最后一天
 * - 若计算结果落入静默期（例如租户后续收紧了触达时段），顺延至下一允许窗口起始时刻
 */
export function computeNextScheduledRunAt(
  schedule: { cadence: 'DAILY' | 'WEEKLY' | 'MONTHLY'; dayOfWeek?: number; dayOfMonth?: number; timeHm: string },
  afterUtc: Date,
  reachWindow: ReachWindowMinutes,
): Date {
  const [h, m] = schedule.timeHm.split(':').map(Number);
  const targetMinute = (h ?? 9) * 60 + (m ?? 0);
  const effectiveMinute =
    targetMinute >= reachWindow.startMinute && targetMinute <= reachWindow.endMinute
      ? targetMinute
      : reachWindow.startMinute;
  const effH = Math.floor(effectiveMinute / 60);
  const effM = effectiveMinute % 60;

  const cal = toChinaCalendar(afterUtc);

  if (schedule.cadence === 'DAILY') {
    let candidate = fromChinaCalendar(cal.year, cal.month, cal.day, effH, effM);
    if (candidate.getTime() <= afterUtc.getTime()) {
      candidate = fromChinaCalendar(cal.year, cal.month, cal.day + 1, effH, effM);
    }
    return candidate;
  }

  if (schedule.cadence === 'WEEKLY') {
    const targetDow = schedule.dayOfWeek ?? 1;
    let deltaDays = (targetDow - cal.weekday + 7) % 7;
    let candidate = fromChinaCalendar(cal.year, cal.month, cal.day + deltaDays, effH, effM);
    if (candidate.getTime() <= afterUtc.getTime()) {
      candidate = fromChinaCalendar(cal.year, cal.month, cal.day + deltaDays + 7, effH, effM);
    }
    return candidate;
  }

  // MONTHLY：支持 29/30/31 小月顺齐
  const desiredDay = schedule.dayOfMonth ?? 1;
  let year = cal.year;
  let month = cal.month;
  let clampedDay = Math.min(desiredDay, daysInMonth(year, month));
  let candidate = fromChinaCalendar(year, month, clampedDay, effH, effM);
  if (candidate.getTime() <= afterUtc.getTime()) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    clampedDay = Math.min(desiredDay, daysInMonth(year, month));
    candidate = fromChinaCalendar(year, month, clampedDay, effH, effM);
  }
  return candidate;
}

/** 计算下一个东八区触达窗口开启 UTC 时间（用于夜间静默异常暂存的 flush_after_at） */
export function computeNextReachWindowStartUtc(nowUtc: Date, reachWindow: ReachWindowMinutes): Date {
  const cal = toChinaCalendar(nowUtc);
  const startH = Math.floor(reachWindow.startMinute / 60);
  const startM = reachWindow.startMinute % 60;
  const todayStart = fromChinaCalendar(cal.year, cal.month, cal.day, startH, startM);
  if (nowUtc.getTime() < todayStart.getTime()) {
    return todayStart;
  }
  return fromChinaCalendar(cal.year, cal.month, cal.day + 1, startH, startM);
}

function formatMinuteHm(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
```

---

## 3. 双层无人值守白名单只读安全红线（`packages/agent-runtime`）

**拟修改文件（已核对真实路径）**：
- `packages/agent-runtime/src/core/types.ts`（`ExecuteAgentRunInput` 增加 `readonly unattendedReadOnlyMode?: boolean`；`ToolSpec` 增加 `readonly isReadOnly?: boolean`）
- `packages/agent-runtime/src/core/system-capability-pack.ts`（`prunePacksForContext` / `pruneForContext` 支持 `options?: { readonly unattendedReadOnlyMode?: boolean }`）
- `packages/agent-runtime/src/core/engine-prepare.ts`（第一层：同步过滤 `pluginCtx.availableTools`、`runToolSession` 与 `systemPackRegistry.pruneForContext`）
- `packages/agent-runtime/src/core/tool-plane.ts`（第二层：`executeTool` Step 4 执行期白名单硬闸门）

```ts
// [设计示意] packages/agent-runtime/src/core/tool-plane.ts 无人值守白名单判定纯函数
export function isAllowedInUnattendedReadOnlyMode(
  spec: ToolSpec,
  effectiveHitlLevel: HitlLevel,
): boolean {
  // 显式白名单：缺省 isReadOnly 视为非只读，彻底杜绝 L1 写库工具（如 sys_memory_save_* / sys_routine_toggle_status）漏防
  return (
    spec.isReadOnly === true &&
    effectiveHitlLevel === 'L1_AUTO' &&
    spec.isWriteExternal !== true
  );
}

// [设计示意] packages/agent-runtime/src/core/system-capability-pack.ts prunePacksForContext 增量
// export function prunePacksForContext(
//   allPacks: readonly SystemCapabilityPack[],
//   ctx: TenantContext,
//   tenantPlanCode: PlanCode,
//   options?: { readonly unattendedReadOnlyMode?: boolean },
// ): PrunedPackView {
//   ...
//   const allowedTools = pack.tools.filter((tool) => {
//     ... // 既有 executionMode / allowedRoles / requiredPermission 检查
//     if (options?.unattendedReadOnlyMode) {
//       const effectiveLevel = tool.dynamicGovernance?.hitlLevel ?? tool.hitlLevel ?? 'L1_AUTO';
//       if (!isAllowedInUnattendedReadOnlyMode(tool, effectiveLevel)) return false;
//     }
//     return true;
//   });
//   // 若按需包剪枝后无剩余只读工具，自动跳过不进入 onDemandPacks，防止 system_pack_load 动态加载写工具
// }

// [设计示意] packages/agent-runtime/src/core/engine-prepare.ts 第一层前置剪枝
// const unattended = input.unattendedReadOnlyMode === true;
// if (isOrchestrator && deps.systemPackRegistry) {
//   const prunedView = deps.systemPackRegistry.pruneForContext(input.ctx, tenantPlanCode, {
//     unattendedReadOnlyMode: unattended,
//   });
//   ...
// }
// if (unattended) {
//   pluginCtx.availableTools = pluginCtx.availableTools.filter((t) => {
//     const level = t.dynamicGovernance?.hitlLevel ?? t.hitlLevel ?? 'L1_AUTO';
//     return isAllowedInUnattendedReadOnlyMode(t, level);
//   });
//   for (const [name, tool] of pluginCtx.runToolSession.entries()) {
//     const level = tool.dynamicGovernance?.hitlLevel ?? tool.hitlLevel ?? 'L1_AUTO';
//     if (!isAllowedInUnattendedReadOnlyMode(tool, level)) {
//       pluginCtx.runToolSession.delete(name);
//     }
//   }
// }

// [设计示意] packages/agent-runtime/src/core/tool-plane.ts executeTool Step 4 执行期硬闸门
// if (input.unattendedReadOnlyMode === true) {
//   const override = spec.actionType ? input.hitlActionOverrides?.[spec.actionType] : undefined;
//   const effectiveLevel = override ?? spec.dynamicGovernance?.hitlLevel ?? spec.hitlLevel ?? 'L1_AUTO';
//   if (!isAllowedInUnattendedReadOnlyMode(spec, effectiveLevel)) {
//     return failOutcome(
//       startedAt,
//       'TOOL_DENIED_BY_POLICY',
//       '当前为无人值守主动任务模式，仅允许只读分析工具，禁止任何写操作或审批挂起；请改为在播报中输出文字建议。',
//       false,
//     );
//   }
// }
```

**审查要点**：
- 白名单判定不依赖工具是否标注 `isWriteExternal`，未显式标注 `isReadOnly: true` 的工具一律拦截；
- 同时覆盖 `pluginCtx.availableTools`、`runToolSession` 与 `systemPackRegistry.pruneForContext`，阻断 `system_pack_load` 运行期动态加载写能力包；
- 无人值守若产生写建议，仅以文字建议与操作指引呈现在播报卡中，严禁创建悬空 `hitl_approvals`。

---

## 4. 三端共享周期任务执行核与方案 A 跨进程桥接（`packages/core-domains/src/agent-ops`）

**拟新增文件**：`packages/core-domains/src/agent-ops/proactive-routine.executor.ts`  
**薄适配入口**：`apps/job-worker/src/handlers/proactive/`、`apps/api/src/modules/agent/merchant-agent-routine.routes.ts`、`apps/agent-worker/src/turn-poller.ts`

```ts
// [设计示意] packages/core-domains/src/agent-ops/proactive-routine.executor.ts
export interface ExecuteRoutineOptions {
  readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
  readonly windowKey: string;
  readonly bypassQuietWindow: boolean;
  readonly now?: Date;
}

export type ExecuteRoutineResult =
  | { readonly mode: 'SYNC'; readonly status: string; readonly summaryText: string; readonly broadcastId?: string }
  | { readonly mode: 'ASYNC_DISPATCHED'; readonly status: 'RUNNING'; readonly runId: ProactiveRoutineRunId; readonly summaryText: string }
  | { readonly mode: 'CONCURRENCY_REQUEUE'; readonly delayMs: number; readonly summaryText: string };

/** BullMQ jobId 严禁包含冒号，统一归一化窗口键 */
export function buildBullmqRoutineJobId(routineId: ProactiveRoutineId, windowKey: string): string {
  const safeWindow = windowKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `prtn_exec_${routineId}_${safeWindow}`;
}

/** 截断文本防止异常超长字符串写库 */
function truncateText(input: string, maxLen: number): string {
  return input.length <= maxLen ? input : `${input.slice(0, maxLen - 1)}…`;
}

export async function executeScheduledRoutine(
  deps: ProactiveExecutorDeps,
  tenantId: TenantId,
  routineId: ProactiveRoutineId,
  options: ExecuteRoutineOptions,
): Promise<ExecuteRoutineResult> {
  const now = options.now ?? new Date();
  const safeWindow = options.windowKey.replace(/[^a-zA-Z0-9_-]/g, '_');

  // 1. 合法租户范围分布式锁 + Watchdog 自动续期（防长任务超 TTL 锁提前失效）
  const lock = await deps.lock.acquire({
    target: { scope: 'tenant', tenantId, resource: `proactive_exec_${routineId}_${safeWindow}` },
    ttlMs: 60_000,
    autoRenew: true,
    waitTimeoutMs: 0,
  });
  if (!lock) {
    return { mode: 'SYNC', status: 'DUPLICATE_SKIPPED', summaryText: '同窗口任务正在执行中，已幂等跳过' };
  }

  let slotRunKey: string | null = null;
  try {
    // Step 1: 租户事务内校验租户/订阅、权限、门店、触达时段，并插入幂等运行占位
    const preflight = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const tenant = await deps.tenantRepo.findById(tx, tenantId);
      const sub = await deps.subscriptionRepo.findByTenant(tx, tenantId);
      if (!tenant || tenant.isFrozen || !isSubscriptionUsable(sub)) {
        return { action: 'TENANT_INACTIVE' as const };
      }
      const routine = await deps.routineRepo.findById(tx, tenantId, routineId);
      if (!routine || routine.deletedAt || (options.triggerMode === 'SCHEDULED' && routine.status !== 'ACTIVE')) {
        return { action: 'ROUTINE_INACTIVE' as const };
      }

      // 权限与门店二次核验（防异步窗口期越权）
      const authCheck = await deps.routineService.verifyOwnerAndScopeInTx(tx, tenantId, routine);
      if (!authCheck.valid) {
        await deps.routineRepo.markPausedPermissionRevoked(tx, tenantId, routine.id, authCheck.reason);
        await deps.routineService.deliverPermissionPausedNoticeInTx(tx, tenantId, routine, authCheck.reason);
        return { action: 'PERMISSION_REVOKED' as const };
      }

      // 东八区触达时段校验（人工试跑豁免；静默顺延同步写入 SKIPPED_QUIET 记录供最近 5 次历史回溯）
      const reachWindow = await deps.complianceRepo.getReachWindowOrDefault(tx, tenantId);
      if (!options.bypassQuietWindow && !isNowInReachWindow(now, reachWindow)) {
        const nextAt = computeNextReachWindowStartUtc(now, reachWindow);
        await deps.routineRepo.rescheduleNextRunAt(tx, tenantId, routine.id, nextAt);
        await deps.routineRepo.tryInsertRun(tx, tenantId, {
          routineId: routine.id,
          windowKey: options.windowKey,
          triggerMode: options.triggerMode,
          status: 'SKIPPED_QUIET',
          consumedPoints: 0,
          summaryText: '命中东八区静默时段，已自动顺延至下一触达窗口执行',
        });
        return { action: 'DEFERRED_QUIET' as const };
      }

      const recipients = await deps.routineService.resolveAuthorizedRecipientsInTx(tx, tenantId, routine);
      return { action: 'PROCEED' as const, routine, ownerCtx: authCheck.ownerCtx, recipients };
    });

    if (preflight.action !== 'PROCEED') {
      return { mode: 'SYNC', status: preflight.action, summaryText: '前置校验已拦截或顺延' };
    }

    // Step 1.5: BUSINESS_BRIEF 正式调度先抢租户云端并发槽（FR-03）；槽满延迟重入队，不标 FAILED、不递增错误计数
    if (preflight.routine.routineType === 'BUSINESS_BRIEF' && options.triggerMode === 'SCHEDULED') {
      const concLimit = preflight.ownerCtx.entitlements?.cloudConcurrencyLimit ?? 2;
      const runSlotId = `prtn_${routineId}_${safeWindow}`;
      const acquired = await deps.concurrencySlot.acquire(tenantId, runSlotId, concLimit, 60_000);
      if (!acquired) {
        return {
          mode: 'CONCURRENCY_REQUEUE',
          delayMs: 3_000 + Math.floor(Math.random() * 2_000),
          summaryText: '租户云端并发槽已满，延迟重入队等待',
        };
      }
      slotRunKey = runSlotId;
    }

    // Step 1.8: DB 级唯一约束幂等占位 (tenant_id, routine_id, window_key)
    const run = await withTenantTransaction(deps.db, tenantId, (tx) =>
      deps.routineRepo.tryInsertRun(tx, tenantId, {
        routineId: preflight.routine.id,
        windowKey: options.windowKey,
        triggerMode: options.triggerMode,
        status: 'RUNNING',
      }),
    );
    if (!run) {
      return { mode: 'SYNC', status: 'DUPLICATE', summaryText: '同窗口运行记录已存在，已幂等跳过' };
    }

    // Step 2: 最前置定量只读余额预检（零 Hold、零 LLM）
    const creditSummary = await deps.creditQueryPort.getAccountSummary(preflight.ownerCtx);
    const minPoints = PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS; // 50
    if (creditSummary.signedNetAvailablePoints < minPoints) {
      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const nextSkips =
          options.triggerMode === 'SCHEDULED'
            ? preflight.routine.consecutiveCreditSkips + 1
            : preflight.routine.consecutiveCreditSkips;
        const shouldAutoPause =
          options.triggerMode === 'SCHEDULED' && nextSkips >= PROACTIVE_ROUTINE_LIMITS.MAX_CONSECUTIVE_CREDIT_SKIPS;
        await deps.routineRepo.finishRun(tx, tenantId, run.id, {
          status: 'SKIPPED_CREDIT',
          consumedPoints: 0,
          summaryText: truncateText(
            `可用能量点 ${creditSummary.signedNetAvailablePoints} 低于最低准入门槛 ${minPoints} 点，已跳过且未扣费`,
            400,
          ),
        });
        if (options.triggerMode === 'SCHEDULED') {
          await deps.routineRepo.recordCreditSkipOutcome(tx, tenantId, preflight.routine.id, nextSkips, shouldAutoPause);
        }
        await deps.routineService.fanoutBroadcastInTx(
          tx,
          tenantId,
          preflight.recipients,
          buildCreditSkipOrAutoPauseBroadcast(preflight.routine, run.id, minPoints, shouldAutoPause),
        );
      });
      return { mode: 'SYNC', status: 'SKIPPED_CREDIT', summaryText: '能量点不足，已跳过且未扣费' };
    }

    // Step 3A: CUSTOM_ROUTINE 走方案 A —— 派发 Durable agent_turn 交 apps/agent-worker 执行并回调落库
    if (preflight.routine.routineType === 'CUSTOM_ROUTINE') {
      try {
        await deps.customRoutineTurnDispatch.dispatchReadOnlyTurn({
          ctx: preflight.ownerCtx,
          routine: preflight.routine,
          runId: run.id,
          triggerMode: options.triggerMode,
          recipientUserIds: preflight.recipients,
        });
        return {
          mode: 'ASYNC_DISPATCHED',
          status: 'RUNNING',
          runId: run.id,
          summaryText: '已提交至 AI 总管家后台执行，完成后将自动投递至「管家播报」',
        };
      } catch (err) {
        await recordRoutineFailureAndAutoPause(deps, tenantId, preflight.routine, run.id, preflight.recipients, options.triggerMode, err);
        return { mode: 'SYNC', status: 'FAILED', summaryText: '自定义例行任务派发失败，已记录异常' };
      }
    }

    // Step 3B: BUSINESS_BRIEF —— 确定性 SQL 聚合（冷启动 0 LLM 跳过）+ modelRuntime 单轮只读总结（完整 try/catch 防 RUNNING 僵尸态）
    try {
      const execOutput = await deps.briefAggregator.runBusinessBrief(preflight.ownerCtx, preflight.routine);
      let firstBroadcastId: string | undefined;
      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        await deps.routineRepo.finishRun(tx, tenantId, run.id, {
          status: 'SUCCEEDED',
          consumedPoints: execOutput.consumedPoints,
          summaryText: truncateText(execOutput.summaryText, 400),
          agentRunId: null,
        });
        if (options.triggerMode === 'SCHEDULED') {
          await deps.routineRepo.resetFailureCountersAndMarkRan(tx, tenantId, preflight.routine.id, now, 'SUCCEEDED');
        }
        const ids = await deps.routineService.fanoutBroadcastInTx(
          tx,
          tenantId,
          preflight.recipients,
          execOutput.broadcastPayload,
        );
        firstBroadcastId = ids[0];
      });
      return { mode: 'SYNC', status: 'SUCCEEDED', summaryText: execOutput.summaryText, broadcastId: firstBroadcastId };
    } catch (err) {
      await recordRoutineFailureAndAutoPause(deps, tenantId, preflight.routine, run.id, preflight.recipients, options.triggerMode, err);
      return { mode: 'SYNC', status: 'FAILED', summaryText: '经营简报生成异常，已记录失败并按规则保护' };
    }
  } finally {
    if (slotRunKey) {
      await deps.concurrencySlot.release(tenantId, slotRunKey).catch(() => {});
    }
    await lock.release();
  }
}

/** 统一失败处理：落库 FAILED、递增 consecutive_errors、达 3 次自动 PAUSED_ERROR 并投递播报 */
async function recordRoutineFailureAndAutoPause(
  deps: ProactiveExecutorDeps,
  tenantId: TenantId,
  routine: ProactiveRoutineRow,
  runId: ProactiveRoutineRunId,
  recipients: readonly UserId[],
  triggerMode: 'SCHEDULED' | 'MANUAL_TEST',
  err: unknown,
): Promise<void> {
  const safeMsg = truncateText(sanitizeErrorMessage(err), 300);
  await withTenantTransaction(deps.db, tenantId, async (tx) => {
    await deps.routineRepo.finishRun(tx, tenantId, runId, {
      status: 'FAILED',
      consumedPoints: 0,
      errorMessage: safeMsg,
      summaryText: truncateText(`执行失败：${safeMsg}`, 400),
    });
    if (triggerMode === 'SCHEDULED') {
      const nextErrors = routine.consecutiveErrors + 1;
      const shouldAutoPause = nextErrors >= PROACTIVE_ROUTINE_LIMITS.MAX_CONSECUTIVE_ERRORS;
      await deps.routineRepo.recordErrorOutcome(tx, tenantId, routine.id, nextErrors, shouldAutoPause, safeMsg);
      if (shouldAutoPause) {
        await deps.routineService.fanoutBroadcastInTx(
          tx,
          tenantId,
          recipients,
          buildErrorAutoPauseBroadcast(routine, runId, safeMsg),
        );
      }
    }
  });
}

// [设计示意] apps/agent-worker/src/turn-poller.ts Turn 终态同事务回调（方案 A 收口）
// 在 `if (isTerminal)` 事务块内（紧跟 agentHandoffRepository 处理之后）：
// const proactiveMeta = opts['proactiveRoutineRun'] as ProactiveTurnMeta | undefined;
// if (proactiveMeta && deps.proactiveRoutineExecutor) {
//   await deps.proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx(tx, ctx, {
//     routineId: proactiveMeta.routineId,
//     runId: proactiveMeta.runId,
//     triggerMode: proactiveMeta.triggerMode,
//     agentRunId: runId,
//     turnStatus: targetTurnStatus,
//     finalText: res.finalText,
//     consumedCredits: res.consumedCredits,
//     errorCode: res.errorCode ?? null,
//   });
// }
```

---

## 5. 人事/门店变动 Store 层同事务联动端口（`packages/core-domains/src/org`）

**拟新增文件**：`packages/core-domains/src/org/proactive-revocation.port.ts`  
**拟修改文件**：`packages/core-domains/src/org/team-member.store.ts`、`packages/core-domains/src/org/store.store.ts`、`apps/api/src/app.ts`（统一复用 `@lingshu/core-domains/org` Store 消除双副本）

```ts
// [设计示意] packages/core-domains/src/org/proactive-revocation.port.ts
export interface ProactiveRoutineRevocationPort {
  /** 成员停用、角色降级或变更所属门店时，同事务暂停失权托管任务并推 COPY-11 播报 */
  revokeOnMemberChangeInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly userId: UserId;
      readonly changeKind: 'DISABLED' | 'ROLE_CHANGED' | 'STORE_CHANGED';
      readonly newRole?: UserRole;
      readonly newStoreId?: StoreId | null;
    },
  ): Promise<{ readonly pausedCount: number }>;

  /** 门店冻结时，同事务暂停该门店下全部 ACTIVE 托管任务并推 COPY-11 播报 */
  revokeOnStoreFrozenInTx(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
  ): Promise<{ readonly pausedCount: number }>;
}

// [设计示意] packages/core-domains/src/org/team-member.store.ts（注入可选端口，落在既有 withTenantTransaction 内）
// export function createPgTeamMemberStore(
//   db: LingShuDb,
//   deps: {
//     tenantQuery: TenantQueryPort;
//     storeQuery: StoreQueryPort;
//     proactiveRevocation?: ProactiveRoutineRevocationPort;
//   },
// ): TeamMemberStoreMethods {
//   // 1. updateSubAccount 事务内（在 userRepository.updateSubAccount 之后）：
//   //    if ((roleChanged || storeChanged) && deps.proactiveRevocation) {
//   //      await deps.proactiveRevocation.revokeOnMemberChangeInTx(tx, tenantId, {
//   //        userId,
//   //        changeKind: roleChanged ? 'ROLE_CHANGED' : 'STORE_CHANGED',
//   //        newRole: row.role,
//   //        newStoreId: (row.storeId as StoreId | null) ?? null,
//   //      });
//   //    }
//   // 2. disableSubAccount 事务内（在 userRepository.updateStatus('DISABLED') 之后）：
//   //    if (deps.proactiveRevocation) {
//   //      await deps.proactiveRevocation.revokeOnMemberChangeInTx(tx, tenantId, {
//   //        userId,
//   //        changeKind: 'DISABLED',
//   //      });
//   //    }
// }

// [设计示意] packages/core-domains/src/org/store.store.ts（freezeStoreAtomic 事务内）
// // 在 storeRepository.updateStatus(tx, tenantId, storeId, 'FROZEN') 之后：
// if (deps.proactiveRevocation) {
//   await deps.proactiveRevocation.revokeOnStoreFrozenInTx(tx, tenantId, storeId);
// }
```

**调用边界核实**：
- 核实 `TeamService` / `StoreService` 不持有数据库事务 `tx`，事务全部封装在 `team-member.store.ts` 与 `store.store.ts` 内；将钩子下沉至 Store 层事务内可保证“成员停用/角色变更/门店冻结”与“托管任务暂停 + COPY-11 播报落库”100% 原子一致；
- 核实 `apps/api/src/app.ts` 当前仍引入 `apps/api/src/modules/store/store.store.ts` 与 `team/team-member.store.ts` 本地副本，T6 将统一切换为引用 `@lingshu/core-domains/org` 的工厂函数，确保网页端与 AI 对话（`sys_store_team`）双入口无遗漏。
