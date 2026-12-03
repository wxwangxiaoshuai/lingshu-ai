import type { ComponentPropsWithRef } from 'react';
import { cn } from './utils/cn.js';

export type TextareaProps = ComponentPropsWithRef<'textarea'>;

/** 灵枢设计系统 公共多行文本输入框（与 TextInput 统一描边、焦点环与错误态） */
export function Textarea({
  className,
  'aria-invalid': ariaInvalid,
  disabled,
  ref,
  ...props
}: TextareaProps) {
  const isInvalid = Boolean(ariaInvalid);
  return (
    <textarea
      {...props}
      ref={ref}
      disabled={disabled}
      aria-invalid={ariaInvalid}
      className={cn(
        'w-full rounded-sm border bg-surface px-3 py-2 text-body text-content transition-colors duration-150 placeholder:text-content-subtle focus:outline-none disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-65',
        isInvalid
          ? 'border-danger hover:border-danger focus:border-danger focus:ring-2 focus:ring-danger/15'
          : 'border-control-outline hover:border-brand focus:border-brand focus:ring-2 focus:ring-brand/15',
        className,
      )}
    />
  );
}
