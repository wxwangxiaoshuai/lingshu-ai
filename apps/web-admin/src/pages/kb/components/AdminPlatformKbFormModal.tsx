import { useEffect, useState } from 'react';
import {
  KB_BIZ_SCOPE_CATEGORIES,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  type KbBizScopeCategory,
  type KbStatus,
  type TenantIndustry,
} from '@lingshu/shared';
import { KB_PLATFORM_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import {
  AlertDialog,
  AssetIconPicker,
  Button,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminKbApi, type AdminPlatformKbDto } from '../../../api/kb-api';

interface AdminPlatformKbFormModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingKb: AdminPlatformKbDto | null;
  readonly onSaved: (saved: AdminPlatformKbDto, isEdit: boolean) => void;
}

const ALL_INDUSTRY_VALUE = '__ALL__';

/** 管理端新建 / 编辑平台官方行业库弹窗（所属行业 + 业务分类双下拉正交配置） */
export function AdminPlatformKbFormModal(props: AdminPlatformKbFormModalProps) {
  const [icon, setIcon] = useState('book');
  const [iconBusy, setIconBusy] = useState(false);
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState<string>(ALL_INDUSTRY_VALUE);
  const [bizScope, setBizScope] = useState<KbBizScopeCategory>('general');
  const [desc, setDesc] = useState('');
  const [status, setStatus] = useState<KbStatus>('ACTIVE');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveRefsSummary, setArchiveRefsSummary] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setFormError('');
    setArchiveConfirmOpen(false);
    setArchiveRefsSummary(null);
    setIcon(props.editingKb?.icon ?? 'book');
    setIconBusy(false);
    setName(props.editingKb?.name ?? '');
    setIndustry(props.editingKb?.industry ?? ALL_INDUSTRY_VALUE);
    setBizScope(props.editingKb?.bizScope ?? 'general');
    setDesc(props.editingKb?.description ?? '');
    setStatus(props.editingKb?.status ?? 'ACTIVE');
  }, [props.open, props.editingKb]);

  const executeSave = async () => {
    setSaving(true);
    setFormError('');
    const resolvedIndustry: TenantIndustry | null =
      industry === ALL_INDUSTRY_VALUE ? null : (industry as TenantIndustry);
    try {
      const saved = props.editingKb
        ? await adminKbApi.updatePlatformKb(props.editingKb.id, {
            name: name.trim(),
            icon,
            industry: resolvedIndustry,
            bizScope,
            description: desc.trim() || null,
            status,
          })
        : await adminKbApi.createPlatformKb({
            name: name.trim(),
            icon,
            industry: resolvedIndustry,
            bizScope,
            description: desc.trim() || undefined,
          });
      toast.success(props.editingKb ? '平台官方库已更新' : '平台官方库已创建（草稿态）');
      setArchiveConfirmOpen(false);
      props.onOpenChange(false);
      props.onSaved(saved, Boolean(props.editingKb));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (iconBusy || saving) return;
    if (!name.trim()) {
      setFormError('请输入知识库名称');
      return;
    }
    if (props.editingKb && props.editingKb.status !== 'ARCHIVED' && status === 'ARCHIVED') {
      try {
        const refs = await adminKbApi.getPlatformKbReferences(props.editingKb.id);
        const parts: string[] = [];
        if (refs.affectedPresets.length > 0) {
          parts.push(`员工预设：${refs.affectedPresets.map((p) => p.agentName).join('、')}`);
        }
        if (refs.affectedTenantBindingCount > 0) {
          parts.push(`${refs.affectedTenantBindingCount} 条商家精准绑定`);
        }
        if (parts.length > 0) {
          setArchiveRefsSummary(parts.join('；'));
          setArchiveConfirmOpen(true);
          return;
        }
      } catch {
        setArchiveRefsSummary(null);
        setArchiveConfirmOpen(true);
        return;
      }
    }
    await executeSave();
  };

  return (
    <>
    <Modal
      size="lg"
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.editingKb ? '编辑平台官方库' : '新建平台官方行业库'}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" disabled={iconBusy} loading={saving} onClick={() => void handleSave()}>
            {props.editingKb ? '保存更改' : '创建草稿'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}
        <FormField label="知识库名称">
          {(c) => (
            <TextInput
              {...c}
              maxLength={100}
              placeholder="例如：门店售后服务规范"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </FormField>
        <AssetIconPicker knowledgeName={name} value={icon} fallback="book" onChange={setIcon} onBusy={setIconBusy} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="所属行业" description="「全行业通用」对全部商家可见；指定行业仅对应行业商家可见">
            {(c) => (
              <SelectInput
                id={c.id}
                value={industry}
                options={[
                  { value: ALL_INDUSTRY_VALUE, label: '全行业通用' },
                  ...TENANT_INDUSTRIES.map((ind) => ({
                    value: ind,
                    label: TENANT_INDUSTRY_LABELS[ind],
                  })),
                ]}
                onValueChange={setIndustry}
              />
            )}
          </FormField>
          <FormField label="业务分类" description="匹配数字员工默认推荐检索分类">
            {(c) => (
              <SelectInput
                id={c.id}
                value={bizScope}
                options={KB_BIZ_SCOPE_CATEGORIES.map((code) => ({
                  value: code,
                  label: KB_BIZ_SCOPE_CATEGORY_LABELS[code],
                }))}
                onValueChange={(v) => setBizScope(v as KbBizScopeCategory)}
              />
            )}
          </FormField>
        </div>
        <FormField label="简介">
          {(c) => <Textarea {...c} maxLength={500} value={desc} rows={3} onChange={(e) => setDesc(e.target.value)} />}
        </FormField>
        {props.editingKb ? (
          <FormField label="发布状态">
            {(c) => (
              <SelectInput
                id={c.id}
                value={status}
                options={[
                  { value: 'ACTIVE', label: KB_PLATFORM_STATUS_LABELS.ACTIVE },
                  { value: 'PUBLISHED', label: KB_PLATFORM_STATUS_LABELS.PUBLISHED },
                  { value: 'ARCHIVED', label: KB_PLATFORM_STATUS_LABELS.ARCHIVED },
                ]}
                onValueChange={(v) => setStatus(v as KbStatus)}
              />
            )}
          </FormField>
        ) : null}
      </div>
    </Modal>

    <AlertDialog
      open={archiveConfirmOpen}
      onOpenChange={setArchiveConfirmOpen}
      tone="danger"
      title="确认归档平台官方行业库"
      description={
        archiveRefsSummary
          ? `行业库《${props.editingKb?.name ?? ''}》当前存在引用（${archiveRefsSummary}）。归档后将自动解除所有关联引用并停止商家端检索。`
          : `归档《${props.editingKb?.name ?? ''}》后，该行业库将停止商家端检索并解除相关推荐引用。`
      }
      confirmLabel={archiveRefsSummary ? '解除引用并归档' : '确认归档'}
      loading={saving}
      onConfirm={() => void executeSave()}
    />
    </>
  );
}
