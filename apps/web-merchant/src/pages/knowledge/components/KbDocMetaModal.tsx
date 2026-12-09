import { useEffect, useState } from 'react';
import type { KbId } from '@lingshu/shared';
import { Button, DateRange, FormField, Modal, TextInput, toast, type DateRangeValue } from '@lingshu/ui';
import { merchantKbApi, type KbDocumentDto } from '../../../api/kb-api';
import { dateRangeFromIso, toShanghaiEndIso, toShanghaiStartIso } from '../kb-permissions';

interface KbDocMetaModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly doc: KbDocumentDto | null;
  readonly onSaved: () => void;
}

/** 编辑文档标题与生效有效期（免重算向量，东八区 +08:00 ISO） */
export function KbDocMetaModal(props: KbDocMetaModalProps) {
  const [title, setTitle] = useState('');
  const [range, setRange] = useState<DateRangeValue>({ from: null, to: null });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open || !props.doc) return;
    setTitle(props.doc.title);
    setRange(dateRangeFromIso(props.doc.effectiveFrom, props.doc.expiresAt));
    setError(null);
  }, [props.open, props.doc]);

  const handleSubmit = async () => {
    if (!props.doc) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setError('文档标题不能为空');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await merchantKbApi.updateDocumentMeta(props.kbId, props.doc.id, {
        title: trimmed,
        effectiveFrom: toShanghaiStartIso(range.from),
        expiresAt: toShanghaiEndIso(range.to),
      });
      toast.success('文档信息已更新');
      props.onSaved();
      props.onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="编辑文档信息"
      description="仅更新标题与生效时间，不重新解析文档，不消耗算力积分。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            保存更改
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <FormField label="文档标题" error={error ?? undefined}>
          {(control) => (
            <TextInput
              {...control}
              value={title}
              maxLength={200}
              autoComplete="off"
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
        </FormField>

        <FormField label="生效周期（选填）" description="超出有效期后将自动退出数字员工检索召回">
          {() => (
            <DateRange
              value={range}
              onChange={setRange}
              placeholder="长期有效（不限起止日期）"
              ariaLabel="文档生效周期"
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}
