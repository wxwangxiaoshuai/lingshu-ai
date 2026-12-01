import {
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { ChevronDown, Eye, EyeOff } from 'lucide-react';

type FieldControlProps = {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

/** 飞书风公共表单字段容器：克制标签、轻盈间距与内联校验提示 */
export function FormField({
  id,
  label,
  description,
  error,
  hideLabel = false,
  children,
}: {
  id?: string;
  label: ReactNode;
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
      <label
        htmlFor={fieldId}
        className={hideLabel ? 'sr-only' : 'block text-label font-medium text-content'}
      >
        {label}
      </label>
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

/** 飞书 Universe Design 统一输入框外壳样式：浅灰细边框 + Hover 提亮 + 单层柔和蓝光焦点环 */
const INPUT_SHELL_BASE =
  'group flex h-control-lg w-full items-center rounded-lg border bg-surface transition-all duration-150';
const INPUT_SHELL_NORMAL =
  'border-control-outline hover:border-brand/60 focus-within:border-brand focus-within:ring-[3px] focus-within:ring-brand/15';
const INPUT_SHELL_INVALID =
  'border-danger hover:border-danger focus-within:border-danger focus-within:ring-[3px] focus-within:ring-danger/15';

export interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly prefixIcon?: ReactNode;
  readonly suffix?: ReactNode;
}

/** 飞书风公共文本输入框（全端统一） */
export function TextInput({
  className = '',
  prefixIcon,
  suffix,
  'aria-invalid': ariaInvalid,
  disabled,
  ...props
}: TextInputProps) {
  const isInvalid = Boolean(ariaInvalid);
  return (
    <div
      className={`${INPUT_SHELL_BASE} ${isInvalid ? INPUT_SHELL_INVALID : INPUT_SHELL_NORMAL} ${
        disabled ? 'bg-surface-subtle opacity-65' : ''
      } ${className}`}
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
        className={`h-full min-w-0 flex-1 bg-transparent text-body text-content placeholder:text-content-muted/70 focus:outline-none disabled:cursor-not-allowed ${
          prefixIcon ? 'pl-2.5' : 'pl-3.5'
        } ${suffix ? 'pr-2' : 'pr-3.5'}`}
      />
      {suffix ? <div className="flex shrink-0 items-center pr-2">{suffix}</div> : null}
    </div>
  );
}

export interface PhoneInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly countryCode?: string;
}

/** 飞书风统一手机号输入框（+86 区号分隔 + 11 位手机号，全端公共复用） */
export function PhoneInput({
  countryCode = '+86',
  className = '',
  'aria-invalid': ariaInvalid,
  disabled,
  ...props
}: PhoneInputProps) {
  const isInvalid = Boolean(ariaInvalid);
  return (
    <div
      className={`${INPUT_SHELL_BASE} ${isInvalid ? INPUT_SHELL_INVALID : INPUT_SHELL_NORMAL} ${
        disabled ? 'bg-surface-subtle opacity-65' : ''
      } ${className}`}
    >
      <div
        className="flex h-full shrink-0 items-center gap-1 border-r border-hairline px-3 text-body font-medium text-content select-none"
        aria-hidden="true"
      >
        <span>{countryCode}</span>
        <ChevronDown className="h-3.5 w-3.5 text-content-muted" strokeWidth={1.75} />
      </div>
      <input
        {...props}
        type="tel"
        inputMode="numeric"
        maxLength={props.maxLength ?? 11}
        disabled={disabled}
        aria-invalid={ariaInvalid}
        className="h-full min-w-0 flex-1 bg-transparent px-3.5 text-body text-content placeholder:text-content-muted/70 focus:outline-none disabled:cursor-not-allowed"
      />
    </div>
  );
}

export interface SmsCodeInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly cooldownSeconds: number;
  readonly sending?: boolean;
  readonly onSendCode: () => void;
}

/** 飞书风内嵌动作验证码输入框（框内右侧「获取验证码」/「60s 后重发」，轻盈一体化） */
export function SmsCodeInput({
  cooldownSeconds,
  sending = false,
  onSendCode,
  disabled,
  ...props
}: SmsCodeInputProps) {
  const btnDisabled = Boolean(disabled || sending || cooldownSeconds > 0);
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
          className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-body font-medium transition-colors ${
            btnDisabled
              ? 'cursor-not-allowed text-content-muted'
              : 'text-brand hover:bg-surface-selected/70 hover:text-brand-action'
          }`}
        >
          {sending ? '发送中…' : cooldownSeconds > 0 ? `${cooldownSeconds}s 后重发` : '获取验证码'}
        </button>
      }
    />
  );
}

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly prefixIcon?: ReactNode;
}

/** 飞书风密码输入框（单眼睛显隐切换，已通过 CSS 屏蔽浏览器原生重复图标） */
export function PasswordInput({ className = '', prefixIcon, ...props }: PasswordInputProps) {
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
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-content-muted transition-colors hover:bg-surface-hover hover:text-content disabled:opacity-50"
          aria-label={visible ? '隐藏密码' : '显示密码'}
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

export interface SelectInputProps extends SelectHTMLAttributes<HTMLSelectElement> {
  readonly children: ReactNode;
}

/** 飞书风公共下拉选择框（与 TextInput 100% 一致的边框、高度与焦点环） */
export function SelectInput({
  className = '',
  'aria-invalid': ariaInvalid,
  disabled,
  children,
  ...props
}: SelectInputProps) {
  const isInvalid = Boolean(ariaInvalid);
  return (
    <div
      className={`relative ${INPUT_SHELL_BASE} ${isInvalid ? INPUT_SHELL_INVALID : INPUT_SHELL_NORMAL} ${
        disabled ? 'bg-surface-subtle opacity-65' : ''
      } ${className}`}
    >
      <select
        {...props}
        disabled={disabled}
        aria-invalid={ariaInvalid}
        className="h-full w-full appearance-none bg-transparent pl-3.5 pr-9 text-body text-content focus:outline-none disabled:cursor-not-allowed"
      >
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 h-4 w-4 text-content-muted"
        strokeWidth={1.75}
        aria-hidden="true"
      />
    </div>
  );
}

export interface UnderlineTabItem<T extends string> {
  readonly value: T;
  readonly label: string;
}

/** 飞书风轻盈下划线 Tab 切换条（无沉重通栏灰线，激活态飞书蓝短圆角下划线） */
export function UnderlineTabs<T extends string>(props: {
  ariaLabel: string;
  items: readonly UnderlineTabItem<T>[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={props.ariaLabel}
      className="flex items-center gap-6"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const idx = props.items.findIndex((i) => i.value === props.value);
        if (idx === -1) return;
        const nextIdx =
          e.key === 'ArrowRight'
            ? (idx + 1) % props.items.length
            : (idx - 1 + props.items.length) % props.items.length;
        props.onChange(props.items[nextIdx]!.value);
      }}
    >
      {props.items.map((item) => {
        const active = item.value === props.value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => props.onChange(item.value)}
            className={`relative pb-2.5 text-body font-medium transition-colors ${
              active ? 'text-brand' : 'text-content-muted hover:text-content'
            }`}
          >
            {item.label}
            {active ? (
              <span
                className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-brand"
                aria-hidden="true"
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
