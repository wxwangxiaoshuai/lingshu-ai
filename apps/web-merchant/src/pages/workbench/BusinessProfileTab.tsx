import {
  AGENT_MEMORY_SOURCE_LABELS,
  BUSINESS_PROFILE_DIMENSIONS,
  BUSINESS_PROFILE_META,
  type BusinessProfileKey,
  type BusinessProfileViewDto,
  type StoreId,
} from '@lingshu/shared';
import {
  Button,
  FormField,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
} from '@lingshu/ui';
import { RotateCcw } from 'lucide-react';
import type { StoreSummary } from '../../session/merchant-session';

const PROFILE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const HALF_WIDTH_KEYS: ReadonlySet<BusinessProfileKey> = new Set(['industry', 'priceBand']);
/** 原型把行业与客单价并排，不能按 SSOT 键序把主打产品插在中间。 */
const PROFILE_FORM_ORDER: readonly BusinessProfileKey[] = [
  'industry',
  'priceBand',
  'mainProducts',
  'targetAudience',
  'brandTone',
  'businessKpi',
];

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

/** 「管家设置」Tab 1：6 维结构化经营画像（单店折叠、多店继承与覆写、冷启动引导、协作溯源） */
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
    { value: 'TENANT', label: '品牌通用（全门店默认继承）' },
    ...stores.map((s) => ({ value: `STORE:${s.id}`, label: `门店专属 · ${s.name}` })),
  ];

  return (
    <div className="flex flex-col gap-3">
      {!isSingleStore ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <Text size="label" tone="muted">
                当前查看作用域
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
            <StatusBadge tone={canEditCurrentScope ? 'gray' : 'orange'}>
              {canEditCurrentScope ? '可编辑' : '只读'}
            </StatusBadge>
          </div>
        </Surface>
      ) : null}

      {allEmpty && canEditCurrentScope && onStartProfileChat ? (
        <Surface tone="selected" border="hairline" radius="md" padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label">
              还没有填写经营画像？只需和总管家聊两句，系统会自动为您提炼并同步给全部数字员工。
            </Text>
            <Button type="button" variant="primary" size="sm" onClick={onStartProfileChat}>
              让总管家帮我聊出来
            </Button>
          </div>
        </Surface>
      ) : null}

      {!canEditCurrentScope ? (
        <InlineCallout tone="info">
          {selectedScope === 'TENANT'
            ? '当前为品牌通用画像（只读）；如需修改请联系企业老板，或切换至所属门店进行本店覆写。'
            : '当前账号为只读查看权限；如需调整经营画像请联系店长或企业老板。'}
        </InlineCallout>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {PROFILE_FORM_ORDER.map((key) => {
          const dim = BUSINESS_PROFILE_META[key];
          const brandVal = profile?.brandProfile[dim.key] ?? null;
          const storeVal = profile?.storeProfile[dim.key] ?? null;
          const currentDraft = draft[dim.key] ?? '';
          const isStoreScope = !isSingleStore && selectedScope === 'STORE';
          const isOverridden = isStoreScope && (Boolean(storeVal) || Boolean(currentDraft.trim()));
          const isInherited = isStoreScope && !currentDraft.trim() && Boolean(brandVal);
          const half = HALF_WIDTH_KEYS.has(dim.key);

          return (
            <div key={dim.key} className={half ? undefined : 'sm:col-span-2'}>
              <FormField
                label={
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    {dim.label}
                    {isStoreScope && isOverridden ? <StatusBadge tone="blue">本店专属</StatusBadge> : null}
                    {isStoreScope && isInherited ? <StatusBadge tone="gray">继承自品牌</StatusBadge> : null}
                  </span>
                }
              >
                {(control) => (
                  <div className="flex items-center gap-2">
                    <TextInput
                      {...control}
                      className="min-w-0 flex-1"
                      aria-label={dim.label}
                      name={dim.key}
                      autoComplete="off"
                      maxLength={dim.maxLength}
                      disabled={!canEditCurrentScope}
                      placeholder={
                        isInherited && brandVal ? `继承自品牌：${brandVal}` : dim.placeholder
                      }
                      value={currentDraft}
                      onChange={(e) => onChangeField(dim.key, e.target.value)}
                    />
                    {isStoreScope && isOverridden && canEditCurrentScope ? (
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        onClick={() => onRestoreInherit(dim.key)}
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        恢复继承
                      </Button>
                    ) : null}
                  </div>
                )}
              </FormField>
            </div>
          );
        })}
      </div>

      {profile?.lastUpdated ? (
        <Text size="label" tone="subtle">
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
