import { useEffect, useState } from 'react';
import type { LeadAttributionRuleDto, LeadRoutingConfigDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Modal,
  PageSkeleton,
  StatusBadge,
  Surface,
  Switch,
  Text,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { Plus } from 'lucide-react';
import { LeadRoutingSettingsTab } from './LeadRoutingSettingsTab';
import { LeadRuleForm, type LeadRuleFormValues } from './LeadRuleForm';
import { merchantLeadApi } from './lead-api';

interface LeadSettingsModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

const EMPTY_RULE_FORM: LeadRuleFormValues = {
  name: '',
  ruleType: 'PAGE_PARAM',
  matchValue: '',
  targetChannel: 'GEO_PAGE',
};

export function LeadSettingsModal({ open, onClose }: LeadSettingsModalProps) {
  const [tab, setTab] = useState<'rules' | 'routing'>('rules');
  const [loading, setLoading] = useState(false);
  const [rules, setRules] = useState<readonly LeadAttributionRuleDto[]>([]);
  const [routing, setRouting] = useState<LeadRoutingConfigDto | null>(null);

  const [formMode, setFormMode] = useState<'closed' | 'create' | 'edit'>('closed');
  const [editingRuleId, setEditingRuleId] = useState<LeadAttributionRuleDto['id'] | null>(null);
  const [formValues, setFormValues] = useState<LeadRuleFormValues>(EMPTY_RULE_FORM);
  const [savingRule, setSavingRule] = useState(false);
  const [deletingRule, setDeletingRule] = useState<LeadAttributionRuleDto | null>(null);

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
      toast.error(err instanceof Error ? err.message : '加载归因与承接配置失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      setFormMode('closed');
      setEditingRuleId(null);
      void loadAll();
    }
  }, [open]);

  function openCreateForm() {
    setFormValues(EMPTY_RULE_FORM);
    setEditingRuleId(null);
    setFormMode('create');
  }

  function openEditForm(rule: LeadAttributionRuleDto) {
    setFormValues({
      name: rule.name,
      ruleType: rule.ruleType,
      matchValue: rule.matchValue,
      targetChannel: rule.targetChannel,
    });
    setEditingRuleId(rule.id);
    setFormMode('edit');
  }

  async function handleSubmitRule() {
    if (!formValues.name.trim() || !formValues.matchValue.trim()) {
      toast.error('请填写规则名称与识别标识');
      return;
    }
    setSavingRule(true);
    try {
      if (formMode === 'edit' && editingRuleId) {
        await merchantLeadApi.updateAttributionRule(editingRuleId, {
          name: formValues.name.trim(),
          ruleType: formValues.ruleType,
          matchValue: formValues.matchValue.trim(),
          targetChannel: formValues.targetChannel,
        });
        toast.success('归因规则已更新');
      } else {
        await merchantLeadApi.createAttributionRule({
          name: formValues.name.trim(),
          ruleType: formValues.ruleType,
          matchValue: formValues.matchValue.trim(),
          targetChannel: formValues.targetChannel,
          isEnabled: true,
        });
        toast.success('归因规则已创建');
      }
      setFormMode('closed');
      setEditingRuleId(null);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存归因规则失败');
    } finally {
      setSavingRule(false);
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
      toast.success('自动承接与防漏单提醒设置已保存');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSavingRouting(false);
    }
  }

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title="归因与承接设置"
        size="lg"
        viewport="stable"
      >
        <div className="space-y-4">
          <UnderlineTabs
            ariaLabel="归因与承接设置切换"
            value={tab}
            onChange={(v) => setTab(v as 'rules' | 'routing')}
            items={[
              { value: 'rules', label: '获客来源识别规则' },
              { value: 'routing', label: '数字员工自动承接与超时提醒' },
            ]}
          />

          {loading ? (
            <PageSkeleton variant="detail" />
          ) : tab === 'rules' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="label" tone="muted">
                  配置推广链接参数、活码或暗号词后，系统将自动识别新客来自哪个渠道。
                </Text>
                {formMode === 'closed' ? (
                  <Button variant="primary" size="sm" onClick={openCreateForm}>
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    新增规则
                  </Button>
                ) : null}
              </div>

              {formMode !== 'closed' ? (
                <LeadRuleForm
                  mode={formMode}
                  values={formValues}
                  busy={savingRule}
                  onChange={(patch) => setFormValues((prev) => ({ ...prev, ...patch }))}
                  onSubmit={() => void handleSubmitRule()}
                  onCancel={() => {
                    setFormMode('closed');
                    setEditingRuleId(null);
                  }}
                />
              ) : null}

              <div className="space-y-2">
                {rules.length === 0 ? (
                  <Text size="label" tone="muted">暂未配置来源识别规则</Text>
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
                        <Text size="label" tone="muted" mono>识别标识：{r.matchValue}</Text>
                      </div>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={r.isEnabled}
                          aria-label={`启停规则 ${r.name}`}
                          onCheckedChange={(checked) => void handleToggleRule(r, checked)}
                        />
                        <Button variant="text" size="sm" onClick={() => openEditForm(r)}>
                          编辑
                        </Button>
                        <Button variant="danger-outline" size="sm" onClick={() => setDeletingRule(r)}>
                          删除
                        </Button>
                      </div>
                    </Surface>
                  ))
                )}
              </div>
            </div>
          ) : (
            <LeadRoutingSettingsTab
              autoHandoffEnabled={autoHandoffEnabled}
              defaultAgentCode={defaultAgentCode}
              highIntentSla={highIntentSla}
              normalSla={normalSla}
              updatedAt={routing?.updatedAt ?? null}
              saving={savingRouting}
              onAutoHandoffChange={setAutoHandoffEnabled}
              onDefaultAgentChange={setDefaultAgentCode}
              onHighIntentSlaChange={setHighIntentSla}
              onNormalSlaChange={setNormalSla}
              onSave={() => void handleSaveRouting()}
            />
          )}
        </div>
      </Modal>

      <AlertDialog
        open={Boolean(deletingRule)}
        onOpenChange={(next) => {
          if (!next) setDeletingRule(null);
        }}
        title="确认删除来源识别规则"
        description={`删除规则「${deletingRule?.name ?? ''}」后，后续新线索将不再按该标识自动归属，历史线索不受影响。`}
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleConfirmDeleteRule()}
      />
    </>
  );
}
