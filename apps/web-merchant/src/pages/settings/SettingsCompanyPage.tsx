import { useCallback, useEffect, useState } from 'react';
import {
  GEO_SYNDICATE_CHANNEL_LABELS,
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  TENANT_SUB_INDUSTRIES_BY_PARENT,
  TENANT_SUB_INDUSTRY_LABELS,
  type GeoSyndicateChannel,
  type TenantIndustry,
  type TenantSubIndustry,
} from '@lingshu/shared';
import {
  Button,
  FormField,
  Heading,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { handleMerchantApiError, merchantFetch } from '../../api-client';

interface PublicPlaybookSummaryDto {
  readonly industry: TenantIndustry;
  readonly industryLabel: string;
  readonly subIndustry: TenantSubIndustry | null;
  readonly subIndustryLabel: string | null;
  readonly templateDisplayName: string;
  readonly recommendedChannels: readonly GeoSyndicateChannel[];
  readonly starterKeywordTemplates: readonly string[];
}

interface MerchantTenantProfileDto {
  readonly id: string;
  readonly name: string;
  readonly industry: TenantIndustry;
  readonly industryLabel: string;
  readonly subIndustry: TenantSubIndustry | null;
  readonly subIndustryLabel: string | null;
  readonly canEditIndustry: boolean;
  readonly playbook: PublicPlaybookSummaryDto;
}

const NONE_SUB_VALUE = '__none__';

/**
 * 商家端「企业设置」页（/settings/company）：
 * - 维护全企业两级行业（主行业 + 细分赛道）
 * - 仅企业主理人（tenant_owner）可编辑，其余角色只读可见
 * - 展示当前生效的中文增长方案摘要（严禁暴露 Schema.org 等技术英文）
 */
export function SettingsCompanyPage() {
  const [profile, setProfile] = useState<MerchantTenantProfileDto | null>(null);
  const [industry, setIndustry] = useState<TenantIndustry>('local_food');
  const [subIndustry, setSubIndustry] = useState<string>(NONE_SUB_VALUE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    try {
      const data = await merchantFetch<MerchantTenantProfileDto>('/api/v1/merchant/tenant/profile', {
        method: 'GET',
        skipStoreHeader: true,
      });
      setProfile(data);
      setIndustry(data.industry);
      setSubIndustry(data.subIndustry ?? NONE_SUB_VALUE);
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const subOptions = TENANT_SUB_INDUSTRIES_BY_PARENT[industry] ?? [];
  const dirty =
    profile !== null &&
    (industry !== profile.industry ||
      (subIndustry === NONE_SUB_VALUE ? null : subIndustry) !== profile.subIndustry);

  const handleSave = async () => {
    if (!profile?.canEditIndustry || saving) return;
    setSaving(true);
    try {
      const nextSub = subIndustry === NONE_SUB_VALUE ? null : (subIndustry as TenantSubIndustry);
      const updated = await merchantFetch<MerchantTenantProfileDto & { readonly message?: string }>(
        '/api/v1/merchant/tenant/profile',
        {
          method: 'PATCH',
          skipStoreHeader: true,
          body: JSON.stringify({ industry, subIndustry: nextSub }),
        },
      );
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              industry: updated.industry,
              industryLabel: updated.industryLabel,
              subIndustry: updated.subIndustry,
              subIndustryLabel: updated.subIndustryLabel,
              playbook: updated.playbook,
            }
          : prev,
      );
      toast.success(updated.message ?? '行业配置已更新，已同步至品牌名片页与内容增长方案');
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Surface padding="lg">
        <Text tone="muted">正在加载企业行业配置…</Text>
      </Surface>
    );
  }

  if (!profile) {
    return (
      <Surface padding="lg">
        <InlineCallout tone="error">未能加载企业档案，请刷新重试。</InlineCallout>
      </Surface>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Surface padding="lg">
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <Heading level={3} size="section">
                企业行业与细分赛道
              </Heading>
              <Text size="label" tone="muted">
                当前企业：{profile.name}。行业配置将直接用于官方品牌名片结构化展示与多平台内容生成策略。
              </Text>
            </div>
            <StatusBadge tone={profile.canEditIndustry ? 'blue' : 'gray'}>
              {profile.canEditIndustry ? '主理人可编辑' : '仅主理人可修改'}
            </StatusBadge>
          </div>

          {!profile.canEditIndustry ? (
            <InlineCallout tone="info">
              全企业行业设置影响所有门店的品牌名片与 AI 获客策略，如需调整请联系企业主理人操作。
            </InlineCallout>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <FormField label="主行业" id="company-industry">
              {(control) => (
                <SelectInput
                  {...control}
                  disabled={!profile.canEditIndustry || saving}
                  value={industry}
                  onValueChange={(next) => {
                    setIndustry(next as TenantIndustry);
                    setSubIndustry(NONE_SUB_VALUE);
                  }}
                  options={TENANT_INDUSTRIES.map((key) => ({
                    value: key,
                    label: TENANT_INDUSTRY_LABELS[key],
                  }))}
                />
              )}
            </FormField>

            <FormField
              label="细分赛道（可选）"
              id="company-sub-industry"
              description="选择细分赛道后，AI 将按对应赛道特征调整首推分发渠道与内容角度"
            >
              {(control) => (
                <SelectInput
                  {...control}
                  disabled={!profile.canEditIndustry || saving || subOptions.length === 0}
                  value={subIndustry}
                  onValueChange={(next) => setSubIndustry(next)}
                  options={[
                    { value: NONE_SUB_VALUE, label: '使用主行业通用方案' },
                    ...subOptions.map((key) => ({
                      value: key,
                      label: TENANT_SUB_INDUSTRY_LABELS[key],
                    })),
                  ]}
                />
              )}
            </FormField>
          </div>

          {profile.canEditIndustry ? (
            <div className="flex items-center justify-end gap-3">
              <Button
                variant="primary"
                loading={saving}
                disabled={!dirty}
                onClick={() => void handleSave()}
              >
                保存行业设置
              </Button>
            </div>
          ) : null}
        </div>
      </Surface>

      <Surface padding="lg">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Heading level={3} size="section">
              当前生效的内容增长方案 · {profile.playbook.templateDisplayName}
            </Heading>
            <StatusBadge tone="green">两级行业适配已激活</StatusBadge>
          </div>

          <div className="flex flex-col gap-2">
            <Text size="label" tone="muted">
              优先推荐分发渠道
            </Text>
            <div className="flex flex-wrap gap-2">
              {profile.playbook.recommendedChannels.map((ch) => (
                <StatusBadge key={ch} tone="blue">
                  {GEO_SYNDICATE_CHANNEL_LABELS[ch] ?? ch}
                </StatusBadge>
              ))}
            </div>
          </div>

          {profile.playbook.starterKeywordTemplates.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <Text size="label" tone="muted">
                推荐冷启动意图词示例
              </Text>
              <div className="flex flex-col gap-1">
                {profile.playbook.starterKeywordTemplates.map((hint, idx) => (
                  <Text key={idx} size="body">
                    · {hint}
                  </Text>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </Surface>
    </div>
  );
}
