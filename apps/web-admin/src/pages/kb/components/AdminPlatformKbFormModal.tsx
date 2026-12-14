import { useEffect, useState } from 'react';
import type { KbStatus } from '@lingshu/shared';
import { KB_PLATFORM_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import {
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

/** 管理端新建 / 编辑平台官方行业库弹窗 */
export function AdminPlatformKbFormModal(props: AdminPlatformKbFormModalProps) {
  const [icon, setIcon] = useState('book');
  const [iconBusy, setIconBusy] = useState(false);
  const [name, setName] = useState('');
  const [bizScope, setBizScope] = useState('');
  const [desc, setDesc] = useState('');
  const [status, setStatus] = useState<KbStatus>('ACTIVE');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setFormError('');
    setIcon(props.editingKb?.icon ?? 'book');
    setIconBusy(false);
    setName(props.editingKb?.name ?? '');
    setBizScope(props.editingKb?.bizScope ?? '');
    setDesc(props.editingKb?.description ?? '');
    setStatus(props.editingKb?.status ?? 'ACTIVE');
  }, [props.open, props.editingKb]);

  const handleSave = async () => {
    if (iconBusy || saving) return;
    if (!name.trim()) {
      setFormError('请输入知识库名称');
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const saved = props.editingKb
        ? await adminKbApi.updatePlatformKb(props.editingKb.id, {
            name: name.trim(),
            icon,
            bizScope: bizScope.trim() || null,
            description: desc.trim() || null,
            status,
          })
        : await adminKbApi.createPlatformKb({
            name: name.trim(),
            icon,
            bizScope: bizScope.trim() || undefined,
            description: desc.trim() || undefined,
          });
      toast.success(props.editingKb ? '平台官方库已更新' : '平台官方库已创建（草稿态）');
      props.onOpenChange(false);
      props.onSaved(saved, Boolean(props.editingKb));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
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
        <FormField label="行业标签">
          {(c) => (
            <TextInput
              {...c}
              maxLength={64}
              value={bizScope}
              placeholder="例如：家装合规、餐饮连锁"
              onChange={(e) => setBizScope(e.target.value)}
            />
          )}
        </FormField>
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
  );
}
