import { useState } from 'react';
import type { KybAttemptType, KybCheckStatus } from '@lingshu/shared/enums';
import { Button, Divider, EmptyState, Heading, Modal, StatusBadge, Surface, Text, type TagTone } from '@lingshu/ui';
import type { MerchantKybAttemptItem, MerchantKybHistoryItem } from '../../api/kyb-api';
import { formatLocalDateTime } from './kyb-flow';
import { KybInfoRow, KybStatusBadge } from './kyb-fields';

const ATTEMPT_LABEL: Record<KybAttemptType, string> = {
  AUTO_VERIFY: '自动核验',
  MANUAL_REVIEW: '提交人工复审',
  MERCHANT_WITHDRAW: '撤回申请',
  MERCHANT_REVOKE: '自助解除认证',
  ADMIN_APPROVE: '平台复审通过',
  ADMIN_REJECT: '平台复审驳回',
  ADMIN_REVOKE: '平台合规撤销',
};

const CHECK_LABEL: Record<KybCheckStatus, string> = {
  PENDING: '处理中',
  PASSED: '通过',
  FAILED: '未通过',
  ERROR: '异常',
};

const CHECK_TONE: Record<KybCheckStatus, TagTone> = {
  PENDING: 'orange',
  PASSED: 'green',
  FAILED: 'red',
  ERROR: 'red',
};

function AttemptTimelineItem(props: { item: MerchantKybAttemptItem }) {
  return (
    <div className="space-y-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge tone={CHECK_TONE[props.item.checkStatus]}>
          {`${ATTEMPT_LABEL[props.item.attemptType]} · ${CHECK_LABEL[props.item.checkStatus]}`}
        </StatusBadge>
        <Text size="label" tone="muted" mono>{formatLocalDateTime(props.item.createdAt)}</Text>
      </div>
      <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-3">
        <Text size="label" tone="muted" truncate>企业：{props.item.companyName}</Text>
        <Text size="label" tone="muted" mono truncate>代码：{props.item.creditCode}</Text>
        <Text size="label" tone="muted" truncate>法人：{props.item.legalPersonName}</Text>
      </div>
      {props.item.reason ? <Text as="p" size="label">{props.item.reason}</Text> : null}
    </div>
  );
}

/** 商家端「认证流水」Tab：按单据聚合，点击「查看详情」原位弹窗展示完整生命周期，不跳顶。 */
export function KybHistoryPanel(props: {
  history: readonly MerchantKybHistoryItem[];
  attempts: readonly MerchantKybAttemptItem[];
}) {
  const [selected, setSelected] = useState<MerchantKybHistoryItem | null>(null);

  const attemptsByKyb = new Map<string, MerchantKybAttemptItem[]>();
  const orphanAttempts: MerchantKybAttemptItem[] = [];
  for (const item of props.attempts) {
    if (!item.kybId) {
      orphanAttempts.push(item);
      continue;
    }
    const list = attemptsByKyb.get(item.kybId) ?? [];
    list.push(item);
    attemptsByKyb.set(item.kybId, list);
  }

  if (props.history.length === 0 && orphanAttempts.length === 0) {
    return <EmptyState title="暂无认证流水" description="发起企业实名认证后，这里将完整记录每次核验、复审与变更明细。" />;
  }

  const selectedAttempts = selected ? (attemptsByKyb.get(selected.kybId) ?? []) : [];

  return (
    <div className="space-y-4">
      {props.history.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {props.history.map((item) => {
            const count = attemptsByKyb.get(item.kybId)?.length ?? 0;
            return (
              <Surface key={item.kybId} tone="subtle" radius="md" border="hairline" padding="md" className="flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <Text as="p" size="body" weight="semibold" truncate>{item.companyName}</Text>
                      <Text as="p" size="label" tone="muted" mono>{item.creditCode}</Text>
                    </div>
                    <KybStatusBadge status={item.status} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {item.legalPersonName ? <Text size="label" tone="muted">法人：{item.legalPersonName}</Text> : null}
                    <Text size="label" tone="muted" mono>提交：{formatLocalDateTime(item.createdAt)}</Text>
                  </div>
                  {item.rejectReason ? <Text as="p" size="label" tone="danger" truncate>未通过原因：{item.rejectReason}</Text> : null}
                  {item.revokedReason ? <Text as="p" size="label" tone="muted" truncate>解除/撤销原因：{item.revokedReason}</Text> : null}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <Text size="label" tone="subtle" mono>{count} 条流转记录</Text>
                  <Button type="button" variant="secondary" size="sm" onClick={() => setSelected(item)}>
                    查看详情
                  </Button>
                </div>
              </Surface>
            );
          })}
        </div>
      ) : null}

      {orphanAttempts.length > 0 ? (
        <Surface tone="subtle" radius="md" border="hairline" padding="md" className="space-y-2">
          <Heading level={3} size="section">未生成单据的核验尝试</Heading>
          <Surface tone="plain" radius="sm" padding="sm" divided>
            {orphanAttempts.map((item) => <AttemptTimelineItem key={item.id} item={item} />)}
          </Surface>
        </Surface>
      ) : null}

      <Modal
        open={Boolean(selected)}
        onOpenChange={(open) => { if (!open) setSelected(null); }}
        title={selected ? `${selected.companyName} · 认证单据详情` : '认证单据详情'}
        description={selected ? `单号 ${selected.kybId}` : undefined}
        footer={
          <div className="flex justify-end">
            <Button type="button" variant="secondary" onClick={() => setSelected(null)}>关闭</Button>
          </div>
        }
      >
        {selected ? (
          <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1">
            <Surface tone="subtle" radius="md" padding="md" divided>
              <dl>
                <KybInfoRow label="单据状态"><KybStatusBadge status={selected.status} /></KybInfoRow>
                <KybInfoRow label="主体类型">{selected.entityType === 'INDIVIDUAL_BUSINESS' ? '个体工商户' : '企业'}</KybInfoRow>
                <KybInfoRow label="企业名称">{selected.companyName}</KybInfoRow>
                <KybInfoRow label="信用代码" mono>{selected.creditCode}</KybInfoRow>
                {selected.legalPersonName ? (
                  <KybInfoRow label="法定代表人">
                    {selected.legalPersonName}{' '}
                    {selected.legalPersonIdMasked ? <Text tone="muted" mono>{selected.legalPersonIdMasked}</Text> : null}
                  </KybInfoRow>
                ) : null}
                <KybInfoRow label="提交时间" mono>{formatLocalDateTime(selected.createdAt)}</KybInfoRow>
                {selected.verifiedAt ? <KybInfoRow label="认证通过时间" mono>{formatLocalDateTime(selected.verifiedAt)}</KybInfoRow> : null}
                {selected.revokedAt ? <KybInfoRow label="解除/撤销时间" mono>{formatLocalDateTime(selected.revokedAt)}</KybInfoRow> : null}
                {selected.appealNote ? <KybInfoRow label="申诉说明">{selected.appealNote}</KybInfoRow> : null}
                {selected.rejectReason ? <KybInfoRow label="未通过原因">{selected.rejectReason}</KybInfoRow> : null}
                {selected.revokedReason ? <KybInfoRow label="解除/撤销原因">{selected.revokedReason}</KybInfoRow> : null}
              </dl>
            </Surface>

            <Divider />

            <div className="space-y-2">
              <Heading level={3} size="section">单据生命周期流水（{selectedAttempts.length}）</Heading>
              {selectedAttempts.length === 0 ? (
                <Text size="label" tone="muted">该单据暂无操作流水记录</Text>
              ) : (
                <Surface tone="subtle" radius="md" padding="sm" divided>
                  {selectedAttempts.map((item) => <AttemptTimelineItem key={item.id} item={item} />)}
                </Surface>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
