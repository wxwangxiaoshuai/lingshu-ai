import { AssetPickerCard, AssetUnderstandCard } from './asset-picker-card.js';
import { DesktopAssetSyncCard } from './desktop-asset-sync-card.js';
import { LegalContractReviewCard } from './legal-contract-review-card.js';
import { LegalCompanyRiskCard } from './legal-company-risk-card.js';
import { LegalDisputePlaybookCard } from './legal-dispute-playbook-card.js';
import {AssetPickerCardSchema,AssetUnderstandCardSchema} from '@lingshu/shared';
import {
  HITL_APPROVAL_STATUS_LABELS,
  OFFICIAL_AI_AGENT_CATALOG,
  type BusinessProfileUpdateCardProps,
  type CommentLeadRadarCardProps,
  type ContentInspectCardProps,
  type LegalCompanyRiskCardProps,
  type LegalContractReviewCardProps,
  type LegalDisputePlaybookCardProps,
  type MapLeadRadarCardProps,
  type MapPoiCompetitorRadarCardProps,
  type DeepLinkNavCardProps,
  type DelegationTaskGraphCardProps,
  type DesktopAssetSyncCardProps,
  type DesktopExecutionCardProps,
  type GeoAnchorSyncCardProps,
  type GeoDiagnosisCardProps,
  type GeoMultiSyndicateCardProps,
  type GeoPublishApprovalCardProps,
  type GeoRealtimeProbeCardProps,
  type PublicContentIntelCardProps,
  type HandoffReceiptCardProps,
  type HitlApprovalResolvedState,
  type HitlEditableField,
  type HitlLevel,
  type HitlOverrideMatchSource,
  type HitlProgressiveTrustSignal,
  type KbChunkEditConfirmCardProps,
  type KbCitationsCardProps,
  type KbIngestSummaryCardProps,
  type ManualReconcileCardProps as SharedManualReconcileCardProps,
  type MediaGenerationCardProps,
  type PersonalMemoryNoticeBarProps,
  type PlanBoardCardProps,
  type ProactiveBriefProps,
  type RoutineConfigConfirmProps,
  type SystemOpConfirmCardProps,
  type ViralDeconstructCardProps,
  type ViralDraftCardProps,
  type ViralPublishCardProps,
  type WebSourcesCardProps,
  type WecomCodeConfirmCardProps,
  type WecomDailyBriefCardProps,
  type WecomFeedbackDigestCardProps,
  type WecomGroupBroadcastConfirmCardProps,
  type WecomGroupCodeConfirmCardProps,
  type WecomMomentsConfirmCardProps,
  type WecomOpsConfirmCardProps,
  type WecomWakeupConfirmCardProps,
} from '@lingshu/shared';
import { ArrowRight, CheckCircle2, HandCoins, Sparkles } from 'lucide-react';
import { CollaborationBrief } from './collaboration-brief.js';
import { useEffect, useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { resolveBindableString, resolveJsonPointer } from './a2ui-basic-primitives.js';
import { registerA2UIBusinessCard } from './a2ui-renderer.js';
import { BusinessProfileUpdateCard } from './business-profile-update-card.js';
import { ComplianceRewriteCard, type ComplianceFieldDraft } from './compliance-rewrite-card.js';
import { ConnectorAuthCard, type ConnectorAuthCardProps } from './connector-auth-card.js';
import { DeepLinkNavCard } from './deep-link-nav-card.js';
import { MapLeadRadarCard } from './map-lead-radar-card.js';
import { MapPoiCompetitorRadarCard } from './map-poi-competitor-radar-card.js';
import { WecomCodeConfirmCard, WecomDailyBriefCard, WecomOpsConfirmCard } from './wecom-cards.js';
import {
  WecomFeedbackDigestCard,
  WecomMomentsConfirmCard,
  WecomWakeupConfirmCard,
} from './wecom-nurture-cards.js';
import {
  WecomGroupBroadcastConfirmCard,
  WecomGroupCodeConfirmCard,
} from './wecom-group-cards.js';
import { DelegationTaskGraphCard } from './delegation-task-graph-card.js';
import { DesktopExecutionCard } from './desktop-execution-card.js';
import { PublicContentIntelCard } from './public-content-intel-card.js';
import { ContentInspectCard } from './content-inspect-card.js';
import { CommentLeadRadarCard } from './comment-lead-radar-card.js';
import { GeoRealtimeProbeCard } from './geo-realtime-probe-card.js';
import { GeoDiagnosisCard } from './geo-diagnosis-card.js';
import { GeoAnchorSyncCard } from './geo-anchor-sync-card.js';
import { GeoMultiSyndicateCard } from './geo-multi-syndicate-card.js';
import { GeoPublishApprovalCard } from './geo-publish-approval-card.js';
import { HandoffReceiptCard } from './handoff-receipt-card.js';
import { LeadHandoffCard } from './lead-handoff-card.js';
import { HitlApprovalCard } from './hitl-approval-card.js';
import { KbChunkEditConfirmCard } from './kb-chunk-edit-confirm-card.js';
import { KbCitationsCard } from './kb-citations-card.js';
import { KbIngestSummaryCard } from './kb-ingest-summary-card.js';
import { A2uiLetter, A2uiMeter, A2uiTrack } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame, useLiquidActionDispatch } from './liquid-action-button.js';
import { ManualReconcileCard } from './manual-reconcile-card.js';
import { MediaGenerationCard } from './media-generation-card.js';
import { PersonalMemoryNoticeBar } from './personal-memory-notice-bar.js';
import { PlanBoardCard } from './plan-board-card.js';
import { ProactiveBriefCard } from './proactive-brief-card.js';
import { RoutineConfigConfirmCard } from './routine-config-confirm-card.js';
import { SystemOpConfirmCard } from './system-op-confirm-card.js';
import { ViralDeconstructCard, ViralDraftCard, ViralPublishCard } from './a2ui-viral-cards.js';
import { WebSourcesCard } from './web-sources-card.js';

function resolveAgentName(code: string): string {
  const found = OFFICIAL_AI_AGENT_CATALOG[code as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  return found ? found.name : code;
}

/** LITE 临时雇佣确认卡（有状态组件：裁决成功后原地收敛并锁定，无权角色隐藏裁决按钮并展示 CPY-05） */
function TempHireConfirmCard({
  approvalId,
  agentCode,
  agentName,
  points,
  resolvedState,
  canDecide = true,
  cannotDecideReason,
  readonlyMode = false,
}: {
  readonly approvalId: string;
  readonly agentCode: string;
  readonly agentName: string;
  readonly points: number;
  readonly resolvedState: HitlApprovalResolvedState | null;
  readonly canDecide?: boolean;
  readonly cannotDecideReason?: string;
  readonly readonlyMode?: boolean;
}) {
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const effectiveResolved = resolvedState ?? localResolved;

  if (effectiveResolved) {
    const isApproved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            临时雇佣「{agentName}」· {HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已处理'}
          </span>
        }
      />
    );
  }

  const idempotencyKey = `temp_hire_${approvalId}`;
  const showDecisionButtons = canDecide && !readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      className="temporary-agent"
      footerActions={
        <>
          <span className="collaboration-cost">预计消耗 <b>{points}</b> 积分</span>
          {showDecisionButtons ? (
            <>
              <LiquidActionButton
                label="取消"
                variant="secondary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: `${idempotencyKey}_reject`,
                }}
                onSuccess={() => {
                  setErrorMsg(null);
                  setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() });
                }}
                onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交失败，请稍后重试')}
              />
              <LiquidActionButton
                label="确认调用"
                variant="primary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'APPROVED',
                  idempotencyKey: `${idempotencyKey}_approve`,
                }}
                onSuccess={() => {
                  setErrorMsg(null);
                  setLocalResolved({ status: 'APPROVED', decidedAt: new Date().toISOString() });
                }}
                onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交失败，请稍后重试')}
              />
            </>
          ) : null}
        </>
      }
    >
      <CollaborationBrief agentName={agentName} agentCode={agentCode} />
      {!canDecide ? (
        <InlineCallout tone="warn">
          {cannotDecideReason || '已提交门店负责人确认，通过后将自动继续执行'}
        </InlineCallout>
      ) : null}
      {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
    </LiquidSurfaceFrame>
  );
}

/** 积分不足前置拦截卡：进入会话及返回页面时自动核对最新积分，足够时提示并仅展示「继续刚才的任务」，否则仅展示「前往充值」 */
function CreditInsufficientCard({
  rawRequired,
  initialAvailable,
  readonlyMode = false,
}: {
  readonly rawRequired: number;
  readonly initialAvailable: number;
  readonly readonlyMode?: boolean;
}) {
  const [available, setAvailable] = useState(Math.max(0, initialAvailable));
  const [resuming, setResuming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { adapter, dispatch } = useLiquidActionDispatch();

  const hasKnownRequired = Number.isFinite(rawRequired) && rawRequired > 0;
  const minNeed = hasKnownRequired ? rawRequired : 1;
  const hasEnough = available >= minNeed;
  const gap = hasKnownRequired ? Math.max(0, rawRequired - available) : 0;
  const ratio = hasKnownRequired ? Math.min(100, Math.round((available / rawRequired) * 100)) : 0;
  const canAutoCheck =
    !readonlyMode && typeof adapter.directApiHandlers?.['billing.check_credits'] === 'function';

  // 进入聊天或充值后返回标签页时自动检查最新积分余额
  useEffect(() => {
    if (!canAutoCheck) return;
    let active = true;
    const syncBalance = async () => {
      try {
        const res = (await dispatch({
          kind: 'DIRECT_API',
          handlerKey: 'billing.check_credits',
          payload: { requiredPoints: minNeed },
        })) as { readonly availablePoints?: number } | undefined;
        if (active && typeof res?.availablePoints === 'number' && Number.isFinite(res.availablePoints)) {
          setAvailable(Math.max(0, res.availablePoints));
          setErrorMsg(null);
        }
      } catch {
        // 静默兜底：网络波动或无账本查询权限时沿用当前余额展示，不打断界面
      }
    };
    void syncBalance();
    const onResumeView = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void syncBalance();
    };
    window.addEventListener('focus', onResumeView);
    document.addEventListener('visibilitychange', onResumeView);
    return () => {
      active = false;
      window.removeEventListener('focus', onResumeView);
      document.removeEventListener('visibilitychange', onResumeView);
    };
  }, [canAutoCheck, dispatch, minNeed]);

  async function handleContinue() {
    if (resuming || readonlyMode) return;
    setResuming(true);
    setErrorMsg(null);
    try {
      if (canAutoCheck) {
        const res = (await dispatch({
          kind: 'DIRECT_API',
          handlerKey: 'billing.check_credits',
          payload: { requiredPoints: minNeed },
        })) as { readonly availablePoints?: number } | undefined;
        if (typeof res?.availablePoints === 'number' && Number.isFinite(res.availablePoints)) {
          const latest = Math.max(0, res.availablePoints);
          setAvailable(latest);
          if (latest < minNeed) {
            return;
          }
        }
      }
      await dispatch({
        kind: 'AGENT_CONTINUE',
        actionName: 'session.continue_previous_task',
        readableIntent: '积分已充足，请继续帮我处理刚才的任务',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '继续执行失败，请稍后重试');
    } finally {
      setResuming(false);
    }
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={hasEnough ? '积分已充足' : '可用积分不足'}
      headerExtra={
        hasEnough ? (
          <StatusBadge tone="green">可以继续</StatusBadge>
        ) : (
          <StatusBadge tone="orange">暂未扣费</StatusBadge>
        )
      }
      footerActions={
        hasEnough ? (
          !readonlyMode ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={resuming}
              disabled={resuming}
              onClick={() => void handleContinue()}
            >
              继续刚才的任务
            </Button>
          ) : undefined
        ) : (
          <LiquidActionButton
            label="前往充值"
            variant="primary"
            size="sm"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
          />
        )
      }
    >
      {!hasEnough && hasKnownRequired ? (
        <A2uiMeter
          ratio={ratio}
          label={`当前可用 ${available} 积分 / 本次需要 ${rawRequired} 积分（还差 ${gap} 积分）`}
        />
      ) : null}
      {hasEnough ? (
        <p className="flex items-start gap-2 text-label text-content">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
          <span>
            当前可用 {available} 积分，已满足本次任务所需，可以继续执行刚才的任务。
          </span>
        </p>
      ) : (
        <p className="flex items-start gap-2 text-label text-content-muted">
          <HandCoins size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {hasKnownRequired
              ? '本次任务尚未扣费，充值完成后回到这里会自动检测并可继续执行。'
              : `当前可用 ${available} 积分，余额不足以发起本次任务。充值完成后回到这里会自动检测并可继续执行。`}
          </span>
        </p>
      )}
      {errorMsg ? <InlineCallout tone="warn">{errorMsg}</InlineCallout> : null}
    </LiquidSurfaceFrame>
  );
}

let initialized = false;

/** 注册 967 内置 7 张服务端强事务业务卡（幂等初始化，预留 968 connector_auth 外部注册点） */
export function ensureDefaultA2UIBusinessCardsRegistered(): void {
  if (initialized) return;
  initialized = true;

  // 1. step_rail：竖向步骤轨（本轮已出最终结果卡时自动收起为单行摘要）
  registerA2UIBusinessCard('step_rail', {
    allowedActionKinds: ['LOCAL_UI'],
    render: ({ component, collapseProcessCards }) => {
      const steps = Array.isArray(component.props.steps)
        ? (component.props.steps as Array<{ key: string; label: string; status: 'pending' | 'running' | 'done' | 'error' }>)
        : [];
      const hasError = steps.some((s) => s.status === 'error');
      const allDone = steps.length > 0 && steps.every((s) => s.status === 'done');
      if (collapseProcessCards && !hasError) {
        return (
          <LiquidSurfaceFrame
            state="converged"
            convergedTone="success"
            convergedSummary={<span>执行进度 · 已完成 {steps.filter((s) => s.status === 'done').length}/{steps.length} 步</span>}
          />
        );
      }
      return (
        <LiquidSurfaceFrame
          state="interactive"
          title="任务进度"
          headerExtra={
            <StatusBadge tone={allDone ? 'green' : hasError ? 'red' : 'blue'}>
              {allDone ? '全部完成' : hasError ? '步骤阻断' : '核对中'}
            </StatusBadge>
          }
        >
          <A2uiTrack
            label="执行步骤"
            steps={steps.map((s) => ({
              id: s.key,
              title: s.label,
              detail:
                s.status === 'done'
                  ? '已完成'
                  : s.status === 'running'
                    ? '进行中'
                    : s.status === 'error'
                      ? '步骤已阻断'
                      : '未开始',
              status:
                s.status === 'done'
                  ? 'done'
                  : s.status === 'running'
                    ? 'current'
                    : s.status === 'error'
                      ? 'error'
                      : 'pending',
            }))}
          />
        </LiquidSurfaceFrame>
      );
    },
  });

  // 2. hitl_approval：分级 HITL 原位确认与改稿卡
  registerA2UIBusinessCard('hitl_approval', {
    allowedActionKinds: ['HITL_DECISION', 'INSPECT_NAV', 'LOCAL_UI'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props;
      return (
        <HitlApprovalCard
          approvalId={String(p.approvalId ?? '')}
          level={(p.level as HitlLevel) ?? 'L2_INLINE_CONFIRM'}
          title={String(p.title ?? '待确认业务操作')}
          summary={String(p.summary ?? '')}
          estimatedCreditPoints={typeof p.estimatedCreditPoints === 'number' ? p.estimatedCreditPoints : null}
          editableFields={Array.isArray(p.editableFields) ? (p.editableFields as HitlEditableField[]) : []}
          progressiveTrust={p.progressiveTrust as HitlProgressiveTrustSignal | undefined}
          allowAutoApproveOverride={Boolean(p.allowAutoApproveOverride)}
          desktopOffline={Boolean(p.desktopOffline)}
          resolvedState={(p.resolvedState as HitlApprovalResolvedState | undefined) ?? null}
          hitlMatchSource={p.hitlMatchSource as HitlOverrideMatchSource | undefined}
          hitlMatchedKey={typeof p.hitlMatchedKey === 'string' ? p.hitlMatchedKey : null}
          canDecide={typeof p.canDecide === 'boolean' ? p.canDecide : canDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
          actionCopy={{ cancelEdit: "取消微调", save: "保存微调并执行" }}
        />
      );
    },
  });

  // 3. temp_hire_confirm：LITE 临时雇佣确认卡
  registerA2UIBusinessCard('temp_hire_confirm', {
    allowedActionKinds: ['HITL_DECISION', 'INSPECT_NAV'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props;
      const approvalId = String(p.approvalId ?? '');
      const agentName = String(p.agentName ?? resolveAgentName(String(p.agentCode ?? '')));
      const points = typeof p.estimatedCreditPoints === 'number' ? p.estimatedCreditPoints : 50;
      const resolved = (p.resolvedState as HitlApprovalResolvedState | undefined) ?? null;

      return (
        <TempHireConfirmCard
          approvalId={approvalId}
          agentCode={String(p.agentCode ?? 'legal')}
          agentName={agentName}
          points={points}
          resolvedState={resolved}
          canDecide={typeof p.canDecide === 'boolean' ? p.canDecide : canDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 4. credit_insufficient：算力积分不足卡（支持充值后一键验余额续跑）
  registerA2UIBusinessCard('credit_insufficient', {
    allowedActionKinds: ['INSPECT_NAV', 'DIRECT_API', 'AGENT_CONTINUE'],
    render: ({ component, readonlyMode }) => (
      <CreditInsufficientCard
        rawRequired={Number(component.props.requiredPoints ?? 0)}
        initialAvailable={Math.max(0, Number(component.props.availablePoints ?? 0))}
        readonlyMode={readonlyMode}
      />
    ),
  });

  // 5. compliance_rewrite：多字段合规改写单卡
  registerA2UIBusinessCard('compliance_rewrite', {
    allowedActionKinds: ['DIRECT_API', 'LOCAL_UI', 'AGENT_CONTINUE'],
    render: ({ component, dataModel }) => {
      const p = component.props;
      const dataPath = typeof p.dataPath === 'string' ? p.dataPath : '/compliance';
      const bound = resolveJsonPointer(dataModel, dataPath) as { fields?: ComplianceFieldDraft[] } | undefined;
      return (
        <ComplianceRewriteCard
          decision={(p.decision as 'PASS' | 'WARN' | 'BLOCK') ?? 'WARN'}
          blockCount={Number(p.blockCount ?? 0)}
          warnCount={Number(p.warnCount ?? 0)}
          affectedFields={Array.isArray(p.affectedFields) ? p.affectedFields.map(String) : []}
          fields={bound?.fields}
          channel={typeof p.channel === 'string' ? (p.channel as import('@lingshu/shared').ComplianceChannel) : undefined}
          industry={typeof p.industry === 'string' ? (p.industry as import('@lingshu/shared').TenantIndustry) : undefined}
        />
      );
    },
  });

  // 6. content_preview：多渠道内容预览卡
  registerA2UIBusinessCard('content_preview', {
    allowedActionKinds: ['LOCAL_UI', 'AGENT_CONTINUE'],
    render: ({ component, dataModel, readonlyMode }) => {
      const p = component.props;
      const channel = String(p.channel ?? '通用渠道');
      const title = resolveBindableString(p.title, dataModel);
      const body = resolveBindableString(p.body, dataModel);
      const decision = p.complianceDecision as 'PASS' | 'WARN' | 'BLOCK' | undefined;
      const copyPayload = title ? `${title}\n\n${body}` : body;

      return (
        <LiquidSurfaceFrame
          state="interactive"
          title={title || '内容预览'}
          headerExtra={
            <>
              <StatusBadge tone="gray">{channel}</StatusBadge>
              {decision ? (
                <StatusBadge tone={decision === 'PASS' ? 'green' : decision === 'WARN' ? 'orange' : 'red'}>
                  {decision === 'PASS' ? '合规通过' : decision === 'WARN' ? '建议优化' : '触发拦截'}
                </StatusBadge>
              ) : null}
            </>
          }
          footerActions={
            <>
              {!readonlyMode ? (
                <LiquidActionButton
                  label="换个语气重写"
                  variant="link"
                  action={{
                    kind: 'AGENT_CONTINUE',
                    actionName: 'content.rewrite_tone',
                    readableIntent: `请把上面这段${channel}文案换一个更自然亲切的语气重写一版`,
                  }}
                />
              ) : null}
              <LiquidActionButton
                label="复制全文"
                variant="primary"
                action={{ kind: 'LOCAL_UI', op: 'copy', payload: copyPayload }}
              />
            </>
          }
        >
          <A2uiLetter>{body}</A2uiLetter>
        </LiquidSurfaceFrame>
      );
    },
  });

  // 7. lead_handoff：跨数字员工线索交接卡（支持 4 态、居中 Modal 详情与降级一键重派）
  registerA2UIBusinessCard('lead_handoff', {
    allowedActionKinds: ['INSPECT_NAV', 'DIRECT_API', 'LOCAL_UI'],
    render: ({ component, readonlyMode }) => {
      const p = component.props;
      const fromCode = String(p.fromAgentCode ?? 'orchestrator');
      const toCode = String(p.toAgentCode ?? '');
      const status = (p.status as 'DISPATCHED' | 'ACCEPTED' | 'COMPLETED' | 'DEGRADED' | undefined) ?? 'DISPATCHED';
      return (
        <LeadHandoffCard
          cardRefId={typeof p.cardRefId === 'string' ? p.cardRefId : undefined}
          handoffId={typeof p.handoffId === 'string' ? p.handoffId : null}
          leadId={typeof p.leadId === 'string' ? p.leadId : undefined}
          customerName={typeof p.customerName === 'string' ? p.customerName : undefined}
          sourceChannelName={typeof p.sourceChannelName === 'string' ? p.sourceChannelName : undefined}
          intentTag={typeof p.intentTag === 'string' ? p.intentTag : undefined}
          fromAgentCode={fromCode}
          fromAgentName={typeof p.fromAgentName === 'string' ? p.fromAgentName : resolveAgentName(fromCode)}
          toAgentCode={toCode}
          toAgentName={typeof p.toAgentName === 'string' ? p.toAgentName : resolveAgentName(toCode)}
          status={status}
          summary={String(p.summary ?? '')}
          degradedReasonZh={typeof p.degradedReasonZh === 'string' ? p.degradedReasonZh : null}
          canRetry={Boolean(p.canRetry)}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 8. connector_auth：对话流原位连接器授权卡（优先消费实时 updateDataModel 写入的 dataModel.status）
  registerA2UIBusinessCard('connector_auth', {
    allowedActionKinds: ['DIRECT_API', 'INSPECT_NAV', 'LOCAL_UI', 'AGENT_CONTINUE'],
    render: ({ component, dataModel, readonlyMode }) => {
      const p = component.props;
      const liveStatus = typeof dataModel.status === 'string' ? dataModel.status : undefined;
      const status = (liveStatus ?? p.status ?? 'PENDING') as ConnectorAuthCardProps['status'];
      return (
        <ConnectorAuthCard
          authRequestId={String(p.authRequestId ?? '')}
          connectorId={String(p.connectorId ?? '')}
          connectorName={String(p.connectorName ?? '')}
          authMode={(p.authMode as ConnectorAuthCardProps['authMode']) ?? 'OAUTH_2_1'}
          authScope={p.authScope as ConnectorAuthCardProps['authScope']}
          canConfigureInPlace={Boolean(p.canConfigureInPlace)}
          requestedScopes={Array.isArray(p.requestedScopes) ? p.requestedScopes.map(String) : []}
          status={status}
          expiresAt={String(p.expiresAt ?? '')}
          summary={String(p.summary ?? '')}
          creditInsufficient={Boolean(p.creditInsufficient)}
          requiredPoints={typeof p.requiredPoints === 'number' ? p.requiredPoints : undefined}
          availablePoints={typeof p.availablePoints === 'number' ? p.availablePoints : undefined}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 9. manual_reconcile：L4 异常核实业务卡（经 ctx.dispatch 走 DIRECT_API: turn.reconcile_decide 护栏）
  registerA2UIBusinessCard('manual_reconcile', {
    allowedActionKinds: ['DIRECT_API', 'LOCAL_UI'],
    render: ({ component, dispatch, readonlyMode }) => {
      const p = component.props;
      return (
        <ManualReconcileCard
          entryId={String(p.entryId ?? '') as SharedManualReconcileCardProps['entryId']}
          turnId={String(p.turnId ?? '') as SharedManualReconcileCardProps['turnId']}
          toolDisplayName={String(p.toolDisplayName ?? '外部执行操作')}
          summary={String(p.summary ?? '')}
          heldCreditPoints={typeof p.heldCreditPoints === 'number' ? p.heldCreditPoints : undefined}
          deadlineAt={String(p.deadlineAt ?? '')}
          personalOnly={Boolean(p.personalOnly)}
          canDecide={typeof p.canDecide === 'boolean' ? p.canDecide : undefined}
          resolvedState={p.resolvedState as SharedManualReconcileCardProps['resolvedState']}
          onDispatch={dispatch}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 10. delegation_task_graph：L5 多员工协同任务卡
  registerA2UIBusinessCard('delegation_task_graph', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'DIRECT_API', 'AGENT_CONTINUE'],
    render: ({ component, readonlyMode, collapseProcessCards }) => {
      const p = component.props as unknown as DelegationTaskGraphCardProps;
      return <DelegationTaskGraphCard {...p} readonlyMode={readonlyMode} defaultCollapsed={collapseProcessCards} />;
    },
  });

  // 11. handoff_receipt：L5 跨会话 9 态交接回执卡
  registerA2UIBusinessCard('handoff_receipt', {
    allowedActionKinds: ['INSPECT_NAV', 'LOCAL_UI'],
    render: ({ component }) => {
      const p = component.props as unknown as HandoffReceiptCardProps;
      return <HandoffReceiptCard {...p} />;
    },
  });

  // 12. plan_board：AI 总管家多步任务规划白板卡（FR-18 升级：聚焦下一步 + 权限门禁 + 完整计划弹窗）
  registerA2UIBusinessCard('plan_board', {
    allowedActionKinds: ['LOCAL_UI', 'AGENT_CONTINUE', 'INSPECT_NAV'],
    render: ({ component, readonlyMode, collapseProcessCards }) => {
      const p = component.props as unknown as PlanBoardCardProps;
      return (
        <PlanBoardCard
          {...p}
          collapsedByDefault={collapseProcessCards ? true : p.collapsedByDefault}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 13. kb_ingest_summary：知识库 L1 自动写回执摘要卡（UI-02）
  registerA2UIBusinessCard('kb_ingest_summary', {
    allowedActionKinds: ['AGENT_CONTINUE', 'INSPECT_NAV'],
    render: ({ component }) => {
      const p = component.props as unknown as KbIngestSummaryCardProps;
      return <KbIngestSummaryCard {...p} />;
    },
  });

  // 14. kb_chunk_edit_confirm：知识库切片原位微调 L2 确认卡（UI-03）
  registerA2UIBusinessCard('kb_chunk_edit_confirm', {
    allowedActionKinds: ['LOCAL_UI', 'HITL_DECISION'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as KbChunkEditConfirmCardProps;
      const effectiveCanDecide = typeof p.canDecide === 'boolean' ? p.canDecide : canDecide;
      return (
        <KbChunkEditConfirmCard
          {...p}
          canDecide={effectiveCanDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 15. deep_link_nav：权限感知站内深链直达卡（UI-05）
  registerA2UIBusinessCard('deep_link_nav', {
    allowedActionKinds: ['INSPECT_NAV'],
    render: ({ component }) => {
      const p = component.props as unknown as DeepLinkNavCardProps;
      return <DeepLinkNavCard {...p} />;
    },
  });

  // 16. system_op_confirm：系统写操作分级确认与执行回执卡（947 UI-01）
  registerA2UIBusinessCard('system_op_confirm', {
    allowedActionKinds: ['HITL_DECISION', 'LOCAL_UI', 'INSPECT_NAV', 'DIRECT_API'],
    render: ({ component, canDecide, readonlyMode, collapsedInviteReceipt }) => {
      const p = component.props as unknown as SystemOpConfirmCardProps;
      const effectiveCanDecide = typeof p.canDecide === 'boolean' ? p.canDecide : canDecide;
      return (
        <SystemOpConfirmCard
          {...p}
          canDecide={effectiveCanDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
          collapsedByNextTurn={collapsedInviteReceipt}
        />
      );
    },
  });

  // 17. business_profile_update：经营画像 L2 确认更新卡（947 UI-02）
  registerA2UIBusinessCard('business_profile_update', {
    allowedActionKinds: ['HITL_DECISION', 'LOCAL_UI'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as BusinessProfileUpdateCardProps;
      const effectiveCanDecide = typeof p.canDecide === 'boolean' ? p.canDecide : canDecide;
      return (
        <BusinessProfileUpdateCard
          {...p}
          canDecide={effectiveCanDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 18. personal_memory_notice：个人偏好 L1 静默记住轻提示条（947 UI-03）
  registerA2UIBusinessCard('personal_memory_notice', {
    allowedActionKinds: ['DIRECT_API', 'INSPECT_NAV'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as PersonalMemoryNoticeBarProps;
      return <PersonalMemoryNoticeBar {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 19. routine_config_confirm：主动托管配置 L2 确认卡（946 UI-02）
  registerA2UIBusinessCard('routine_config_confirm', {
    allowedActionKinds: ['HITL_DECISION'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as RoutineConfigConfirmProps;
      const effectiveCanDecide = typeof p.canDecide === 'boolean' ? p.canDecide : canDecide;
      return (
        <RoutineConfigConfirmCard
          {...p}
          canDecide={effectiveCanDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 20. proactive_brief：管家播报简报与阈值预警卡（946 UI-03）
  registerA2UIBusinessCard('proactive_brief', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'DIRECT_API'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as ProactiveBriefProps;
      return <ProactiveBriefCard {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 21. web_sources：联网搜索参考来源折叠胶囊卡（945 UI-02）
  registerA2UIBusinessCard('web_sources', {
    allowedActionKinds: ['LOCAL_UI'],
    render: ({ component }) => {
      const p = component.props as unknown as WebSourcesCardProps;
      return <WebSourcesCard {...p} />;
    },
  });

  // 21b. kb_citations：企业知识库引用折叠胶囊卡（929 FR-10 / AC-10）
  registerA2UIBusinessCard('kb_citations', {
    allowedActionKinds: ['INSPECT_NAV', 'LOCAL_UI'],
    render: ({ component }) => {
      const p = component.props as unknown as KbCitationsCardProps;
      return <KbCitationsCard {...p} />;
    },
  });

  // 22. media_generation：AIGC 异步媒资生成单卡五态（945 UI-03）
  registerA2UIBusinessCard('media_generation', {
    allowedActionKinds: ['HITL_DECISION', 'DIRECT_API', 'INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as MediaGenerationCardProps;
      const effectiveCanDecide = typeof p.canDecide === 'boolean' ? p.canDecide : canDecide;
      return (
        <MediaGenerationCard
          {...p}
          canDecide={effectiveCanDecide}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 23. desktop_execution：桌面端执行与知乎发布确认单卡（935）
  registerA2UIBusinessCard('desktop_execution', {
    allowedActionKinds: ['LOCAL_UI', 'HITL_DECISION', 'DIRECT_API', 'INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as DesktopExecutionCardProps;
      const effectiveCanDecide = typeof p.canDecide === 'boolean' ? p.canDecide : canDecide;
      return (
        <DesktopExecutionCard
          {...p}
          canDecide={effectiveCanDecide}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  registerA2UIBusinessCard('asset_understand_card',{
    allowedActionKinds:['DIRECT_API','INSPECT_NAV'],
    render:({component,readonlyMode})=>{
      const parsed=AssetUnderstandCardSchema.safeParse(component.props);
      return parsed.success?<AssetUnderstandCard key={parsed.data.id} {...parsed.data} readonlyMode={readonlyMode}/>:<>素材不可用</>;
    },
  });

  registerA2UIBusinessCard('asset_picker_card',{
    allowedActionKinds:['LOCAL_UI','INSPECT_NAV','AGENT_CONTINUE'],
    render:({component,readonlyMode})=>{
      const parsed=AssetPickerCardSchema.safeParse(component.props);
      return parsed.success?<AssetPickerCard {...parsed.data} readonlyMode={readonlyMode}/>:<>素材不可用</>;
    },
  });

  // 24. geo_diagnosis_card：GEO AI 搜店首诊体检卡（934）
  registerA2UIBusinessCard('geo_diagnosis_card', {
    allowedActionKinds: ['INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as GeoDiagnosisCardProps;
      return <GeoDiagnosisCard {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 25. geo_anchor_sync_card：GEO 托管名片页活页同步确认卡（934）
  registerA2UIBusinessCard('geo_anchor_sync_card', {
    allowedActionKinds: ['INSPECT_NAV', 'HITL_DECISION'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as GeoAnchorSyncCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <GeoAnchorSyncCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 26. geo_publish_approval_card：GEO 寄生分发与公众号一键群发审批卡（934）
  registerA2UIBusinessCard('geo_publish_approval_card', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'HITL_DECISION', 'DIRECT_API', 'AGENT_CONTINUE'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as GeoPublishApprovalCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <GeoPublishApprovalCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 27. geo_multi_syndicate：GEO 一稿多态多渠道审批卡（933）
  registerA2UIBusinessCard('geo_multi_syndicate', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'HITL_DECISION', 'DIRECT_API'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as GeoMultiSyndicateCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <GeoMultiSyndicateCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 28. viral_deconstruct_card：追爆爆款拆解卡（931）
  registerA2UIBusinessCard('viral_deconstruct_card', {
    allowedActionKinds: ['INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component }) => {
      const p = component.props as unknown as ViralDeconstructCardProps;
      return <ViralDeconstructCard props={p} />;
    },
  });

  // 29. viral_draft_card：追爆草稿与审批卡（931）
  registerA2UIBusinessCard('viral_draft_card', {
    allowedActionKinds: ['INSPECT_NAV', 'HITL_DECISION', 'AGENT_CONTINUE'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as ViralDraftCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <ViralDraftCard props={{ ...p, canDecide: effectiveCanDecide }} readonlyMode={readonlyMode} />;
    },
  });

  // 30. viral_publish_card：追爆矩阵发布状态卡（931）
  registerA2UIBusinessCard('viral_publish_card', {
    allowedActionKinds: ['DIRECT_API', 'INSPECT_NAV'],
    render: ({ component }) => {
      const p = component.props as unknown as ViralPublishCardProps;
      return <ViralPublishCard props={p} />;
    },
  });

  // 31. wecom_daily_brief：私域中心每日战报卡（930）
  registerA2UIBusinessCard('wecom_daily_brief', {
    allowedActionKinds: ['INSPECT_NAV'],
    render: ({ component }) => {
      const p = component.props as unknown as WecomDailyBriefCardProps;
      return <WecomDailyBriefCard {...p} />;
    },
  });

  // 32. wecom_code_confirm：企微活码/客服入口 L2 审批确认卡（930）
  registerA2UIBusinessCard('wecom_code_confirm', {
    allowedActionKinds: ['HITL_DECISION', 'LOCAL_UI'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as WecomCodeConfirmCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <WecomCodeConfirmCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 33. wecom_ops_confirm：企微规则/交回 AI 托管 L2 审批确认卡（930）
  registerA2UIBusinessCard('wecom_ops_confirm', {
    allowedActionKinds: ['HITL_DECISION'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as WecomOpsConfirmCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <WecomOpsConfirmCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 34. wecom_wakeup_confirm：企微沉默唤醒 L2 审批确认卡（928）
  registerA2UIBusinessCard('wecom_wakeup_confirm', {
    allowedActionKinds: ['HITL_DECISION', 'INSPECT_NAV'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as WecomWakeupConfirmCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <WecomWakeupConfirmCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 35. wecom_moments_confirm：企微合规朋友圈 L2 审批确认卡（928）
  registerA2UIBusinessCard('wecom_moments_confirm', {
    allowedActionKinds: ['HITL_DECISION', 'INSPECT_NAV'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as WecomMomentsConfirmCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <WecomMomentsConfirmCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 36. wecom_feedback_digest：企微私域盲区与流失抗拒点复盘卡（928）
  registerA2UIBusinessCard('wecom_feedback_digest', {
    allowedActionKinds: ['INSPECT_NAV', 'DIRECT_API'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as WecomFeedbackDigestCardProps;
      return <WecomFeedbackDigestCard {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 37. wecom_group_code_confirm：企微客户群活码 L2 审批确认卡（927）
  registerA2UIBusinessCard('wecom_group_code_confirm', {
    allowedActionKinds: ['HITL_DECISION', 'INSPECT_NAV'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as WecomGroupCodeConfirmCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <WecomGroupCodeConfirmCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 38. wecom_group_broadcast_confirm：企微客户群精准合规群发 L2 审批确认卡（927）
  registerA2UIBusinessCard('wecom_group_broadcast_confirm', {
    allowedActionKinds: ['HITL_DECISION', 'LOCAL_UI'],
    render: ({ component, canDecide, readonlyMode }) => {
      const p = component.props as unknown as WecomGroupBroadcastConfirmCardProps;
      const effectiveCanDecide = Boolean(typeof p.canDecide === 'boolean' ? p.canDecide : canDecide);
      return <WecomGroupBroadcastConfirmCard {...p} canDecide={effectiveCanDecide} readonlyMode={readonlyMode} />;
    },
  });

  // 39. public_content_intel_card：公域爆款情报卡（925）
  registerA2UIBusinessCard('public_content_intel_card', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component, canGenerate, readonlyMode }) => {
      const p = component.props as unknown as PublicContentIntelCardProps;
      return <PublicContentIntelCard {...p} canGenerate={canGenerate ?? true} readonlyMode={readonlyMode} />;
    },
  });

  // 40. content_inspect_card：单条爆款深挖卡（925）
  registerA2UIBusinessCard('content_inspect_card', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component, canGenerate, readonlyMode }) => {
      const p = component.props as unknown as ContentInspectCardProps;
      return <ContentInspectCard {...p} canGenerate={canGenerate ?? true} readonlyMode={readonlyMode} />;
    },
  });

  // 41. geo_realtime_probe_card：AI 搜店真机实测卡（925）
  registerA2UIBusinessCard('geo_realtime_probe_card', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component, canGenerate, readonlyMode }) => {
      const p = component.props as unknown as GeoRealtimeProbeCardProps;
      return <GeoRealtimeProbeCard {...p} canGenerate={canGenerate ?? true} readonlyMode={readonlyMode} />;
    },
  });

  // 42. comment_lead_radar：公域评论区高意向线索雷达卡（924）
  registerA2UIBusinessCard('comment_lead_radar', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'AGENT_CONTINUE', 'DIRECT_API'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as CommentLeadRadarCardProps;
      return <CommentLeadRadarCard {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 43. map_lead_radar：B2B 地图找客与扫街路线卡（923）
  registerA2UIBusinessCard('map_lead_radar', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'DIRECT_API', 'AGENT_CONTINUE'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as MapLeadRadarCardProps;
      return <MapLeadRadarCard {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 44. map_poi_competitor_radar：C 端门店 POI 体检与商圈竞品雷达卡（923）
  registerA2UIBusinessCard('map_poi_competitor_radar', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'AGENT_CONTINUE'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as MapPoiCompetitorRadarCardProps;
      return <MapPoiCompetitorRadarCard {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 45. desktop_asset_sync_card：桌面端本机授权目录同步进度与变现引导卡（922）
  registerA2UIBusinessCard('desktop_asset_sync_card', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'AGENT_CONTINUE', 'DIRECT_API'],
    render: ({ component, readonlyMode }) => {
      const p = component.props as unknown as DesktopAssetSyncCardProps;
      return <DesktopAssetSyncCard {...p} readonlyMode={readonlyMode} />;
    },
  });

  // 46. legal_contract_review_card：合同深度审查摘要卡（905）
  registerA2UIBusinessCard('legal_contract_review_card', {
    allowedActionKinds: ['INSPECT_NAV', 'DIRECT_API', 'AGENT_CONTINUE'],
    render: ({ component }) => {
      const p = component.props as unknown as LegalContractReviewCardProps;
      return <LegalContractReviewCard props={p} />;
    },
  });

  // 47. legal_company_risk_card：合作方风控体检卡（905）
  registerA2UIBusinessCard('legal_company_risk_card', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'DIRECT_API', 'AGENT_CONTINUE'],
    render: ({ component }) => {
      const p = component.props as unknown as LegalCompanyRiskCardProps;
      return <LegalCompanyRiskCard props={p} />;
    },
  });

  // 48. legal_dispute_playbook_card：纠纷与用工实战研判卡（905）
  registerA2UIBusinessCard('legal_dispute_playbook_card', {
    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'DIRECT_API', 'AGENT_CONTINUE'],
    render: ({ component }) => {
      const p = component.props as unknown as LegalDisputePlaybookCardProps;
      return <LegalDisputePlaybookCard props={p} />;
    },
  });
}

// 模块加载即完成内置 20 张业务卡注册
ensureDefaultA2UIBusinessCardsRegistered();
