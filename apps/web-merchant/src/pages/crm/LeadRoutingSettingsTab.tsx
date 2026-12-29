import { ACTIVE_OFFICIAL_AI_AGENT_CATALOG } from '@lingshu/shared';
import { Button, FormField, SelectInput, Switch, Text, TextInput } from '@lingshu/ui';

export interface LeadRoutingSettingsTabProps {
  readonly autoHandoffEnabled: boolean;
  readonly defaultAgentCode: string;
  readonly highIntentSla: string;
  readonly normalSla: string;
  readonly updatedAt: string | null;
  readonly saving: boolean;
  readonly onAutoHandoffChange: (v: boolean) => void;
  readonly onDefaultAgentChange: (v: string) => void;
  readonly onHighIntentSlaChange: (v: string) => void;
  readonly onNormalSlaChange: (v: string) => void;
  readonly onSave: () => void;
}

export function LeadRoutingSettingsTab({
  autoHandoffEnabled,
  defaultAgentCode,
  highIntentSla,
  normalSla,
  updatedAt,
  saving,
  onAutoHandoffChange,
  onDefaultAgentChange,
  onHighIntentSlaChange,
  onNormalSlaChange,
  onSave,
}: LeadRoutingSettingsTabProps) {
  const agentOptions = [
    { value: '__NONE__', label: '暂不指定默认数字员工' },
    ...Object.entries(ACTIVE_OFFICIAL_AI_AGENT_CATALOG)
      .filter(([code]) => code !== 'orchestrator')
      .map(([code, meta]) => ({ value: code, label: meta.name })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <Text size="body" weight="medium" as="div">新线索入池后自动派发数字员工承接</Text>
          <Text size="label" tone="muted" as="div">
            开启后，外部渠道新进线索将自动唤醒默认数字员工生成首响破冰建议
          </Text>
        </div>
        <Switch
          checked={autoHandoffEnabled}
          aria-label="新线索入池后自动派发数字员工承接"
          onCheckedChange={onAutoHandoffChange}
        />
      </div>

      <FormField label="默认承接数字员工">
        {(ctrl) => (
          <SelectInput
            id={ctrl.id}
            value={defaultAgentCode || '__NONE__'}
            onValueChange={(v) => onDefaultAgentChange(v === '__NONE__' ? '' : v)}
            options={agentOptions}
          />
        )}
      </FormField>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField label="A 级高意向未跟进提醒（分钟）">
          {(ctrl) => (
            <TextInput
              {...ctrl}
              name="highIntentSla"
              inputMode="numeric"
              autoComplete="off"
              value={highIntentSla}
              onChange={(e) => onHighIntentSlaChange(e.target.value)}
            />
          )}
        </FormField>
        <FormField label="B/C 级新线索未跟进提醒（分钟）">
          {(ctrl) => (
            <TextInput
              {...ctrl}
              name="normalSla"
              inputMode="numeric"
              autoComplete="off"
              value={normalSla}
              onChange={(e) => onNormalSlaChange(e.target.value)}
            />
          )}
        </FormField>
      </div>

      {updatedAt ? (
        <Text size="label" tone="muted">
          最近更新：{new Date(updatedAt).toLocaleString('zh-CN')}
        </Text>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" variant="primary" loading={saving} onClick={onSave}>
          保存设置
        </Button>
      </div>
    </div>
  );
}
