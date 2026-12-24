import { useEffect, useState } from 'react';
import type { AssetImpactItem } from '@lingshu/shared';
import { Button, Checkbox, InlineCallout, Modal, Surface, Tag, Text } from '@lingshu/ui';
import { ApiHttpError } from '../../api-client';

export type AssetImpactConfirmVerb = '停用' | '删除';

export interface AssetImpactGuardState {
  readonly mode: 'BLOCKED' | 'CONFIRM_REMOVE_BACKUP';
  readonly title: string;
  readonly description: string;
  readonly impacts: readonly AssetImpactItem[];
  readonly onConfirmPrune?: () => Promise<void>;
  readonly confirmVerb?: AssetImpactConfirmVerb;
}

/** 从后端 409 异常中解析反向保护双路径上下文；非反向保护异常返回 null */
export function extractAssetImpactError(
  err: unknown,
  title: string,
  onConfirmPrune?: () => Promise<void>,
  confirmVerb: AssetImpactConfirmVerb = '停用',
): AssetImpactGuardState | null {
  if (!(err instanceof ApiHttpError)) return null;
  if (
    err.code !== 'MODEL_POLICY_IMPACT_BLOCKED' &&
    err.code !== 'MODEL_POLICY_BACKUP_CONFIRM_REQUIRED' &&
    err.code !== 'MODEL_POLICY_BRIDGE_REFERENCED'
  ) {
    return null;
  }
  const rawImpacts = err.meta?.['impacts'];
  const impacts = Array.isArray(rawImpacts) ? (rawImpacts as AssetImpactItem[]) : [];
  const mode = err.code === 'MODEL_POLICY_BACKUP_CONFIRM_REQUIRED' ? 'CONFIRM_REMOVE_BACKUP' : 'BLOCKED';
  return {
    mode,
    title,
    description: err.message,
    impacts,
    onConfirmPrune: mode === 'CONFIRM_REMOVE_BACKUP' ? onConfirmPrune : undefined,
    confirmVerb,
  };
}

export interface AssetImpactGuardModalProps {
  readonly state: AssetImpactGuardState | null;
  readonly onClose: () => void;
  readonly onJumpToProfile?: (profileKey: string) => void;
}

const CHAIN_LABELS: Record<
  'fixed' | 'fast' | 'pro' | 'canary_fixed' | 'canary_fast' | 'canary_pro',
  string
> = {
  fixed: '主备链',
  fast: '快链',
  pro: '强链',
  canary_fixed: '灰度主备',
  canary_fast: '灰度极速',
  canary_pro: '灰度旗舰',
};

/**
 * UI-04 资产变更反向依赖保护弹窗：
 * - 严格拦截态（COPY-06）：列出受影响策略与「去调整策略」直达按钮，仅「知道了」关闭
 * - 备选移出态（COPY-07）：提供默认未勾选复选框，勾选后激活「确认移出并停用/删除」危险按钮
 */
export function AssetImpactGuardModal({
  state,
  onClose,
  onJumpToProfile,
}: AssetImpactGuardModalProps) {
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setConfirmed(false);
    setSubmitting(false);
  }, [state]);

  if (!state) return null;

  const isConfirmMode = state.mode === 'CONFIRM_REMOVE_BACKUP' && Boolean(state.onConfirmPrune);
  const confirmVerb = state.confirmVerb ?? '停用';
  const count = state.impacts.length;

  async function handleConfirm() {
    if (!state?.onConfirmPrune || !confirmed || submitting) return;
    setSubmitting(true);
    try {
      await state.onConfirmPrune();
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={Boolean(state)}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      size="md"
      title={state.title}
      description={state.description}
      footer={
        isConfirmMode ? (
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={submitting} onClick={onClose}>
              取消
            </Button>
            <Button
              variant="danger"
              disabled={!confirmed}
              loading={submitting}
              onClick={() => void handleConfirm()}
            >
              确认移出并{confirmVerb}
            </Button>
          </div>
        ) : (
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>
              知道了
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-3">
        <InlineCallout tone={isConfirmMode ? 'warn' : 'error'}>
          {isConfirmMode
            ? '目标模型在以下启用策略中仅作为备选节点，移出后各策略链仍保持完整且满足契约。'
            : '为保证线上路由策略契约强一致，系统已拦截本次操作。请先调整以下受影响策略。'}
        </InlineCallout>

        {state.impacts.length > 0 ? (
          <div className="space-y-2">
            {state.impacts.map((item) => (
              <Surface
                key={`${item.profileKey}-${item.reason}`}
                tone="plain"
                border="hairline"
                radius="md"
                padding="sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="body" weight="semibold">
                        {item.profileDisplayName}
                      </Text>
                      <Text size="label" tone="muted" mono>
                        {item.profileKey}
                      </Text>
                      {item.affectedChains.map((c) => (
                        <Tag key={c} tone="gray">
                          {CHAIN_LABELS[c]}
                        </Tag>
                      ))}
                    </div>
                    <Text as="div" size="label" tone="muted">
                      {item.reason}
                    </Text>
                  </div>
                  {onJumpToProfile ? (
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() => {
                        onClose();
                        onJumpToProfile(item.profileKey);
                      }}
                    >
                      去调整策略
                    </Button>
                  ) : null}
                </div>
              </Surface>
            ))}
          </div>
        ) : null}

        {isConfirmMode ? (
          <Surface tone="plain" border="hairline" radius="md" padding="sm">
            <Checkbox
              checked={confirmed}
              onCheckedChange={(v) => setConfirmed(Boolean(v))}
              label={`同时从以上 ${count} 个策略的备选链中移出并${confirmVerb}该模型`}
            />
          </Surface>
        ) : null}
      </div>
    </Modal>
  );
}
