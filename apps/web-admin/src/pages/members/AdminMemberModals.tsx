import { useState } from 'react';
import type { AdminMemberListItemDto } from '@lingshu/shared';
import { AlertDialog, Button, FormField, Modal, ModalFormFooter, PhoneInput, Text, TextInput, toast } from '@lingshu/ui';

export function AdminMemberCreateModal(props: {
  readonly open: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (input: { displayName: string; mobile: string }) => void;
}) {
  const [displayName, setDisplayName] = useState('');
  const [mobile, setMobile] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [mobileError, setMobileError] = useState<string | undefined>();

  const reset = () => {
    setDisplayName('');
    setMobile('');
    setNameError(undefined);
    setMobileError(undefined);
  };

  const submit = () => {
    const name = displayName.trim();
    const phone = mobile.trim();
    const nextNameError = name ? undefined : '请填写成员姓名';
    const nextMobileError = /^1[3-9]\d{9}$/.test(phone) ? undefined : '请输入正确的 11 位手机号';
    setNameError(nextNameError);
    setMobileError(nextMobileError);
    if (nextNameError || nextMobileError) return;
    props.onSubmit({ displayName: name, mobile: phone });
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset();
        props.onOpenChange(open);
      }}
      title="添加成员"
      description="开通后系统会生成一次性初始密码，请当场交给对方。"
      footer={
        <ModalFormFooter
          onCancel={() => props.onOpenChange(false)}
          onSubmit={submit}
          submitLabel="确认添加"
          loading={props.loading}
        />
      }
    >
      <div className="space-y-4">
        <FormField label="姓名" error={nameError}>
          {(control) => (
            <TextInput
              {...control}
              name="member-display-name"
              autoComplete="off"
              value={displayName}
              maxLength={32}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          )}
        </FormField>
        <FormField label="登录手机号" error={mobileError ?? props.error ?? undefined}>
          {(control) => (
            <PhoneInput
              {...control}
              name="member-mobile"
              autoComplete="off"
              value={mobile}
              onChange={(event) => setMobile(event.target.value)}
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}

export function AdminMemberSecretModal(props: {
  readonly open: boolean;
  readonly memberName: string;
  readonly password: string;
  readonly onClose: () => void;
}) {
  const copyPassword = async () => {
    try {
      await navigator.clipboard.writeText(props.password);
      toast.success('初始密码已复制');
    } catch {
      toast.error('复制失败，请手动选中密码');
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title="请保存初始密码"
      description={`${props.memberName} 的初始密码只显示这一次，关闭后无法再查看。`}
      footer={
        <Button type="button" variant="primary" onClick={props.onClose}>
          我已保存
        </Button>
      }
    >
      <div className="space-y-3">
        <Text size="label">初始密码</Text>
        <Text mono>{props.password}</Text>
        <Button type="button" variant="secondary" onClick={() => void copyPassword()}>
          复制密码
        </Button>
      </div>
    </Modal>
  );
}

export function AdminMemberConfirmDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly tone?: 'danger' | 'default';
  readonly loading: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.title}
      description={props.description}
      confirmLabel={props.confirmLabel}
      cancelLabel="取消"
      tone={props.tone}
      loading={props.loading}
      onConfirm={props.onConfirm}
    />
  );
}

export type MemberConfirmAction = {
  readonly kind: 'disable' | 'enable' | 'reset' | 'kick';
  readonly member: AdminMemberListItemDto;
};
