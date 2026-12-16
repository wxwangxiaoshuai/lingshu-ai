import {useEffect, useState} from 'react';
import {MODEL_ASYNC_CAPABILITY_FAMILY_LABELS, MODEL_ASYNC_JOB_STATUS_LABELS, MODEL_BILLING_MODE_LABELS, MODEL_PROTOCOL_LABELS, } from '@lingshu/shared/model-runtime';
import {microsToYuanString} from '@lingshu/shared/money';
import {Divider, Modal, InlineCallout, Skeleton, StatusBadge, StepRail, Surface, Tag, Text, } from '@lingshu/ui';
import {adminModelGatewayApi, type AdminAsyncJobDto} from '../../api/model-gateway-api';

export interface AsyncJobDetailModalProps {
  readonly jobId: string | null;
  readonly onClose: () => void;
}

const INPUT_PARAM_LABELS: Record<string, string> = {
  promptPreview: '提示词摘要',
  textPreview: '合成文本摘要',
  size: '输出尺寸',
  aspectRatio: '画幅比例',
  quality: '画质档位',
  n: '生成张数',
  resolution: '视频分辨率',
  durationSeconds: '生成时长（秒）',
  generateAudio: '原生音画同步',
  hasFirstFrame: '包含首帧图',
  hasLastFrame: '包含尾帧图',
  referenceImageCount: '参考图数量',
  mimeType: '文件类型',
  fileName: '文件名称',
  voiceId: '音色标识',
  speed: '语速倍率',
  format: '输出格式',
  charLength: '原始字数',
  enableDiarization: '说话人分离',
  estimatedDurationSeconds: '预估时长（秒）',
};

function formatParamValue(val: unknown): string {
  if (typeof val === 'boolean') return val ? '开启' : '关闭';
  if (val === null || val === undefined || val === '') return '-';
  return String(val);
}

function formatMultiplier(bps: number): string {
  return `${(bps / 10_000).toFixed(2).replace(/\.?0+$/, '')}x`;
}

function formatMsTimestamp(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/** 640px 异步作业详情弹窗：竖向状态时间轨、结构化键值摘要、COS 成品原位预览与规格倍率成本明细 */
export function AsyncJobDetailModal({ jobId, onClose }: AsyncJobDetailModalProps) {
  const [detail, setDetail] = useState<AdminAsyncJobDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!jobId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    setError(null);
    void adminModelGatewayApi
      .getAsyncJobDetail(jobId)
      .then(setDetail)
      .catch((err) => setError(err instanceof Error ? err.message : '加载异步作业详情失败'))
      .finally(() => setLoading(false));
  }, [jobId]);

  const statusTone =
    detail?.status === 'SUCCEEDED'
      ? 'green'
      : detail?.status === 'FAILED' || detail?.status === 'TIMEOUT'
        ? 'red'
        : detail?.status === 'CANCELLED'
          ? 'gray'
          : 'blue';

  const railSteps = detail
    ? [
        {
          id: 'submit',
          label: '提交与预扣占位',
          detail: `创建于 ${new Date(detail.createdAt).toLocaleString('zh-CN')}`,
          status: 'complete' as const,
        },
        {
          id: 'vendor',
          label: '上游生成与轮询推进',
          detail: detail.vendorTaskId
            ? `上游任务号：${detail.vendorTaskId} · 已轮询 ${detail.pollCount} 次`
            : `已执行 ${detail.pollCount} 次推进`,
          status:
            detail.status === 'PENDING' || detail.status === 'QUEUED' || detail.status === 'RUNNING'
              ? ('current' as const)
              : detail.status === 'FAILED' || detail.status === 'TIMEOUT'
                ? ('blocked' as const)
                : ('complete' as const),
        },
        {
          id: 'transfer',
          label: '安全转存至租户存储',
          detail:
            detail.outputFiles.length > 0
              ? `已安全隔离转存 ${detail.outputFiles.length} 份成品`
              : detail.status === 'TRANSFERRING'
                ? '正在流式转存成品…'
                : '等待成品交付',
          status:
            detail.status === 'SUCCEEDED'
              ? ('complete' as const)
              : detail.status === 'TRANSFERRING'
                ? ('current' as const)
                : ('pending' as const),
        },
        {
          id: 'settle',
          label: '倍率核算与账本结算',
          detail: detail.finishedAt
            ? `终态时间：${new Date(detail.finishedAt).toLocaleString('zh-CN')}`
            : '终态后自动核算结算',
          status:
            detail.status === 'SUCCEEDED'
              ? ('complete' as const)
              : detail.status === 'FAILED' || detail.status === 'TIMEOUT' || detail.status === 'CANCELLED'
                ? ('blocked' as const)
                : ('pending' as const),
        },
      ]
    : [];

  const asrSegments = Array.isArray(detail?.result?.segments)
    ? (detail!.result!.segments as Array<{ startMs: number; endMs: number; text: string; speakerId?: string }>)
    : [];

  return (
    <Modal
      open={Boolean(jobId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      appearance="gateway"
      title="异步模型作业详情"
      description={detail ? `作业编号：${detail.jobId}` : '查看作业状态时间轨、成品预览与倍率成本明细'}
    >
      <div className="space-y-5">
        {loading ? <Skeleton className="h-32 w-full" /> : null}
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {detail ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={statusTone}>{MODEL_ASYNC_JOB_STATUS_LABELS[detail.status]}</StatusBadge>
              <Tag tone="blue">{MODEL_ASYNC_CAPABILITY_FAMILY_LABELS[detail.capabilityFamily]}</Tag>
              {detail.protocol ? <Tag tone="gray">{MODEL_PROTOCOL_LABELS[detail.protocol]}</Tag> : null}
              <Tag tone="turquoise">{MODEL_BILLING_MODE_LABELS[detail.billingMode]}</Tag>
              {detail.retriedFromJobId ? <Tag tone="orange">重发起源：{detail.retriedFromJobId}</Tag> : null}
            </div>

            {detail.errorMessage ? (
              <InlineCallout tone="error">{detail.errorMessage}</InlineCallout>
            ) : null}

            <div className="space-y-2">
              <Text size="label" weight="semibold">作业流转时间轨</Text>
              <StepRail label="异步作业执行状态轨" steps={railSteps} />
            </div>

            <Surface tone="plain" border="hairline" padding="md" radius="lg" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <Text size="label" tone="muted">规格计费倍率</Text>
                <div><Text mono weight="semibold">{formatMultiplier(detail.billingMultiplierBps)}</Text></div>
              </div>
              <div>
                <Text size="label" tone="muted">预扣 / 实扣积分</Text>
                <div>
                  <Text mono weight="semibold">
                    {(detail.billingSummary?.chargedPoints ?? detail.billingSummary?.estimatedPoints ?? 0).toLocaleString()} 点
                  </Text>
                </div>
              </div>
              <div>
                <Text size="label" tone="muted">采购成本</Text>
                <div>
                  <Text mono weight="semibold">
                    ¥{microsToYuanString(detail.billingSummary?.costCnyMicros ?? 0)}
                  </Text>
                </div>
              </div>
              <div>
                <Text size="label" tone="muted">所属租户</Text>
                <div>
                  {detail.tenantName ? (
                    <>
                      <Text as="div" size="body" weight="medium">{detail.tenantName}</Text>
                      <Text as="div" mono size="label" tone="muted">{detail.tenantId}</Text>
                    </>
                  ) : (
                    <Text mono size="label">{detail.tenantId}</Text>
                  )}
                </div>
              </div>
            </Surface>

            {detail.outputFiles.length > 0 ? (
              <div className="space-y-3">
                <Text size="label" weight="semibold">安全存储成品预览</Text>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {detail.outputFiles.map((file) => (
                    <Surface key={file.fileId} tone="plain" border="hairline" padding="sm" radius="md" className="space-y-2">
                      {file.previewUrl && file.mimeType.startsWith('image/') ? (
                        <img
                          src={file.previewUrl}
                          alt={`生成图像成品 ${file.fileId}`}
                          width={file.width ?? 512}
                          height={file.height ?? 512}
                          loading="lazy"
                          className="max-h-56 w-full object-contain"
                        />
                      ) : file.previewUrl && file.mimeType.startsWith('video/') ? (
                        <video
                          src={file.previewUrl}
                          controls
                          playsInline
                          aria-label={`生成视频成品 ${file.fileId}`}
                          className="max-h-56 w-full"
                        />
                      ) : file.previewUrl && file.mimeType.startsWith('audio/') ? (
                        <audio
                          src={file.previewUrl}
                          controls
                          aria-label={`生成音频成品 ${file.fileId}`}
                          className="w-full"
                        />
                      ) : (
                        <Text size="label" tone="muted">已安全隔离存储（暂不可直接预览）</Text>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1 truncate">
                          <Text size="label" mono tone="muted">{file.fileId}</Text>
                        </div>
                        <Text size="label" mono tone="muted" className="shrink-0">
                          {Math.max(1, Math.round(file.sizeBytes / 1024))} KB
                        </Text>
                      </div>
                    </Surface>
                  ))}
                </div>
              </div>
            ) : null}

            {asrSegments.length > 0 ? (
              <div className="space-y-2">
                <Text size="label" weight="semibold">语音转写分句时间轴</Text>
                <Surface tone="plain" border="hairline" padding="md" radius="lg" className="max-h-60 space-y-2 overflow-y-auto">
                  {asrSegments.map((seg, i) => (
                    <div key={`${seg.startMs}_${i}`} className="flex items-start gap-2">
                      <Text size="label" mono tone="muted">
                        {formatMsTimestamp(seg.startMs)}–{formatMsTimestamp(seg.endMs)}
                      </Text>
                      {seg.speakerId ? <Tag tone="gray">发言人 {seg.speakerId}</Tag> : null}
                      <Text size="label">{seg.text}</Text>
                    </div>
                  ))}
                </Surface>
              </div>
            ) : null}

            <Divider />

            <div className="space-y-2">
              <Text size="label" weight="semibold">脱敏输入参数摘要</Text>
              <Surface tone="plain" border="hairline" padding="md" radius="lg" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {Object.entries(detail.inputSummary)
                  .filter(([, v]) => v !== undefined && v !== null && v !== '')
                  .map(([k, v]) => (
                    <div key={k} className="space-y-0.5">
                      <Text size="label" tone="muted">{INPUT_PARAM_LABELS[k] ?? k}</Text>
                      <div><Text size="label">{formatParamValue(v)}</Text></div>
                    </div>
                  ))}
              </Surface>
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
