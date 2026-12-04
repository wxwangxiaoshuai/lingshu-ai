import { useState, type ReactNode } from 'react';
import { Button, Divider, Heading, Modal, StatusBadge, Surface, Tag, Text } from '@lingshu/ui';
import type { AdminKybAttempt, AdminKybDetail, AdminKybRecord } from '../../api/kyb-api';
import { ATTEMPT_LABEL, CHECK_LABEL, CHECK_TONE, formatDateTime, KYB_STATUS_LABEL, KYB_STATUS_TONE } from './kyb-labels';

function ModalRow(props: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[104px_1fr] sm:items-center sm:gap-3">
      <Text as="dt" size="label" tone="muted">{props.label}</Text>
      <Text as="dd" size="body" mono={props.mono} className="min-w-0 break-words">
        {props.children}
      </Text>
    </div>
  );
}

function AttemptRow(props: { item: AdminKybAttempt }) {
  return (
    <div className="space-y-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge tone={CHECK_TONE[props.item.checkStatus]}>
          {`${ATTEMPT_LABEL[props.item.attemptType]} · ${CHECK_LABEL[props.item.checkStatus]}`}
        </StatusBadge>
        <Text size="label" tone="muted" mono>{formatDateTime(props.item.createdAt)}</Text>
      </div>
      <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
        <Text size="label" tone="muted" truncate>提交企业：{props.item.companyName}</Text>
        <Text size="label" tone="muted" mono truncate>信用代码：{props.item.creditCode}</Text>
        <Text size="label" tone="muted" truncate>法定代表人：{props.item.legalPersonName}</Text>
        <Text size="label" tone="muted" mono truncate>操作人：{props.item.actorUserId}</Text>
      </div>
      {props.item.reason ? <Text as="p" size="label">原因/备注：{props.item.reason}</Text> : null}
    </div>
  );
}

/** 管理端「认证流水」Tab：按单据聚合展示全生命周期数据，点击「查看详情」原位弹出 Modal 不跳顶。 */
export function AdminKybHistoryGroups(props: {
  detail: AdminKybDetail;
  currentKybId: string;
}) {
  const [selected, setSelected] = useState<AdminKybRecord | null>(null);

  const attemptsByKyb = new Map<string, AdminKybAttempt[]>();
  const orphanAttempts: AdminKybAttempt[] = [];

  for (const attempt of props.detail.attempts) {
    if (!attempt.kybId) {
      orphanAttempts.push(attempt);
      continue;
    }
    const list = attemptsByKyb.get(attempt.kybId) ?? [];
    list.push(attempt);
    attemptsByKyb.set(attempt.kybId, list);
  }

  const selectedAttempts = selected ? (attemptsByKyb.get(selected.id) ?? []) : [];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <Heading level={3} size="section">同租户认证单据与聚合流水</Heading>
        <Text size="label" tone="muted">
          共 <Text mono weight="semibold">{props.detail.tenantVerifications.length}</Text> 条单据 ·{' '}
          <Text mono weight="semibold">{props.detail.attempts.length}</Text> 条流水
        </Text>
      </div>

      {props.detail.tenantVerifications.length === 0 ? (
        <Text size="label" tone="muted">暂无认证单据记录</Text>
      ) : (
        <div className="space-y-4">
          {props.detail.tenantVerifications.map((item) => {
            const isCurrent = item.id === props.currentKybId;
            const list = attemptsByKyb.get(item.id) ?? [];
            return (
              <Surface
                key={item.id}
                tone={isCurrent ? 'selected' : 'subtle'}
                radius="md"
                border="hairline"
                padding="md"
                className="space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text size="body" weight="semibold" truncate>{item.companyName}</Text>
                      {isCurrent ? <Tag tone="blue">当前审批单</Tag> : null}
                    </div>
                    <Text as="p" size="label" tone="muted" mono>
                      单号 {item.id} · {item.creditCode} · 法人 {item.legalPersonName} · 提交于 {formatDateTime(item.createdAt)}
                    </Text>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge tone={KYB_STATUS_TONE[item.status]}>{KYB_STATUS_LABEL[item.status]}</StatusBadge>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setSelected(item)}>
                      查看详情
                    </Button>
                  </div>
                </div>

                {list.length > 0 ? (
                  <>
                    <Divider />
                    <Surface tone="plain" radius="sm" padding="sm" divided>
                      {list.map((attempt) => <AttemptRow key={attempt.id} item={attempt} />)}
                    </Surface>
                  </>
                ) : (
                  <Text as="p" size="label" tone="subtle">该单据暂无操作流水</Text>
                )}
              </Surface>
            );
          })}
        </div>
      )}

      {orphanAttempts.length > 0 ? (
        <Surface tone="subtle" radius="md" border="hairline" padding="md" className="space-y-2">
          <Text as="p" size="label" weight="semibold">未生成单据的核验尝试（如上游异常）</Text>
          <Surface tone="plain" radius="sm" padding="sm" divided>
            {orphanAttempts.map((attempt) => <AttemptRow key={attempt.id} item={attempt} />)}
          </Surface>
        </Surface>
      ) : null}

      <Modal
        open={Boolean(selected)}
        onOpenChange={(open) => { if (!open) setSelected(null); }}
        title={selected ? `${selected.companyName} · 单据详情` : '单据详情'}
        description={selected ? `认证单号 ${selected.id} · 所属租户 ${selected.tenantId}` : undefined}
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
                <ModalRow label="单据状态">
                  <StatusBadge tone={KYB_STATUS_TONE[selected.status]}>{KYB_STATUS_LABEL[selected.status]}</StatusBadge>
                </ModalRow>
                <ModalRow label="企业名称">{selected.companyName}</ModalRow>
                <ModalRow label="信用代码" mono>{selected.creditCode}</ModalRow>
                <ModalRow label="法定代表人">
                  {selected.legalPersonName}{' '}
                  <Text tone="muted" mono>{selected.legalPersonIdMasked}</Text>
                </ModalRow>
                <ModalRow label="剩余免费核验" mono>{String(selected.remainingFreeAttempts)} 次</ModalRow>
                <ModalRow label="提交时间" mono>{formatDateTime(selected.createdAt)}</ModalRow>
                {selected.verifiedAt ? <ModalRow label="认证通过时间" mono>{formatDateTime(selected.verifiedAt)}</ModalRow> : null}
                {selected.appealNote ? <ModalRow label="申诉说明">{selected.appealNote}</ModalRow> : null}
                {selected.rejectReason ? <ModalRow label="驳回原因">{selected.rejectReason}</ModalRow> : null}
                {selected.revokedReason ? <ModalRow label="撤销原因">{selected.revokedReason}</ModalRow> : null}
              </dl>
            </Surface>

            <Divider />

            <div className="space-y-2">
              <Heading level={3} size="section">该单据生命周期流水（{selectedAttempts.length}）</Heading>
              {selectedAttempts.length === 0 ? (
                <Text size="label" tone="muted">该单据暂无操作流水</Text>
              ) : (
                <Surface tone="subtle" radius="md" padding="sm" divided>
                  {selectedAttempts.map((attempt) => <AttemptRow key={attempt.id} item={attempt} />)}
                </Surface>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
