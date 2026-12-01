import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';

type FieldControlProps = {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

export function FormField({ id, label, description, error, children }: {
  id?: string;
  label: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const descriptionId = description ? `${fieldId}-description` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;

  return (
    <div className="space-y-1">
      <label htmlFor={fieldId} className="block text-body font-medium">{label}</label>
      {children({
        id: fieldId,
        'aria-describedby': [descriptionId, errorId].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {descriptionId && <p id={descriptionId} className="text-label text-content-muted">{description}</p>}
      {errorId && <p id={errorId} className="text-label text-danger" role="alert">{error}</p>}
    </div>
  );
}

export function TextInput({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`min-w-0 w-full h-control-lg rounded-lg border border-control-outline bg-surface px-3 text-body aria-invalid:border-danger disabled:opacity-60 ${className}`}
    />
  );
}

export function PasswordInput({ className = '', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <TextInput {...props} className={`pr-24 ${className}`} type={visible ? 'text' : 'password'} />
      <button
        type="button"
        className="absolute inset-y-0 right-1 rounded-lg px-2 text-label text-brand-action"
        aria-controls={props.id}
        disabled={props.disabled}
        onClick={() => setVisible(!visible)}
      >
        {visible ? '隐藏密码' : '显示密码'}
      </button>
    </div>
  );
}
