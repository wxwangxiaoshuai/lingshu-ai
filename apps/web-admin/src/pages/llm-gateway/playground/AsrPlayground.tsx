import { useState } from 'react';
import type { AsrModelConfig, ModelTarget } from '@lingshu/shared';
import {
  Button,
  FileUploader,
  FormField,
  InlineCallout,
  Surface,
  Switch,
  Tag,
  Text,
  TextInput,
  type UploadedFile,
} from '@lingshu/ui';
import { adminModelGatewayApi, type AdminModelAssetDto } from '../../../api/model-gateway-api';
import {
  buildPlaygroundSummary,
  PlaygroundExecutionSummaryBar,
  type PlaygroundExecutionSummary,
} from '../PlaygroundExecutionSummaryBar';

export interface AsrPlaygroundProps {
  readonly target: ModelTarget;
  readonly config?: Partial<AsrModelConfig>;
  readonly modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取音频文件失败'));
    reader.readAsDataURL(file);
  });
}

function formatMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 语音转写上下文试跑面板（复用 @lingshu/ui FileUploader，支持示例音频与分句时间轴） */
export function AsrPlayground({ target, config, modelsByKey }: AsrPlaygroundProps) {
  const supportsDiarization = config?.supportsDiarization ?? false;
  const supportsHotwords = config?.supportsHotwords ?? true;

  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [audioBase64, setAudioBase64] = useState<string | undefined>();
  const [fileName, setFileName] = useState('sample.wav');
  const [mimeType, setMimeType] = useState('audio/wav');
  const [enableDiarization, setEnableDiarization] = useState(false);
  const [hotwordsText, setHotwordsText] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    text: string;
    segments: ReadonlyArray<{ startMs: number; endMs: number; text: string; speakerId?: string }>;
    durationMs: number;
  } | null>(null);
  const [summary, setSummary] = useState<PlaygroundExecutionSummary | null>(null);

  async function handleRun() {
    setRunning(true);
    setError(null);
    setSummary(null);
    try {
      const hotwords = hotwordsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await adminModelGatewayApi.playgroundSpeechAsr({
        target,
        audioBase64,
        fileName,
        mimeType,
        enableDiarization: supportsDiarization ? enableDiarization : false,
        hotwords: hotwords.length > 0 ? hotwords : undefined,
      });
      setResult(res);
      setSummary(buildPlaygroundSummary(target, res.meta, res.billingSummary, modelsByKey));
    } catch (err) {
      setError(err instanceof Error ? err.message : '语音转写试跑失败');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <FileUploader
        label="上传试跑音频（≤ 10MB，不上传则使用内置示例音频）"
        accept={['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'audio/flac', 'audio/webm']}
        maxSizeBytes={10 * 1024 * 1024}
        maxCount={1}
        value={uploadedFiles}
        onUpload={async (file, attempt, onProgress) => {
          onProgress(0.5);
          const b64 = await fileToBase64(file);
          onProgress(1);
          setFileName(file.name);
          setMimeType(file.type || 'audio/mpeg');
          setAudioBase64(b64);
          const uploaded: UploadedFile = {
            fileId: attempt.key,
            name: file.name,
            sizeBytes: file.size,
            mimeType: file.type,
          };
          setUploadedFiles([uploaded]);
          return uploaded;
        }}
        onPreview={async () => ''}
        onRemove={() => {
          setUploadedFiles([]);
          setAudioBase64(undefined);
        }}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {supportsHotwords ? (
          <FormField label="行业热词（逗号分隔，可选）" id="pg-asr-hotwords">
            {(c) => (
              <TextInput
                {...c}
                placeholder="如 畅营家, 企微, 算力积分…"
                value={hotwordsText}
                onChange={(e) => setHotwordsText(e.target.value)}
              />
            )}
          </FormField>
        ) : null}
        {supportsDiarization ? (
          <div className="flex items-end pb-1">
            <Switch
              checked={enableDiarization}
              onCheckedChange={setEnableDiarization}
              label={enableDiarization ? '开启说话人分离' : '关闭说话人分离'}
            />
          </div>
        ) : null}
      </div>

      <Button type="button" variant="primary" loading={running} onClick={() => void handleRun()}>
        开始语音转写
      </Button>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <PlaygroundExecutionSummaryBar summary={summary} />

      {result ? (
        <Surface tone="plain" border="hairline" padding="md" radius="lg" className="space-y-3">
          <div className="flex items-center justify-between">
            <Text size="label" weight="semibold">转写全文</Text>
            <Text size="label" mono tone="muted">有效时长 {Math.ceil(result.durationMs / 1000)} 秒</Text>
          </div>
          <Text size="body">{result.text || '（未识别出有效语音内容）'}</Text>
          {result.segments.length > 0 ? (
            <div className="space-y-1.5 pt-2">
              <Text size="label" weight="semibold">分句时间轴</Text>
              {result.segments.map((seg, i) => (
                <div key={`${seg.startMs}_${i}`} className="flex items-start gap-2">
                  <Text size="label" mono tone="muted">{formatMs(seg.startMs)}–{formatMs(seg.endMs)}</Text>
                  {seg.speakerId ? <Tag tone="gray">发言人 {seg.speakerId}</Tag> : null}
                  <Text size="label">{seg.text}</Text>
                </div>
              ))}
            </div>
          ) : null}
        </Surface>
      ) : null}
    </div>
  );
}
