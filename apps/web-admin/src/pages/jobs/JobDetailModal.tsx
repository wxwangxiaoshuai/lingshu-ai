import {Copy} from 'lucide-react';
import {getJobDisplayName, JOB_QUEUE_LABELS, JOB_STATE_LABELS, JOB_TRIGGER_SOURCE_LABELS, type DlqJobDto, type JobDetailDto, } from '@lingshu/shared';
import {Accordion, Button, Divider, Modal, InlineCallout, KeyValueList, PageSkeleton, StatusBadge, Surface, Text, toast, type KeyValueItem, } from '@lingshu/ui';

export interface JobDetailModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly loading?: boolean;
  readonly jobDetail?: JobDetailDto | null;
  readonly dlqDetail?: DlqJobDto | null;
}

function formatIsoTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}

function copyText(value: string, label: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    void navigator.clipboard.writeText(value).then(
      () => toast.success(`已复制${label}`),
      () => toast.error(`复制${label}失败`),
    );
  }
}

/** 递归展平任务信封或返回值对象为结构化键值列表（禁止渲染裸 JSON.stringify） */
function flattenDiagnosticValue(
  value: unknown,
  prefix: string,
  depth = 0,
): KeyValueItem[] {
  if (value === null || value === undefined) {
    return [{ key: prefix, label: prefix, value: '—', mono: true }];
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return [{ key: prefix, label: prefix, value: String(value), mono: true }];
  }
  if (depth >= 5) {
    return [{ key: prefix, label: prefix, value: Array.isArray(value) ? `[${value.length} 项]` : '[嵌套对象]', mono: true }];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return [{ key: prefix, label: prefix, value: '（空列表）', mono: true }];
    }
    return value.flatMap((item, idx) => flattenDiagnosticValue(item, `${prefix}[${idx}]`, depth + 1));
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    return [{ key: prefix, label: prefix, value: '（空对象）', mono: true }];
  }
  return entries.flatMap(([k, v]) =>
    flattenDiagnosticValue(v, prefix ? `${prefix}.${k}` : k, depth + 1),
  );
}

function MetaItem(props: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
  readonly copyLabel?: string;
}) {
  return (
    <div className="space-y-1">
      <Text as="div" size="label" tone="muted">
        {props.label}
      </Text>
      <div className="flex items-center gap-1.5">
        <Text size="body" mono={props.mono} className="break-all">
          {props.value}
        </Text>
        {props.copyLabel && props.value !== '—' ? (
          <Button type="button"
            variant="text"
            size="sm"
            aria-label={`复制${props.copyLabel}`}
            onClick={() => copyText(props.value, props.copyLabel!)}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** 结构化任务/死信详情弹窗（640px）：基础信封中文化呈现，堆栈与原始载荷默认折叠在 Accordion 内 */
export function JobDetailModal({
  open,
  onOpenChange,
  loading = false,
  jobDetail,
  dlqDetail,
}: JobDetailModalProps) {
  const isDlq = Boolean(dlqDetail);
  const title = dlqDetail
    ? `死信详情 · ${getJobDisplayName(dlqDetail.sourceJobName)}`
    : jobDetail
      ? `任务详情 · ${getJobDisplayName(jobDetail.jobName)}`
      : '任务详情';

  const traceId = dlqDetail ? dlqDetail.originalEnvelope.traceId : jobDetail?.traceId ?? null;
  const tenantId = dlqDetail ? dlqDetail.originalEnvelope.tenantId : jobDetail?.tenantId ?? null;
  const triggerSource = dlqDetail
    ? dlqDetail.originalEnvelope.triggerSource
    : jobDetail?.triggerSource ?? null;
  const idempotencyKey = dlqDetail
    ? dlqDetail.originalEnvelope.idempotencyKey
    : jobDetail?.idempotencyKey ?? null;
  const failedReason = dlqDetail ? dlqDetail.failedReason : jobDetail?.failedReason ?? null;
  const stacktrace = dlqDetail ? dlqDetail.stacktrace : jobDetail?.stacktrace ?? [];
  const rawEnvelope = dlqDetail ? dlqDetail.originalEnvelope : jobDetail?.envelope ?? null;

  const accordionItems = [
    ...(stacktrace.length > 0
      ? [
          {
            value: 'stacktrace',
            title: `错误堆栈（${stacktrace.length} 段）`,
            content: (
              <Surface tone="plain" border="hairline" padding="sm" className="max-h-60 overflow-auto">
                <Text as="pre" size="label" mono className="whitespace-pre-wrap break-all">
                  {stacktrace.join('\n\n')}
                </Text>
              </Surface>
            ),
          },
        ]
      : []),
    ...(rawEnvelope
      ? [
          {
            value: 'envelope',
            title: '原始任务信封（诊断折叠）',
            content: (
              <Surface tone="plain" border="hairline" padding="sm" className="max-h-60 overflow-auto">
                <KeyValueList items={flattenDiagnosticValue(rawEnvelope, '')} columns={1} />
              </Surface>
            ),
          },
        ]
      : []),
    ...(!isDlq && jobDetail && jobDetail.returnvalue !== undefined && jobDetail.returnvalue !== null
      ? [
          {
            value: 'returnvalue',
            title: '任务返回值（诊断折叠）',
            content: (
              <Surface tone="plain" border="hairline" padding="sm" className="max-h-60 overflow-auto">
                <KeyValueList items={flattenDiagnosticValue(jobDetail.returnvalue, '返回值')} columns={1} />
              </Surface>
            ),
          },
        ]
      : []),
  ];

  return (
    <Modal open={open} onOpenChange={onOpenChange} size="lg" title={title}>
      {loading ? (
        <PageSkeleton variant="detail" />
      ) : !jobDetail && !dlqDetail ? (
        <Text tone="muted">暂无任务详情数据。</Text>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {isDlq ? (
              <StatusBadge tone="red">死信记录</StatusBadge>
            ) : jobDetail ? (
              <StatusBadge
                tone={
                  jobDetail.state === 'failed'
                    ? 'red'
                    : jobDetail.state === 'completed'
                      ? 'green'
                      : jobDetail.state === 'active'
                        ? 'blue'
                        : 'orange'
                }
              >
                {JOB_STATE_LABELS[jobDetail.state]}
              </StatusBadge>
            ) : null}
            <Text size="label" tone="muted">
              所属队列：
              {JOB_QUEUE_LABELS[dlqDetail ? dlqDetail.sourceQueue : jobDetail!.queueName]}
            </Text>
            {dlqDetail ? (
              <StatusBadge tone={dlqDetail.retryable ? 'blue' : 'gray'}>
                {dlqDetail.retryable ? '可安全重放' : '不可自动重试'}
              </StatusBadge>
            ) : null}
          </div>

          {failedReason ? (
            <InlineCallout tone="error">
              失败原因：{failedReason}
            </InlineCallout>
          ) : null}

          <Surface tone="plain" radius="md" border="hairline" padding="md">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <MetaItem
                label={isDlq ? '死信记录 ID' : '任务 ID'}
                value={dlqDetail ? dlqDetail.dlqJobId : jobDetail!.jobId}
                mono
                copyLabel="任务 ID"
              />
              <MetaItem
                label="链路追踪 ID（TraceId）"
                value={traceId ?? '—'}
                mono
                copyLabel="TraceId"
              />
              <MetaItem
                label="归属租户"
                value={tenantId === 'SYSTEM' ? '系统级（平台）' : (tenantId ?? '—')}
                mono={tenantId !== 'SYSTEM'}
              />
              <MetaItem
                label="触发来源"
                value={triggerSource ? JOB_TRIGGER_SOURCE_LABELS[triggerSource] : '—'}
              />
              <MetaItem label="幂等键" value={idempotencyKey ?? '—'} mono />
              <MetaItem
                label="尝试次数"
                value={
                  dlqDetail
                    ? String(dlqDetail.attemptsMade)
                    : `${jobDetail!.attemptsMade} / ${jobDetail!.maxAttempts}`
                }
                mono
              />
              {dlqDetail ? (
                <>
                  <MetaItem label="原任务 ID" value={dlqDetail.sourceJobId} mono />
                  <MetaItem label="进入死信时间" value={formatIsoTime(dlqDetail.failedAt)} mono />
                </>
              ) : (
                <>
                  <MetaItem label="入队时间" value={formatIsoTime(jobDetail!.timestamp)} mono />
                  <MetaItem label="开始执行时间" value={formatIsoTime(jobDetail!.processedOn)} mono />
                  <MetaItem label="结束时间" value={formatIsoTime(jobDetail!.finishedOn)} mono />
                </>
              )}
            </div>
          </Surface>

          {accordionItems.length > 0 ? (
            <>
              <Divider />
              <Accordion items={accordionItems} />
            </>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
