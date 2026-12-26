import { z } from 'zod';
import {
  agentThreadStateRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  PlanBoardStateSchema,
  PlanStepStatusSchema,
  SurfaceIdSchema,
  type A2UIV1Message,
  type AgentThreadId,
  type PlanBoardState,
  type PlanBoardStep,
  type SurfaceId,
  type TenantContext,
} from '@lingshu/shared';
import type { ToolA2uiResultMarker } from '../core/system-capability-pack.js';
import type { ToolSpec } from '../core/types.js';

export const PLAN_BOARD_STATE_NAMESPACE = 'plan_board';
const PLAN_BOARD_CAS_MAX_RETRIES = 3;

export interface PlanBoardStorePort {
  getPlanBoard(ctx: TenantContext, threadId: AgentThreadId): Promise<PlanBoardState | null>;
  upsertPlanBoard(
    ctx: TenantContext,
    threadId: AgentThreadId,
    mutate: (current: PlanBoardState | null) => PlanBoardState,
  ): Promise<PlanBoardState>;
}

function isThreadStateConflict(err: unknown): boolean {
  return err instanceof AppError && err.code === 'AGENT_THREAD_STATE_CONFLICT';
}

/** 生产级规划白板存储适配器：复用 agent_thread_states + CAS revision 乐观锁（冲突最多重试 3 次） */
export function createDbPlanBoardStore(db: LingShuDb): PlanBoardStorePort {
  return {
    async getPlanBoard(ctx, threadId) {
      return withTenantTransaction(db, ctx.tenantId, async (tx) => {
        const row = await agentThreadStateRepository.getByNamespace(
          tx,
          ctx.tenantId,
          threadId,
          PLAN_BOARD_STATE_NAMESPACE,
        );
        if (!row) return null;
        const parsed = PlanBoardStateSchema.safeParse(row.stateJson);
        return parsed.success ? parsed.data : null;
      });
    },

    async upsertPlanBoard(ctx, threadId, mutate) {
      for (let attempt = 0; attempt < PLAN_BOARD_CAS_MAX_RETRIES; attempt += 1) {
        try {
          return await withTenantTransaction(db, ctx.tenantId, async (tx) => {
            const existing = await agentThreadStateRepository.getByNamespace(
              tx,
              ctx.tenantId,
              threadId,
              PLAN_BOARD_STATE_NAMESPACE,
            );
            const currentParsed = existing ? PlanBoardStateSchema.safeParse(existing.stateJson) : null;
            const current = currentParsed?.success ? currentParsed.data : null;
            const next = mutate(current);
            await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
              threadId,
              namespace: PLAN_BOARD_STATE_NAMESPACE,
              expectedRevision: existing?.revision ?? 0,
              stateJson: next as unknown as Record<string, unknown>,
            });
            return next;
          });
        } catch (err) {
          if (isThreadStateConflict(err) && attempt < PLAN_BOARD_CAS_MAX_RETRIES - 1) {
            continue;
          }
          throw err;
        }
      }
      throw AppError.of({
        code: 'AGENT_THREAD_STATE_CONFLICT',
        httpStatus: 409,
        message: '任务计划状态更新冲突，请重试',
      });
    },
  };
}

/** 构造固定 surfaceId 的标准 A2UI v1.0 plan_board 业务卡帧，供前端原地刷新（F-06 校准） */
export function buildPlanBoardSurfaceMessages(
  state: PlanBoardState,
  isInitial: boolean,
): readonly A2UIV1Message[] {
  const allDone =
    state.steps.length > 0 &&
    state.steps.every((s) => s.status === 'completed' || s.status === 'skipped');
  const surfaceId = SurfaceIdSchema.parse(`sfc_plan_${state.planId}`);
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
  if (!isInitial) {
    return [updateMsg];
  }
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

/** 格式化未完成规划白板的轻量动态尾注（注入 Layer 5，保护 Prompt Cache） */
export function formatActivePlanBoardTailHint(state: PlanBoardState): string | null {
  const allDone =
    state.steps.length > 0 &&
    state.steps.every((s) => s.status === 'completed' || s.status === 'skipped');
  if (allDone) return null;
  const doneCount = state.steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const currentStep = state.steps.find(
    (s) => s.status === 'in_progress' || s.status === 'waiting_approval' || s.status === 'failed',
  );
  const currentPart = currentStep
    ? `；当前步骤：${currentStep.stepId}「${currentStep.title}」(${currentStep.status})`
    : '';
  return `[当前活跃任务计划(planId=${state.planId})] 目标：${state.goal}（进度 ${doneCount}/${state.steps.length}${currentPart}）。步骤失败必须来自本轮真实工具错误，禁止未调用业务工具就标记 failed。`;
}

const PLAN_WRITE_PARAMS_SCHEMA = z.object({
  goal: z.string().trim().min(1, '任务目标不能为空').max(200),
  steps: z
    .array(
      z.object({
        stepId: z.string().trim().min(1).max(64),
        title: z.string().trim().min(1).max(120),
        ownerLabel: z.string().trim().min(1).max(40).default('AI 总管家'),
      }),
    )
    .min(2, '仅多步任务（≥ 2 步）才需创建规划白板')
    .max(12),
});

const PLAN_STEP_UPDATE_PARAMS_SCHEMA = z.object({
  planId: z.string().trim().min(1).max(64),
  stepId: z.string().trim().min(1).max(64),
  status: PlanStepStatusSchema,
  summary: z.string().trim().max(300).optional(),
  errorMessage: z.string().trim().max(300).optional(),
  deliveredSummary: z.string().trim().max(240).optional(),
});

/** 构造总管家专属多步规划白板工具集（plan_write / plan_step_update） */
export function createPlanBoardTools(deps: {
  readonly store: PlanBoardStorePort;
  readonly threadId: AgentThreadId;
}): readonly ToolSpec[] {
  const planWriteTool: ToolSpec<typeof PLAN_WRITE_PARAMS_SCHEMA> = {
    name: 'plan_write',
    displayName: '创建多步任务计划',
    description:
      '当任务需要 2 步及以上跨工具或跨员工协同完成时，创建结构化多步任务规划白板并在对话流实时展示进度。简单单步问答严禁调用。',
    parameters: PLAN_WRITE_PARAMS_SCHEMA,
    requiredPermission: 'workspace.chat',
    timeoutMs: 8_000,
    retryable: true,
    async execute(ctx, args): Promise<ToolA2uiResultMarker> {
      const planId = `p_${Date.now().toString(36)}`;
      const nowIso = new Date().toISOString();
      const steps: PlanBoardStep[] = args.steps.map((s, idx) => ({
        stepId: s.stepId,
        title: s.title,
        ownerLabel: s.ownerLabel,
        status: idx === 0 ? 'in_progress' : 'pending',
        ...(idx === 0 ? { startedAtIso: nowIso } : {}),
      }));
      const saved = await deps.store.upsertPlanBoard(ctx, deps.threadId, () => ({
        planId,
        goal: args.goal,
        steps,
        updatedAtIso: nowIso,
        collapsedByDefault: false,
      }));
      return {
        __a2uiSurfaces: buildPlanBoardSurfaceMessages(saved, true),
        data: {
          ok: true,
          planId: saved.planId,
          stepCount: saved.steps.length,
        },
      };
    },
  };

  const planStepUpdateTool: ToolSpec<typeof PLAN_STEP_UPDATE_PARAMS_SCHEMA> = {
    name: 'plan_step_update',
    displayName: '更新任务计划步骤',
    description:
      '更新当前规划白板中指定步骤的状态与摘要，前端卡片原地刷新不新增气泡。将步骤标为 failed 前必须先实际调用对应业务工具并拿到真实错误；禁止未调用工具就编造云端故障。',
    parameters: PLAN_STEP_UPDATE_PARAMS_SCHEMA,
    requiredPermission: 'workspace.chat',
    timeoutMs: 8_000,
    retryable: true,
    async execute(ctx, args): Promise<ToolA2uiResultMarker> {
      const nowIso = new Date().toISOString();
      const saved = await deps.store.upsertPlanBoard(ctx, deps.threadId, (current) => {
        if (!current || current.planId !== args.planId) {
          throw AppError.notFound(`未找到对应的任务计划：${args.planId}`);
        }
        const matched = current.steps.some((s) => s.stepId === args.stepId);
        if (!matched) {
          throw AppError.notFound(`未找到对应的计划步骤：${args.stepId}`);
        }
        const nextSteps: PlanBoardStep[] = current.steps.map((s) => {
          if (s.stepId !== args.stepId) return s;
          const startedAtIso =
            s.startedAtIso ?? (args.status !== 'pending' ? nowIso : undefined);
          const completedAtIso =
            args.status === 'completed' || args.status === 'skipped' || args.status === 'failed'
              ? nowIso
              : s.completedAtIso;
          const deliveredSummary =
            args.deliveredSummary !== undefined
              ? args.deliveredSummary
              : s.deliveredSummary;
          return {
            stepId: s.stepId,
            title: s.title,
            ownerLabel: s.ownerLabel,
            status: args.status,
            ...(args.summary !== undefined ? { summary: args.summary } : s.summary ? { summary: s.summary } : {}),
            ...(args.errorMessage !== undefined
              ? { errorMessage: args.errorMessage }
              : args.status === 'failed' && s.errorMessage
                ? { errorMessage: s.errorMessage }
                : {}),
            ...(startedAtIso ? { startedAtIso } : {}),
            ...(completedAtIso ? { completedAtIso } : {}),
            ...(deliveredSummary ? { deliveredSummary } : {}),
          };
        });
        const allDone = nextSteps.every((s) => s.status === 'completed' || s.status === 'skipped');
        return {
          ...current,
          steps: nextSteps,
          updatedAtIso: nowIso,
          collapsedByDefault: allDone,
        };
      });

      return {
        __a2uiSurfaces: buildPlanBoardSurfaceMessages(saved, false),
        data: {
          ok: true,
          planId: saved.planId,
          stepId: args.stepId,
          status: args.status,
          allDone: saved.collapsedByDefault === true,
        },
      };
    },
  };

  return [planWriteTool, planStepUpdateTool];
}
