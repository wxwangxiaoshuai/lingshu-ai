import { useEffect, useState } from 'react';
import {
  COMPLIANCE_CHANNEL_LABELS,
  COMPLIANCE_CHANNELS,
  PLATFORM_COMPLIANCE_DICT_LAYERS,
  PLATFORM_DICT_LAYER_LABELS,
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  type ComplianceChannel,
  type PlatformComplianceDictLayer,
  type TenantIndustry,
} from '@lingshu/shared';
import {
  Button,
  FormField,
  Modal,
  SelectInput,
  Switch,
  TextInput,
  Textarea,
  toast,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import {
  adminComplianceApi,
  type ComplianceDictionaryDto,
} from '../../api/compliance-api';

const LAYER_OPTIONS = PLATFORM_COMPLIANCE_DICT_LAYERS.map((v) => ({
  value: v,
  label: PLATFORM_DICT_LAYER_LABELS[v],
}));

const CHANNEL_OPTIONS = COMPLIANCE_CHANNELS.map((v) => ({
  value: v,
  label: COMPLIANCE_CHANNEL_LABELS[v],
}));

const INDUSTRY_OPTIONS = [
  { value: '__none__', label: '不限行业' },
  ...TENANT_INDUSTRIES.map((v) => ({ value: v, label: TENANT_INDUSTRY_LABELS[v] })),
];

const CODE_REGEX = /^[a-z0-9_:-]+$/i;

export interface PlatformDictModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editing: ComplianceDictionaryDto | null;
  readonly onSaved: (saved: ComplianceDictionaryDto) => Promise<void>;
}

export function PlatformDictModal({
  open,
  onOpenChange,
  editing,
  onSaved,
}: PlatformDictModalProps) {
  const isEdit = Boolean(editing);
  const [layer, setLayer] = useState<PlatformComplianceDictLayer>('PLATFORM_BASE');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState<string>('__none__');
  const [channel, setChannel] = useState<ComplianceChannel>('GENERAL');
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<{ code?: string; name?: string }>({});

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (editing) {
      setLayer(editing.layer as PlatformComplianceDictLayer);
      setCode(editing.code);
      setName(editing.name);
      setIndustry(editing.industry ?? '__none__');
      setChannel(editing.channel);
      setDescription(editing.description ?? '');
      setIsActive(editing.isActive);
    } else {
      setLayer('PLATFORM_BASE');
      setCode('');
      setName('');
      setIndustry('__none__');
      setChannel('GENERAL');
      setDescription('');
      setIsActive(true);
    }
  }, [open, editing]);

  const handleSubmit = async () => {
    const nextErrors: { code?: string; name?: string } = {};
    const trimmedCode = code.trim();
    const trimmedName = name.trim();
    if (!isEdit) {
      if (trimmedCode.length < 2 || trimmedCode.length > 64 || !CODE_REGEX.test(trimmedCode)) {
        nextErrors.code = '词库编码须为 2–64 位字母、数字、下划线、连字符或冒号';
      }
    }
    if (trimmedName.length < 1 || trimmedName.length > 100) {
      nextErrors.name = '请输入 1–100 字的词库名称';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      const industryVal: TenantIndustry | null =
        industry === '__none__' ? null : (industry as TenantIndustry);
      const saved = editing
        ? await adminComplianceApi.updateDictionary(editing.id, {
            name: trimmedName,
            industry: industryVal,
            channel,
            description: description.trim() || null,
            isActive,
          })
        : await adminComplianceApi.createDictionary({
            layer,
            code: trimmedCode,
            name: trimmedName,
            industry: industryVal,
            channel,
            description: description.trim() || undefined,
            isActive,
          });
      toast.success(isEdit ? '词库已更新并热刷新' : '词库已创建并热刷新');
      onOpenChange(false);
      await onSaved(saved);
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={isEdit ? '编辑平台词库' : '新建平台词库'}
      description="平台词库变更后会自动递增版本号，全平台合规引擎实时热生效。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isEdit ? '保存修改' : '创建词库'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="词库层级">
            {(c) => (
              <SelectInput
                id={c.id}
                aria-label="词库层级"
                disabled={isEdit}
                value={layer}
                onValueChange={(v) => setLayer(v as PlatformComplianceDictLayer)}
                options={LAYER_OPTIONS}
              />
            )}
          </FormField>

          <FormField label="词库编码" error={errors.code}>
            {(c) => (
              <TextInput
                {...c}
                disabled={isEdit}
                autoComplete="off"
                spellCheck={false}
                placeholder="例如：base_ad_law"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            )}
          </FormField>
        </div>

        <FormField label="词库名称" error={errors.name}>
          {(c) => (
            <TextInput
              {...c}
              placeholder="例如：广告法极限词基础库"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="适用行业">
            {(c) => (
              <SelectInput
                id={c.id}
                aria-label="适用行业"
                value={industry}
                onValueChange={setIndustry}
                options={INDUSTRY_OPTIONS}
              />
            )}
          </FormField>

          <FormField label="适用渠道">
            {(c) => (
              <SelectInput
                id={c.id}
                aria-label="适用渠道"
                value={channel}
                onValueChange={(v) => setChannel(v as ComplianceChannel)}
                options={CHANNEL_OPTIONS}
              />
            )}
          </FormField>
        </div>

        <FormField label="词库说明（可选）">
          {(c) => (
            <Textarea
              {...c}
              rows={2}
              placeholder="说明该词库的法规来源与维护口径"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </FormField>

        <Switch
          checked={isActive}
          onCheckedChange={setIsActive}
          label="启用该词库（停用后不参与全域拦截）"
        />
      </div>
    </Modal>
  );
}
