import { Button, Divider, Heading, InlineCallout, StatusBadge, Surface, Text } from '@lingshu/ui';
import { KYB_COPY } from './kyb-copy';

export type AutoOutcome =
  | { readonly kind: 'passed' }
  | { readonly kind: 'failed'; readonly reason: string; readonly remaining: number }
  | { readonly kind: 'busy' }
  | { readonly kind: 'exhausted'; readonly reason: string }
  | { readonly kind: 'error'; readonly message: string };

export function KybOutcome(props: {
  outcome: AutoOutcome;
  busy: boolean;
  doneLabel: string;
  onDone: () => void;
  onEdit: () => void;
  onRetrySubmit: () => void;
  onManual: () => void;
}) {
  if (props.outcome.kind === 'passed') {
    return (
      <div className="space-y-5">
        <Surface tone="success" radius="md" padding="md" className="space-y-2">
          <StatusBadge tone="green">已认证</StatusBadge>
          <Heading level={3} size="section">认证通过</Heading>
          <Text as="p" size="body" tone="muted">企业实名认证已完成，直播助播与 AI 外呼等能力已解锁。</Text>
        </Surface>
        <Divider />
        <div className="flex justify-end">
          <Button type="button" variant="primary" onClick={props.onDone}>{props.doneLabel}</Button>
        </div>
      </div>
    );
  }

  if (props.outcome.kind === 'busy') {
    return (
      <div className="space-y-5">
        <Surface tone="warning" radius="md" padding="md" className="space-y-2">
          <StatusBadge tone="orange">服务繁忙</StatusBadge>
          <Heading level={3} size="section">{KYB_COPY.busyTitle}</Heading>
          <Text as="p" size="body" tone="muted">{KYB_COPY.busyBody}</Text>
        </Surface>
        <Divider />
        <div className="flex justify-end">
          <Button type="button" variant="primary" loading={props.busy} onClick={props.onRetrySubmit}>重新提交核验</Button>
        </div>
      </div>
    );
  }

  if (props.outcome.kind === 'error') {
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <StatusBadge tone="red">核验异常</StatusBadge>
          <Heading level={3} size="section">暂时无法完成核验</Heading>
          <InlineCallout tone="error">{props.outcome.message}</InlineCallout>
        </div>
        <Divider />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" loading={props.busy} onClick={props.onRetrySubmit}>重新提交核验</Button>
          <Button type="button" variant="primary" onClick={props.onEdit}>返回修改</Button>
        </div>
      </div>
    );
  }

  if (props.outcome.kind === 'exhausted') {
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <StatusBadge tone="red">未通过</StatusBadge>
          <Heading level={3} size="section">{KYB_COPY.exhaustedTitle}</Heading>
          <InlineCallout tone="error">{props.outcome.reason}</InlineCallout>
          <Text as="p" size="body" tone="muted">{KYB_COPY.exhaustedBody}</Text>
        </div>
        <Divider />
        <div className="flex justify-end">
          <Button type="button" variant="primary" onClick={props.onManual}>提交人工复审</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <StatusBadge tone="red">未通过</StatusBadge>
        <Heading level={3} size="section">核验未通过</Heading>
        <InlineCallout tone="error">{props.outcome.reason}</InlineCallout>
        <Text as="p" size="body" tone="muted">
          请核对统一社会信用代码与法人姓名后重试，还可免费核验 <Text mono weight="semibold">{props.outcome.remaining}</Text> 次。
        </Text>
      </div>
      <Divider />
      <div className="flex justify-end">
        <Button type="button" variant="primary" onClick={props.onEdit}>修改信息并重试</Button>
      </div>
    </div>
  );
}
