import type {
  ConnectorTemplateInstantiateResultDto,
  ConnectorTemplateTestResultDto,
  OfficialConnectorTemplateSpec,
} from '@lingshu/shared';
import {
  AssetIcon,
  Button,
  FormField,
  InlineCallout,
  Modal,
  RadioGroup,
  Surface,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { merchantCapabilityApi } from '../../api/capability-api';

export interface ConnectorTemplateConfigModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly template: OfficialConnectorTemplateSpec | null;
  readonly canManageTeam: boolean;
  readonly bindAgentCode?: string;
  readonly bindAgentName?: string;
  readonly onCreated?: (result: ConnectorTemplateInstantiateResultDto) => void;
}

/** 官方轻量连接器模板一键配置居中弹窗（严禁抽屉、零原生控件、遵循 U4 仅写布局类） */
export function ConnectorTemplateConfigModal({
  open,
  onOpenChange,
  template,
  canManageTeam,
  bindAgentCode,
  bindAgentName,
  onCreated,
}: ConnectorTemplateConfigModalProps) {
  const [name, setName] = useState('');
  const [ownerScope, setOwnerScope] = useState<'TENANT' | 'USER'>('TENANT');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ConnectorTemplateTestResultDto | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !template) return;
    setName(template.name);
    setOwnerScope(canManageTeam ? 'TENANT' : 'USER');
    const defaults: Record<string, string> = {};
    for (const f of template.fields) {
      defaults[f.key] = f.defaultValue ?? '';
    }
    setFields(defaults);
    setRevealedSecrets({});
    setTestResult(null);
    setSubmitError(null);
  }, [open, template, canManageTeam]);

  if (!template) return null;

  const updateField = (key: string, val: string) => {
    setFields((prev) => ({ ...prev, [key]: val }));
    setTestResult(null);
    setSubmitError(null);
  };

  const buildPayloadFields = () => {
    const plainFields: Record<string, string> = {};
    let secret: string | undefined;
    for (const f of template.fields) {
      const val = (fields[f.key] ?? '').trim();
      if (f.kind === 'secret') {
        if (val) secret = val;
      } else {
        plainFields[f.key] = val;
      }
    }
    return { plainFields, secret };
  };

  const validateRequired = (): string | null => {
    if (!name.trim()) return '请输入实例名称';
    for (const f of template.fields) {
      if (f.required && !(fields[f.key] ?? '').trim()) {
        return `请填写${f.label}`;
      }
    }
    return null;
  };

  const handleTest = async () => {
    const errMsg = validateRequired();
    if (errMsg) {
      setSubmitError(errMsg);
      return;
    }
    setTesting(true);
    setSubmitError(null);
    setTestResult(null);
    try {
      const { plainFields, secret } = buildPayloadFields();
      const res = await merchantCapabilityApi.testTemplateConnection(template.templateCode, {
        fields: plainFields,
        secret,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        mode: template.testMode,
        durationMs: 0,
        message: err instanceof Error ? err.message : '连接测试未通过，请检查地址或密钥后重试。',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async () => {
    const errMsg = validateRequired();
    if (errMsg) {
      setSubmitError(errMsg);
      return;
    }
    setSaving(true);
    setSubmitError(null);
    try {
      const { plainFields, secret } = buildPayloadFields();
      const res = await merchantCapabilityApi.instantiateTemplate(template.templateCode, {
        name: name.trim(),
        ownerScope: canManageTeam ? ownerScope : 'USER',
        fields: plainFields,
        secret,
        ...(bindAgentCode ? { bindAgentCode } : {}),
      });
      if (res.equipNotice) {
        toast.info(res.equipNotice);
      } else if (res.autoEquipped && bindAgentName) {
        toast.success(`已启用「${res.connector.name}」并自动装备给${bindAgentName}`);
      } else {
        toast.success(`已启用「${res.connector.name}」`);
      }
      onOpenChange(false);
      onCreated?.(res);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '保存连接器失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={`配置「${template.name}」`}
      description={template.description}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="secondary"
            loading={testing}
            disabled={saving}
            onClick={() => void handleTest()}
          >
            测试连通性
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={saving}
              disabled={testing}
              onClick={() => void handleSubmit()}
            >
              保存并启用
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <Surface tone="subtle" radius="md" padding="sm">
          <div className="flex items-center gap-2.5">
            <AssetIcon value={template.icon} fallback="plug" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Text size="body" weight="medium">{template.name}</Text>
                <Tag tone="gray">{template.tierLabel}</Tag>
              </div>
              <Text as="p" size="label" tone="muted">{template.testModeDescription}</Text>
            </div>
          </div>
        </Surface>

        <FormField
          id="tpl-instance-name"
          label="实例名称 *"
          description="同一模板可创建多个不同用途的独立实例（如“销售线索群”“店长日报群”）"
        >
          {(control) => (
            <TextInput
              {...control}
              name="instanceName"
              autoComplete="off"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSubmitError(null);
              }}
              placeholder={`例如：门店${template.name}…`}
            />
          )}
        </FormField>

        <FormField
          label="可见范围"
          description={
            canManageTeam
              ? '团队共享可供全店数字员工按装备调用；仅我可用仅在你本人对话时生效'
              : '团队共享连接器需由老板或店长配置，当前将创建为仅你本人可用的个人工具'
          }
        >
          {() => (
            <RadioGroup
              aria-label="连接器可见范围"
              orientation="horizontal"
              value={canManageTeam ? ownerScope : 'USER'}
              onValueChange={(v) => setOwnerScope(v === 'TENANT' ? 'TENANT' : 'USER')}
              options={[
                { value: 'TENANT', label: '团队共享', disabled: !canManageTeam },
                { value: 'USER', label: '仅我可用（个人私有）' },
              ]}
            />
          )}
        </FormField>

        {template.fields.map((field) => {
          const isSecret = field.kind === 'secret';
          const isRevealed = Boolean(revealedSecrets[field.key]);
          const inputId = `tpl-field-${field.key}`;
          return (
            <FormField
              key={field.key}
              id={inputId}
              label={field.required ? `${field.label} *` : field.label}
              description={field.helperText}
            >
              {(control) => (
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <TextInput
                      {...control}
                      name={field.key}
                      type={isSecret && !isRevealed ? 'password' : field.kind === 'url' ? 'url' : 'text'}
                      autoComplete={isSecret ? 'new-password' : 'off'}
                      spellCheck={false}
                      value={fields[field.key] ?? ''}
                      onChange={(e) => updateField(field.key, e.target.value)}
                      placeholder={field.placeholder}
                    />
                  </div>
                  {isSecret ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={isRevealed ? `隐藏${field.label}` : `显示${field.label}`}
                      onClick={() =>
                        setRevealedSecrets((prev) => ({ ...prev, [field.key]: !prev[field.key] }))
                      }
                    >
                      {isRevealed ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </Button>
                  ) : null}
                </div>
              )}
            </FormField>
          );
        })}

        {testResult ? (
          <InlineCallout tone={testResult.ok ? 'success' : 'error'}>
            {testResult.message}
          </InlineCallout>
        ) : null}

        {submitError ? <InlineCallout tone="error">{submitError}</InlineCallout> : null}
      </div>
    </Modal>
  );
}
