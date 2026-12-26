import { useState } from 'react';
import type { GeoAnchorSyncCardProps } from '@lingshu/shared';
import { StatusBadge } from '../tag.js';
import { Heading, Text } from '../primitives.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface GeoAnchorSyncCardComponentProps extends GeoAnchorSyncCardProps {
  readonly readonlyMode?: boolean;
}

const RESOLVED_LABELS: Readonly<Record<string, string>> = {
  APPROVED: '已确认上线并刷新全网收录',
  REJECTED: '已暂缓本次同步',
  EXPIRED: '确认单已超时关闭',
};

/** 对话流 A2UI 业务卡：托管名片页活页同步与 L2 上线确认卡（INSPECT_NAV + HITL_DECISION） */
export function GeoAnchorSyncCard({
  anchorPageId,
  storeName,
  publicUrl,
  diffFields,
  compliancePassed,
  approvalId,
  canDecide,
  resolvedState = 'PENDING',
  readonlyMode = false,
}: GeoAnchorSyncCardComponentProps) {
  const [localResolved, setLocalResolved] = useState<string | null>(null);
  const effectiveState = localResolved ?? resolvedState;

  if (effectiveState !== 'PENDING') {
    const isApproved = effectiveState === 'APPROVED' || effectiveState === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            「{storeName}」品牌名片页 · {RESOLVED_LABELS[effectiveState] ?? '已处理'}
          </span>
        }
      />
    );
  }

  const showActions = canDecide && !readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <>
          <LiquidActionButton
            label="预览名片页"
            variant="ghost"
            action={{
              kind: 'INSPECT_NAV',
              target: { modalKind: 'geo_anchor_preview', refId: anchorPageId },
            }}
          />
          {showActions ? (
            <>
              <LiquidActionButton
                label="暂不更新"
                variant="secondary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: `geo_anchor_reject_${approvalId}`,
                }}
                onSuccess={() => setLocalResolved('REJECTED')}
              />
              <LiquidActionButton
                label="确认上线同步"
                variant="primary"
                disabled={!compliancePassed}
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'APPROVED',
                  idempotencyKey: `geo_anchor_approve_${approvalId}`,
                }}
                onSuccess={() => setLocalResolved('APPROVED')}
              />
            </>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading level={3} size="section">
            品牌名片页同步确认 · {storeName}
          </Heading>
          <StatusBadge tone={compliancePassed ? 'green' : 'red'}>
            {compliancePassed ? '合规已通过' : '合规待修订'}
          </StatusBadge>
        </div>

        <Text size="label" tone="muted" className="break-all">
          公开访问地址：{publicUrl}
        </Text>

        {diffFields.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {diffFields.map((row) => (
              <div
                key={row.fieldLabel}
                className="flex flex-col gap-0.5 border-t border-hairline pt-1.5"
              >
                <Text size="label" tone="muted">
                  {row.fieldLabel}
                </Text>
                <Text size="body">
                  {row.before ? `${row.before} → ${row.after}` : row.after}
                </Text>
              </div>
            ))}
          </div>
        ) : null}

        {!canDecide ? (
          <Text size="label" tone="muted">
            当前角色仅支持起草与预览，请联系店长或企业主理人确认上线。
          </Text>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
