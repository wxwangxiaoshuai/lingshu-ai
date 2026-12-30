import { preparationLabels } from '@lingshu/shared';
import { SkillSample } from './skill-preparation-editor.js';
import type {
  AgentDossierDto,
  DossierProgressiveTrustItemDto,
  DossierRecommendedTemplateDto,
  FeaturedSkillCardDto,
} from '@lingshu/shared';
import {

  BookOpen,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Link2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useId } from 'react';
import { Button } from '../button.js';
import { Checkbox } from '../checkbox.js';
import { Divider, Heading, Surface, Text } from '../primitives.js';
import { AgentAvatar } from './agent-avatar.js';
import { Tag } from '../tag.js';
import { cn } from '../utils/cn.js';

export function DossierCapabilitiesTab({
  dossier,
  selectedIndex,
  onSelectIndex,
}: {
  readonly dossier: AgentDossierDto;
  readonly selectedIndex: number;
  readonly onSelectIndex: (idx: number) => void;
}) {
  const tabPrefix = useId();
  const skills = dossier.tab1_capabilities.featuredSkills;
  const clampedIndex = skills.length > 0 ? Math.min(selectedIndex, skills.length - 1) : 0;
  const activeSkill: FeaturedSkillCardDto | undefined = skills[clampedIndex] ?? skills[0];
  const guide = activeSkill?.guide;

  const sampleText =
    activeSkill?.summary ||
    '该招式将结合您的门店资料与当次要求，为您生成可直接审核使用的业务成果。';
  return (
    <div className="space-y-4">
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <Heading level={4} size="section">
            常用招式与交付示例
          </Heading>
          <Text size="label" tone="muted">
            点击左侧招式预览交付样例
          </Text>
        </div>
        {skills.length === 0 ? (
          <Surface tone="subtle" radius="md" padding="md">
            <Text size="body" tone="muted">
              当前岗位暂无预设交付示例，可在工作台直接向总管家描述您的经营目标。
            </Text>
          </Surface>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div
              role="tablist"
              aria-label="精选招式列表"
              aria-orientation="vertical"
              className="flex flex-col gap-1.5 md:col-span-4"
              onKeyDown={(e) => {
                let next: number | null = null;
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (selectedIndex + 1) % skills.length;
                else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft')
                  next = (selectedIndex - 1 + skills.length) % skills.length;
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = skills.length - 1;
                if (next !== null) {
                  e.preventDefault();
                  onSelectIndex(next);
                  const tabs = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                  tabs[next]?.focus();
                }
              }}
            >
              {skills.map((skill, idx) => {
                const isSelected = idx === clampedIndex;
                return (
                  <Button
                    key={skill.skillCode}
                    id={`${tabPrefix}-tab-${idx}`}
                    type="button"
                    role="tab"
                    variant="ghost"
                    aria-selected={isSelected}
                    aria-controls={`${tabPrefix}-panel`}
                    tabIndex={isSelected ? 0 : -1}
                    onClick={() => onSelectIndex(idx)}
                    className={cn(
                      'h-auto w-full flex-col items-start justify-start gap-1 rounded-md border px-3 py-2.5 text-left whitespace-normal transition-colors',
                      isSelected
                        ? 'border-transparent bg-surface-selected'
                        : 'border-transparent bg-surface hover:bg-workspace/60',
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <Text
                        size="body"
                        weight="medium"
                        tone={isSelected ? 'brand' : 'default'}
                        truncate
                      >
                        {skill.title}
                      </Text>
                      <div className="flex items-center gap-1 shrink-0">
                        {skill.isPinned ? (
                          <Tag tone="blue">本店置顶</Tag>
                        ) : skill.isTenantPrivate ? (
                          <Tag tone="gray">门店私有</Tag>
                        ) : null}
                        {isSelected ? (
                          <ChevronRight className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
                        ) : null}
                      </div>
                    </div>
                    <Text size="label" tone="muted" className="line-clamp-2 leading-snug">
                      {skill.summary}
                    </Text>
                  </Button>
                );
              })}
            </div>

            <Surface
              id={`${tabPrefix}-panel`}
              role="tabpanel"
              aria-labelledby={`${tabPrefix}-tab-${clampedIndex}`}
              tone="plain"
              border="hairline"
              radius="lg"
              padding="none"
              className="md:col-span-8 flex flex-col overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 border-b border-hairline bg-workspace/65 px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-brand shrink-0" aria-hidden="true" />
                  <Text size="body" weight="semibold" truncate>
                    {activeSkill?.sampleOutputTitle || activeSkill?.title || '交付示例'}
                  </Text>
                </div>
                <Tag tone="blue" className="shrink-0">交付样例</Tag>
              </div>
              <div className="max-h-72 flex-1 space-y-2 overflow-y-auto px-4 py-3">
                {activeSkill?.sampleOutputContent?.trim()
                  ? <SkillSample content={activeSkill.sampleOutputContent} />
                  : <Text as="p" size="body" className="whitespace-pre-wrap break-words">{sampleText}</Text>}
              </div>
            </Surface>
          </div>
        )}
      </div>

      {guide && Object.values(guide).some(Boolean) ? (
        <div className="space-y-2 pt-1">
          <Heading level={4} size="section">
            开始前需要什么
          </Heading>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-none md:grid-flow-col md:auto-cols-fr md:divide-x md:divide-hairline">
            {(['userProvides', 'dataScopeSummary', 'boundarySummary'] as const).map(key => {
              if (!guide[key]) return null;
              const Icon = { userProvides: ClipboardList, dataScopeSummary: BookOpen, boundarySummary: ShieldCheck }[key];
              return (
                <Surface key={key} tone="plain" padding="sm" className="min-w-0 space-y-1.5 break-words">
                  <div className="flex items-center gap-1.5">
                    <Icon className="h-3.5 w-3.5 text-brand shrink-0" aria-hidden="true" />
                    <Text as="div" size="label" weight="medium" tone="muted">{preparationLabels[key]}</Text>
                  </div>
                  <Text as="p" size="label" className="whitespace-pre-wrap leading-relaxed">{guide[key]}</Text>
                </Surface>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function DossierSkillsAndDataTab({
  dossier,
  draftBoundKbIds,
  kbDirty,
  kbSaving,
  onToggleKb,
  onResetKbDefault,
  onSaveKbBinding,
  draftBoundConnectorIds,
  connectorDirty,
  connectorSaving,
  onToggleConnector,
  onResetConnectorDefault,
  onSaveConnectorBinding,
  onConnectTemplate,
}: {
  readonly dossier: AgentDossierDto;
  readonly draftBoundKbIds: readonly string[];
  readonly kbDirty: boolean;
  readonly kbSaving: boolean;
  readonly onToggleKb: (kbId: string, checked: boolean) => void;
  readonly onResetKbDefault: () => void;
  readonly onSaveKbBinding: () => void;
  readonly draftBoundConnectorIds: readonly string[] | null;
  readonly connectorDirty: boolean;
  readonly connectorSaving: boolean;
  readonly onToggleConnector: (connectorId: string, checked: boolean) => void;
  readonly onResetConnectorDefault: () => void;
  readonly onSaveConnectorBinding: () => void;
  readonly onConnectTemplate?: (template: DossierRecommendedTemplateDto) => void;
}) {
  const {
    nativeAbilities,
    skills,
    kbPolicySummary,
    canAdjustKbBinding,
    availableKbs,
    canAdjustConnectorBinding,
    tenantConnectors,
    personalConnectors,
    recommendedTemplates,
  } = dossier.tab2_skillsAndData;
  const draftSet = new Set(draftBoundKbIds);
  const draftConnSet = draftBoundConnectorIds === null ? null : new Set(draftBoundConnectorIds);
  const hasAnyExternal =
    tenantConnectors.length > 0 || personalConnectors.length > 0 || recommendedTemplates.length > 0;

  return (
    <div className="space-y-5">
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading level={4} size="section">开箱即用本领</Heading>
          <Tag tone="green">内置 · 开箱即用</Tag>
        </div>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {nativeAbilities.map((ability) => (
            <Surface key={ability.code} tone="plain" border="hairline" radius="md" padding="sm" className="space-y-1">
              <Text as="div" size="body" weight="medium">{ability.title}</Text>
              <Text as="p" size="label" tone="muted">{ability.summary}</Text>
            </Surface>
          ))}
        </div>
      </section>

      <Divider />

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Heading level={4} size="section">已掌握技能（{skills.length}）</Heading>
          <Text size="label" tone="muted">包含官方专业技能与归属该员工的门店私有技能</Text>
        </div>
        {skills.length === 0 ? (
          <Text size="body" tone="muted">暂无单独绑定的技能。</Text>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {skills.map((skill) => (
              <Surface key={skill.id} tone="plain" border="hairline" radius="md" padding="sm" className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Text size="body" weight="medium" truncate>{skill.title}</Text>
                  <div className="flex items-center gap-1 shrink-0">
                    <Tag tone="gray">{skill.categoryLabel}</Tag>
                    {skill.isPinned ? <Tag tone="blue">置顶</Tag> : null}
                  </div>
                </div>
                <Text as="p" size="label" tone="muted" className="line-clamp-2">{skill.summary}</Text>
              </Surface>
            ))}
          </div>
        )}
      </section>

      <Divider />

      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <BookOpen className="h-4 w-4 text-content-muted" aria-hidden="true" />
            <Heading level={4} size="section">参考知识库</Heading>
          </div>
          {canAdjustKbBinding ? (
            <div className="flex items-center gap-2">
              {draftBoundKbIds.length > 0 ? (
                <Button type="button" variant="ghost" size="sm" disabled={kbSaving} onClick={onResetKbDefault}>
                  恢复默认推荐
                </Button>
              ) : null}
              {kbDirty ? (
                <Button type="button" variant="primary" size="sm" loading={kbSaving} onClick={onSaveKbBinding}>
                  保存绑定
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <Text as="p" size="label" tone="muted">{kbPolicySummary}</Text>
        {!dossier.header.isOrchestrator ? (
          availableKbs.length === 0 ? (
            <Surface tone="subtle" radius="md" padding="sm">
              <Text size="label" tone="muted">企业暂无可用知识库，请先在知识库管理中创建资料库或挂载行业官方库。</Text>
            </Surface>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {availableKbs.map((kb) => {
                const checked = draftSet.has(kb.id);
                return (
                  <Surface key={kb.id} tone={checked ? 'selected' : 'plain'} border="hairline" radius="md" padding="sm">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        {canAdjustKbBinding ? (
                          <Checkbox
                            checked={checked}
                            aria-label={`绑定知识库 ${kb.name}`}
                            onCheckedChange={(v) => onToggleKb(kb.id, v === true)}
                          />
                        ) : null}
                        <div className="min-w-0 space-y-1">
                          <Text as="div" size="body" weight="medium" truncate>{kb.name}</Text>
                          <div className="flex flex-wrap items-center gap-1">
                            <Tag tone="gray">{kb.bizScopeLabel}</Tag>
                            {kb.storeName ? <Tag tone="gray">{kb.storeName}</Tag> : null}
                            {kb.scope === 'PLATFORM_SHARED' ? <Tag tone="blue">官方库</Tag> : null}
                            {draftBoundKbIds.length === 0 && kb.isRecommendedByPolicy ? (
                              <Tag tone="green">默认命中</Tag>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <Text size="label" tone="muted" mono className="shrink-0">{kb.docCount} 篇</Text>
                    </div>
                  </Surface>
                );
              })}
            </div>
          )
        ) : null}
      </section>

      <Divider />

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Link2 className="h-4 w-4 text-content-muted" aria-hidden="true" />
            <Heading level={4} size="section">外部工具装备</Heading>
          </div>
          {canAdjustConnectorBinding ? (
            <div className="flex items-center gap-2">
              {draftBoundConnectorIds !== null ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={connectorSaving}
                  onClick={onResetConnectorDefault}
                >
                  恢复默认推荐
                </Button>
              ) : null}
              {connectorDirty ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={connectorSaving}
                  onClick={onSaveConnectorBinding}
                >
                  保存装备
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {dossier.header.isOrchestrator ? (
          <Text as="p" size="label" tone="muted">
            AI 经营总管家默认统筹全企业已启用的外部工具，无需单独勾选。
          </Text>
        ) : null}

        {!hasAnyExternal ? (
          <Surface tone="subtle" radius="md" padding="sm">
            <Text size="label" tone="muted">
              已具备全套原生本领，按需可在连接器中心扩展外部系统。
            </Text>
          </Surface>
        ) : (
          <div className="space-y-3">
            {tenantConnectors.length > 0 ? (
              <div className="space-y-2">
                <Text as="div" size="label" tone="muted">团队共享已接入工具</Text>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {tenantConnectors.map((conn) => {
                    const checked = dossier.header.isOrchestrator
                      ? conn.status !== 'DISABLED'
                      : draftConnSet !== null
                        ? draftConnSet.has(conn.id)
                        : conn.isRecommendedByDefault;
                      const content = (
                        <>
                          {canAdjustConnectorBinding ? (
                            <Checkbox
                              checked={checked}
                              aria-label={`为该员工装备外部工具 ${conn.name}`}
                              onCheckedChange={(v) => onToggleConnector(conn.id, v === true)}
                            />
                          ) : null}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Text size="body" weight="medium" truncate>{conn.name}</Text>
                              {conn.templateName ? <Tag tone="gray">{conn.templateName}</Tag> : null}
                              <Tag tone={conn.status === 'READY' ? 'green' : conn.status === 'NEEDS_AUTH' ? 'yellow' : 'gray'}>
                                {conn.status === 'READY' ? '已连接' : conn.status === 'NEEDS_AUTH' ? '待配置' : '已停用'}
                              </Tag>
                              {!canAdjustConnectorBinding && checked ? <Tag tone="blue">已装备</Tag> : null}
                              {canAdjustConnectorBinding && draftBoundConnectorIds === null && conn.isRecommendedByDefault ? (
                                <Tag tone="green">默认推荐</Tag>
                              ) : null}
                            </div>
                            {conn.degradedHint ? (
                              <Text as="p" size="label" tone="muted">{conn.degradedHint}</Text>
                            ) : null}
                          </div>
                        </>
                      );
                      return (
                        <Surface
                          key={conn.id}
                          tone={checked && canAdjustConnectorBinding ? 'selected' : 'plain'}
                          border="hairline"
                          radius="md"
                          padding="sm"
                        >
                          {canAdjustConnectorBinding ? (
                            <label className="flex items-start gap-2 min-w-0 cursor-pointer">
                              {content}
                            </label>
                          ) : (
                            <div className="flex items-start gap-2 min-w-0">{content}</div>
                          )}
                        </Surface>
                      );
                  })}
                </div>
              </div>
            ) : null}

            {personalConnectors.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Text as="div" size="label" tone="muted">我的个人私有工具</Text>
                  <Tag tone="blue">仅你本人可用 · 自动生效</Tag>
                </div>
                <div className="flex flex-wrap gap-2">
                  {personalConnectors.map((conn) => (
                    <Surface key={conn.id} tone="plain" border="hairline" radius="md" padding="sm">
                      <div className="flex items-center gap-1.5">
                        <Text size="label" weight="medium">{conn.name}</Text>
                        <Tag tone={conn.status === 'READY' ? 'green' : 'gray'}>
                          {conn.status === 'READY' ? '已连接' : '待配置'}
                        </Tag>
                      </div>
                    </Surface>
                  ))}
                </div>
              </div>
            ) : null}

            {recommendedTemplates.length > 0 ? (
              <div className="space-y-2">
                <Text as="div" size="label" tone="muted">推荐扩展（未连接）</Text>
                <div className="space-y-2">
                  {recommendedTemplates.map((tpl) => (
                    <Surface key={tpl.templateCode} tone="plain" border="hairline" radius="md" padding="sm">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Text size="body" weight="medium">{tpl.name}</Text>
                            {tpl.isIndustryRecommended ? <Tag tone="blue">本行业推荐</Tag> : null}
                            {tpl.requiresUpgrade ? <Tag tone="gray">专业版及以上</Tag> : null}
                          </div>
                          <Text as="p" size="label" tone="muted">{tpl.description}</Text>
                        </div>
                        {onConnectTemplate ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => onConnectTemplate(tpl)}
                          >
                            {tpl.requiresUpgrade ? '查看升级' : '去连接'}
                          </Button>
                        ) : null}
                      </div>
                    </Surface>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}

export function DossierCollaborationTab({ dossier }: { readonly dossier: AgentDossierDto }) {
  const { summary, steps } = dossier.tab3_collaboration;
  return (
    <div className="space-y-4">
      <Text as="p" size="body" tone="muted">{summary}</Text>
      <ol className="ml-4 border-l border-dashed border-brand/30 pl-7">
        {steps.map(step => (
          <li key={step.stepOrder} className="relative flex items-center gap-3 border-b border-hairline py-4 last:border-0">
            <span className="absolute -left-11 flex size-8 items-center justify-center rounded-full bg-brand-subtle text-label font-semibold text-brand-action">
              {step.stepOrder}
            </span>
            <AgentAvatar roleCode={step.agentCode} size="md" />
            <div className="min-w-0 space-y-1">
              <Text size="label" tone="muted">{step.roleLabel}</Text>
              <Heading level={4} size="section">{step.agentName}</Heading>
              <Text as="p" size="body" tone="muted">{step.description}</Text>
            </div>
          </li>
        ))}
      </ol>
      {!steps.length && <Text as="p" size="body" tone="muted">总管家会根据任务安排协作。</Text>}
    </div>
  );
}

export function DossierPermissionsTab({
  dossier,
  onRevokeTrust,
  revokingTrustId,
}: {
  readonly dossier: AgentDossierDto;
  readonly onRevokeTrust?: (item: DossierProgressiveTrustItemDto) => void;
  readonly revokingTrustId?: string | null;
}) {
  const { billingNote, hitlBoundaries, progressiveTrustItems } = dossier.tab4_permissionsAndBilling;
  return (
    <div className="space-y-5">
      <Surface tone="subtle" radius="md" padding="md" className="flex items-start gap-2.5">
        <CheckCircle2 className="h-4 w-4 text-brand mt-0.5 shrink-0" aria-hidden="true" />
        <div className="space-y-0.5">
          <Text as="div" size="body" weight="medium">套餐编制与积分说明</Text>
          <Text as="p" size="label" tone="muted">{billingNote}</Text>
        </div>
      </Surface>

      <section className="space-y-2">
        <div className="flex items-center gap-1.5">
          <ShieldAlert className="h-4 w-4 text-content-muted" aria-hidden="true" />
          <Heading level={4} size="section">人工审批红线</Heading>
        </div>
        {hitlBoundaries.length === 0 ? (
          <Text as="p" size="label" tone="muted">
            遵循平台默认分级审批策略：高风险外发、改价与扣费动作均须您确认后执行。
          </Text>
        ) : (
          <div className="space-y-2">
            {hitlBoundaries.map((b) => (
              <Surface key={b.actionType} tone="plain" border="hairline" radius="md" padding="sm">
                <div className="flex items-center justify-between gap-2">
                  <Text size="body" weight="medium">{b.actionLabel}</Text>
                  <Tag tone={b.level === 'L3_STRONG_APPROVAL' ? 'red' : b.level === 'L2_INLINE_CONFIRM' ? 'yellow' : 'green'}>
                    {b.levelLabel}
                  </Tag>
                </div>
              </Surface>
            ))}
          </div>
        )}
      </section>

      <Divider />

      <section className="space-y-2">
        <Heading level={4} size="section">已开启的自动信任（渐进授权）</Heading>
        {progressiveTrustItems.length === 0 ? (
          <Text as="p" size="label" tone="muted">
            暂无升级为自动执行的动作，所有受控动作均按默认审批红线执行。
          </Text>
        ) : (
          <div className="space-y-2">
            {progressiveTrustItems.map((item) => (
              <Surface key={item.id} tone="plain" border="hairline" radius="md" padding="sm">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="body" weight="medium">{item.actionLabel}</Text>
                      {item.storeName ? <Tag tone="gray">{item.storeName}</Tag> : <Tag tone="gray">全企业</Tag>}
                    </div>
                    <Text as="p" size="label" tone="muted">
                      已连续审批通过 {item.consecutiveApprovedCount} 次，当前自动放行
                    </Text>
                  </div>
                  {item.canRevoke && onRevokeTrust ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={revokingTrustId === item.id}
                      onClick={() => onRevokeTrust(item)}
                    >
                      收回自动信任
                    </Button>
                  ) : null}
                </div>
              </Surface>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
