import { checkAgentAccess, type PlanAgentAccessPolicy } from '@lingshu/billing';
import type { BillingQuoteService } from '@lingshu/core-domains/catalog-pricing';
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
  hasPermission,
  HITL_DEFAULT_TTL_MS,
  HITL_PROGRESSIVE_TRUST_THRESHOLD,
  IdFactory,
  PLATFORM_TENANT_ID,
  resolveHitlActionOverride,
  TEMP_HIRE_METER_KEY,
  TEMP_HIRE_QUOTE_TTL_MS,
  type A2UIV1Message,
  type HitlEditableField,
  type HitlLevel,
  type HitlOverrideMatchSource,
  type HitlProgressiveTrustSignal,
  type PermissionCode,
  type PlanCode,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import type { TempHireGatePort } from '../core/hitl-types.js';
import type { AgentToolGovernanceRegistry, AgentToolGovernanceSpec } from '../core/tool-governance-registry.js';
import type { DynamicToolGovernanceSnapshot, HitlGatePort } from '../ports/extension-ports.js';

/** 判定工具是否属于系统硬红线门禁（BR-06：禁止通过 hitlActionOverrides 降级） */
function isToolHardRedline(
  dynGov: DynamicToolGovernanceSnapshot | undefined,
  staticSpec: AgentToolGovernanceSpec | undefined,
): boolean {
  if (dynGov) {
    return (
      dynGov.isHardRedline === true ||
      (dynGov.hitlLevel === 'L3_STRONG_APPROVAL' && dynGov.allowAutoApproveOverride === false)
    );
  }
  return staticSpec?.isHardRedline === true || staticSpec?.hitlLevel === 'L3_STRONG_APPROVAL';
}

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
  readonly canDecide?: boolean;
  readonly cannotDecideReason?: string;
  readonly hitlMatchSource?: HitlOverrideMatchSource;
  readonly hitlMatchedKey?: string | null;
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
            ...(input.canDecide !== undefined ? { canDecide: input.canDecide } : {}),
            ...(input.cannotDecideReason ? { cannotDecideReason: input.cannotDecideReason } : {}),
            ...(input.hitlMatchSource ? { hitlMatchSource: input.hitlMatchSource } : {}),
            ...(input.hitlMatchedKey !== undefined ? { hitlMatchedKey: input.hitlMatchedKey } : {}),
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

/** 全部 14 个门店级 HITL 工具集合：审批单 store_id 优先取目标门店而非回落窗口门店 */
export const STORE_TARGETED_HITL_TOOLS = new Set<string>([
  'sys_store_update',
  'sys_store_restore',
  'sys_store_freeze',
  'sys_team_create_invite',
  'sys_team_create_member_direct',
  'sys_team_update_member',
  'sys_kb_create_kb',
  'sys_memory_propose_business_profile',
  'sys_memory_propose_team_rule',
  'sys_routine_propose_create',
  'sys_lead_create',
  'geo_draft_anchor_page',
  'sys_wecom_prepare_channel_code',
  'sys_wecom_create_group_join_way',
  'sys_wecom_prepare_handback',
  'sys_wecom_prepare_wakeup',
  'sys_wecom_prepare_moments',
  'sys_wecom_draft_group_broadcast',
]);

/** 解析 HITL 审批单归属门店：优先 checkpointRefExtra.targetStoreId -> 门店级工具 args.storeId -> ctx.storeId */
export function resolveHitlStoreId(
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctxStoreId: StoreId | undefined,
  extra?: Readonly<Record<string, unknown>>,
): StoreId | null {
  if (typeof extra?.targetStoreId === 'string' && extra.targetStoreId.length > 0) {
    return extra.targetStoreId as StoreId;
  }
  if (STORE_TARGETED_HITL_TOOLS.has(toolName) && typeof rawArgs.storeId === 'string' && rawArgs.storeId.length > 0) {
    return rawArgs.storeId as StoreId;
  }
  return ctxStoreId ?? null;
}

/** 自定义 HITL 确认卡富返回结构（同步审批中心可读 title/summary 与 cardKind / checkpointRefExtra） */
export interface HitlCustomCardResult {
  readonly a2uiCard: A2UIV1Message;
  readonly title?: string;
  readonly summary?: string;
  readonly cardKind?:
    | 'system_op_confirm'
    | 'business_profile_update'
    | 'kb_chunk_edit_confirm'
    | 'temp_hire_confirm'
    | 'hitl_approval'
    | 'routine_config_confirm'
    | 'geo_anchor_sync_card'
    | 'geo_publish_approval_card'
    | 'geo_multi_syndicate'
    | 'viral_draft_card'
    | 'wecom_code_confirm'
    | 'wecom_group_code_confirm'
    | 'wecom_group_broadcast_confirm'
    | 'wecom_ops_confirm'
    | 'wecom_wakeup_confirm'
    | 'wecom_moments_confirm';
  /** 追加写入 hitl_approvals.checkpoint_ref 的元数据（如 sys_memory 的 memoryScope / targetStoreId） */
  readonly checkpointRefExtra?: Readonly<Record<string, unknown>>;
}

/** Worker 侧按工具名注入的自定义 L2/L3 HITL 确认卡构建器（向后兼容直接返回 A2UIV1Message） */
export type HitlCustomCardBuilder = (
  ctx: TenantContext,
  input: {
    readonly approvalId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly level: Exclude<HitlLevel, 'L1_AUTO'>;
    readonly estimatedCreditPoints?: number;
  },
) => Promise<A2UIV1Message | HitlCustomCardResult>;

function isHitlCustomCardResult(value: A2UIV1Message | HitlCustomCardResult): value is HitlCustomCardResult {
  return typeof value === 'object' && value !== null && 'a2uiCard' in value;
}

function inferCardKindFromA2ui(card: A2UIV1Message): string | undefined {
  if ('updateComponents' in card) {
    return card.updateComponents.components[0]?.component;
  }
  return undefined;
}

/** 生产级分级 HITL 门禁适配器：渐进授权降级判定 -> 方案 A+ 去重落库 -> 构建 A2UI 卡 */
export function createDbHitlGateAdapter(deps: {
  readonly db: LingShuDb;
  readonly toolGovernanceRegistry: AgentToolGovernanceRegistry;
  readonly estimateMeterPoints?: (meterKey: string) => Promise<number | undefined>;
  /** 可选：按工具名定制专用 L2 确认卡（如 sys_kb_update_chunk -> kb_chunk_edit_confirm） */
  readonly customCardBuilders?: ReadonlyMap<string, HitlCustomCardBuilder>;
  /** P1-5A / P1-5B：replacePendingAndCreate 同事务内原子回填 created.id 至业务草稿表并作废 cancelledApprovalIds 关联草稿 */
  readonly onApprovalCreatedInTx?: (
    tx: import('@lingshu/db').TenantTx,
    ctx: TenantContext,
    event: {
      readonly created: import('@lingshu/db').HitlApprovalRow;
      readonly cancelledApprovalIds: readonly import('@lingshu/shared').HitlApprovalId[];
    },
  ) => Promise<void>;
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
      const defaultLevel: HitlLevel = dynGov?.hitlLevel ?? staticSpec?.hitlLevel ?? 'L1_AUTO';
      const resolved = resolveHitlActionOverride(actionType, input.hitlActionOverrides, {
        defaultLevel,
        isExternalWrite: dynGov?.isWriteExternal ?? staticSpec?.isWriteExternal ?? false,
        isHardRedline: isToolHardRedline(dynGov, staticSpec),
      });
      const effectiveLevel = resolved.level;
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

      const isPlatformTest = input.ctx.tenantId === PLATFORM_TENANT_ID;
      const approvalId = IdFactory.hitlApproval();
      const toolDisplay = dynGov?.rawToolName ?? staticSpec?.description.slice(0, 24) ?? input.toolName;
      const defaultTitle = `确认执行：${toolDisplay}`;
      const defaultSummary = `数字员工「${getAiAgentDisplay(input.agentCode).name}」请求执行 ${toolDisplay}，需人工审批确认`;
      const requiredPermission: PermissionCode =
        dynGov?.requiredPermission ?? staticSpec?.requiredPermission ?? 'workspace.chat';
      const expiresAt = new Date(Date.now() + HITL_DEFAULT_TTL_MS);

      // D3 + R3-03 + P1-01：在开启外层 PG 事务前先调用只读 customCardBuilder，
      // 既让无 storeId 入参的工具（如 sys_wecom_prepare_handback）拿到 checkpointRefExtra.targetStoreId，
      // 又彻底避免 customBuilder 内部自开 withTenantTransaction 与外层事务争抢连接池导致死锁
      const customBuilder = deps.customCardBuilders?.get(input.toolName);
      let customCard: A2UIV1Message | undefined;
      let effectiveTitle = defaultTitle;
      let effectiveSummary = defaultSummary;
      let customCardKind: string | undefined;
      let checkpointRefExtra: Readonly<Record<string, unknown>> | undefined;

      if (customBuilder) {
        const built = await customBuilder(input.ctx, {
          approvalId,
          toolName: input.toolName,
          args: rawArgs,
          level: effectiveLevel,
          estimatedCreditPoints,
        });
        if (isHitlCustomCardResult(built)) {
          customCard = built.a2uiCard;
          if (built.title) effectiveTitle = built.title;
          if (built.summary) effectiveSummary = built.summary;
          customCardKind = built.cardKind ?? inferCardKindFromA2ui(built.a2uiCard);
          checkpointRefExtra = built.checkpointRefExtra;
        } else {
          customCard = built;
          customCardKind = inferCardKindFromA2ui(built);
        }
      }

      const resolvedStoreId = resolveHitlStoreId(
        input.toolName,
        rawArgs,
        input.ctx.storeId,
        checkpointRefExtra,
      );
      const isCrossStoreTarget =
        resolvedStoreId !== null &&
        input.ctx.storeId !== undefined &&
        resolvedStoreId !== input.ctx.storeId;

      return withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
        // P1-6A / P2-7：兼容静态与动态硬红线工具，严禁读取或通过渐进授权降级为 ALLOW
        const hardRedline =
          staticSpec?.isHardRedline === true ||
          (dynGov as { readonly isHardRedline?: boolean } | null | undefined)?.isHardRedline === true;
        // 平台试跑、跨店点名（BR-01）或硬红线（P1-6A）禁止读取 progressiveTrust 做 L2 自动降级，必须弹出审批卡由用户显式确认
        const trustRow =
          isPlatformTest || isCrossStoreTarget || hardRedline
            ? null
            : await tenantAgentMemoryRepository.findProgressiveTrust(tx, input.ctx.tenantId, {
                storeId: resolvedStoreId,
                agentCode: input.agentCode,
                actionType,
              });
        const trustState = trustRow?.trustState ?? null;

        // BR-04：仅 L2 非硬红线工具允许门店级显式确认后的渐进授权降级为 L1，L3 与 hardRedline 永久禁止降级
        if (
          !isPlatformTest &&
          !isCrossStoreTarget &&
          !hardRedline &&
          effectiveLevel === 'L2_INLINE_CONFIRM' &&
          trustState?.upgradedToAuto
        ) {
          return { decision: 'ALLOW' as const };
        }

        const consecutive = trustState?.consecutiveApprovedCount ?? 0;
        const progressiveTrust: HitlProgressiveTrustSignal | undefined =
          !isPlatformTest && !isCrossStoreTarget && !hardRedline && effectiveLevel === 'L2_INLINE_CONFIRM' && consecutive > 0
            ? {
                consecutiveApprovedCount: consecutive,
                eligibleForUpgradeToAuto: consecutive >= HITL_PROGRESSIVE_TRUST_THRESHOLD,
              }
            : undefined;

        const baseCheckpointRef: Record<string, unknown> = input.checkpointRef
          ? { ...input.checkpointRef }
          : dynGov
            ? {
                connectorId: dynGov.connectorId,
                rawToolName: dynGov.rawToolName,
                ownerScope: dynGov.ownerScope,
                authScope: dynGov.authScope,
                rawJsonSchema: dynGov.rawJsonSchema,
                allowAutoApproveOverride: isPlatformTest ? false : dynGov.allowAutoApproveOverride,
              }
            : {};
        const mergedCheckpointRef: Record<string, unknown> = {
          ...baseCheckpointRef,
          hitlMatchSource: resolved.matchSource,
          hitlMatchedKey: resolved.matchedKey,
          ...(customCardKind ? { cardKind: customCardKind } : {}),
          ...(checkpointRefExtra ?? {}),
        };

        const replaceRes = await hitlApprovalRepository.replacePendingAndCreate(tx, input.ctx.tenantId, {
          id: approvalId,
          storeId: resolvedStoreId,
          sessionId: input.sessionId,
          runId: input.runId,
          turnId: input.turnId ?? null,
          agentCode: input.agentCode,
          actionType,
          toolName: input.toolName,
          toolCallId: input.toolCallId,
          level: effectiveLevel,
          requiredPermission,
          title: effectiveTitle,
          summary: effectiveSummary,
          originalArgs: rawArgs,
          checkpointRef: mergedCheckpointRef,
          requestedBy: input.ctx.userId,
          expiresAt,
        });
        if (deps.onApprovalCreatedInTx) {
          await deps.onApprovalCreatedInTx(tx, input.ctx, {
            created: replaceRes.created,
            cancelledApprovalIds: replaceRes.cancelledApprovalIds,
          });
        }

        const a2uiCard =
          customCard ??
          buildHitlApprovalA2uiCard({
            approvalId,
            level: effectiveLevel,
            title: effectiveTitle,
            summary: effectiveSummary,
            estimatedCreditPoints,
            editableFields: staticSpec ? buildEditableFields(staticSpec, rawArgs) : undefined,
            progressiveTrust,
            allowAutoApproveOverride: isPlatformTest
              ? false
              : effectiveLevel === 'L2_INLINE_CONFIRM'
                ? dynGov?.allowAutoApproveOverride
                : false,
            hitlMatchSource: resolved.matchSource,
            hitlMatchedKey: resolved.matchedKey,
          });

        return {
          decision: 'SUSPEND_HITL' as const,
          approvalId,
          a2uiCard,
          summary: effectiveSummary,
        };
      });
    },
  };
}

function buildTempHireCreditInsufficientSurfaces(input: {
  readonly requiredPoints: number;
  readonly availablePoints: number;
}): A2UIV1Message[] {
  const surfaceId = IdFactory.surface();
  return [
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'lingshu.business',
        catalogVersion: '1.0',
        title: '算力积分不足',
      },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId,
        rootComponentId: 'ci_root',
        components: [
          {
            id: 'ci_root',
            component: 'credit_insufficient',
            props: {
              requiredPoints: input.requiredPoints,
              availablePoints: input.availablePoints,
            },
          },
        ],
      },
    },
  ];
}

/** 生产级 LITE 套餐单会话临时雇佣入口门禁适配器（938：统一锁价快照 + 净可花余额预检最前置 + fail-closed） */
export function createDbTempHireGateAdapter(deps: {
  readonly db: LingShuDb;
  readonly billingQuoteService: Pick<BillingQuoteService, 'quoteFixedPrice' | 'precheckBalanceForQuote'>;
  readonly getPlanAgentPolicy?: (planCode: PlanCode) => Promise<PlanAgentAccessPolicy | undefined>;
}): TempHireGatePort {
  return {
    async evaluateBeforeRun(input) {
      // 平台试跑直接放行，不触发商业临时雇佣门禁
      if (input.ctx.tenantId === PLATFORM_TENANT_ID) {
        return { decision: 'ALLOW' };
      }
      const entitlements = input.ctx.entitlements;
      if (!entitlements || entitlements.canExecuteActiveAiTasks === undefined) {
        return { decision: 'ALLOW' };
      }
      // D2 fail-closed：读取套餐员工策略失败直接向上报错，严禁 .catch(() => undefined) 放大权限
      const planPolicy =
        entitlements.planCode && deps.getPlanAgentPolicy
          ? await deps.getPlanAgentPolicy(entitlements.planCode)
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

      // 先检查本会话是否已临时雇佣该员工，已放行则免报价与扣费
      const existingSession = await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
        agentSessionRepository.findById(tx, input.ctx.tenantId, input.sessionId),
      );
      const existingHired = Array.isArray(existingSession?.tempHiredAgents) ? existingSession.tempHiredAgents : [];
      if (existingHired.some((h) => h.agentCode === input.agentCode)) {
        return { decision: 'ALLOW' as const };
      }

      // 统一报价服务生成 FIXED_PRICE 限时锁价快照（停用/缺失/读失败均 fail-closed 报错，严禁 50 分兜底）
      const quote = await deps.billingQuoteService.quoteFixedPrice({
        meterKey: TEMP_HIRE_METER_KEY,
        planCode: entitlements.planCode ?? null,
        now: new Date(),
        ttlMs: TEMP_HIRE_QUOTE_TTL_MS,
        logContext: { traceId: input.ctx.traceId, tenantId: input.ctx.tenantId },
      });

      // 只读净可花余额最前置预检：不足时直接拦截，零审批单残留
      const precheck = await deps.billingQuoteService.precheckBalanceForQuote(input.ctx, quote);
      if (!precheck.ok) {
        const agentDisplay = getAiAgentDisplay(input.agentCode);
        const canManageBilling = hasPermission(input.ctx.role, 'billing.manage');
        const deficit = Math.max(0, precheck.requiredPoints - precheck.availablePoints);
        const assistantText = canManageBilling
          ? `临时雇佣「${agentDisplay.name}」需要 ${precheck.requiredPoints} 积分，当前可用 ${precheck.availablePoints} 积分（还差 ${deficit} 积分）。请充值或升级套餐后重试。`
          : `临时雇佣「${agentDisplay.name}」需要 ${precheck.requiredPoints} 积分，当前可用 ${precheck.availablePoints} 积分（还差 ${deficit} 积分）。请联系管理员充值或升级套餐后重试。`;
        return {
          decision: 'BLOCK_CREDIT_INSUFFICIENT' as const,
          requiredPoints: precheck.requiredPoints,
          availablePoints: precheck.availablePoints,
          signedNetAvailablePoints: precheck.signedNetAvailablePoints,
          assistantText,
          ...(canManageBilling
            ? {
                a2uiSurfaces: buildTempHireCreditInsufficientSurfaces({
                  requiredPoints: precheck.requiredPoints,
                  availablePoints: precheck.availablePoints,
                }),
              }
            : {}),
        };
      }

      return withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
        const session = await agentSessionRepository.findById(tx, input.ctx.tenantId, input.sessionId);
        const hiredList = Array.isArray(session?.tempHiredAgents) ? session.tempHiredAgents : [];
        if (hiredList.some((h) => h.agentCode === input.agentCode)) {
          return { decision: 'ALLOW' as const };
        }

        const approvalId = IdFactory.hitlApproval();
        const agentDisplay = getAiAgentDisplay(input.agentCode);
        const title = `临时雇佣确认：${agentDisplay.name}`;
        const summary = `当前套餐未包含「${agentDisplay.name}」，确认后扣除 ${quote.quotedPoints} 积分并在本会话内放行使用`;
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
            billingQuote: quote,
          },
          checkpointRef: { archiveVersion: session?.lastEventSeq ?? 0, stepIndex: 0, toolCallId: `temp_hire_${input.runId}` },
          requestedBy: input.ctx.userId,
          expiresAt: new Date(quote.expiresAt),
        });

        const a2uiCard = buildTempHireA2uiCard({
          approvalId,
          agentCode: input.agentCode,
          agentName: agentDisplay.name,
          estimatedCreditPoints: quote.quotedPoints,
        });
        return { decision: 'SUSPEND_HITL' as const, approvalId, a2uiCard, summary };
      });
    },
  };
}
