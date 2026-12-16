import { useEffect, useState } from 'react';
import type { ModelTarget, VideoGenModelConfig } from '@lingshu/shared';
import { MODEL_ASYNC_JOB_STATUS_LABELS } from '@lingshu/shared/model-runtime';
import {
  Button,
  FileUploader,
  FormField,
  InlineCallout,
  SelectInput,
  StepRail,
  Surface,
  Switch,
  Text,
  Textarea,
  type UploadedFile,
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

export interface VideoGenPlaygroundProps {
  readonly target: ModelTarget;
  readonly config?: Partial<VideoGenModelConfig>;
  readonly modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>;
  readonly onCloseModal?: () => void;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片文件失败'));
    reader.readAsDataURL(file);
  });
}

/** 视频生成上下文试跑面板（按模型 config_json 条件展示分辨率/时长/首尾帧/原生音效） */
export function VideoGenPlayground({
  target,
  config,
  modelsByKey,
  onCloseModal,
}: VideoGenPlaygroundProps) {
  const resolutions = config?.supportedResolutions?.length ? config.supportedResolutions : ['720p'];
  const durations = config?.supportedDurations?.length ? config.supportedDurations : [5];
  const supportsFirstFrame = config?.supportsFirstFrame ?? true;
  const supportsLastFrame = config?.supportsLastFrame ?? false;
  const supportsAudio = config?.supportsAudio ?? false;

  const [prompt, setPrompt] = useState('清晨阳光穿过咖啡馆玻璃窗，热气缓缓升起，电影级慢镜头推进');
  const [resolution, setResolution] = useState(resolutions[0] ?? '720p');
  const [duration, setDuration] = useState(String(durations[0] ?? 5));
  const [generateAudio, setGenerateAudio] = useState(false);
  const [firstFrames, setFirstFrames] = useState<UploadedFile[]>([]);
  const [lastFrames, setLastFrames] = useState<UploadedFile[]>([]);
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
        }, 4000);
      } catch {
        // 忽略瞬时抖动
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
      const handle = await adminModelGatewayApi.playgroundMediaVideo({
        target,
        prompt: prompt.trim(),
        resolution: resolution as '480p' | '720p' | '1080p',
        durationSeconds: Number(duration),
        generateAudio: supportsAudio ? generateAudio : false,
        firstFrameUrl: firstFrames[0]?.previewUrl,
        lastFrameUrl: lastFrames[0]?.previewUrl,
      });
      setJobHandle(handle);
      setJobId(handle.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交视频生成试跑失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <FormField label="视频分镜提示词" id="pg-vid-prompt">
        {(c) => (
          <Textarea
            {...c}
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="请输入运镜、主体动作与氛围描述…"
          />
        )}
      </FormField>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <FormField label="视频分辨率" id="pg-vid-res">
          {(c) => (
            <SelectInput
              {...c}
              value={resolution}
              onValueChange={setResolution}
              options={resolutions.map((r) => ({ value: r, label: r.toUpperCase() }))}
            />
          )}
        </FormField>
        <FormField label="生成时长" id="pg-vid-dur">
          {(c) => (
            <SelectInput
              {...c}
              value={duration}
              onValueChange={setDuration}
              options={durations.map((d) => ({ value: String(d), label: `${d} 秒` }))}
            />
          )}
        </FormField>
        {supportsAudio ? (
          <div className="flex items-end pb-1">
            <Switch
              checked={generateAudio}
              onCheckedChange={setGenerateAudio}
              label={generateAudio ? '生成原生音效' : '无声视频'}
            />
          </div>
        ) : null}
      </div>

      {supportsFirstFrame || supportsLastFrame ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {supportsFirstFrame ? (
            <FileUploader
              label="首帧参考图（可选）"
              accept={['image/png', 'image/jpeg', 'image/webp']}
              maxSizeBytes={5 * 1024 * 1024}
              maxCount={1}
              value={firstFrames}
              onUpload={async (file, attempt, onProgress) => {
                onProgress(0.5);
                const dataUrl = await fileToDataUrl(file);
                onProgress(1);
                const uploaded: UploadedFile = {
                  fileId: attempt.key,
                  name: file.name,
                  sizeBytes: file.size,
                  mimeType: file.type,
                  previewUrl: dataUrl,
                };
                setFirstFrames([uploaded]);
                return uploaded;
              }}
              onPreview={async () => firstFrames[0]?.previewUrl ?? ''}
              onRemove={() => setFirstFrames([])}
            />
          ) : null}
          {supportsLastFrame ? (
            <FileUploader
              label="尾帧参考图（可选）"
              accept={['image/png', 'image/jpeg', 'image/webp']}
              maxSizeBytes={5 * 1024 * 1024}
              maxCount={1}
              value={lastFrames}
              onUpload={async (file, attempt, onProgress) => {
                onProgress(0.5);
                const dataUrl = await fileToDataUrl(file);
                onProgress(1);
                const uploaded: UploadedFile = {
                  fileId: attempt.key,
                  name: file.name,
                  sizeBytes: file.size,
                  mimeType: file.type,
                  previewUrl: dataUrl,
                };
                setLastFrames([uploaded]);
                return uploaded;
              }}
              onPreview={async () => lastFrames[0]?.previewUrl ?? ''}
              onRemove={() => setLastFrames([])}
            />
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
          提交视频生成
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
            label="视频生成进度"
            steps={[
              { id: 'v1', label: '已提交至媒资异步通道', detail: `作业号：${jobId}`, status: 'complete' },
              {
                id: 'v2',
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

      {jobDetail?.outputFiles?.some((f) => f.mimeType.startsWith('video/') && f.previewUrl) ? (
        <Surface tone="plain" border="hairline" padding="sm" radius="md" className="space-y-2">
          {jobDetail.outputFiles
            .filter((f) => f.mimeType.startsWith('video/') && f.previewUrl)
            .map((f) => (
              <video
                key={f.fileId}
                src={f.previewUrl!}
                controls
                playsInline
                aria-label={`生成视频试跑成品 ${f.fileId}`}
                className="max-h-72 w-full"
              />
            ))}
        </Surface>
      ) : null}
    </div>
  );
}
