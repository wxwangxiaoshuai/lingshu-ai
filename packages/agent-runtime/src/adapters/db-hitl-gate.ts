import { checkAgentAccess, type PlanAgentAccessPolicy } from '@lingshu/billing';
import {
  agentSessionRepository,
  hitlApprovalRepository,
  tenantAgentMemoryRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  getAiAgentDisplay,
  HITL_DEFAULT_TTL_MS,
  HITL_PROGRESSIVE_TRUST_THRESHOLD,
  IdFactory,
  type A2UIV1Message,
  type HitlEditableField,
  type HitlLevel,
  type HitlProgressiveTrustSignal,
  type PermissionCode,
  type PlanCode,
  type TenantContext,
} from '@lingshu/shared';
import type { TempHireGatePort } from '../core/hitl-types.js';
import type { AgentToolGovernanceRegistry, AgentToolGovernanceSpec } from '../core/tool-governance-registry.js';
import type { HitlGatePort } from '../ports/extension-ports.js';

/** 构造服务端强事务卡 hitl_approval（A2UI v1.0 lingshu.business） */
export function buildHitlApprovalA2uiCard(input: {
  readonly approvalId: string;
  readonly level: Exclude<HitlLevel, 'L1_AUTO'>;
  readonly title: string;
  readonly summary: string;
  readonly estimatedCreditPoints?: number;
  readonly editableFields?: readonly HitlEditableField[];
  readonly progressiveTrust?: HitlProgressiveTrustSignal;
  readonly allowAutoApproveOverride?: boolean;
}): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `hitl_${input.approvalId}`,
          component: 'hitl_approval',
          props: {
            approvalId: input.approvalId,
            level: input.level,
            title: input.title,
            summary: input.summary,
            ...(input.estimatedCreditPoints !== undefined
              ? { estimatedCreditPoints: input.estimatedCreditPoints }
              : {}),
            ...(input.editableFields && input.editableFields.length > 0
              ? { editableFields: [...input.editableFields] }
              : {}),
            ...(input.progressiveTrust ? { progressiveTrust: input.progressiveTrust } : {}),
            ...(input.allowAutoApproveOverride !== undefined
              ? { allowAutoApproveOverride: input.allowAutoApproveOverride }
              : {}),
          },
        },
      ],
    },
  };
}

/** 构造 LITE 临时雇佣确认卡 temp_hire_confirm（A2UI v1.0 lingshu.business） */
export function buildTempHireA2uiCard(input: {
  readonly approvalId: string;
  readonly agentCode: string;
  readonly agentName: string;
  readonly estimatedCreditPoints: number;
}): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `temp_hire_${input.approvalId}`,
          component: 'temp_hire_confirm',
          props: {
            approvalId: input.approvalId,
            agentCode: input.agentCode,
            agentName: input.agentName,
            estimatedCreditPoints: input.estimatedCreditPoints,
            sessionScoped: true,
          },
        },
      ],
    },
  };
}

function buildEditableFields(
  spec: AgentToolGovernanceSpec,
  args: Record<string, unknown>,
): HitlEditableField[] | undefined {
  if (!spec.editableFieldDefs || spec.editableFieldDefs.length === 0) return undefined;
  return spec.editableFieldDefs.map((def) => ({
    key: def.key,
    label: def.label,
    value: typeof args[def.key] === 'string' ? (args[def.key] as string) : String(args[def.key] ?? ''),
    ...(def.multiline !== undefined ? { multiline: def.multiline } : {}),
    ...(def.maxLength !== undefined ? { maxLength: def.maxLength } : {}),
  }));
}

/** 生产级分级 HITL 门禁适配器：渐进授权降级判定 -> 方案 A+ 去重落库 -> 构建 A2UI 卡 */
export function createDbHitlGateAdapter(deps: {
  readonly db: LingShuDb;
  readonly toolGovernanceRegistry: AgentToolGovernanceRegistry;
  readonly estimateMeterPoints?: (meterKey: string) => Promise<number | undefined>;
}): HitlGatePort {
  return {
    async evaluateBeforeTool(input) {
      // P0-1：优先使用 ToolPlane 透传的动态连接器治理契约，缺失再回退静态 toolGovernanceRegistry
      const dynGov = input.toolGovernance;
      const staticSpec = dynGov ? undefined : deps.toolGovernanceRegistry.getSpec(input.toolName);
      if (!dynGov && !staticSpec) return { decision: 'ALLOW' };

      const actionType = dynGov
        ? `connector.${dynGov.connectorId}.${dynGov.rawToolName}`
        : (staticSpec!.actionType ?? `tool.${staticSpec!.name}`);
      const overrideLevel = input.hitlActionOverrides?.[actionType];
      const effectiveLevel: HitlLevel =
        overrideLevel ?? dynGov?.hitlLevel ?? staticSpec?.hitlLevel ?? 'L1_AUTO';
      if (effectiveLevel === 'L1_AUTO') {
        return { decision: 'ALLOW' };
      }

      const rawArgs =
        input.args && typeof input.args === 'object' && !Array.isArray(input.args)
          ? (input.args as Record<string, unknown>)
          : { value: input.args };

      const meterKey = dynGov ? dynGov.meterKey : staticSpec?.meterKey;
      const estimatedCreditPoints =
        meterKey && deps.estimateMeterPoints
          ? await deps.estimateMeterPoints(meterKey).catch(() => undefined)
          : undefined;

      return withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
        const trustRow = await tenantAgentMemoryRepository.findProgressiveTrust(tx, input.ctx.tenantId, {
          storeId: input.ctx.storeId ?? null,
          agentCode: input.agentCode,
          actionType,
        });
        const trustState = trustRow?.trustState ?? null;

        // BR-04：仅 L2 允许门店级显式确认后的渐进授权降级为 L1，L3 永久禁止降级
        if (effectiveLevel === 'L2_INLINE_CONFIRM' && trustState?.upgradedToAuto) {
          return { decision: 'ALLOW' as const };
        }

        const approvalId = IdFactory.hitlApproval();
        const toolDisplay = dynGov?.rawToolName ?? staticSpec?.description.slice(0, 24) ?? input.toolName;
        const title = `确认执行：${toolDisplay}`;
        const summary = `数字员工「${getAiAgentDisplay(input.agentCode).name}」请求执行 ${toolDisplay}，需人工审批确认`;
        const requiredPermission: PermissionCode =
          dynGov?.requiredPermission ?? staticSpec?.requiredPermission ?? 'workspace.chat';
        const expiresAt = new Date(Date.now() + HITL_DEFAULT_TTL_MS);

        const mergedCheckpointRef: Record<string, unknown> | null = input.checkpointRef
          ? { ...input.checkpointRef }
          : dynGov
            ? {
                connectorId: dynGov.connectorId,
                rawToolName: dynGov.rawToolName,
                ownerScope: dynGov.ownerScope,
                authScope: dynGov.authScope,
                rawJsonSchema: dynGov.rawJsonSchema,
                allowAutoApproveOverride: dynGov.allowAutoApproveOverride,
              }
            : null;

        await hitlApprovalRepository.replacePendingAndCreate(tx, input.ctx.tenantId, {
          id: approvalId,
          storeId: input.ctx.storeId ?? null,
          sessionId: input.sessionId,
          runId: input.runId,
          turnId: input.turnId ?? null,
          agentCode: input.agentCode,
          actionType,
          toolName: input.toolName,
          toolCallId: input.toolCallId,
          level: effectiveLevel,
          requiredPermission,
          title,
          summary,
          originalArgs: rawArgs,
          checkpointRef: mergedCheckpointRef,
          requestedBy: input.ctx.userId,
          expiresAt,
        });

        const consecutive = trustState?.consecutiveApprovedCount ?? 0;
        const progressiveTrust: HitlProgressiveTrustSignal | undefined =
          effectiveLevel === 'L2_INLINE_CONFIRM' && consecutive > 0
            ? {
                consecutiveApprovedCount: consecutive,
                eligibleForUpgradeToAuto: consecutive >= HITL_PROGRESSIVE_TRUST_THRESHOLD,
              }
            : undefined;

        const a2uiCard = buildHitlApprovalA2uiCard({
          approvalId,
          level: effectiveLevel,
          title,
          summary,
          estimatedCreditPoints,
          editableFields: staticSpec ? buildEditableFields(staticSpec, rawArgs) : undefined,
          progressiveTrust,
          allowAutoApproveOverride:
            effectiveLevel === 'L2_INLINE_CONFIRM' ? dynGov?.allowAutoApproveOverride : false,
        });

        return {
          decision: 'SUSPEND_HITL' as const,
          approvalId,
          a2uiCard,
          summary,
        };
      });
    },
  };
}

/** 生产级 LITE 套餐单会话临时雇佣入口门禁适配器（D3 / BR-05） */
export function createDbTempHireGateAdapter(deps: {
  readonly db: LingShuDb;
  readonly getPlanAgentPolicy?: (planCode: PlanCode) => Promise<PlanAgentAccessPolicy | undefined>;
  readonly getTempHireUnitPoints?: () => Promise<number>;
}): TempHireGatePort {
  return {
    async evaluateBeforeRun(input) {
      const entitlements = input.ctx.entitlements;
      if (!entitlements || entitlements.canExecuteActiveAiTasks === undefined) {
        return { decision: 'ALLOW' };
      }
      const planPolicy =
        entitlements.planCode && deps.getPlanAgentPolicy
          ? await deps.getPlanAgentPolicy(entitlements.planCode).catch(() => undefined)
          : undefined;
      const access = checkAgentAccess(
        {
          canExecuteActiveAiTasks: entitlements.canExecuteActiveAiTasks,
          allowTempHire: entitlements.allowTempHire ?? false,
          enabledAgents: entitlements.enabledAgents ?? [],
          planCode: entitlements.planCode,
          customEnabledAgentsOverride: entitlements.customEnabledAgentsOverride,
        },
        input.agentCode,
        planPolicy,
      );
      if (access.decision === 'INCLUDED') {
        return { decision: 'ALLOW' };
      }
      if (access.decision === 'DENIED') {
        if (entitlements.planCode === 'TRIAL' && input.agentCode === 'orchestrator') {
          return { decision: 'ALLOW' };
        }
        throw AppError.forbidden(`当前套餐无权调用数字员工 ${input.agentCode}（${access.reasonCode}）`);
      }

      const estimatedPoints = deps.getTempHireUnitPoints
        ? await deps.getTempHireUnitPoints().catch(() => 50)
        : 50;

      return withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
        const session = await agentSessionRepository.findById(tx, input.ctx.tenantId, input.sessionId);
        const hiredList = Array.isArray(session?.tempHiredAgents) ? session.tempHiredAgents : [];
        if (hiredList.some((h) => h.agentCode === input.agentCode)) {
          return { decision: 'ALLOW' as const };
        }

        const approvalId = IdFactory.hitlApproval();
        const agentDisplay = getAiAgentDisplay(input.agentCode);
        const title = `临时雇佣确认：${agentDisplay.name}`;
        const summary = `当前套餐未包含「${agentDisplay.name}」，确认后扣除 ${estimatedPoints} 积分并在本会话内放行使用`;
        await hitlApprovalRepository.replacePendingAndCreate(tx, input.ctx.tenantId, {
          id: approvalId,
          storeId: input.ctx.storeId ?? null,
          sessionId: input.sessionId,
          runId: input.runId,
          turnId: input.turnId ?? null,
          agentCode: input.agentCode,
          actionType: 'agent.temp_hire',
          toolName: 'agent.temp_hire',
          toolCallId: `temp_hire_${input.runId}`,
          level: 'L2_INLINE_CONFIRM',
          requiredPermission: 'workspace.chat',
          title,
          summary,
          originalArgs: {
            agentCode: input.agentCode,
            userText: input.userText,
            fileIds: input.fileIds ? [...input.fileIds] : [],
          },
          checkpointRef: { archiveVersion: session?.lastEventSeq ?? 0, stepIndex: 0, toolCallId: `temp_hire_${input.runId}` },
          requestedBy: input.ctx.userId,
          expiresAt: new Date(Date.now() + HITL_DEFAULT_TTL_MS),
        });

        const a2uiCard = buildTempHireA2uiCard({
          approvalId,
          agentCode: input.agentCode,
          agentName: agentDisplay.name,
          estimatedCreditPoints: estimatedPoints,
        });
        return { decision: 'SUSPEND_HITL' as const, approvalId, a2uiCard, summary };
      });
    },
  };
}
