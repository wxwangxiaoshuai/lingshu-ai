import { checkAgentAccess } from '@lingshu/billing';
import {
  AGENT_DELEGATION_INVARIANTS,
  AppError,
  getLeadSourceChannelLabel,
  RedisKeys,
  type AgentThreadId,
  type AgentTurnId,
  type CardStateEventPayload,
  type HandoffId,
  type LeadHandoffDegradedCode,
  type LeadHandoffState,
  type LeadId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  agentEventRepository,
  agentSessionRepository,
  canWriteAgentSession,
  agentPresetRepository,
  agentThreadRepository,
  leadConfigRepository,
  leadRepository,
  storeRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type LeadRow,
  type TenantTx,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import { resolveBackgroundTenantContext } from '../org/background-context.js';
import { buildLeadHandoffPacket, parseIcebreakerAdvisory } from './domain/lead-handoff-packet.domain.js';
import { assertLeadStoreAccess, resolveTargetAgentCode } from './domain/lead-lifecycle.domain.js';
import {
  formatShanghaiTimestampLabel,
  pushLeadBroadcastAlertsInTx,
  resolveLeadAlertRecipients,
} from './lead-broadcast-helper.js';
import type {
  DispatchLeadHandoffInput,
  DispatchLeadHandoffResult,
  HandoffBusPort,
  LeadAgentHandoffExecutorPort,
  LeadHandoffSettledInput,
  LeadHandoffSettledResult,
  LeadHandoffTriggerSource,
} from './ports.js';

const DEGRADED_ALERT_TTL_SECONDS = 24 * 60 * 60;

export interface LeadHandoffBusDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditQueryPort: CreditQueryPort;
  /** 由 apps/api 与 apps/agent-worker 装配时注入 AgentHandoffService 适配器（依赖反转） */
  readonly handoffExecutor?: LeadAgentHandoffExecutorPort;
  /** 可选查询租户是否已连接外发渠道（如企微）；Phase 1 默认 false */
  readonly hasOutboundConnector?: (ctx: TenantContext) => Promise<boolean>;
}

function degradedAlertKey(tenantId: TenantId, leadId: LeadId, code: LeadHandoffDegradedCode): string {
  return RedisKeys.tenant(tenantId, 'lead', `degraded_alert:${leadId}:${code}`);
}

export function createLeadHandoffBusService(deps: LeadHandoffBusDeps): HandoffBusPort {
  async function markDegradedAndNotify(
    ctx: TenantContext,
    lead: LeadRow,
    triggerSource: LeadHandoffTriggerSource,
    info: {
      readonly code: LeadHandoffDegradedCode;
      readonly reasonZh: string;
      readonly toAgentCode?: string | null;
      readonly toAgentName?: string | null;
    },
  ): Promise<DispatchLeadHandoffResult> {
    const leadId = lead.id as LeadId;
    const now = new Date();
    await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      await leadRepository.updateById(tx, ctx.tenantId, leadId, {
        handoffState: 'DEGRADED',
        handoffTargetAgentCode: info.toAgentCode ?? lead.handoffTargetAgentCode,
        handoffDegradedCode: info.code,
        handoffDegradedReason: info.reasonZh,
        updatedAt: now,
      });
      await leadRepository.createActivity(tx, ctx.tenantId, {
        leadId,
        activityType: 'HANDOFF_DEGRADED',
        actorType: 'SYSTEM',
        actorId: 'lead_handoff_bus',
        actorName: '线索交接总线',
        summary: info.reasonZh,
        payloadJson: {
          degradedCode: info.code,
          toAgentCode: info.toAgentCode ?? null,
          toAgentName: info.toAgentName ?? null,
          triggerSource,
        },
        createdAt: now,
      });

      // 后台自动入池触发降级时，按 Redis 24h 去重后写入 0 积分 946 管家播报收件箱（COPY-08）
      if (triggerSource === 'AUTO_CAPTURE') {
        const dedupKey = degradedAlertKey(ctx.tenantId, leadId, info.code);
        const setOk = await deps.redis.set(dedupKey, '1', 'EX', DEGRADED_ALERT_TTL_SECONDS, 'NX');
        if (setOk === 'OK') {
          const recipients = await resolveLeadAlertRecipients(
            tx,
            ctx.tenantId,
            lead.storeId as StoreId,
            (lead.assigneeUserId as UserId | null) ?? null,
          );
          const channelLabel = getLeadSourceChannelLabel(lead.firstTouchChannel);
          const agentLabel = info.toAgentName ?? info.toAgentCode ?? '默认数字员工';
          await pushLeadBroadcastAlertsInTx(tx, ctx.tenantId, recipients, {
            broadcastKind: 'THRESHOLD_ALERT',
            title: `后台新线索待接力：${lead.customerName}`,
            timestampLabel: formatShanghaiTimestampLabel(now),
            tone: 'warning',
            summaryText: `来自${channelLabel}，因${info.reasonZh}暂未自动唤醒${agentLabel}，请及时处理`,
            primaryNavPath: `/crm?leadId=${leadId}`,
            primaryNavLabel: '前往线索中心处理',
            allowDraftChat: true,
          });
        }
      }
    });

    return {
      handoffState: 'DEGRADED',
      handoffId: null,
      toAgentCode: info.toAgentCode ?? null,
      toAgentName: info.toAgentName ?? null,
      degradedCode: info.code,
      degradedReasonZh: info.reasonZh,
    };
  }

  async function dispatchLeadHandoff(
    ctx: TenantContext,
    input: DispatchLeadHandoffInput,
  ): Promise<DispatchLeadHandoffResult> {
    // 1. 读线索、归因规则、门店/租户路由配置与门店名，按 P0-3 严格优先级解析目标员工
    const loaded = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const lead = await leadRepository.findById(tx, ctx.tenantId, input.leadId);
      if (!lead) {
        throw AppError.of({ code: 'LEAD_NOT_FOUND', httpStatus: 404, message: '线索不存在或已删除' });
      }
      assertLeadStoreAccess(ctx, lead.storeId as StoreId);

      const [rule, storeCfg, tenantCfg, storeRow, recentActs, primaryThread] = await Promise.all([
        lead.firstTouchRuleId
          ? leadConfigRepository.findAttributionRuleById(
              tx,
              ctx.tenantId,
              lead.firstTouchRuleId as import('@lingshu/shared').LeadAttributionRuleId,
            )
          : Promise.resolve(null),
        leadConfigRepository.findRoutingConfig(tx, ctx.tenantId, lead.storeId as StoreId),
        leadConfigRepository.findRoutingConfig(tx, ctx.tenantId, null),
        storeRepository.findById(tx, ctx.tenantId, lead.storeId as StoreId),
        leadRepository.listActivities(tx, ctx.tenantId, input.leadId, 3),
        input.sourceSessionId && !input.sourceThreadId
          ? agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, input.sourceSessionId as SessionId)
          : Promise.resolve(null),
      ]);

      // 手动重派会向源会话写卡片，不能仅凭同租户的会话 ID 获得写权限。
      if (input.triggerSource === 'MANUAL_UI' && input.sourceSessionId) {
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, input.sourceSessionId as SessionId);
        if (!session || !primaryThread || session.spawnSource !== 'USER_CHAT' || !canWriteAgentSession(session, ctx)) {
          throw AppError.of({ code: 'AUTH_FORBIDDEN', httpStatus: 403, message: '无法向该工作台会话写入交接结果' });
        }
      }

      const targetAgentCode = resolveTargetAgentCode({
        explicitTargetAgentCode: input.targetAgentCode,
        ruleDefaultAgentCode: rule?.defaultAgentCode,
        storeDefaultAgentCode: storeCfg?.defaultAgentCode,
        tenantDefaultAgentCode: tenantCfg?.defaultAgentCode,
      });

      const execCtx =
        input.triggerSource === 'AUTO_CAPTURE'
          ? await resolveBackgroundTenantContext(tx, {
              tenantId: ctx.tenantId,
              storeId: lead.storeId as StoreId,
              preferredActorUserId: (lead.assigneeUserId as UserId | null) ?? null,
              traceId: ctx.traceId,
            })
          : ctx;

      return {
        lead,
        execCtx,
        targetAgentCode,
        storeName: storeRow?.name ?? '默认门店',
        recentSummary: recentActs.map((a) => a.summary).join('；') || null,
        resolvedSourceThreadId: input.sourceThreadId ?? (primaryThread?.id ?? null),
      };
    });

    const { lead, execCtx, targetAgentCode, storeName, recentSummary, resolvedSourceThreadId } = loaded;
    const preset = targetAgentCode
      ? await withPlatformAdminTransaction(deps.db, (ptx) =>
          agentPresetRepository.findByCodePlatform(ptx, targetAgentCode),
        )
      : null;
    const targetAgentName = preset?.name ?? targetAgentCode ?? '默认数字员工';

    if (!targetAgentCode) {
      return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
        code: 'NO_ROUTE',
        reasonZh: '尚未配置默认承接数字员工，请在「归因与交接设置」中指定。',
      });
    }

    // 2. 最前置只读预检：目标员工存在性、启用态与套餐准入（零扣费）
    if (!preset || preset.status !== 'ACTIVE') {
      return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
        code: 'AGENT_UNAVAILABLE',
        reasonZh: `线索已安全入池，目标数字员工${targetAgentName}当前未就绪。`,
        toAgentCode: targetAgentCode,
        toAgentName: targetAgentName,
      });
    }

    if (execCtx.entitlements) {
      const ent = execCtx.entitlements;
      const access = checkAgentAccess(
        {
          planCode: ent.planCode,
          allowTempHire: ent.allowTempHire ?? false,
          enabledAgents: ent.enabledAgents ?? [],
          canExecuteActiveAiTasks: ent.canExecuteActiveAiTasks ?? true,
          customEnabledAgentsOverride: ent.customEnabledAgentsOverride,
        },
        targetAgentCode,
      );
      if (access.decision === 'DENIED') {
        return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
          code: 'AGENT_UNAVAILABLE',
          reasonZh: `线索已安全入池，目标数字员工${targetAgentName}当前未就绪。`,
          toAgentCode: targetAgentCode,
          toAgentName: targetAgentName,
        });
      }
    }

    // 3. 最前置只读预检：积分余额（严禁未检余额直接建会话或扣费）
    const creditSummary = await deps.creditQueryPort.getAccountSummary(execCtx);
    if (
      creditSummary.status === 'FROZEN' ||
      creditSummary.availablePoints < AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS
    ) {
      return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
        code: 'INSUFFICIENT_CREDITS',
        reasonZh: `线索已安全入池，因当前积分不足暂未唤醒${targetAgentName}。`,
        toAgentCode: targetAgentCode,
        toAgentName: targetAgentName,
      });
    }

    if (!deps.handoffExecutor) {
      return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
        code: 'AGENT_UNAVAILABLE',
        reasonZh: `线索已安全入池，目标数字员工${targetAgentName}当前未就绪。`,
        toAgentCode: targetAgentCode,
        toAgentName: targetAgentName,
      });
    }

    // 4. 组装脱敏《线索交接单》（绝不带手机号明文）并调用 960 通用交接底座
    const hasOutbound = deps.hasOutboundConnector ? await deps.hasOutboundConnector(execCtx) : false;
    const packet = buildLeadHandoffPacket({
      leadId: lead.id as LeadId,
      customerName: lead.customerName,
      phoneMasked: lead.phoneMasked,
      contactNote: lead.contactNote,
      storeName,
      status: lead.status,
      intentLevel: lead.intentLevel,
      firstTouchChannel: lead.firstTouchChannel,
      lastTouchChannel: lead.lastTouchChannel,
      firstTouchObjectName: lead.firstTouchObjectName,
      lastTouchIntentTag: lead.lastTouchIntentTag,
      promisedOffer: lead.promisedOffer,
      touchpointCount: lead.touchpointCount,
      recentActivitySummary: [recentSummary, input.note ? `交接备注：${input.note}` : null]
        .filter(Boolean)
        .join('；') || null,
      hasOutboundConnector: hasOutbound,
    });

    // 只要存在工作台源会话与主线程，即按 SESSION 血缘落库（允许 sourceTurnId 为空，确保重派后终态钩子可回写 card/state_updated）
    const origin =
      input.sourceSessionId && resolvedSourceThreadId
        ? {
            kind: 'SESSION' as const,
            sourceSessionId: input.sourceSessionId,
            sourceThreadId: resolvedSourceThreadId,
            sourceTurnId: input.sourceTurnId ?? null,
            rootSessionId: input.sourceSessionId,
          }
        : {
            kind: 'BACKGROUND' as const,
            bizEntityType: 'LEAD' as const,
            bizEntityId: lead.id as LeadId,
          };

    try {
      const res = await deps.handoffExecutor.initiateBackgroundOrSessionHandoff(execCtx, {
        origin,
        bizEntityType: 'LEAD',
        bizEntityId: lead.id as LeadId,
        fromAgentCode: input.triggerSource === 'AGENT_TOOL' ? 'orchestrator' : 'lead_capture_bus',
        toAgentCode: targetAgentCode,
        ...packet,
        gatePolicy: { runJevGate: false, hitlMode: 'AUTO' },
        sourceCardPolicy: 'NONE',
        idempotencyKey: input.idempotencyKey ?? `ld_hnd:${lead.id}:${Date.now()}`,
      });

      const now = new Date();
      let publishedSeq: number | null = null;
      await withTenantTransaction(deps.db, execCtx.tenantId, async (tx) => {
        await leadRepository.updateById(tx, execCtx.tenantId, lead.id as LeadId, {
          handoffState: 'DISPATCHED',
          latestHandoffId: res.handoffId,
          handoffTargetAgentCode: targetAgentCode,
          handoffDegradedCode: null,
          handoffDegradedReason: null,
          updatedAt: now,
        });
        await leadRepository.createActivity(tx, execCtx.tenantId, {
          leadId: lead.id as LeadId,
          activityType: 'HANDOFF_DISPATCHED',
          actorType: input.triggerSource === 'MANUAL_UI' ? 'USER' : 'AGENT',
          actorId: input.triggerSource === 'MANUAL_UI' ? execCtx.userId : 'orchestrator',
          actorName: input.triggerSource === 'MANUAL_UI' ? '门店人员' : 'AI 总管家',
          handoffId: res.handoffId,
          summary: `已将线索「${lead.customerName}」交接给「${targetAgentName}」承接`,
          payloadJson: {
            toAgentCode: targetAgentCode,
            toAgentName: targetAgentName,
            triggerSource: input.triggerSource,
          },
          createdAt: now,
        });

        // 工作台降级卡片重派成功：仅非 AGENT_TOOL 首次派发路径写入 card/state_updated 永久收敛，刷新不复活「重试交接」按钮
        if (input.triggerSource !== 'AGENT_TOOL' && input.sourceSessionId && input.cardRefId) {
          const mainThread =
            resolvedSourceThreadId
              ? { id: resolvedSourceThreadId }
              : await agentThreadRepository.findPrimaryBySession(
                  tx,
                  execCtx.tenantId,
                  input.sourceSessionId as SessionId,
                );
          if (mainThread) {
            const cardPayload: CardStateEventPayload = {
              cardKind: 'lead_handoff',
              refId: input.cardRefId,
              status: 'DISPATCHED',
              leadHandoffPatch: {
                status: 'DISPATCHED',
                handoffId: res.handoffId,
                toAgentCode: targetAgentCode,
                toAgentName: targetAgentName,
                summary: `已重新派发给「${targetAgentName}」承接跟进`,
                degradedCode: null,
                degradedReasonZh: null,
                canRetry: false,
              },
            };
            const seqs = await agentEventRepository.appendEventsAtomic(tx, execCtx.tenantId, {
              sessionId: input.sourceSessionId as SessionId,
              threadId: mainThread.id as AgentThreadId,
              events: [
                {
                  eventType: 'card/state_updated',
                  payloadJson: cardPayload as unknown as Record<string, unknown>,
                  createdAt: now,
                },
              ],
              now,
            });
            publishedSeq = seqs[seqs.length - 1] ?? null;
          }
        }
      });

      // 清理所有可能残留的降级播报去重键
      await Promise.all(
        (['INSUFFICIENT_CREDITS', 'AGENT_UNAVAILABLE', 'NO_ROUTE', 'HANDOFF_FAILED'] as const).map((code) =>
          deps.redis.del(degradedAlertKey(execCtx.tenantId, lead.id as LeadId, code)).catch(() => 0),
        ),
      );

      if (publishedSeq !== null && input.sourceSessionId) {
        await deps.redis
          .publish(
            RedisKeys.agentSessionCommittedChannel(execCtx.tenantId, input.sourceSessionId as SessionId),
            String(publishedSeq),
          )
          .catch(() => 0);
      }

      return {
        handoffState: 'DISPATCHED',
        handoffId: res.handoffId,
        toAgentCode: targetAgentCode,
        toAgentName: targetAgentName,
        degradedCode: null,
        degradedReasonZh: null,
      };
    } catch {
      return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
        code: 'HANDOFF_FAILED',
        reasonZh: `线索已安全入池，唤醒${targetAgentName}时发生临时异常，请稍后一键重试。`,
        toAgentCode: targetAgentCode,
        toAgentName: targetAgentName,
      });
    }
  }

  async function onHandoffSettledInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: LeadHandoffSettledInput,
  ): Promise<LeadHandoffSettledResult> {
    const lead = await leadRepository.findByIdForUpdate(tx, tenantId, input.leadId);
    if (!lead) return { handoffState: 'NONE' };

    // 旧单仍需收口其独立卡片，但不能改写新一轮交接的线索状态。
    const isCurrent = lead.latestHandoffId === input.handoffId;
    const agentName =
      input.toAgentName ??
      (
        await withPlatformAdminTransaction(deps.db, (ptx) =>
          agentPresetRepository.findByCodePlatform(ptx, input.toAgentCode),
        )
      )?.name ??
      input.toAgentCode;
    const now = new Date();
    const isCompleted = input.outcome === 'COMPLETED';
    const nextState: LeadHandoffState = isCompleted ? 'COMPLETED' : 'DEGRADED';

    let icebreakerAdvisory: unknown;
    let degradedReasonZh: string | null = null;
    let degradedCode: LeadHandoffDegradedCode | null = null;

    if (isCompleted) {
      icebreakerAdvisory = parseIcebreakerAdvisory(input.finalText);
      if (isCurrent) await leadRepository.updateById(tx, tenantId, input.leadId, {
        handoffState: 'COMPLETED',
        latestHandoffId: input.handoffId,
        handoffTargetAgentCode: input.toAgentCode,
        handoffDegradedCode: null,
        handoffDegradedReason: null,
        updatedAt: now,
      });
      await leadRepository.createActivity(tx, tenantId, {
        leadId: input.leadId,
        activityType: 'HANDOFF_COMPLETED',
        actorType: 'AGENT',
        actorId: input.toAgentCode,
        actorName: agentName,
        handoffId: input.handoffId,
        summary: `「${agentName}」已完成接力并生成《首响破冰建议》`,
        payloadJson: {
          icebreakerAdvisory,
          toAgentCode: input.toAgentCode,
        },
        createdAt: now,
      });
    } else {
      degradedCode = 'HANDOFF_FAILED';
      degradedReasonZh =
        input.outcome === 'EXPIRED'
          ? '交接超时未完成，请一键重试。'
          : `「${agentName}」执行异常（${input.errorCode ?? 'UNKNOWN'}），请一键重试。`;
      if (isCurrent) await leadRepository.updateById(tx, tenantId, input.leadId, {
        handoffState: 'DEGRADED',
        latestHandoffId: input.handoffId,
        handoffTargetAgentCode: input.toAgentCode,
        handoffDegradedCode: degradedCode,
        handoffDegradedReason: degradedReasonZh,
        updatedAt: now,
      });
      await leadRepository.createActivity(tx, tenantId, {
        leadId: input.leadId,
        activityType: 'HANDOFF_DEGRADED',
        actorType: 'SYSTEM',
        actorId: 'lead_handoff_bus',
        actorName: '线索交接总线',
        handoffId: input.handoffId,
        summary: degradedReasonZh,
        payloadJson: {
          outcome: input.outcome,
          errorCode: input.errorCode ?? null,
          degradedCode,
        },
        createdAt: now,
      });
    }

    // 若来源为工作台会话，同事务追加 card/state_updated 事件保持实时与刷新回放终态一致
    let cardStateSeq: number | null = null;
    if (input.sourceSessionId) {
      const targetThreadId =
        (input.sourceThreadId as AgentThreadId | null) ??
        ((await agentThreadRepository.findPrimaryBySession(tx, tenantId, input.sourceSessionId as SessionId))
          ?.id as AgentThreadId | undefined) ??
        null;
      if (targetThreadId) {
        const cardPayload: CardStateEventPayload = {
          cardKind: 'lead_handoff',
          refId: input.handoffId,
          status: nextState,
          leadHandoffPatch: {
            status: nextState,
            handoffId: input.handoffId,
            toAgentCode: input.toAgentCode,
            toAgentName: agentName,
            summary: isCompleted
              ? `「${agentName}」已生成《首响破冰建议》，可前往线索中心一键复制`
              : degradedReasonZh ?? '交接失败，请重试',
            degradedCode,
            degradedReasonZh,
            canRetry: !isCompleted,
          },
        };
        const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
          sessionId: input.sourceSessionId as SessionId,
          threadId: targetThreadId,
          turnId: (input.sourceTurnId as AgentTurnId | null) ?? null,
          events: [
            {
              eventType: 'card/state_updated',
              payloadJson: cardPayload as unknown as Record<string, unknown>,
              createdAt: now,
            },
          ],
          now,
        });
        cardStateSeq = seqs[seqs.length - 1] ?? null;
      }
    }

    return { handoffState: nextState, icebreakerAdvisory, cardStateSeq };
  }

  return {
    dispatchLeadHandoff,
    onHandoffSettledInTx,
  };
}
