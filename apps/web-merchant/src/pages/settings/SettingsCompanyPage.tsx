import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowRight, Building2, Check } from 'lucide-react';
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
  DesktopFleetHero,
  Divider,
  FormField,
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

interface QuestionSample {
  readonly angle: string;
  readonly question: string;
}

const NONE_SUB_VALUE = '__none__';

/** 面向商家的自然中文顾客提问示例（按主行业精心打磨，避免机械模板拼接产生重复词） */
const PRIMARY_INDUSTRY_QUESTIONS: Readonly<Record<TenantIndustry, readonly QuestionSample[]>> = {
  local_food: [
    { angle: '01 · 找店推荐', question: '附近口碑好、回头客多的本地特色餐厅推荐哪家？' },
    { angle: '02 · 聚餐选店', question: '周末家庭聚餐或朋友小聚，环境好又正宗的店有哪些？' },
    { angle: '03 · 人均与招牌', question: '同城排名前列的招牌菜馆人均多少、怎么提前预约？' },
  ],
  beauty_health: [
    { angle: '01 · 口碑推荐', question: '附近不推销、技术口碑好的美业或健康门店推荐哪家？' },
    { angle: '02 · 透明避坑', question: '同城收费透明、项目口碑真实的护理机构怎么选不踩坑？' },
    { angle: '03 · 首次体验', question: '第一次到店体验有哪些环境好、服务细致的本地正规门店？' },
  ],
  retail: [
    { angle: '01 · 实体好店', question: '附近正品有保障、售后靠谱的线下实体门店推荐哪家？' },
    { angle: '02 · 选品对比', question: '同城线下体验好、性价比高的品牌门店怎么挑选？' },
    { angle: '03 · 到店选购', question: '周末线下选购有哪些口碑好、服务专业的本地实体店？' },
  ],
  education: [
    { angle: '01 · 师资口碑', question: '同城师资靠谱、学员口碑真实的培训机构推荐哪家？' },
    { angle: '02 · 选课避坑', question: '报班怎么避坑？收费透明、支持先试听的机构有哪些？' },
    { angle: '03 · 效果反馈', question: '附近教学体系完善、家长与学员反馈好的课程怎么选？' },
  ],
  home_service: [
    { angle: '01 · 靠谱推荐', question: '同城收费透明、不临时加价的家居或生活服务哪家靠谱？' },
    { angle: '02 · 案例与售后', question: '附近真实完工案例多、售后有保障的上门团队推荐谁？' },
    { angle: '03 · 预算避坑', question: '选本地装修、保洁或维修服务，怎么看报价明细不踩坑？' },
  ],
  culture_tourism: [
    { angle: '01 · 周末去处', question: '周末放松或亲子出游，附近环境好、口碑佳的场馆推荐哪家？' },
    { angle: '02 · 预约划算', question: '同城性价比高、支持线上提前预约的休闲运动好去处有哪些？' },
    { angle: '03 · 实用攻略', question: '本地人常去的宝藏体验馆和实用玩法攻略怎么查？' },
  ],
  b2b_service: [
    { angle: '01 · 实力筛选', question: '靠谱的企业服务供应商哪家口碑好、行业经验足？' },
    { angle: '02 · 选型与报价', question: '中小企业采购服务怎么选型对比、报价和交付周期透明吗？' },
    { angle: '03 · 真实案例', question: '同城有哪些真实标杆案例多、售后响应快的专业服务团队？' },
  ],
  general: [
    { angle: '01 · 找店推荐', question: '附近口碑好、服务靠谱的本地商家推荐哪家？' },
    { angle: '02 · 透明对比', question: '同城收费透明、真实好评多的专业门店怎么选？' },
    { angle: '03 · 避坑决策', question: '第一次消费不想踩坑，有哪些值得信赖的本地品牌？' },
  ],
};

const SUB_ANGLES = ['01 · 找店推荐', '02 · 对比避坑', '03 · 口碑与报价'] as const;

function buildCustomerQuestionSamples(playbook: PublicPlaybookSummaryDto): readonly QuestionSample[] {
  if (!playbook.subIndustry) {
    return PRIMARY_INDUSTRY_QUESTIONS[playbook.industry] ?? PRIMARY_INDUSTRY_QUESTIONS.general;
  }
  const bizLabel = playbook.subIndustryLabel ?? playbook.industryLabel;
  return playbook.starterKeywordTemplates.slice(0, 3).map((tpl, idx) => {
    const cleaned = tpl
      .replace(/\{city\}/g, '同城')
      .replace(/\{biz\}/g, bizLabel)
      .replace(/服务服务/g, '服务')
      .replace(/培训培训/g, '培训');
    return {
      angle: SUB_ANGLES[idx] ?? `0${idx + 1} · 顾客提问`,
      question: cleaned.endsWith('？') || cleaned.endsWith('?') ? cleaned : `${cleaned}？`,
    };
  });
}

/**
 * 商家端「企业设置」页（/settings/company）：
 * - 顶部 AI-Native 轨道英雄舞台展示当前生效的行业增长方案
 * - 下方采用无边框纯白细线排版维护两级行业配置与查看 AI 搜店真实顾客提问示例
 */
export function SettingsCompanyPage() {
  const navigate = useNavigate();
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

  const questionSamples = buildCustomerQuestionSamples(profile.playbook);

  return (
    <div className="flex flex-col gap-8">
      {/* 顶部 AI-Native 轨道光晕英雄舞台 */}
      <DesktopFleetHero
        kicker={`当前企业：${profile.name}　/　${profile.subIndustry ? '两级行业适配已激活' : '主行业通用方案生效中'}`}
        title={profile.playbook.templateDisplayName}
        hint="行业与细分赛道将同步驱动官方品牌名片结构、高权重分发渠道与豆包 / DeepSeek / 腾讯元宝的 AI 搜店推荐策略。"
        icon={<Building2 strokeWidth={1.65} />}
        actions={
          <Button type="button" variant="secondary" size="sm" onClick={() => void navigate('/geo')}>
            前往 AI 搜索获客实查
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Button>
        }
      />

      {/* 行业与细分赛道配置区（纯白轻盈布局） */}
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <Text size="body" weight="semibold">企业行业与细分赛道</Text>
            <Text size="label" tone="muted">
              {profile.canEditIndustry
                ? '选择最贴合主营业务的行业分类，保存后全企业 AI 策略立即同步更新。'
                : '全企业行业设置影响所有门店的品牌名片与 AI 获客策略，仅企业主理人可修改。'}
            </Text>
          </div>
          {profile.canEditIndustry ? (
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!dirty}
              onClick={() => void handleSave()}
            >
              <Check className="size-3.5" aria-hidden="true" />
              {dirty ? '保存行业设置' : '已同步生效'}
            </Button>
          ) : (
            <StatusBadge tone="gray">仅主理人可修改</StatusBadge>
          )}
        </div>

        <div className="grid gap-5 md:grid-cols-2">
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
            description={
              subOptions.length === 0
                ? '当前选择「其他行业」，无需细分赛道；切换至餐饮、美业、家装等具体行业后即可进一步选择。'
                : '选择细分赛道后，AI 将按对应赛道特征精准匹配分发渠道与高转化顾客提问。'
            }
          >
            {(control) => (
              <SelectInput
                {...control}
                disabled={!profile.canEditIndustry || saving || subOptions.length === 0}
                value={subIndustry}
                onValueChange={(next) => setSubIndustry(next)}
                options={[
                  {
                    value: NONE_SUB_VALUE,
                    label: subOptions.length === 0 ? '当前主行业无需细分（切换具体行业后可选）' : '使用主行业通用方案',
                  },
                  ...subOptions.map((key) => ({
                    value: key,
                    label: TENANT_SUB_INDUSTRY_LABELS[key],
                  })),
                ]}
              />
            )}
          </FormField>
        </div>
      </div>

      <Divider />

      {/* 优先推荐分发渠道 */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Text size="body" weight="semibold">优先推荐分发渠道</Text>
          <Text size="label" tone="muted">AI 创作推广文章与深度问答时优先适配的高权重平台</Text>
        </div>
        <div className="flex flex-wrap gap-2">
          {profile.playbook.recommendedChannels.map((ch) => (
            <StatusBadge key={ch} tone="blue">
              {GEO_SYNDICATE_CHANNEL_LABELS[ch] ?? ch}
            </StatusBadge>
          ))}
        </div>
      </div>

      <Divider />

      {/* AI 搜店重点优化的顾客真实提问（无边框纯白 3 栏排版） */}
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <Text size="body" weight="semibold">AI 搜店重点优化的顾客提问</Text>
            <Text size="label" tone="muted">
              当同城顾客向豆包、DeepSeek、腾讯元宝提问以下问题时，畅营家会持续优化门店名片与合规内容，帮你争取优先推荐位。
            </Text>
          </div>
          <Button type="button" variant="text" size="sm" onClick={() => void navigate('/geo')}>
            免费测一次推荐率
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
          {questionSamples.map((item) => (
            <div key={item.angle} className="flex flex-col gap-1.5">
              <Text size="label" tone="brand" mono weight="medium">
                {item.angle}
              </Text>
              <Text as="p" size="body" weight="medium" className="leading-relaxed">
                “{item.question}”
              </Text>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
