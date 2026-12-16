import {
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { ChevronDown, Eye, EyeOff, HelpCircle } from 'lucide-react';
import { CONTROL_INNER_CLS, controlShellVariants, type ControlSize } from './control-styles.js';
import { Tooltip, TooltipProvider } from './overlays.js';
import { cn } from './utils/cn.js';

type FieldControlProps = {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

/** 灵枢风公共表单字段容器：克制标签、轻盈间距与内联校验提示 */
export function FormField({
  id,
  label,
  tooltip,
  description,
  error,
  hideLabel = false,
  children,
}: {
  id?: string;
  label: ReactNode;
  tooltip?: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  hideLabel?: boolean;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const descriptionId = description ? `${fieldId}-description` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;

  return (
    <div className="space-y-1.5">
      <div className={hideLabel ? 'sr-only' : 'flex items-center gap-1'}>
        <label
          htmlFor={fieldId}
          className="text-label font-medium text-content"
        >
          {label}
        </label>
        {tooltip ? (
          <TooltipProvider delayDuration={150}>
            <Tooltip content={tooltip} side="top">
              <button
                type="button"
                aria-label="查看字段说明"
                className="inline-flex h-4 w-4 items-center justify-center rounded-full text-content-subtle transition-colors duration-fast hover:text-brand focus-visible:outline-2 focus-visible:outline-brand"
              >
                <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
          </TooltipProvider>
        ) : null}
      </div>
      {children({
        id: fieldId,
        'aria-describedby': [descriptionId, errorId].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {descriptionId && !errorId && (
        <p id={descriptionId} className="text-label text-content-muted">
          {description}
        </p>
      )}
      {errorId && (
        <p id={errorId} className="text-label text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** React 19 函数组件 ref 直传内部 input，用于校验失败聚焦首个错误字段 */
  readonly ref?: import('react').Ref<HTMLInputElement>;
  readonly prefixIcon?: ReactNode;
  readonly suffix?: ReactNode;
  /** 控件高度：md=32 / lg=40（默认 lg，与登录等表单页一致） */
  readonly controlSize?: ControlSize;
}

/** 灵枢公共文本输入框（使用 cn 合并外部尺寸/高度类，确保如 h-control-auth 确定覆盖默认高度） */
export function TextInput({
  className = '',
  prefixIcon,
  suffix,
  controlSize,
  'aria-invalid': ariaInvalid,
  disabled,
  ...props
}: TextInputProps) {
  return (
    <div
      className={cn(
        'group flex items-center',
        controlShellVariants({ size: controlSize, invalid: Boolean(ariaInvalid), disabled: Boolean(disabled) }),
        className,
      )}
    >
      {prefixIcon ? (
        <span
          className="flex shrink-0 items-center pl-3 text-content-muted transition-colors group-focus-within:text-brand"
          aria-hidden="true"
        >
          {prefixIcon}
        </span>
      ) : null}
      <input
        {...props}
        disabled={disabled}
        aria-invalid={ariaInvalid}
        className={cn(
          'h-full flex-1',
          CONTROL_INNER_CLS,
          prefixIcon ? 'pl-2.5' : 'pl-3',
          suffix ? 'pr-2' : 'pr-3',
        )}
      />
      {suffix ? <div className="flex shrink-0 items-center pr-2">{suffix}</div> : null}
    </div>
  );
}

export interface PhoneInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  readonly countryCode?: string;
  readonly controlSize?: ControlSize;
  /** 身份入口稿不展示区号；其它页面默认保留 +86 */
  readonly plain?: boolean;
}

/** 灵枢统一手机号输入框（+86 区号分隔 + 11 位手机号，全端公共复用） */
export function PhoneInput({
  countryCode = '+86',
  plain = false,
  className = '',
  controlSize,
  'aria-invalid': ariaInvalid,
  disabled,
  ...props
}: PhoneInputProps) {
  return (
    <div
      className={cn(
        'group flex items-center',
        controlShellVariants({ size: controlSize, invalid: Boolean(ariaInvalid), disabled: Boolean(disabled) }),
        className,
      )}
    >
      {plain ? null : (
        <div
          className="flex h-full shrink-0 items-center gap-1 border-r border-hairline px-3 text-body font-medium text-content select-none"
          aria-hidden="true"
        >
          <span>{countryCode}</span>
          <ChevronDown className="h-3.5 w-3.5 text-content-muted" strokeWidth={1.75} />
        </div>
      )}
      <input
        {...props}
        type="tel"
        inputMode="numeric"
        maxLength={props.maxLength ?? 11}
        disabled={disabled}
        aria-invalid={ariaInvalid}
        className={cn('h-full flex-1 px-3', CONTROL_INNER_CLS)}
      />
    </div>
  );
}

export interface SmsCodeInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  readonly cooldownSeconds: number;
  readonly sending?: boolean;
  readonly onSendCode: () => void;
  readonly controlSize?: ControlSize;
  /** inline：按钮在输入框内；split：身份入口稿的独立描边按钮 */
  readonly layout?: 'inline' | 'split';
}

function smsActionLabel(sending: boolean, cooldownSeconds: number, resent: boolean, split: boolean): string {
  if (sending) return '发送中…';
  if (cooldownSeconds > 0) return split ? `${cooldownSeconds} 秒后重试` : `${cooldownSeconds}s 后重发`;
  return split && resent ? '重新获取' : '获取验证码';
}

/** 灵枢验证码输入框。身份入口用 split，其余页面默认把动作收在框内 */
export function SmsCodeInput({
  cooldownSeconds,
  sending = false,
  onSendCode,
  layout = 'inline',
  disabled,
  ...props
}: SmsCodeInputProps) {
  const btnDisabled = Boolean(disabled || sending || cooldownSeconds > 0);
  const resentRef = useRef(false);
  if (cooldownSeconds > 0) resentRef.current = true;
  const label = smsActionLabel(sending, cooldownSeconds, resentRef.current, layout === 'split');
  if (layout === 'split') {
    return (
      <div className="auth-code-row">
        <TextInput
          {...props}
          className={cn('min-w-0 flex-1', props.className)}
          inputMode="numeric"
          maxLength={props.maxLength ?? 6}
          autoComplete="one-time-code"
          disabled={disabled}
        />
        <button type="button" className="auth-code-action" disabled={btnDisabled} onClick={onSendCode}>
          {label}
        </button>
      </div>
    );
  }
  return (
    <TextInput
      {...props}
      inputMode="numeric"
      maxLength={props.maxLength ?? 6}
      autoComplete="one-time-code"
      disabled={disabled}
      suffix={
        <button
          type="button"
          disabled={btnDisabled}
          onClick={onSendCode}
          className={cn(
            'shrink-0 whitespace-nowrap rounded-sm px-2.5 py-1 text-body font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
            cooldownSeconds > 0 && 'font-mono tabular-nums',
            btnDisabled
              ? 'cursor-not-allowed text-content-subtle'
              : 'text-brand hover:bg-surface-selected/70 hover:text-brand-action',
          )}
        >
          {label}
        </button>
      }
    />
  );
}

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  readonly prefixIcon?: ReactNode;
  readonly controlSize?: ControlSize;
  /** 显隐按钮读屏名中的字段名，同页多个密码框必须区分（如「新密码」「确认新密码」） */
  readonly toggleLabel?: string;
}

/** 灵枢密码输入框（单眼睛显隐切换，已通过 CSS 屏蔽浏览器原生重复图标） */
export function PasswordInput({ className = '', prefixIcon, toggleLabel = '密码', ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <TextInput
      {...props}
      prefixIcon={prefixIcon}
      className={className}
      type={visible ? 'text' : 'password'}
      suffix={
        <button
          type="button"
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50"
          aria-label={visible ? `隐藏${toggleLabel}` : `显示${toggleLabel}`}
          aria-controls={props.id}
          disabled={props.disabled}
          onClick={() => setVisible(!visible)}
        >
          {visible ? (
            <EyeOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      }
    />
  );
}

export { UnderlineTabs, type UnderlineTabItem } from './tabs.js';
