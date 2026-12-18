import { useEffect, useState } from 'react';
import {
  BUILTIN_LEAD_SOURCE_CHANNELS,
  LEAD_ATTRIBUTION_RULE_TYPE_LABELS,
  LEAD_ATTRIBUTION_RULE_TYPES,
  OFFICIAL_AI_AGENT_CATALOG,
  type LeadAttributionRuleDto,
  type LeadAttributionRuleType,
  type LeadRoutingConfigDto,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  FormField,
  Heading,
  Modal,
  PageSkeleton,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Text,
  TextInput,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { Trash2 } from 'lucide-react';
import { merchantLeadApi } from './lead-api';

interface LeadSettingsModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function LeadSettingsModal({ open, onClose }: LeadSettingsModalProps) {
  const [tab, setTab] = useState<'rules' | 'routing'>('rules');
  const [loading, setLoading] = useState(false);
  const [rules, setRules] = useState<readonly LeadAttributionRuleDto[]>([]);
  const [routing, setRouting] = useState<LeadRoutingConfigDto | null>(null);

  // 新建归因规则表单
  const [ruleName, setRuleName] = useState('');
  const [ruleType, setRuleType] = useState<LeadAttributionRuleType>('PAGE_PARAM');
  const [matchValue, setMatchValue] = useState('');
  const [targetChannel, setTargetChannel] = useState('GEO_PAGE');
  const [creatingRule, setCreatingRule] = useState(false);
  const [deletingRule, setDeletingRule] = useState<LeadAttributionRuleDto | null>(null);

  // 路由与 SLA 配置状态
  const [autoHandoffEnabled, setAutoHandoffEnabled] = useState(true);
  const [defaultAgentCode, setDefaultAgentCode] = useState('');
  const [highIntentSla, setHighIntentSla] = useState('15');
  const [normalSla, setNormalSla] = useState('120');
  const [savingRouting, setSavingRouting] = useState(false);

  async function loadAll() {
    setLoading(true);
    try {
      const [rulesRes, cfgRes] = await Promise.all([
        merchantLeadApi.listAttributionRules(),
        merchantLeadApi.getRoutingConfig(),
      ]);
      setRules(rulesRes.items);
      setRouting(cfgRes);
      setAutoHandoffEnabled(cfgRes.autoHandoffEnabled);
      setDefaultAgentCode(cfgRes.defaultAgentCode ?? '');
      setHighIntentSla(String(cfgRes.highIntentSlaMinutes));
      setNormalSla(String(cfgRes.normalSlaMinutes));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载归因与交接配置失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) void loadAll();
  }, [open]);

  async function handleCreateRule() {
    if (!ruleName.trim() || !matchValue.trim()) {
      toast.error('请填写规则名称与匹配值');
      return;
    }
    setCreatingRule(true);
    try {
      await merchantLeadApi.createAttributionRule({
        name: ruleName.trim(),
        ruleType,
        matchValue: matchValue.trim(),
        targetChannel,
        isEnabled: true,
      });
      setRuleName('');
      setMatchValue('');
      toast.success('归因规则已创建');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建归因规则失败');
    } finally {
      setCreatingRule(false);
    }
  }

  async function handleToggleRule(rule: LeadAttributionRuleDto, isEnabled: boolean) {
    try {
      await merchantLeadApi.updateAttributionRule(rule.id, { isEnabled });
      setRules((prev) => prev.map((item) => (item.id === rule.id ? { ...item, isEnabled } : item)));
      toast.success(isEnabled ? `已启用规则「${rule.name}」` : `已停用规则「${rule.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换规则状态失败');
    }
  }

  async function handleConfirmDeleteRule() {
    if (!deletingRule) return;
    try {
      await merchantLeadApi.deleteAttributionRule(deletingRule.id);
      toast.success('归因规则已删除');
      setDeletingRule(null);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除规则失败');
    }
  }

  async function handleSaveRouting() {
    setSavingRouting(true);
    try {
      await merchantLeadApi.upsertRoutingConfig({
        autoHandoffEnabled,
        defaultAgentCode: defaultAgentCode || null,
        highIntentSlaMinutes: Math.max(5, Number(highIntentSla) || 15),
        normalSlaMinutes: Math.max(10, Number(normalSla) || 120),
      });
      toast.success('自动交接与防漏单 SLA 配置已保存');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存配置失败');
    } finally {
      setSavingRouting(false);
    }
  }

  const agentOptions = [
    { value: '__NONE__', label: '暂不指定默认数字员工' },
    ...Object.entries(OFFICIAL_AI_AGENT_CATALOG)
      .filter(([code]) => code !== 'orchestrator')
      .map(([code, meta]) => ({ value: code, label: meta.name })),
  ];

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title="归因与交接设置"
        size="lg"
        viewport="stable"
      >
        <div className="space-y-4">
          <UnderlineTabs
            ariaLabel="归因与交接设置切换"
            value={tab}
            onChange={(v) => setTab(v as 'rules' | 'routing')}
            items={[
              { value: 'rules', label: '活码与暗号归因规则' },
              { value: 'routing', label: '自动交接路由与防漏单 SLA' },
            ]}
          />

          {loading ? (
            <PageSkeleton variant="detail" />
          ) : tab === 'rules' ? (
            <div className="space-y-4">
              <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
                <Heading level={4} size="section">新增归因规则</Heading>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField label="规则名称">
                    {(ctrl) => (
                      <TextInput
                        {...ctrl}
                        name="ruleName"
                        autoComplete="off"
                        value={ruleName}
                        onChange={(e) => setRuleName(e.target.value)}
                        placeholder="如 豆包春季种植牙页…"
                      />
                    )}
                  </FormField>
                  <FormField label="规则类型">
                    {(ctrl) => (
                      <SelectInput
                        id={ctrl.id}
                        value={ruleType}
                        onValueChange={(v) => setRuleType(v as LeadAttributionRuleType)}
                        options={LEAD_ATTRIBUTION_RULE_TYPES.map((t) => ({
                          value: t,
                          label: LEAD_ATTRIBUTION_RULE_TYPE_LABELS[t],
                        }))}
                      />
                    )}
                  </FormField>
                  <FormField label="匹配值（参数值/活码/暗号词）">
                    {(ctrl) => (
                      <TextInput
                        {...ctrl}
                        name="matchValue"
                        spellCheck={false}
                        autoComplete="off"
                        value={matchValue}
                        onChange={(e) => setMatchValue(e.target.value)}
                        placeholder="如 geo_spring_01…"
                      />
                    )}
                  </FormField>
                  <FormField label="映射来源渠道">
                    {(ctrl) => (
                      <SelectInput
                        id={ctrl.id}
                        value={targetChannel}
                        onValueChange={setTargetChannel}
                        options={Object.entries(BUILTIN_LEAD_SOURCE_CHANNELS).map(([value, label]) => ({
                          value,
                          label,
                        }))}
                      />
                    )}
                  </FormField>
                </div>
                <div className="flex justify-end">
                  <Button variant="primary" size="sm" loading={creatingRule} onClick={() => void handleCreateRule()}>
                    添加规则
                  </Button>
                </div>
              </Surface>

              <div className="space-y-2">
                {rules.length === 0 ? (
                  <Text size="label" tone="muted">暂未配置归因规则</Text>
                ) : (
                  rules.map((r) => (
                    <Surface
                      key={r.id}
                      tone="plain"
                      border="hairline"
                      radius="sm"
                      padding="sm"
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Text size="body" weight="medium">{r.name}</Text>
                          <StatusBadge tone="blue">{r.ruleTypeLabel}</StatusBadge>
                          <StatusBadge tone="gray">{r.targetChannelLabel}</StatusBadge>
                        </div>
                        <Text size="label" tone="muted" mono>匹配值：{r.matchValue}</Text>
                      </div>
                      <div className="flex items-center gap-3">
                        <Switch
                          checked={r.isEnabled}
                          aria-label={`启停规则 ${r.name}`}
                          onCheckedChange={(checked) => void handleToggleRule(r, checked)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`删除规则 ${r.name}`}
                          onClick={() => setDeletingRule(r)}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </Surface>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <Text size="body" weight="medium" as="div">新线索入池自动触发跨 Agent 交接</Text>
                  <Text size="label" tone="muted" as="div">
                    开启后，外部获客入池的新线索将自动唤醒默认数字员工准备首响破冰
                  </Text>
                </div>
                <Switch
                  checked={autoHandoffEnabled}
                  aria-label="新线索入池自动触发跨 Agent 交接"
                  onCheckedChange={setAutoHandoffEnabled}
                />
              </div>

              <FormField label="默认承接数字员工">
                {(ctrl) => (
                  <SelectInput
                    id={ctrl.id}
                    value={defaultAgentCode || '__NONE__'}
                    onValueChange={(v) => setDefaultAgentCode(v === '__NONE__' ? '' : v)}
                    options={agentOptions}
                  />
                )}
              </FormField>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="A 级高意向未首响超时提醒（分钟）">
                  {(ctrl) => (
                    <TextInput
                      {...ctrl}
                      name="highIntentSla"
                      inputMode="numeric"
                      autoComplete="off"
                      value={highIntentSla}
                      onChange={(e) => setHighIntentSla(e.target.value)}
                    />
                  )}
                </FormField>
                <FormField label="B/C 级新线索未首响超时提醒（分钟）">
                  {(ctrl) => (
                    <TextInput
                      {...ctrl}
                      name="normalSla"
                      inputMode="numeric"
                      autoComplete="off"
                      value={normalSla}
                      onChange={(e) => setNormalSla(e.target.value)}
                    />
                  )}
                </FormField>
              </div>

              {routing?.updatedAt ? (
                <Text size="label" tone="muted">
                  最近更新：{new Date(routing.updatedAt).toLocaleString('zh-CN')}
                </Text>
              ) : null}

              <div className="flex justify-end">
                <Button variant="primary" loading={savingRouting} onClick={() => void handleSaveRouting()}>
                  保存设置
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <AlertDialog
        open={Boolean(deletingRule)}
        onOpenChange={(next) => {
          if (!next) setDeletingRule(null);
        }}
        title="确认删除归因规则"
        description={`删除规则「${deletingRule?.name ?? ''}」后，后续新入池线索将不再按该匹配值自动归因，已落盘历史线索不受影响。`}
        confirmLabel="确认删除规则"
        tone="danger"
        onConfirm={() => void handleConfirmDeleteRule()}
      />
    </>
  );
}
