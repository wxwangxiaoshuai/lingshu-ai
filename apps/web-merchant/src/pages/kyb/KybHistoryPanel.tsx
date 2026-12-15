import { KybMaterials } from './KybLicensePreview';
import { useMemo, useState } from 'react';
import type { KybAttemptType, KybCheckStatus } from '@lingshu/shared/enums';
import { FileText } from 'lucide-react';
import { Button, EmptyState, Modal, RecordLines, VerifyRecord, VerifyTip } from '@lingshu/ui';
import type { MerchantKybAttemptItem, MerchantKybHistoryItem } from '../../api/kyb-api';
import {
  formatArchiveDateTime,
  formatHistoryDateTime,
  maskCreditCodeDisplay,
  maskLegalPersonDisplay,
} from './kyb-flow';

const ATTEMPT_LABEL: Record<KybAttemptType, string> = {
  AUTO_VERIFY: '自动核验',
  MANUAL_REVIEW: '人工复审',
  MERCHANT_WITHDRAW: '人工复审',
  MERCHANT_REVOKE: '自助解除',
  ADMIN_APPROVE: '平台复审',
  ADMIN_REJECT: '平台复审',
  ADMIN_REVOKE: '平台撤销',
};

const CHECK_LABEL: Record<KybCheckStatus, string> = {
  PENDING: '处理中',
  PASSED: '通过',
  FAILED: '未通过',
  ERROR: '异常',
};

function attemptResultLabel(item: MerchantKybAttemptItem): string {
  if (item.attemptType === 'MERCHANT_WITHDRAW') return '已撤回';
  if (item.attemptType === 'MERCHANT_REVOKE' || item.attemptType === 'ADMIN_REVOKE') return '已解除';
  if (item.attemptType === 'ADMIN_REJECT') return '未通过';
  return CHECK_LABEL[item.checkStatus];
}

function isPassedResult(item: MerchantKybAttemptItem): boolean {
  return item.checkStatus === 'PASSED'
    && item.attemptType !== 'MERCHANT_WITHDRAW'
    && item.attemptType !== 'MERCHANT_REVOKE'
    && item.attemptType !== 'ADMIN_REVOKE';
}

/** 商家端「认证流水」：按核验尝试对齐设计稿行结构（方式 / 企业 / 时间 / 结果）。 */
export function KybHistoryPanel(props: {
  history: readonly MerchantKybHistoryItem[];
  attempts: readonly MerchantKybAttemptItem[];
}) {
  const [selected, setSelected] = useState<MerchantKybAttemptItem | null>(null);

  const rows = useMemo(() => {
    return [...props.attempts].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }, [props.attempts]);

  const historyById = useMemo(() => {
    const map = new Map<string, MerchantKybHistoryItem>();
    for (const item of props.history) map.set(item.kybId, item);
    return map;
  }, [props.history]);

  if (rows.length === 0) {
    return <EmptyState title="暂无认证流水" description="发起企业实名认证后，这里将完整记录每次核验、复审与变更明细。" />;
  }

  const dossier = selected?.kybId ? historyById.get(selected.kybId) : undefined;

  return (
    <div>
      {rows.map((item) => (
        <VerifyRecord
          key={item.id}
          icon={<FileText strokeWidth={1.75} aria-hidden="true" />}
          title={ATTEMPT_LABEL[item.attemptType]}
          meta={(
            <>
              <small>{item.companyName}</small>
              <small>{formatHistoryDateTime(item.createdAt)}</small>
            </>
          )}
          status={attemptResultLabel(item)}
          statusTone={isPassedResult(item) ? 'done' : 'default'}
          action={(
            <Button type="button" variant="link" size="sm" onClick={() => setSelected(item)}>
              查看详情
            </Button>
          )}
        />
      ))}

      <Modal
        open={Boolean(selected)}
        onOpenChange={(open) => { if (!open) setSelected(null); }}
        size="lg"
        title="流水详情"
        description={selected ? ATTEMPT_LABEL[selected.attemptType] + ' · ' + attemptResultLabel(selected) : undefined}
        footer={
          <div className="flex justify-end">
            <Button type="button" variant="secondary" onClick={() => setSelected(null)}>关闭</Button>
          </div>
        }
      >
        {selected ? (
          <div className="verify-detail">
            {selected.reason ? <VerifyTip tone="warn">{selected.reason}</VerifyTip> : null}
            <RecordLines
              items={[
                { label: '认证方式', value: ATTEMPT_LABEL[selected.attemptType] },
                { label: '提交时间', value: formatArchiveDateTime(selected.createdAt) },
                { label: '主体类型', value: !dossier?.entityType ? '—' : dossier.entityType === 'INDIVIDUAL_BUSINESS' ? '个体工商户' : '企业' },
                { label: '企业名称', value: selected.companyName },
                { label: '统一社会信用代码', value: maskCreditCodeDisplay(selected.creditCode) },
                { label: '法定代表人', value: maskLegalPersonDisplay(selected.legalPersonName) },
                { label: '办理结果', value: attemptResultLabel(selected) },
                ...(dossier?.verifiedAt ? [{ label: '认证时间', value: formatArchiveDateTime(dossier.verifiedAt) }] : []),
              ]}
            />
            {dossier?.appealNote && <VerifyTip>复审说明 · {dossier.appealNote}</VerifyTip>}
            <KybMaterials key={selected.id} files={selected.materials} />
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
