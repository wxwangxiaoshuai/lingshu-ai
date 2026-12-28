import {
  HITL_APPROVAL_STATUS_LABELS,
  type BusinessProfileKey,
  type BusinessProfileUpdateCardProps,
  type HitlApprovalResolvedState,
} from '@lingshu/shared';
import { Pencil } from 'lucide-react';
import { useMemo, useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { Checkbox } from '../checkbox.js';
import { SelectInput } from '../select.js';
import { StatusBadge } from '../tag.js';
import { Textarea } from '../textarea.js';
import { A2uiChange } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface BusinessProfileUpdateCardComponentProps extends BusinessProfileUpdateCardProps {
  readonly readonlyMode?: boolean;
}

/**
 * UI-02：经营画像更新 L2 确认卡（business_profile_update）
 * - 支持多店老板在头部切换「品牌通用 / 指定门店」作用域；
 * - 逐项 Checkbox 勾选 + 行内微调，通过 HITL_DECISION(APPROVED_WITH_EDITS) 提交，零私自 fetch（U8）。
 */
function BusinessProfileUpdateCardInner({
  approvalId,
  scope: initialScope,
  storeId: initialStoreId,
  storeName,
  canSwitchScope = false,
  availableStores = [],
  items,
  canDecide = true,
  cannotDecideReason,
  resolvedState,
  readonlyMode = false,
}: BusinessProfileUpdateCardComponentProps) {
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedScope, setSelectedScope] = useState<'TENANT' | 'STORE'>(initialScope);
  const [selectedStoreId, setSelectedStoreId] = useState<string>(
    initialStoreId ?? availableStores[0]?.id ?? '',
  );
  const [checkedKeys, setCheckedKeys] = useState<Set<BusinessProfileKey>>(
    () => new Set(items.map((i) => i.key)),
  );
  const [draftValues, setDraftValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((i) => [i.key, i.afterValue])),
  );
  const [editingKey, setEditingKey] = useState<BusinessProfileKey | null>(null);

  const effectiveResolved = resolvedState ?? localResolved;
  const selectedCount = checkedKeys.size;

  const editedArgs = useMemo(() => {
    const selectedKeys = items.filter((i) => checkedKeys.has(i.key)).map((i) => i.key);
    const updates = items
      .filter((i) => checkedKeys.has(i.key))
      .map((i) => ({
        key: i.key,
        value: (draftValues[i.key] ?? i.afterValue).trim() || i.afterValue,
      }));
    return {
      scope: selectedScope,
      ...(selectedScope === 'STORE' && selectedStoreId ? { storeId: selectedStoreId } : {}),
      selectedKeys,
      updates,
    };
  }, [items, checkedKeys, draftValues, selectedScope, selectedStoreId]);

  if (effectiveResolved) {
    const approved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={approved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            {approved
              ? `已更新 ${selectedCount || items.length} 项经营画像 · 全部数字员工已同步`
              : `更新经营画像 · ${HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已取消'}`}
          </span>
        }
      />
    );
  }

  const showButtons = canDecide && !readonlyMode;
  const isCompactSingleStore = !canSwitchScope && items.length <= 1;
  const scopeOptions = [
    { value: 'TENANT', label: '品牌通用（全部门店生效）' },
    ...availableStores.map((s) => ({ value: `STORE:${s.id}`, label: `仅门店：${s.name}` })),
  ];
  const currentScopeSelectValue =
    selectedScope === 'TENANT' ? 'TENANT' : `STORE:${selectedStoreId}`;

  function toggleKey(key: BusinessProfileKey, nextChecked: boolean) {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (nextChecked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title="更新经营画像"
      headerExtra={
        <>
          {!canSwitchScope && selectedScope === 'STORE' && storeName ? (
            <StatusBadge tone="gray">门店专属 · {storeName}</StatusBadge>
          ) : null}
          <StatusBadge tone="blue">待确认 · 本次免费</StatusBadge>
        </>
      }
      footerActions={
        showButtons ? (
          <>
            <LiquidActionButton
              label="暂不更新"
              variant="secondary"
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision: 'REJECTED',
                idempotencyKey: `biz_profile_${approvalId}_reject`,
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交失败，请稍后重试')}
            />
            <LiquidActionButton
              label={`确认更新（${selectedCount} 项）`}
              variant="primary"
              disabled={selectedCount === 0}
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision: 'APPROVED_WITH_EDITS',
                editedArgs,
                idempotencyKey: `biz_profile_${approvalId}_approve`,
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: 'APPROVED_WITH_EDITS', decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交失败，请稍后重试')}
            />
          </>
        ) : null
      }
    >
      {canSwitchScope && showButtons ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
          <span className="text-label text-content-muted">写入作用域</span>
          <div className="w-60 max-w-full">
            <SelectInput
              aria-label="经营画像写入作用域"
              value={currentScopeSelectValue}
              onValueChange={(val) => {
                if (val === 'TENANT') {
                  setSelectedScope('TENANT');
                } else if (val.startsWith('STORE:')) {
                  setSelectedScope('STORE');
                  setSelectedStoreId(val.slice('STORE:'.length));
                }
              }}
              options={scopeOptions}
            />
          </div>
        </div>
      ) : null}

      <div className="space-y-2.5">
        {items.map((item) => {
          const isChecked = checkedKeys.has(item.key);
          const isEditing = editingKey === item.key;
          const currentVal = draftValues[item.key] ?? item.afterValue;
          return (
            <div key={item.key} className="a2ui-list-item">
              <div className="flex items-start justify-between gap-2">
                {showButtons && !isCompactSingleStore ? (
                  <Checkbox
                    checked={isChecked}
                    onCheckedChange={(v) => toggleKey(item.key, Boolean(v))}
                    label={<span className="text-label font-semibold text-content">{item.label}</span>}
                  />
                ) : (
                  <span className="text-label font-semibold text-content">{item.label}</span>
                )}
                {showButtons && isChecked ? (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={() => setEditingKey(isEditing ? null : item.key)}
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                    {isEditing ? '完成微调' : '微调'}
                  </Button>
                ) : null}
              </div>

              {isEditing ? (
                <div className="mt-2">
                  <Textarea
                    aria-label={`编辑 ${item.label}`}
                    rows={2}
                    maxLength={item.maxLength}
                    value={currentVal}
                    onChange={(e) =>
                      setDraftValues((prev) => ({ ...prev, [item.key]: e.target.value }))
                    }
                  />
                </div>
              ) : (
                <div className="mt-2">
                  <A2uiChange
                    before={item.beforeValue || '未设置'}
                    after={currentVal}
                    beforeLabel="原值"
                    afterLabel="更新为"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!canDecide ? (
        <InlineCallout tone="warn">
          {cannotDecideReason || '当前账号角色无权修改企业或门店经营画像，请联系门店店长或企业主处理'}
        </InlineCallout>
      ) : null}

      {errorMsg ? (
        <InlineCallout tone="error" aria-live="polite">
          {errorMsg}
        </InlineCallout>
      ) : null}
    </LiquidSurfaceFrame>
  );
}


export function BusinessProfileUpdateCard(props: Parameters<typeof BusinessProfileUpdateCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="business_profile_update">
      <BusinessProfileUpdateCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
