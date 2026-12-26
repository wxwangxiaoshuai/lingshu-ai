import { useState } from 'react';
import { AlertDialog, FormField, Textarea } from '@lingshu/ui';

export function DesktopForceUnbindDialog(props: {
  readonly open: boolean;
  readonly deviceName: string;
  readonly tenantName: string;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = () => {
    const trimmed = reason.trim();
    if (trimmed.length < 4 || trimmed.length > 200) {
      setLocalError('请填写 4 到 200 字的解绑原因。');
      return;
    }
    setLocalError(null);
    props.onConfirm(trimmed);
  };

  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) {
          setReason('');
          setLocalError(null);
        }
        props.onOpenChange(open);
      }}
      title="紧急解绑这台电脑？"
      description={`解绑后「${props.deviceName}」将立即断开，${props.tenantName} 需重新配对才能继续执行任务。待领任务会取消，执行中的任务会转为待人工核实。`}
      confirmLabel="紧急解绑"
      cancelLabel="取消"
      tone="danger"
      loading={props.loading}
      onConfirm={submit}
    >
      <FormField label="解绑原因" error={localError ?? props.error ?? undefined}>
        {(control) => (
          <Textarea
            {...control}
            name="unbind-reason"
            autoComplete="off"
            value={reason}
            maxLength={200}
            onChange={(event) => setReason(event.target.value)}
          />
        )}
      </FormField>
    </AlertDialog>
  );
}
