import { useRef, useState, type FormEvent } from 'react';
import { FeishuButton, FormField, InlineCallout, PasswordInput, TextInput } from '@lingshu/ui';

export function FormPreview() {
  const [audience, setAudience] = useState<'管理端' | '商家端'>('管理端');
  const [errors, setErrors] = useState<{ phone?: string; password?: string }>({});
  const [result, setResult] = useState<'idle' | 'pending' | 'success' | 'failure'>('idle');
  const pending = useRef(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const nextErrors = {
      phone: values.get('phone') === '13800000000' ? undefined : '请输入示例手机号 13800000000',
      password: values.get('password') === 'preview' ? undefined : '请输入示例密码 preview',
    };
    setErrors(nextErrors);
    setResult('idle');
    if (nextErrors.phone || nextErrors.password) {
      const field = form.elements.namedItem(nextErrors.phone ? 'phone' : 'password');
      requestAnimationFrame(() => {
        if (field instanceof HTMLInputElement) field.focus();
      });
      return;
    }
    if (!navigator.onLine) {
      setResult('failure');
      return;
    }

    const simulateFailure = values.has('simulateFailure');
    pending.current = true;
    setResult('pending');
    window.setTimeout(() => {
      pending.current = false;
      setResult(simulateFailure ? 'failure' : 'success');
    }, 600);
  }

  return (
    <section className="space-y-4 rounded-2xl border border-outline bg-surface p-5">
      <div className="flex flex-wrap gap-2">
        {(['管理端', '商家端'] as const).map((item) => (
          <FeishuButton key={item} aria-pressed={audience === item} variant={audience === item ? 'primary' : 'secondary'} onClick={() => setAudience(item)}>
            {item}
          </FeishuButton>
        ))}
      </div>
      <h2 className="text-section font-semibold">{audience}表单</h2>
      <p className="text-body text-content-muted">使用示例手机号和密码。表单只在本地运行。</p>
      <form noValidate onSubmit={submit} className="space-y-4">
        <FormField label="手机号" description="示例 13800000000" error={errors.phone}>
          {(control) => <TextInput {...control} type="tel" name="phone" autoComplete="username" spellCheck={false} required />}
        </FormField>
        <FormField label="密码" description="示例 preview" error={errors.password}>
          {(control) => <PasswordInput {...control} name="password" autoComplete="current-password" required />}
        </FormField>
        <label className="flex items-center gap-2 text-body">
          <input name="simulateFailure" type="checkbox" />
          模拟请求失败
        </label>
        {result === 'failure' && <InlineCallout tone="error">提交失败。检查网络或关闭模拟失败后重试。</InlineCallout>}
        {result === 'success' && <InlineCallout tone="success">示例提交成功</InlineCallout>}
        <FeishuButton variant="primary" size="lg" type="submit" loading={result === 'pending'}>提交示例</FeishuButton>
      </form>
    </section>
  );
}
