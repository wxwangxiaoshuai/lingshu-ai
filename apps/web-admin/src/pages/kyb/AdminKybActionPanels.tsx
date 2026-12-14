import { useState } from 'react';
import {
  AlertDialog,
  Button,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  Textarea,
} from '@lingshu/ui';

/** 原型驳回快捷标签 → 写入原因文本 */
const REJECT_QUICK: readonly { label: string; note: string }[] = [
  { label: '证照模糊', note: '营业执照照片模糊或关键信息被遮挡，请重新上传清晰原件' },
  { label: '信息不一致', note: '填写的企业名称或信用代码与营业执照不一致，请核对后重提' },
];

/** 待复审底部操作：驳回 / 审核通过均走弹窗，对齐原型 opsDialog */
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

  return (
    <>
      <div className="admin-ops-end-ops">
        <Button type="button" variant="secondary" onClick={() => props.onRejecting(true)}>
          驳回
        </Button>
        <Button type="button" variant="primary" loading={props.busy} onClick={() => setConfirming(true)}>
          审核通过
        </Button>
      </div>

      <Modal
        open={props.rejecting}
        onOpenChange={(open) => {
          if (!open) {
            props.onRejecting(false);
            props.onNote('');
          }
        }}
        title="驳回"
        description="驳回原因会展示给商家。"
        footer={
          <div className="admin-ops-end-ops" style={{ marginTop: 0 }}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                props.onRejecting(false);
                props.onNote('');
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={!rejectOk}
              loading={props.busy}
              onClick={props.onReject}
            >
              确认驳回
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <InlineCallout tone="info">驳回原因会展示给商家。</InlineCallout>
          <div className="admin-ops-end-ops" style={{ marginTop: 0, justifyContent: 'flex-start' }}>
            {REJECT_QUICK.map((item) => (
              <Button
                key={item.label}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => props.onNote(item.note)}
              >
                {item.label}
              </Button>
            ))}
          </div>
          <FormField label="驳回原因" description="至少 2 个字">
            {(control) => (
              <Textarea
                {...control}
                name="reviewNote"
                autoComplete="off"
                rows={3}
                placeholder="请写明驳回原因…"
                value={props.note}
                onChange={(event) => props.onNote(event.target.value)}
              />
            )}
          </FormField>
        </div>
      </Modal>

      <AlertDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="审核通过"
        description="确认企业名称、信用代码与证照原件一致后通过复审。"
        confirmLabel="确认审核通过"
        loading={props.busy}
        onConfirm={props.onApprove}
      />
    </>
  );
}

/** 已通过底部操作：撤销认证弹窗 */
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

  return (
    <>
      <div className="admin-ops-end-ops">
        <Button type="button" variant="secondary" onClick={() => props.onOpen(true)}>
          撤销认证
        </Button>
      </div>

      <Modal
        open={props.open}
        onOpenChange={(open) => {
          if (!open) {
            props.onOpen(false);
            props.onReason('');
            props.onReset(false);
          }
        }}
        title="撤销认证"
        footer={
          <div className="admin-ops-end-ops" style={{ marginTop: 0 }}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                props.onOpen(false);
                props.onReason('');
                props.onReset(false);
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={!ok}
              loading={props.busy}
              onClick={props.onConfirm}
            >
              确认撤销认证
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="撤销原因" description="至少 5 个字，记入合规审计流水">
            {(control) => (
              <Textarea
                {...control}
                name="revokeReason"
                autoComplete="off"
                rows={3}
                placeholder="请填写合规撤销原因…"
                value={props.reason}
                onChange={(event) => props.onReason(event.target.value)}
              />
            )}
          </FormField>
          <FormField label="恢复免费核验次数">
            {(control) => (
              <SelectInput
                id={control.id}
                aria-label="恢复免费核验次数"
                value={props.resetAttempts ? 'yes' : 'no'}
                options={[
                  { value: 'no', label: '否' },
                  { value: 'yes', label: '是' },
                ]}
                onValueChange={(value) => props.onReset(value === 'yes')}
              />
            )}
          </FormField>
        </div>
      </Modal>
    </>
  );
}
