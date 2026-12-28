import { useState } from 'react';
import type {
  WecomCodeConfirmCardProps,
  WecomDailyBriefCardProps,
  WecomOpsConfirmCardProps,
} from '@lingshu/shared';
import { Text } from '../primitives.js';
import { StatusBadge } from '../tag.js';
import { resolveShareableUrl } from '../utils/resolve-url.js';
import { A2uiFacts, A2uiStats } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';
export {
  WecomWakeupConfirmCard,
  WecomMomentsConfirmCard,
  WecomFeedbackDigestCard,
} from './wecom-nurture-cards.js';

const SOURCE_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  DOUYIN: '抖音',
  XHS: '小红书',
  GEO_PAGE: '官方门店名片',
  OFFLINE: '线下门店物料',
  WECOM_PRIVATE: '私域自然流量',
};

function formatSourceChannel(code: string): string {
  return SOURCE_CHANNEL_LABELS[code] ?? code;
}

/** 1. 私域中心每日战报卡（wecom_daily_brief） */
function WecomDailyBriefCardInner(props: WecomDailyBriefCardProps) {
  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`${props.dateLabel} · 企微私域运行概况`}
      headerExtra={
        <StatusBadge tone={props.pendingHumanCount > 0 ? 'orange' : 'green'}>
          {props.pendingHumanCount > 0 ? `待接管 ${props.pendingHumanCount}` : '运行正常'}
        </StatusBadge>
      }
      footerActions={
        <LiquidActionButton
          label="打开私域中心"
          variant="primary"
          action={{ kind: 'INSPECT_NAV', target: { routePath: props.deepLinkPath } }}
        />
      }
    >
      <A2uiStats
        items={[
          { label: 'AI 接待中', value: props.aiHostedCount },
          { label: '待人工接管', value: props.pendingHumanCount },
          { label: '今日私域线索', value: props.todayLeadsCount },
        ]}
      />
      {props.topHandoffReason && (
        <Text as="p" size="label" tone="muted" className="mt-1">
          主要转人工原因：{props.topHandoffReason}
        </Text>
      )}
    </LiquidSurfaceFrame>
  );
}

/** 2. 创建企微活码/客服入口 L2 确认卡（wecom_code_confirm，严守 HITL_DECISION 防刷新复活） */
function WecomCodeConfirmCardInner(
  props: WecomCodeConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const status = props.resolvedState?.status ?? localResolved ?? undefined;
  const isResolved = Boolean(status && status !== 'PENDING');

  if (status === 'REJECTED' || status === 'CANCELLED') {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone="neutral"
        convergedSummary={<span>已取消创建企微入口「{props.name}」</span>}
      />
    );
  }
  if (status === 'EXPIRED') {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone="neutral"
        convergedSummary={<span>创建企微入口「{props.name}」的审批已过期</span>}
      />
    );
  }

  const copyPayload = resolveShareableUrl(props.createdEntryUrl ?? props.createdQrUrl ?? undefined);
  const canOperate = props.canDecide && !props.readonlyMode;

  return (
    <LiquidSurfaceFrame
      state={isResolved ? 'converged' : 'interactive'}
      title={props.name}
      headerExtra={<StatusBadge tone={isResolved ? 'green' : 'blue'}>{isResolved ? '已生效' : '待确认 · 本次免费'}</StatusBadge>}
      convergedTone="success"
      convergedSummary={
        isResolved ? <span>已创建企微入口「{props.name}」（{props.storeName}）</span> : undefined
      }
      convergedAction={
        isResolved && copyPayload ? (
          <LiquidActionButton
            label="复制入口链接"
            variant="secondary"
            action={{ kind: 'LOCAL_UI', op: 'copy', payload: copyPayload }}
          />
        ) : undefined
      }
      footerActions={
        !isResolved && canOperate ? (
          <>
            <LiquidActionButton
              label="取消"
              variant="secondary"
              action={{
                kind: 'HITL_DECISION',
                approvalId: props.approvalId,
                decision: 'REJECTED',
                idempotencyKey: `hitl:${props.approvalId}:reject`,
              }}
              onSuccess={() => {
                setActionError(null);
                setLocalResolved('REJECTED');
              }}
              onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
            />
            <LiquidActionButton
              label="确认创建"
              variant="primary"
              action={{
                kind: 'HITL_DECISION',
                approvalId: props.approvalId,
                decision: 'APPROVED',
                idempotencyKey: `hitl:${props.approvalId}:approve`,
              }}
              onSuccess={() => {
                setActionError(null);
                setLocalResolved('APPROVED');
              }}
              onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
            />
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-1.5">
        <A2uiFacts
          rows={[
            ['入口类型', props.entryType === 'CONTACT_WAY' ? '企微好友活码' : '微信客服入口'],
            ['所属门店', props.storeName],
            ['来源渠道', formatSourceChannel(props.sourceChannel)],
            ['接待员工', props.targetServicerName],
            ...(props.promisedOffer ? ([['预约福利', props.promisedOffer]] as const) : []),
          ]}
        />
        {!isResolved && !canOperate && (
          <Text as="p" size="label" tone="muted">
            当前角色仅可查看，需由具备管理权限的成员确认执行。
          </Text>
        )}
        {actionError && (
          <Text as="p" size="label" tone="danger" role="alert">
            {actionError}
          </Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}

/** 3. 企微规则/交回 AI 托管 L2 确认卡（wecom_ops_confirm，严守 HITL_DECISION 防刷新复活） */
function WecomOpsConfirmCardInner(
  props: WecomOpsConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const status = props.resolvedState?.status ?? localResolved ?? undefined;
  const isResolved = Boolean(status && status !== 'PENDING');
  const opTitle = props.opKind === 'ADD_HANDOFF_KEYWORD' ? '新增转人工关键词' : '一键交回 AI 托管';

  if (isResolved) {
    const isPositive = status === 'APPROVED' || status === 'APPROVED_WITH_EDITS';
    const decisionText = isPositive
      ? '已执行'
      : status === 'REJECTED' || status === 'CANCELLED'
        ? '已取消'
        : '审批已过期';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isPositive ? 'success' : 'neutral'}
        convergedSummary={<span>{opTitle}（{props.targetLabel}）：{decisionText}</span>}
      />
    );
  }

  const canOperate = props.canDecide && !props.readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`${opTitle} · ${props.targetLabel}`}
      headerExtra={<StatusBadge tone="orange">待确认 · 本次免费</StatusBadge>}
      footerActions={
        canOperate ? (
          <>
            <LiquidActionButton
              label="取消"
              variant="secondary"
              action={{
                kind: 'HITL_DECISION',
                approvalId: props.approvalId,
                decision: 'REJECTED',
                idempotencyKey: `hitl:${props.approvalId}:reject`,
              }}
              onSuccess={() => {
                setActionError(null);
                setLocalResolved('REJECTED');
              }}
              onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
            />
            <LiquidActionButton
              label="确认执行"
              variant="primary"
              action={{
                kind: 'HITL_DECISION',
                approvalId: props.approvalId,
                decision: 'APPROVED',
                idempotencyKey: `hitl:${props.approvalId}:approve`,
              }}
              onSuccess={() => {
                setActionError(null);
                setLocalResolved('APPROVED');
              }}
              onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
            />
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-1">
        <A2uiFacts
          rows={[
            ...(props.keyword ? ([['触发关键词', props.keyword]] as const) : []),
            ['操作说明', props.reasonSummary],
          ]}
        />
        {!canOperate && (
          <Text as="p" size="label" tone="muted">
            当前角色仅可查看，需由具备管理权限的成员确认执行。
          </Text>
        )}
        {actionError && (
          <Text as="p" size="label" tone="danger" role="alert">
            {actionError}
          </Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function WecomDailyBriefCard(props: Parameters<typeof WecomDailyBriefCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_daily_brief">
      <WecomDailyBriefCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function WecomCodeConfirmCard(props: Parameters<typeof WecomCodeConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_code_confirm">
      <WecomCodeConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function WecomOpsConfirmCard(props: Parameters<typeof WecomOpsConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_ops_confirm">
      <WecomOpsConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
