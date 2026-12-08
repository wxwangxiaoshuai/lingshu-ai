import { useEffect, useState } from 'react';
import {
  Button,
  FormField,
  Modal,
  Textarea,
  toast,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import {
  adminComplianceApi,
  type ComplianceWordEntryDto,
} from '../../api/compliance-api';

export interface RevokeWhitelistModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: ComplianceWordEntryDto | null;
  readonly onRevoked: () => Promise<void>;
}

/** 撤回租户资质白名单弹窗（COPY-06，原因必填 2–300 字） */
export function RevokeWhitelistModal({
  open,
  onOpenChange,
  target,
  onRevoked,
}: RevokeWhitelistModalProps) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('');
      setError(undefined);
    }
  }, [open]);

  const handleConfirm = async () => {
    if (!target) return;
    const trimmed = reason.trim();
    if (trimmed.length < 2 || trimmed.length > 300) {
      setError('撤回原因须填写 2–300 字');
      return;
    }
    setError(undefined);
    setSubmitting(true);
    try {
      await adminComplianceApi.revokeTenantWhitelist(target.id, trimmed);
      toast.success('已撤回该租户资质白名单并热刷新规则');
      onOpenChange(false);
      await onRevoked();
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="撤回租户资质白名单"
      description="撤回后将立即失效并热刷新该租户合规规则，操作会记入审计日志。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button variant="danger" loading={submitting} onClick={() => void handleConfirm()}>
            确认撤回
          </Button>
        </div>
      }
    >
      <FormField
        label={`撤回原因（白名单词：${target?.word ?? ''}）`}
       
        description="请明确说明资质过期、核验不符或违规举报等具体依据（2–300 字）"
        error={error}
      >
        {(c) => (
          <Textarea
            {...c}
            rows={4}
            placeholder="例如：所上传特妆批件已过期，核实未续期"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </FormField>
    </Modal>
  );
}
