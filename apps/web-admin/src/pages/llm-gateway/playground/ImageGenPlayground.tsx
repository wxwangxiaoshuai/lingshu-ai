import { useEffect, useState } from 'react';
import type { ImageGenModelConfig, ModelTarget } from '@lingshu/shared';
import { MODEL_ASYNC_JOB_STATUS_LABELS } from '@lingshu/shared/model-runtime';
import {
  Button,
  FormField,
  InlineCallout,
  SelectInput,
  StepRail,
  Surface,
  Text,
  Textarea,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminAsyncJobDto,
  type AdminAsyncJobHandleDto,
  type AdminModelAssetDto,
} from '../../../api/model-gateway-api';
import {
  buildAsyncJobPlaygroundSummary,
  PlaygroundExecutionSummaryBar,
} from '../PlaygroundExecutionSummaryBar';

export interface ImageGenPlaygroundProps {
  readonly target: ModelTarget;
  readonly config?: Partial<ImageGenModelConfig>;
  readonly modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>;
  readonly onCloseModal?: () => void;
}

const QUALITY_LABELS: Record<string, string> = {
  standard: '标准画质',
  hd: '高清画质',
  ultra: '超清画质',
};

/** 图像生成上下文试跑面板（选项 100% 由目标模型 config_json 驱动） */
export function ImageGenPlayground({
  target,
  config,
  modelsByKey,
  onCloseModal,
}: ImageGenPlaygroundProps) {
  const sizes = config?.supportedSizes?.length ? config.supportedSizes : ['1024x1024'];
  const ratios = config?.supportedAspectRatios?.length ? config.supportedAspectRatios : ['1:1', '16:9', '9:16'];
  const maxN = config?.maxImagesPerCall ?? 4;
  const qualityKeys = Object.keys(config?.qualityMultipliers ?? { standard: 10_000 }).filter(
    (k) => (config?.qualityMultipliers as Record<string, number | undefined> | undefined)?.[k] !== undefined || k === 'standard',
  );

  const [prompt, setPrompt] = useState('极简白色工作室光影下的手冲咖啡陶瓷杯，商业产品摄影质感');
  const [size, setSize] = useState(sizes[0] ?? '1024x1024');
  const [aspectRatio, setAspectRatio] = useState(ratios[0] ?? '1:1');
  const [quality, setQuality] = useState<'standard' | 'hd' | 'ultra'>('standard');
  const [n, setN] = useState('1');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobHandle, setJobHandle] = useState<AdminAsyncJobHandleDto | null>(null);
  const [jobDetail, setJobDetail] = useState<AdminAsyncJobDto | null>(null);

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await adminModelGatewayApi.getAsyncJobDetail(jobId);
        if (!active) return;
        setJobDetail(res);
        if (res.status === 'SUCCEEDED' || res.status === 'FAILED' || res.status === 'TIMEOUT' || res.status === 'CANCELLED') {
          return;
        }
        setTimeout(() => {
          if (active) void poll();
        }, 2500);
      } catch {
        // 忽略瞬时轮询抖动
      }
    };
    void poll();
    return () => {
      active = false;
    };
  }, [jobId]);

  async function handleSubmit() {
    if (!prompt.trim()) return;
    setSubmitting(true);
    setError(null);
    setJobHandle(null);
    setJobDetail(null);
    try {
      const handle = await adminModelGatewayApi.playgroundMediaImage({
        target,
        prompt: prompt.trim(),
        size,
        aspectRatio: aspectRatio as '1:1' | '16:9' | '9:16' | '4:3' | '3:4',
        quality,
        n: Number(n),
      });
      setJobHandle(handle);
      setJobId(handle.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交图像生成试跑失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <FormField label="画面描述提示词" id="pg-img-prompt">
        {(c) => (
          <Textarea
            {...c}
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="请输入希望生成的画面主体、光影与构图…"
          />
        )}
      </FormField>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <FormField label="输出尺寸" id="pg-img-size">
          {(c) => (
            <SelectInput
              {...c}
              value={size}
              onValueChange={setSize}
              options={sizes.map((s) => ({ value: s, label: s }))}
            />
          )}
        </FormField>
        <FormField label="画幅比例" id="pg-img-ratio">
          {(c) => (
            <SelectInput
              {...c}
              value={aspectRatio}
              onValueChange={setAspectRatio}
              options={ratios.map((r) => ({ value: r, label: r }))}
            />
          )}
        </FormField>
        <FormField label="画质档位" id="pg-img-quality">
          {(c) => (
            <SelectInput
              {...c}
              value={quality}
              onValueChange={(v) => setQuality(v as 'standard' | 'hd' | 'ultra')}
              options={qualityKeys.map((k) => ({ value: k, label: QUALITY_LABELS[k] ?? k }))}
            />
          )}
        </FormField>
        <FormField label="生成张数" id="pg-img-n">
          {(c) => (
            <SelectInput
              {...c}
              value={n}
              onValueChange={setN}
              options={Array.from({ length: Math.min(4, Math.max(1, maxN)) }, (_, i) => ({
                value: String(i + 1),
                label: `${i + 1} 张`,
              }))}
            />
          )}
        </FormField>
      </div>

      <div className="flex items-center gap-2">
        <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
          开始生成图像
        </Button>
        {jobId && onCloseModal ? (
          <Button type="button" variant="secondary" onClick={onCloseModal}>
            关闭弹窗，后台继续
          </Button>
        ) : null}
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {jobId ? (
        <div className="space-y-3">
          <PlaygroundExecutionSummaryBar
            summary={buildAsyncJobPlaygroundSummary(target, jobHandle, jobDetail, modelsByKey)}
          />
          <InlineCallout tone="info">
            任务已提交至后台队列处理，可留在当前页等待成品，或关闭弹窗后在「异步任务」中查看进度。
          </InlineCallout>
          <StepRail
            label="图像生成进度"
            steps={[
              { id: 's1', label: '已提交至队列', detail: `作业号：${jobId}`, status: 'complete' },
              {
                id: 's2',
                label: '上游生成与安全转存',
                detail: jobDetail ? MODEL_ASYNC_JOB_STATUS_LABELS[jobDetail.status] : '排队中',
                status:
                  jobDetail?.status === 'SUCCEEDED'
                    ? 'complete'
                    : jobDetail?.status === 'FAILED' || jobDetail?.status === 'TIMEOUT'
                      ? 'blocked'
                      : 'current',
              },
            ]}
          />
        </div>
      ) : null}

      {jobDetail?.outputFiles && jobDetail.outputFiles.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {jobDetail.outputFiles.map((f) => (
            <Surface key={f.fileId} tone="plain" border="hairline" padding="sm" radius="md" className="space-y-2">
              {f.previewUrl ? (
                <img
                  src={f.previewUrl}
                  alt={`试跑成品 ${f.fileId}`}
                  width={f.width ?? 512}
                  height={f.height ?? 512}
                  loading="lazy"
                  className="max-h-60 w-full object-contain"
                />
              ) : null}
              <Text size="label" mono tone="muted">{f.fileId}</Text>
            </Surface>
          ))}
        </div>
      ) : null}
    </div>
  );
}
