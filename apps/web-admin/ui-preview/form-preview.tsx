import { useRef, useState, type FormEvent } from 'react';
import { Button, Checkbox, FormField, InlineCallout, PasswordInput, TextInput, Heading, Text, Surface } from '@lingshu/ui';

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
    <Surface as="section" radius="xl" border="outline" tone="plain" className="space-y-4 p-5">
      <div className="flex flex-wrap gap-2">
        {(['管理端', '商家端'] as const).map((item) => (
          <Button key={item} aria-pressed={audience === item} variant={audience === item ? 'primary' : 'secondary'} onClick={() => setAudience(item)}>
            {item}
          </Button>
        ))}
      </div>
      <Heading level={2} size="section">{audience}表单</Heading>
      <Text as="p" size="body" tone="muted">使用示例手机号和密码。表单只在本地运行。</Text>
      <form noValidate onSubmit={submit} className="space-y-4">
        <FormField label="手机号" description="示例 13800000000" error={errors.phone}>
          {(control) => <TextInput {...control} type="tel" name="phone" autoComplete="username" spellCheck={false} required />}
        </FormField>
        <FormField label="密码" description="示例 preview" error={errors.password}>
          {(control) => <PasswordInput {...control} name="password" autoComplete="current-password" required />}
        </FormField>
        <Checkbox name="simulateFailure" label="模拟请求失败" />
        {result === 'failure' && <InlineCallout tone="error">提交失败。检查网络或关闭模拟失败后重试。</InlineCallout>}
        {result === 'success' && <InlineCallout tone="success">示例提交成功</InlineCallout>}
        <Button variant="primary" size="lg" type="submit" loading={result === 'pending'}>提交示例</Button>
      </form>
    </Surface>
  );
}
