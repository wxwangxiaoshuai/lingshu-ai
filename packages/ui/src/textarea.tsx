import type { ComponentPropsWithRef } from 'react';
import { controlShellVariants } from './control-styles.js';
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
        controlShellVariants({ size: 'lg', invalid: isInvalid, disabled: Boolean(disabled) }),
        'h-auto px-3 py-2 focus:border-brand focus:ring-3 focus:ring-brand/12',
        isInvalid && 'focus:border-danger-solid focus:ring-danger-solid/12',
        'placeholder:text-content-subtle focus:outline-none focus-visible:outline-none',
        className,
      )}
    />
  );
}
