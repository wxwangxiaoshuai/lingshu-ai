import {
  BUILTIN_LEAD_SOURCE_CHANNELS,
  LEAD_ATTRIBUTION_RULE_TYPE_LABELS,
  LEAD_ATTRIBUTION_RULE_TYPES,
  type LeadAttributionRuleType,
} from '@lingshu/shared';
import { Button, FormField, Heading, SelectInput, Surface, TextInput } from '@lingshu/ui';

export interface LeadRuleFormValues {
  readonly name: string;
  readonly ruleType: LeadAttributionRuleType;
  readonly matchValue: string;
  readonly targetChannel: string;
}

export interface LeadRuleFormProps {
  readonly mode: 'create' | 'edit';
  readonly values: LeadRuleFormValues;
  readonly busy: boolean;
  readonly onChange: (patch: Partial<LeadRuleFormValues>) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}

export function LeadRuleForm({
  mode,
  values,
  busy,
  onChange,
  onSubmit,
  onCancel,
}: LeadRuleFormProps) {
  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="md" className="space-y-3">
      <Heading level={4} size="section">{mode === 'create' ? '新增归因规则' : '编辑归因规则'}</Heading>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField label="规则名称">
          {(ctrl) => (
            <TextInput
              {...ctrl}
              name="ruleName"
              autoComplete="off"
              value={values.name}
              onChange={(e) => onChange({ name: e.target.value })}
              placeholder="如 春季种植牙推广页…"
            />
          )}
        </FormField>
        <FormField label="识别方式">
          {(ctrl) => (
            <SelectInput
              id={ctrl.id}
              value={values.ruleType}
              onValueChange={(v) => onChange({ ruleType: v as LeadAttributionRuleType })}
              options={LEAD_ATTRIBUTION_RULE_TYPES.map((t) => ({
                value: t,
                label: LEAD_ATTRIBUTION_RULE_TYPE_LABELS[t],
              }))}
            />
          )}
        </FormField>
        <FormField label="识别标识（链接参数 / 活码 / 暗号词）">
          {(ctrl) => (
            <TextInput
              {...ctrl}
              name="matchValue"
              spellCheck={false}
              autoComplete="off"
              value={values.matchValue}
              onChange={(e) => onChange({ matchValue: e.target.value })}
              placeholder="如 geo_spring_01 或暗号词…"
            />
          )}
        </FormField>
        <FormField label="归属来源渠道">
          {(ctrl) => (
            <SelectInput
              id={ctrl.id}
              value={values.targetChannel}
              onValueChange={(v) => onChange({ targetChannel: v })}
              options={Object.entries(BUILTIN_LEAD_SOURCE_CHANNELS).map(([value, label]) => ({
                value,
                label,
              }))}
            />
          )}
        </FormField>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>取消</Button>
        <Button variant="primary" size="sm" loading={busy} onClick={onSubmit}>
          {mode === 'create' ? '保存规则' : '更新规则'}
        </Button>
      </div>
    </Surface>
  );
}
