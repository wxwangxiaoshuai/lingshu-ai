import { useState } from 'react';
import { AlertDialog, Button, Checkbox, Divider, FormField, Heading, InlineCallout, Text, Textarea } from '@lingshu/ui';

const REJECT_PRESETS = [
  '营业执照照片模糊或关键信息被遮挡，请重新上传清晰原件',
  '填写的企业名称或信用代码与营业执照不一致，请核对后重提',
  '缺少加盖公章的补充说明材料，请补充上传后提交',
] as const;

export function AdminKybReviewActions(props: {
  busy: boolean;
  rejecting: boolean;
  note: string;
  onNote: (value: string) => void;
  onRejecting: (open: boolean) => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const rejectOk = props.note.trim().length >= 2;
  const [confirming, setConfirming] = useState(false);

  if (props.rejecting) {
    return (
      <div className="space-y-4">
        <div className="space-y-1">
          <Heading level={3} size="section">填写驳回原因</Heading>
          <Text as="p" size="label" tone="muted">驳回原因将直接展示给商家，帮助其修改资料后重新提交。</Text>
        </div>

        <div className="space-y-2">
          <Text as="p" size="label" tone="muted">常用原因（点击快速填入）</Text>
          <div className="flex flex-wrap gap-1.5">
            {REJECT_PRESETS.map((preset) => (
              <Button
                key={preset}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => props.onNote(preset)}
              >
                {preset.slice(0, 12)}…
              </Button>
            ))}
          </div>
        </div>

        <FormField label="驳回原因" description="至少 2 个字，将展示给商家">
          {(control) => (
            <Textarea
              {...control}
              name="reviewNote"
              autoComplete="off"
              rows={4}
              placeholder="请写明驳回原因与补充建议…"
              value={props.note}
              onChange={(event) => props.onNote(event.target.value)}
            />
          )}
        </FormField>

        <Divider />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => { props.onRejecting(false); props.onNote(''); }}>
            取消
          </Button>
          <Button type="button" variant="danger" disabled={!rejectOk} loading={props.busy} onClick={props.onReject}>
            确认驳回
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Heading level={3} size="section">人工复审决策</Heading>
        <Text as="p" size="label" tone="muted">
          请核对左侧营业执照原件、企业四要素与申诉说明无误后再做审批。
        </Text>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="danger-outline" onClick={() => props.onRejecting(true)}>驳回</Button>
        <Button type="button" variant="primary" loading={props.busy} onClick={() => setConfirming(true)}>通过认证</Button>
      </div>
      <AlertDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="通过认证"
        description="确认后该企业将完成实名认证，立即解锁直播与 AI 外呼能力。"
        confirmLabel="确认通过"
        loading={props.busy}
        onConfirm={props.onApprove}
      />
    </div>
  );
}

export function AdminKybRevokeActions(props: {
  busy: boolean;
  open: boolean;
  reason: string;
  resetAttempts: boolean;
  onOpen: (open: boolean) => void;
  onReason: (value: string) => void;
  onReset: (value: boolean) => void;
  onConfirm: () => void;
}) {
  const ok = props.reason.trim().length >= 5;

  if (!props.open) {
    return (
      <div className="space-y-4">
        <div className="space-y-1">
          <Heading level={3} size="section">合规处置</Heading>
          <Text as="p" size="label" tone="muted">
            如核查发现证照造假或主体异常，可执行合规撤销，立即停用该企业实名权限。
          </Text>
        </div>
        <div className="flex justify-end">
          <Button type="button" variant="danger-outline" onClick={() => props.onOpen(true)}>撤销认证</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Heading level={3} size="section">合规撤销认证</Heading>
      <InlineCallout tone="warn">
        撤销后将立即停用该企业的实名认证能力并释放统一社会信用代码。
      </InlineCallout>
      <FormField label="撤销原因" description="至少 5 个字，记入合规审计流水">
        {(control) => (
          <Textarea
            {...control}
            name="revokeReason"
            autoComplete="off"
            rows={4}
            placeholder="请填写合规撤销原因…"
            value={props.reason}
            onChange={(event) => props.onReason(event.target.value)}
          />
        )}
      </FormField>
      <Checkbox label="恢复免费核验次数" checked={props.resetAttempts} onCheckedChange={props.onReset} />
      <Divider />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => { props.onOpen(false); props.onReason(''); props.onReset(false); }}>
          取消
        </Button>
        <Button type="button" variant="danger" disabled={!ok} loading={props.busy} onClick={props.onConfirm}>
          确认撤销认证
        </Button>
      </div>
    </div>
  );
}
