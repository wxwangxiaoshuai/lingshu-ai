import { z } from 'zod';
import {
  DEFAULT_REACH_WINDOW,
  computeNextScheduledRunAt,
  evaluateReachWindow,
  type ProactiveRoutineExecutor,
  type ProactiveRoutineService,
} from '@lingshu/core-domains/agent-ops';
import {
  proactiveRoutineRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  PROACTIVE_ROUTINE_LIMITS,
  ROUTINE_RECIPIENT_POLICY_LABELS,
  ROUTINE_SCOPE_LABELS,
  ROUTINE_TYPE_LABELS,
  formatChinaShortDateTime,
  formatRoutineRuleSummaryZh,
  getRoutineKindByType,
  type A2UIV1Message,
  type CreateProactiveRoutineInput,
  type ProactiveRoutineId,
  type RoutineConfigConfirmProps,
  type RoutineScheduleConfig,
  type RoutineThresholdConfig,
  type RoutineType,
  type SystemCapabilityPackCode,
  type UpdateProactiveRoutineInput,
} from '@lingshu/shared';
import {
  SYS_ROUTINE_PROPOSE_CREATE_ARGS_SCHEMA,
  SYS_ROUTINE_PROPOSE_DELETE_ARGS_SCHEMA,
  SYS_ROUTINE_PROPOSE_UPDATE_ARGS_SCHEMA,
  type HitlCustomCardBuilder,
  type SystemCapabilityPack,
  type ToolSpec,
} from '@lingshu/agent-runtime';

export interface SysRoutinePackDeps {
  readonly db: LingShuDb;
  readonly routineService?: ProactiveRoutineService;
  readonly routineExecutor?: ProactiveRoutineExecutor;
}

const LIST_ROUTINES_PARAMS = z.object({
  scopeFilter: z.enum(['ALL', 'TEAM', 'MINE']).default('ALL'),
});

const TOGGLE_ROUTINE_PARAMS = z.object({
  routineId: z.string().trim().min(1, '托管任务 ID 不能为空'),
  action: z.enum(['PAUSE', 'RESUME']),
  reason: z.string().trim().max(200).optional(),
});

const RUN_NOW_PARAMS = z.object({
  routineId: z.string().trim().min(1, '托管任务 ID 不能为空'),
});

function buildRoutineConfirmSurface(props: RoutineConfigConfirmProps): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `routine_confirm_${props.approvalId}`,
          component: 'routine_config_confirm',
          props: props as unknown as Record<string, unknown>,
        },
      ],
    },
  };
}

/** 构造 sys_routine 3 个 L2 确认卡构建器（RoutineConfigConfirmCard） */
export function createSysRoutineCardBuilders(
  deps: SysRoutinePackDeps,
): ReadonlyMap<string, HitlCustomCardBuilder> {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('sys_routine_propose_create', async (ctx, input) => {
    const parsed = SYS_ROUTINE_PROPOSE_CREATE_ARGS_SCHEMA.parse(input.args);
    const kind = getRoutineKindByType(parsed.routineType);
    const { reachWindow, isSingleStore, storeName, dupName } = await withTenantTransaction(
      deps.db,
      ctx.tenantId,
      async (tx) => {
        const [rw, stores, dup] = await Promise.all([
          deps.routineService
            ? deps.routineService.getReachWindowInTx(tx, ctx.tenantId)
            : Promise.resolve(DEFAULT_REACH_WINDOW),
          storeRepository.listActiveByTenant(tx, ctx.tenantId),
          kind === 'THRESHOLD'
            ? proactiveRoutineRepository.findDuplicateThresholdProbe(tx, ctx.tenantId, {
                routineType: parsed.routineType,
                scope: parsed.scope,
                storeId: parsed.storeId ?? null,
                ownerUserId: ctx.userId,
              })
            : Promise.resolve(null),
        ]);
        const matchedStore = parsed.storeId
          ? stores.find((s) => s.id === parsed.storeId)?.name
          : undefined;
        return {
          reachWindow: rw,
          isSingleStore: stores.length <= 1,
          storeName: matchedStore,
          dupName: dup && parsed.overwriteRoutineId !== dup.id ? dup.name : undefined,
        };
      },
    );

    let effectiveSchedule: RoutineScheduleConfig | null = parsed.scheduleConfig ?? null;
    let quietAdjustedHint: string | undefined;
    let nextRunAtLabel: string | undefined;
    if (kind === 'SCHEDULED' && effectiveSchedule) {
      const check = evaluateReachWindow(effectiveSchedule.timeHm, reachWindow);
      if (!check.inWindow) {
        effectiveSchedule = { ...effectiveSchedule, timeHm: check.adjustedTimeHm };
        quietAdjustedHint = `原定 ${check.originTimeHm} 超出租户触达时段（${check.windowStartHm}–${check.windowEndHm}），已自动调整为 ${check.adjustedTimeHm}。`;
      }
      const nextAt = computeNextScheduledRunAt(effectiveSchedule, new Date(), reachWindow);
      nextRunAtLabel = formatChinaShortDateTime(nextAt);
    }

    const ruleSummaryZh = formatRoutineRuleSummaryZh({
      routineType: parsed.routineType,
      scheduleConfig: effectiveSchedule,
      thresholdConfig: (parsed.thresholdConfig ?? null) as RoutineThresholdConfig | null,
    });
    const scopeLabel = isSingleStore
      ? undefined
      : parsed.scope === 'STORE'
        ? `门店「${storeName ?? '当前门店'}」`
        : ROUTINE_SCOPE_LABELS[parsed.scope];
    const costAndSafetyHint =
      kind === 'THRESHOLD'
        ? '0 积分确定性巡检 · 仅只读监测并投递预警'
        : `单次最低准入 ${PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS} 能量点（不足跳过零扣费）· 仅只读汇总与草稿`;

    const props: RoutineConfigConfirmProps = {
      mode: 'CREATE',
      approvalId: input.approvalId,
      routineType: parsed.routineType,
      routineName: parsed.name,
      ruleSummaryZh,
      ...(nextRunAtLabel ? { nextRunAtLabel } : {}),
      ...(scopeLabel ? { scopeLabel } : {}),
      recipientLabel: ROUTINE_RECIPIENT_POLICY_LABELS[parsed.recipientPolicy],
      costAndSafetyHint,
      ...(quietAdjustedHint ? { quietAdjustedHint } : {}),
      ...(dupName
        ? { duplicateNotice: `当前范围已存在同类巡检「${dupName}」，确认后建议改为更新原配置。` }
        : {}),
    };

    return {
      title: `启用主动托管 · ${parsed.name}`,
      summary: `拟创建${ROUTINE_TYPE_LABELS[parsed.routineType]}「${parsed.name}」（${ruleSummaryZh}）`,
      cardKind: 'routine_config_confirm',
      a2uiCard: buildRoutineConfirmSurface(props),
    };
  });

  builders.set('sys_routine_propose_update', async (ctx, input) => {
    const parsed = SYS_ROUTINE_PROPOSE_UPDATE_ARGS_SCHEMA.parse(input.args);
    const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      proactiveRoutineRepository.findById(tx, ctx.tenantId, parsed.routineId),
    );
    const routineType: RoutineType = existing?.routineType ?? 'BUSINESS_BRIEF';
    const routineName = parsed.name ?? existing?.name ?? '主动托管任务';
    const nextSchedule =
      parsed.scheduleConfig !== undefined
        ? parsed.scheduleConfig
        : (existing?.scheduleConfigJson ?? null);
    const nextThreshold =
      parsed.thresholdConfig !== undefined
        ? parsed.thresholdConfig
        : (existing?.thresholdConfigJson ?? null);

    const ruleSummaryZh = formatRoutineRuleSummaryZh({
      routineType,
      scheduleConfig: nextSchedule,
      thresholdConfig: nextThreshold,
    });
    const kind = getRoutineKindByType(routineType);
    const props: RoutineConfigConfirmProps = {
      mode: 'UPDATE',
      approvalId: input.approvalId,
      routineId: parsed.routineId,
      routineType,
      routineName,
      ruleSummaryZh,
      costAndSafetyHint:
        kind === 'THRESHOLD'
          ? '0 积分确定性巡检 · 立即生效'
          : `单次最低准入 ${PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS} 能量点 · 仅只读汇总与草稿`,
    };
    return {
      title: `修改主动托管 · ${routineName}`,
      summary: `拟更新「${routineName}」配置（${ruleSummaryZh}）`,
      cardKind: 'routine_config_confirm',
      a2uiCard: buildRoutineConfirmSurface(props),
    };
  });

  builders.set('sys_routine_propose_delete', async (ctx, input) => {
    const parsed = SYS_ROUTINE_PROPOSE_DELETE_ARGS_SCHEMA.parse(input.args);
    const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      proactiveRoutineRepository.findById(tx, ctx.tenantId, parsed.routineId),
    );
    const routineType: RoutineType = existing?.routineType ?? 'BUSINESS_BRIEF';
    const routineName = existing?.name ?? '主动托管任务';
    const ruleSummaryZh = existing
      ? formatRoutineRuleSummaryZh({
          routineType: existing.routineType,
          scheduleConfig: existing.scheduleConfigJson ?? null,
          thresholdConfig: existing.thresholdConfigJson ?? null,
        })
      : '停止后续全部定时与巡检';

    const props: RoutineConfigConfirmProps = {
      mode: 'DELETE',
      approvalId: input.approvalId,
      routineId: parsed.routineId,
      routineType,
      routineName,
      ruleSummaryZh,
      costAndSafetyHint: '删除后立即停止后续自动调度，历史播报与执行记录仍保留供查阅',
    };
    return {
      title: `删除主动托管 · ${routineName}`,
      summary: `拟删除主动托管任务「${routineName}」`,
      cardKind: 'routine_config_confirm',
      a2uiCard: buildRoutineConfirmSurface(props),
    };
  });

  return builders;
}

/** sys_routine 系统能力包（preload=false，全商家角色可用，内部按角色权限细剪） */
export function createSysRoutinePack(deps: SysRoutinePackDeps): SystemCapabilityPack {
  const ensureService = (): ProactiveRoutineService => {
    if (!deps.routineService) {
      throw AppError.internal('主动托管领域服务未注入');
    }
    return deps.routineService;
  };

  const listTool: ToolSpec<typeof LIST_ROUTINES_PARAMS> = {
    name: 'sys_routine_list',
    displayName: '查看主动托管任务',
    description: '只读列出当前账号有权查看的主动托管任务、中文频次/阈值规则、状态与下次执行时间。',
    parameters: LIST_ROUTINES_PARAMS,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    hitlLevel: 'L1_AUTO',
    timeoutMs: 10_000,
    retryable: true,
    async execute(ctx, args) {
      const res = await ensureService().listRoutines(ctx, args.scopeFilter);
      return {
        ok: true,
        isSingleStore: res.isSingleStore,
        reachWindow: res.reachWindow,
        items: res.items.map((r) => ({
          routineId: r.id,
          name: r.name,
          routineType: r.routineType,
          routineTypeLabel: ROUTINE_TYPE_LABELS[r.routineType],
          ruleSummaryZh: r.ruleSummaryZh,
          status: r.status,
          nextRunAtLabel: r.nextRunAt ? formatChinaShortDateTime(r.nextRunAt) : null,
          lastRunStatus: r.lastRunStatus,
          canManage: r.canManage,
        })),
      };
    },
  };

  const toggleTool: ToolSpec<typeof TOGGLE_ROUTINE_PARAMS> = {
    name: 'sys_routine_toggle_status',
    displayName: '暂停或恢复主动托管任务',
    description: '暂停或恢复指定的主动托管任务（恢复余额不足或权限变更暂停任务前自动复检）。',
    parameters: TOGGLE_ROUTINE_PARAMS,
    requiredPermission: 'workspace.chat',
    isReadOnly: false,
    hitlLevel: 'L1_AUTO',
    timeoutMs: 10_000,
    retryable: false,
    async execute(ctx, args) {
      const svc = ensureService();
      const routine =
        args.action === 'PAUSE'
          ? await svc.pauseRoutine(ctx, args.routineId as ProactiveRoutineId, args.reason)
          : await svc.resumeRoutine(ctx, args.routineId as ProactiveRoutineId);
      return {
        ok: true,
        routineId: routine.id,
        routineName: routine.name,
        status: routine.status,
        nextRunAtIso: routine.nextRunAt,
        nextRunAtLabel: routine.nextRunAt ? formatChinaShortDateTime(routine.nextRunAt) : null,
      };
    },
  };

  const runNowTool: ToolSpec<typeof RUN_NOW_PARAMS> = {
    name: 'sys_routine_run_now',
    displayName: '立即试跑主动托管任务',
    description: '立即试跑一次指定主动托管任务（豁免东八区静默时段与冷却期，不影响原定计划）。',
    parameters: RUN_NOW_PARAMS,
    requiredPermission: 'workspace.chat',
    isReadOnly: false,
    hitlLevel: 'L1_AUTO',
    meterKey: null,
    billingOwnership: 'DOWNSTREAM_SERVICE',
    timeoutMs: 25_000,
    retryable: false,
    async execute(ctx, args) {
      if (!deps.routineExecutor) {
        throw AppError.internal('主动托管执行器未注入');
      }
      const res = await deps.routineExecutor.testRunRoutine(ctx, args.routineId as ProactiveRoutineId);
      return { ok: true, ...res };
    },
  };

  const proposeCreateTool: ToolSpec<typeof SYS_ROUTINE_PROPOSE_CREATE_ARGS_SCHEMA> = {
    name: 'sys_routine_propose_create',
    displayName: '创建主动托管任务',
    description: '提议新建主动托管任务（周期简报、自定义周期指令或 0 积分阈值巡检），经 L2 确认卡后生效。',
    parameters: SYS_ROUTINE_PROPOSE_CREATE_ARGS_SCHEMA,
    requiredPermission: 'workspace.chat',
    isReadOnly: false,
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_routine.create',
    timeoutMs: 15_000,
    retryable: false,
    async beforeHitlGuard(ctx, args) {
      if (ctx.role === 'store_operator') {
        if (args.scope !== 'USER') {
          throw AppError.forbidden('执行专员仅支持创建个人视角（USER）的主动托管任务');
        }
        if (args.routineType === 'CREDIT_LOW_ALERT') {
          throw AppError.forbidden('执行专员无权创建企业积分余额预警任务');
        }
      }
      if (ctx.role === 'store_manager' && args.scope === 'TENANT') {
        throw AppError.forbidden('店长无权创建全企业级主动托管任务');
      }
    },
    async execute(ctx, args) {
      const res = await ensureService().createRoutine(ctx, args as CreateProactiveRoutineInput);
      return {
        ok: true,
        routineId: res.routine.id,
        routineName: res.routine.name,
        nextRunAtIso: res.routine.nextRunAt,
        nextRunAtLabel: res.routine.nextRunAt ? formatChinaShortDateTime(res.routine.nextRunAt) : null,
        adjustedQuietHint: res.adjustedQuietHint,
      };
    },
  };

  const proposeUpdateTool: ToolSpec<typeof SYS_ROUTINE_PROPOSE_UPDATE_ARGS_SCHEMA> = {
    name: 'sys_routine_propose_update',
    displayName: '修改主动托管任务',
    description: '提议修改已有主动托管任务的执行时间、阈值或接收人，经 L2 确认卡后生效。',
    parameters: SYS_ROUTINE_PROPOSE_UPDATE_ARGS_SCHEMA,
    requiredPermission: 'workspace.chat',
    isReadOnly: false,
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_routine.update',
    timeoutMs: 15_000,
    retryable: false,
    async beforeHitlGuard(ctx, args) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        proactiveRoutineRepository.findById(tx, ctx.tenantId, args.routineId as ProactiveRoutineId),
      );
      if (!existing) {
        throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标主动托管任务不存在' });
      }
      if (ctx.role !== 'tenant_owner' && existing.ownerUserId !== ctx.userId) {
        if (ctx.role !== 'store_manager' || existing.scope !== 'STORE' || existing.storeId !== ctx.storeId) {
          throw AppError.forbidden('当前账号无权修改该主动托管任务');
        }
      }
    },
    async execute(ctx, args) {
      const { routineId, ...patch } = args;
      const res = await ensureService().updateRoutine(
        ctx,
        routineId as ProactiveRoutineId,
        patch as UpdateProactiveRoutineInput,
      );
      return {
        ok: true,
        routineId: res.routine.id,
        routineName: res.routine.name,
        nextRunAtIso: res.routine.nextRunAt,
        nextRunAtLabel: res.routine.nextRunAt ? formatChinaShortDateTime(res.routine.nextRunAt) : null,
        adjustedQuietHint: res.adjustedQuietHint,
      };
    },
  };

  const proposeDeleteTool: ToolSpec<typeof SYS_ROUTINE_PROPOSE_DELETE_ARGS_SCHEMA> = {
    name: 'sys_routine_propose_delete',
    displayName: '删除主动托管任务',
    description: '提议删除指定主动托管任务并停止后续调度，经 L2 确认卡后生效。',
    parameters: SYS_ROUTINE_PROPOSE_DELETE_ARGS_SCHEMA,
    requiredPermission: 'workspace.chat',
    isReadOnly: false,
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_routine.delete',
    timeoutMs: 10_000,
    retryable: false,
    async beforeHitlGuard(ctx, args) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        proactiveRoutineRepository.findById(tx, ctx.tenantId, args.routineId as ProactiveRoutineId),
      );
      if (!existing) {
        throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标主动托管任务不存在' });
      }
      if (ctx.role !== 'tenant_owner' && existing.ownerUserId !== ctx.userId) {
        if (ctx.role !== 'store_manager' || existing.scope !== 'STORE' || existing.storeId !== ctx.storeId) {
          throw AppError.forbidden('当前账号无权删除该主动托管任务');
        }
      }
    },
    async execute(ctx, args) {
      await ensureService().deleteRoutine(ctx, args.routineId as ProactiveRoutineId);
      return { ok: true, deleted: true, routineId: args.routineId };
    },
  };

  return {
    packCode: 'sys_routine' as SystemCapabilityPackCode,
    displayName: '主动托管与定时巡检',
    description: '自然语言创建、查看、修改、启停、删除或立即试跑经营简报、自定义周期指令与 0 积分阈值预警',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '【主动托管使用指南】\n' +
      '1. 严禁向用户输出裸 Cron 表达式或内部 ID，一律使用中文自然频次（每天/每周几/每月几号 + 东八区 HH:mm）与可读名称。\n' +
      '2. 老板可配全租户/门店/个人全量 5 类；店长仅限本店/个人；执行专员仅限个人视角 USER 且严禁配积分余额预警。\n' +
      '3. 创建、修改、删除必须分别调用 sys_routine_propose_create/update/delete 走 L2 确认卡；查看/启停/试跑直接执行。',
    tools: [
      listTool,
      toggleTool,
      runNowTool,
      proposeCreateTool,
      proposeUpdateTool,
      proposeDeleteTool,
    ],
  };
}
