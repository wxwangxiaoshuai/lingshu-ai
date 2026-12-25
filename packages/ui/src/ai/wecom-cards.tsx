import { useState } from 'react';
import type {
  WecomCodeConfirmCardProps,
  WecomDailyBriefCardProps,
  WecomOpsConfirmCardProps,
} from '@lingshu/shared';
import { Text } from '../primitives.js';
import { StatusBadge } from '../tag.js';
import { resolveShareableUrl } from '../utils/resolve-url.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
export {
  WecomWakeupConfirmCard,
  WecomMomentsConfirmCard,
  WecomFeedbackDigestCard,
} from './wecom-nurture-cards.js';

const SOURCE_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  DOUYIN: '抖音',
  XHS: '小红书',
  GEO_PAGE: 'GEO 名片页',
  OFFLINE: '线下门店物料',
  WECOM_PRIVATE: '私域自然流量',
};

function formatSourceChannel(code: string): string {
  return SOURCE_CHANNEL_LABELS[code] ?? code;
}

/** 1. 私域中心每日战报卡（wecom_daily_brief） */
export function WecomDailyBriefCard(props: WecomDailyBriefCardProps) {
  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <LiquidActionButton
          label="打开私域中心"
          variant="primary"
          action={{ kind: 'INSPECT_NAV', target: { routePath: props.deepLinkPath } }}
        />
      }
    >
      <div className="flex items-center justify-between gap-2 pb-2">
        <Text size="body" weight="semibold" tone="default">
          {props.dateLabel} · 企微私域运行概况
        </Text>
        <StatusBadge tone={props.pendingHumanCount > 0 ? 'orange' : 'green'}>
          {props.pendingHumanCount > 0 ? `待接管 ${props.pendingHumanCount}` : '运行正常'}
        </StatusBadge>
      </div>
      <div className="grid grid-cols-3 gap-3 py-1">
        <div className="flex flex-col gap-0.5">
          <Text size="label" tone="muted">AI 接待中</Text>
          <Text size="section" weight="semibold" tone="default" mono>
            {props.aiHostedCount}
          </Text>
        </div>
        <div className="flex flex-col gap-0.5">
          <Text size="label" tone="muted">待人工接管</Text>
          <Text
            size="section"
            weight="semibold"
            tone={props.pendingHumanCount > 0 ? 'warning' : 'default'}
            mono
          >
            {props.pendingHumanCount}
          </Text>
        </div>
        <div className="flex flex-col gap-0.5">
          <Text size="label" tone="muted">今日私域线索</Text>
          <Text size="section" weight="semibold" tone="default" mono>
            {props.todayLeadsCount}
          </Text>
        </div>
      </div>
      {props.topHandoffReason && (
        <Text as="p" size="label" tone="muted" className="mt-1">
          主要转人工原因：{props.topHandoffReason}
        </Text>
      )}
    </LiquidSurfaceFrame>
  );
}

/** 2. 创建企微活码/客服入口 L2 确认卡（wecom_code_confirm，严守 HITL_DECISION 防刷新复活） */
export function WecomCodeConfirmCard(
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
              variant="ghost"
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
        <div className="flex items-center justify-between gap-2">
          <Text size="body" weight="semibold" tone="default">{props.name}</Text>
          <StatusBadge tone={isResolved ? 'green' : 'blue'}>
            {isResolved ? '已生效' : '待确认创建'}
          </StatusBadge>
        </div>
        <Text as="p" size="label" tone="subtle">
          类型：{props.entryType === 'CONTACT_WAY' ? '企微好友活码' : '微信客服获客链接'} · 门店：{props.storeName}
        </Text>
        <Text as="p" size="label" tone="subtle">
          来源渠道：{formatSourceChannel(props.sourceChannel)} · 接待员工：{props.targetServicerName}
        </Text>
        {props.promisedOffer && (
          <Text as="p" size="label" tone="muted">预约福利：{props.promisedOffer}</Text>
        )}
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
export function WecomOpsConfirmCard(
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
      footerActions={
        canOperate ? (
          <>
            <LiquidActionButton
              label="取消"
              variant="ghost"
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
        <div className="flex items-center justify-between gap-2">
          <Text size="body" weight="semibold" tone="default">
            {opTitle} · {props.targetLabel}
          </Text>
          <StatusBadge tone="orange">待确认</StatusBadge>
        </div>
        {props.keyword && (
          <Text as="p" size="label" tone="default">关键词：「{props.keyword}」</Text>
        )}
        <Text as="p" size="label" tone="muted">{props.reasonSummary}</Text>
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
