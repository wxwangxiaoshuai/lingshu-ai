import {
  HITL_APPROVAL_STATUS_LABELS,
  OFFICIAL_AI_AGENT_CATALOG,
  type HitlApprovalResolvedState,
  type HitlEditableField,
  type HitlLevel,
  type HitlProgressiveTrustSignal,
  type ManualReconcileCardProps as SharedManualReconcileCardProps,
} from '@lingshu/shared';
import { ArrowRight, Coins, Sparkles, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { InlineCallout } from '../banner.js';
import { StepRail } from '../surfaces.js';
import { StatusBadge } from '../tag.js';
import { resolveBindableString, resolveJsonPointer } from './a2ui-basic-primitives.js';
import { registerA2UIBusinessCard } from './a2ui-renderer.js';
import { ComplianceRewriteCard, type ComplianceFieldDraft } from './compliance-rewrite-card.js';
import { ConnectorAuthCard, type ConnectorAuthCardProps } from './connector-auth-card.js';
import { HitlApprovalCard } from './hitl-approval-card.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { ManualReconcileCard } from './manual-reconcile-card.js';

function resolveAgentName(code: string): string {
  const found = OFFICIAL_AI_AGENT_CATALOG[code as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  return found ? found.name : code;
}

/** LITE 临时雇佣确认卡（有状态组件：裁决成功后原地收敛并锁定，无权角色隐藏裁决按钮并展示 CPY-05） */
function TempHireConfirmCard({
  approvalId,
  agentName,
  points,
  resolvedState,
  canDecide = true,
  cannotDecideReason,
  readonlyMode = false,
}: {
  readonly approvalId: string;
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
    return (
      <LiquidSurfaceFrame
        state="converged"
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
      title={`临时雇佣数字员工 · ${agentName}`}
      headerExtra={
        <StatusBadge tone="blue">
          <span className="font-mono tabular-nums">{points} 积分 / 次</span>
        </StatusBadge>
      }
      footerActions={
        <>
          <LiquidActionButton
            label="升级套餐解锁全员"
            variant="ghost"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
          />
          {showDecisionButtons ? (
            <>
              <LiquidActionButton
                label="拒绝"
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
                label={`确认雇佣（${points} 积分）`}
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
      <div className="flex items-start gap-2.5 text-body text-content-muted">
        <UserPlus className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
        <p>
          当前套餐暂未包含「{agentName}」，确认后将仅在本次会话内临时启用该专家协助完成任务，费用按次结算。
        </p>
      </div>
      {!canDecide ? (
        <InlineCallout tone="warn">
          {cannotDecideReason || '已提交门店负责人确认，通过后将自动继续执行'}
        </InlineCallout>
      ) : null}
      {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
    </LiquidSurfaceFrame>
  );
}

let initialized = false;

/** 注册 967 内置 7 张服务端强事务业务卡（幂等初始化，预留 968 connector_auth 外部注册点） */
export function ensureDefaultA2UIBusinessCardsRegistered(): void {
  if (initialized) return;
  initialized = true;

  // 1. step_rail：竖向步骤轨
  registerA2UIBusinessCard('step_rail', {
    allowedActionKinds: ['LOCAL_UI'],
    render: ({ component }) => {
      const steps = Array.isArray(component.props.steps)
        ? (component.props.steps as Array<{ key: string; label: string; status: 'pending' | 'running' | 'done' | 'error' }>)
        : [];
      return (
        <LiquidSurfaceFrame state="interactive">
          <StepRail
            label="执行步骤"
            steps={steps.map((s) => ({
              id: s.key,
              label: s.label,
              status:
                s.status === 'done'
                  ? 'complete'
                  : s.status === 'running'
                    ? 'current'
                    : s.status === 'error'
                      ? 'blocked'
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
          canDecide={canDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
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
          agentName={agentName}
          points={points}
          resolvedState={resolved}
          canDecide={canDecide}
          cannotDecideReason={typeof p.cannotDecideReason === 'string' ? p.cannotDecideReason : undefined}
          readonlyMode={readonlyMode}
        />
      );
    },
  });

  // 4. credit_insufficient：算力积分不足卡
  registerA2UIBusinessCard('credit_insufficient', {
    allowedActionKinds: ['INSPECT_NAV'],
    render: ({ component }) => {
      const required = Number(component.props.requiredPoints ?? 0);
      const available = Number(component.props.availablePoints ?? 0);
      return (
        <LiquidSurfaceFrame
          state="interactive"
          title="算力积分不足"
          headerExtra={<StatusBadge tone="orange">待充值</StatusBadge>}
          footerActions={
            <LiquidActionButton
              label="前往充值"
              variant="primary"
              action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
            />
          }
        >
          <div className="flex items-start gap-2.5 text-body text-content-muted">
            <Coins className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <p>
              当前可用积分 <span className="font-mono font-semibold tabular-nums text-content">{available}</span>，
              本次操作预计需要 <span className="font-mono font-semibold tabular-nums text-content">{required}</span> 积分。
              充值到账后可回到当前对话继续执行。
            </p>
          </div>
        </LiquidSurfaceFrame>
      );
    },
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
        />
      );
    },
  });

  // 6. content_preview：多渠道内容预览卡
  registerA2UIBusinessCard('content_preview', {
    allowedActionKinds: ['LOCAL_UI'],
    render: ({ component, dataModel }) => {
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
            <LiquidActionButton
              label="复制全文"
              variant="secondary"
              action={{ kind: 'LOCAL_UI', op: 'copy', payload: copyPayload }}
            />
          }
        >
          <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-content">{body}</p>
        </LiquidSurfaceFrame>
      );
    },
  });

  // 7. lead_handoff：跨数字员工线索交接卡
  registerA2UIBusinessCard('lead_handoff', {
    allowedActionKinds: ['LOCAL_UI'],
    render: ({ component }) => {
      const p = component.props;
      const fromName = resolveAgentName(String(p.fromAgentCode ?? ''));
      const toName = resolveAgentName(String(p.toAgentCode ?? ''));
      const summary = String(p.summary ?? '');
      return (
        <LiquidSurfaceFrame
          state="interactive"
          title="跨员工协同交接"
          headerExtra={<StatusBadge tone="blue">已交接</StatusBadge>}
        >
          <div className="flex flex-wrap items-center gap-2 text-label font-medium text-content">
            <Sparkles className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>{fromName}</span>
            <ArrowRight className="h-3.5 w-3.5 text-content-muted" aria-hidden="true" />
            <span>{toName}</span>
          </div>
          <p className="text-body text-content-muted leading-relaxed">{summary}</p>
        </LiquidSurfaceFrame>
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
}

// 模块加载即完成内置 9 张业务卡注册
ensureDefaultA2UIBusinessCardsRegistered();
