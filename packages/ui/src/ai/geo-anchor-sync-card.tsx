import { useState } from 'react';
import type { GeoAnchorSyncCardProps } from '@lingshu/shared';
import { StatusBadge } from '../tag.js';
import { Text } from '../primitives.js';
import { A2uiChange, A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface GeoAnchorSyncCardComponentProps extends GeoAnchorSyncCardProps {
  readonly readonlyMode?: boolean;
}

const RESOLVED_LABELS: Readonly<Record<string, string>> = {
  APPROVED: '已确认公开并同步最新门店资料',
  REJECTED: '已暂缓本次同步',
  EXPIRED: '确认单已超时关闭',
};

/** 对话流 A2UI 业务卡：托管名片页活页同步与 L2 上线确认卡（INSPECT_NAV + HITL_DECISION） */
function GeoAnchorSyncCardInner({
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
            「{storeName}」官方门店名片 · {RESOLVED_LABELS[effectiveState] ?? '已处理'}
          </span>
        }
      />
    );
  }

  const showActions = canDecide && !readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title="官方门店名片同步确认"
      headerExtra={<StatusBadge tone="blue">待确认 · 本次免费</StatusBadge>}
      footerActions={
        <>
          <LiquidActionButton
            label="先看看名片"
            variant="link"
            className="mr-auto"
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
                label="确认公开同步"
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
          <A2uiMeta items={[storeName, '公开官方门店名片']} />
          <StatusBadge tone={compliancePassed ? 'green' : 'red'}>
            {compliancePassed ? '内容安全已通过' : '需修改后再公开'}
          </StatusBadge>
        </div>

        {diffFields.length > 0 ? (
          <div className="flex flex-col gap-2.5">
            {diffFields.map((row) => (
              <A2uiChange
                key={row.fieldLabel}
                before={row.before || '—'}
                after={row.after}
                beforeLabel={`${row.fieldLabel}（原）`}
                afterLabel={`${row.fieldLabel}（新）`}
              />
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


export function GeoAnchorSyncCard(props: Parameters<typeof GeoAnchorSyncCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="geo_anchor_sync_card">
      <GeoAnchorSyncCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
