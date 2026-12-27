import type { AuditLogDetailDto } from '@lingshu/shared';
import { Accordion, Button, Modal, OpsKvRow, Text, toast } from '@lingshu/ui';

function formatAuditTime(iso: string): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}:${pick('second')}`;
}

export function AuditLogDetailModal(props: {
  readonly detail: AuditLogDetailDto | null;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const detail = props.detail;
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={detail?.actionLabel ?? '审计详情'}
      size="lg"
      footer={
        <Button type="button" variant="secondary" onClick={props.onClose}>
          关闭
        </Button>
      }
    >
      {detail ? (
        <div className="space-y-4">
          <Text>{detail.summary}</Text>
          <OpsKvRow label="操作人" value={`${detail.actor.name} ${detail.actor.id}`} />
          <OpsKvRow label="商家" value={`${detail.tenant.name} ${detail.tenant.id}`} />
          <OpsKvRow label="对象" value={`${detail.target.name} ${detail.target.id}`} />
          <OpsKvRow label="时间" value={formatAuditTime(detail.createdAt)} />
          <div className="flex items-center gap-2">
            <Text size="label" tone="muted">追踪号</Text>
            <Text mono>{detail.traceId}</Text>
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                void navigator.clipboard.writeText(detail.traceId).then(() => toast.success('已复制追踪号'));
              }}
            >
              复制
            </Button>
          </div>
          <OpsKvRow label="客户端 IP" value={detail.clientIp ?? '未记录'} />
          {detail.changes.length > 0 ? (
            <div className="space-y-2">
              {detail.changes.map((change) => (
                <OpsKvRow key={change.label} label={change.label} value={`${change.before} → ${change.after}`} />
              ))}
            </div>
          ) : (
            <Text tone="muted">本次没有字段变化。</Text>
          )}
          <Accordion
            type="single"
            collapsible
            defaultValue={[]}
            items={[
              {
                value: 'raw',
                title: '原始记录',
                content: (
                  <pre className="overflow-auto">
                    <Text mono size="label">
                      {JSON.stringify(detail.raw, null, 2)}
                    </Text>
                  </pre>
                ),
              },
            ]}
          />
        </div>
      ) : (
        <Text tone="muted">正在加载详情…</Text>
      )}
    </Modal>
  );
}
