import {
  AGENT_MEMORY_SOURCE_LABELS,
  BUSINESS_PROFILE_DIMENSIONS,
  type BusinessProfileKey,
  type BusinessProfileViewDto,
  type StoreId,
} from '@lingshu/shared';
import {
  Button,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  Textarea,
} from '@lingshu/ui';
import { RotateCcw, Sparkles } from 'lucide-react';
import type { StoreSummary } from '../../session/merchant-session';

const PROFILE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatProfileUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return PROFILE_TIME_FORMATTER.format(date);
}

export interface BusinessProfileTabProps {
  readonly profile: BusinessProfileViewDto | null;
  readonly loading: boolean;
  readonly isSingleStore: boolean;
  readonly stores: readonly StoreSummary[];
  readonly selectedScope: 'TENANT' | 'STORE';
  readonly selectedStoreId: StoreId | null;
  readonly onChangeScope: (scope: 'TENANT' | 'STORE', storeId: StoreId | null) => void;
  readonly draft: Record<BusinessProfileKey, string>;
  readonly onChangeField: (key: BusinessProfileKey, value: string) => void;
  readonly onRestoreInherit: (key: BusinessProfileKey) => void;
  readonly canEditCurrentScope: boolean;
  readonly onStartProfileChat?: () => void;
}

/** 「画像与偏好」弹窗 Tab 1：6 维结构化经营画像（单店折叠、多店继承与覆写、冷启动引导、协作溯源） */
export function BusinessProfileTab({
  profile,
  loading,
  isSingleStore,
  stores,
  selectedScope,
  selectedStoreId,
  onChangeScope,
  draft,
  onChangeField,
  onRestoreInherit,
  canEditCurrentScope,
  onStartProfileChat,
}: BusinessProfileTabProps) {
  if (loading && !profile) {
    return <Text tone="muted">正在加载经营画像…</Text>;
  }

  const allEmpty =
    profile !== null &&
    BUSINESS_PROFILE_DIMENSIONS.every((d) => !profile.effectiveProfile[d.key] && !draft[d.key]?.trim());

  const scopeValue = selectedScope === 'TENANT' ? 'TENANT' : `STORE:${selectedStoreId ?? ''}`;
  const scopeOptions = [
    { value: 'TENANT', label: '品牌通用（全部门店共享）' },
    ...stores.map((s) => ({ value: `STORE:${s.id}`, label: `门店覆写：${s.name}` })),
  ];

  return (
    <div className="space-y-4">
      {!isSingleStore ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">
            查看或编辑作用域
          </Text>
          <div className="w-64 max-w-full">
            <SelectInput
              aria-label="经营画像作用域"
              value={scopeValue}
              onValueChange={(v) => {
                if (v === 'TENANT') {
                  onChangeScope('TENANT', null);
                } else if (v.startsWith('STORE:')) {
                  onChangeScope('STORE', v.slice('STORE:'.length) as StoreId);
                }
              }}
              options={scopeOptions}
            />
          </div>
        </div>
      ) : null}

      {allEmpty && canEditCurrentScope && onStartProfileChat ? (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label">
              尚未填写经营画像。填写后，总管家与所有专项数字员工都将自动按此口径工作。
            </Text>
            <Button type="button" variant="secondary" size="sm" onClick={onStartProfileChat}>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              让总管家帮我聊出来
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      {!canEditCurrentScope ? (
        <InlineCallout tone="info">
          {selectedScope === 'TENANT'
            ? '当前为品牌通用画像（只读）；如需修改请联系企业老板，或切换至所属门店进行本店覆写。'
            : '当前账号为只读查看权限；如需调整经营画像请联系店长或企业老板。'}
        </InlineCallout>
      ) : null}

      <div className="space-y-3">
        {BUSINESS_PROFILE_DIMENSIONS.map((dim) => {
          const brandVal = profile?.brandProfile[dim.key] ?? null;
          const storeVal = profile?.storeProfile[dim.key] ?? null;
          const currentDraft = draft[dim.key] ?? '';
          const isStoreScope = !isSingleStore && selectedScope === 'STORE';
          const isOverridden = isStoreScope && (Boolean(storeVal) || Boolean(currentDraft.trim()));
          const isInherited = isStoreScope && !currentDraft.trim() && Boolean(brandVal);

          return (
            <Surface key={dim.key} padding="sm" className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Text size="label" weight="semibold">
                    {dim.label}
                  </Text>
                  {isStoreScope && isOverridden ? (
                    <StatusBadge tone="blue">本店专属</StatusBadge>
                  ) : null}
                  {isStoreScope && isInherited ? (
                    <StatusBadge tone="gray">继承自品牌</StatusBadge>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {isStoreScope && isOverridden && canEditCurrentScope ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => onRestoreInherit(dim.key)}
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      恢复继承
                    </Button>
                  ) : null}
                  <Text size="label" tone="muted" mono>
                    {currentDraft.length}/{dim.maxLength}
                  </Text>
                </div>
              </div>
              <Textarea
                aria-label={dim.label}
                rows={2}
                maxLength={dim.maxLength}
                disabled={!canEditCurrentScope}
                placeholder={isInherited && brandVal ? `继承自品牌：${brandVal}` : dim.placeholder}
                value={currentDraft}
                onChange={(e) => onChangeField(dim.key, e.target.value)}
              />
            </Surface>
          );
        })}
      </div>

      {profile?.lastUpdated ? (
        <Text size="label" tone="muted">
          最近更新：{profile.lastUpdated.byName ?? '企业成员'}
          {profile.lastUpdated.sourceType
            ? ` · ${AGENT_MEMORY_SOURCE_LABELS[profile.lastUpdated.sourceType]}`
            : ''}
          {profile.lastUpdated.updatedAt
            ? ` · ${formatProfileUpdatedAt(profile.lastUpdated.updatedAt)}`
            : ''}
        </Text>
      ) : null}
    </div>
  );
}
