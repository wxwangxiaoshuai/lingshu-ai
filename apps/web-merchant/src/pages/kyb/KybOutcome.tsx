import { CircleAlert, Clock3, ShieldCheck } from 'lucide-react';
import { Button, VerifyEnds, VerifyHero, VerifyTip } from '@lingshu/ui';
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
      <div>
        <VerifyHero
          icon={<ShieldCheck strokeWidth={1.75} aria-hidden="true" />}
          title="企业认证已生效"
          description="直播助播、AI 外呼等能力可按套餐开通。"
        />
        <VerifyEnds>
          <Button type="button" variant="primary" onClick={props.onDone}>{props.doneLabel}</Button>
        </VerifyEnds>
      </div>
    );
  }

  if (props.outcome.kind === 'busy') {
    return (
      <div>
        <VerifyHero
          icon={<Clock3 strokeWidth={1.75} aria-hidden="true" />}
          title={KYB_COPY.busyTitle}
          description={KYB_COPY.busyBody}
        />
        <VerifyEnds>
          <Button type="button" variant="primary" loading={props.busy} onClick={props.onRetrySubmit}>重新提交核验</Button>
        </VerifyEnds>
      </div>
    );
  }

  if (props.outcome.kind === 'error') {
    return (
      <div>
        <VerifyTip tone="warn">{props.outcome.message}</VerifyTip>
        <VerifyHero
          tone="warn"
          icon={<CircleAlert strokeWidth={1.75} aria-hidden="true" />}
          title="暂时无法完成核验"
          description="请稍后重试，或返回修改企业与法人信息。"
        />
        <VerifyEnds>
          <Button type="button" variant="secondary" loading={props.busy} onClick={props.onRetrySubmit}>重新提交核验</Button>
          <Button type="button" variant="primary" onClick={props.onEdit}>返回修改</Button>
        </VerifyEnds>
      </div>
    );
  }

  if (props.outcome.kind === 'exhausted') {
    return (
      <div>
        <VerifyTip tone="warn">{props.outcome.reason}</VerifyTip>
        <VerifyHero
          tone="warn"
          icon={<CircleAlert strokeWidth={1.75} aria-hidden="true" />}
          title={KYB_COPY.exhaustedTitle}
          description={KYB_COPY.exhaustedBody}
        />
        <VerifyEnds>
          <Button type="button" variant="primary" onClick={props.onManual}>提交人工复审</Button>
        </VerifyEnds>
      </div>
    );
  }

  return (
    <div>
      <VerifyTip tone="warn">{props.outcome.reason}</VerifyTip>
      <VerifyHero
        tone="warn"
        icon={<CircleAlert strokeWidth={1.75} aria-hidden="true" />}
        title="企业信息与法人信息不一致"
        description={`请检查执照名称、信用代码与法人姓名。还可免费核验 ${props.outcome.remaining} 次。`}
      />
      <VerifyEnds>
        <Button type="button" variant="primary" onClick={props.onEdit}>修改信息并重试</Button>
      </VerifyEnds>
    </div>
  );
}
