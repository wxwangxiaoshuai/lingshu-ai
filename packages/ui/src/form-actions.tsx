import type { ReactNode } from 'react';
import { Button } from './button.js';

export interface ModalFormFooterProps {
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
  readonly cancelLabel?: string;
  readonly submitLabel: string;
  readonly loading?: boolean;
  readonly submitDisabled?: boolean;
  readonly submitVariant?: 'primary' | 'ai' | 'danger';
  readonly leading?: ReactNode;
}

/** 弹窗统一表单页脚：取消 + 一个主操作，避免业务页各写一套 */
export function ModalFormFooter({
  onCancel,
  onSubmit,
  cancelLabel = '取消',
  submitLabel,
  loading = false,
  submitDisabled = false,
  submitVariant = 'primary',
  leading,
}: ModalFormFooterProps) {
  return (
    <div className="flex items-center justify-end gap-2">
      {leading}
      <Button type="button" variant="secondary" disabled={loading} onClick={onCancel}>
        {cancelLabel}
      </Button>
      <Button
        type="button"
        variant={submitVariant}
        loading={loading}
        disabled={submitDisabled}
        onClick={onSubmit}
      >
        {submitLabel}
      </Button>
    </div>
  );
}
