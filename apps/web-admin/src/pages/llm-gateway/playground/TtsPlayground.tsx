import { useState } from 'react';
import type { ModelTarget, TtsModelConfig } from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  FormField,
  InlineCallout,
  SelectInput,
  Surface,
  Tag,
  Text,
  Textarea,
  TextInput,
} from '@lingshu/ui';
import { adminModelGatewayApi, type AdminModelAssetDto } from '../../../api/model-gateway-api';
import {
  buildPlaygroundSummary,
  PlaygroundExecutionSummaryBar,
  type PlaygroundExecutionSummary,
} from '../PlaygroundExecutionSummaryBar';

export interface TtsPlaygroundProps {
  readonly target: ModelTarget;
  readonly config?: Partial<TtsModelConfig>;
  readonly modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>;
}

/** 语音合成上下文试跑面板（下拉渲染目标模型 voiceCatalog，并支持透传自定义音色 ID） */
export function TtsPlayground({ target, config, modelsByKey }: TtsPlaygroundProps) {
  const catalog = config?.voiceCatalog ?? [];
  const allowCustomVoiceId = config?.allowCustomVoiceId ?? true;
  const formats = config?.supportedFormats?.length ? config.supportedFormats : ['mp3', 'wav'];

  const [text, setText] = useState('欢迎使用灵枢 AI 语音合成引擎，让每一次客户触达都清晰自然。');
  const [selectedVoice, setSelectedVoice] = useState(config?.defaultVoice || catalog[0]?.id || '');
  const [customVoiceId, setCustomVoiceId] = useState('');
  const [speed, setSpeed] = useState('1.0');
  const [format, setFormat] = useState(formats[0] ?? 'mp3');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    audioDataUrl: string | null;
    billedChars: number;
    charCountMode: 'unicode' | 'cjk_double';
    voiceId: string;
    billingSummary?: { costCnyMicros: number };
  } | null>(null);
  const [summary, setSummary] = useState<PlaygroundExecutionSummary | null>(null);

  async function handleRun() {
    if (!text.trim()) return;
    setRunning(true);
    setError(null);
    setSummary(null);
    try {
      const effectiveVoiceId = customVoiceId.trim() || selectedVoice || undefined;
      const res = await adminModelGatewayApi.playgroundSpeechTts({
        target,
        text: text.trim(),
        voiceId: effectiveVoiceId,
        speed: Number(speed),
        format: format as 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac',
      });
      setResult(res);
      setSummary(buildPlaygroundSummary(target, res.meta, res.billingSummary, modelsByKey));
    } catch (err) {
      setError(err instanceof Error ? err.message : '语音合成试跑失败');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <FormField label="试听文本" id="pg-tts-text">
        {(c) => (
          <Textarea
            {...c}
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="请输入待合成语音的文本…"
          />
        )}
      </FormField>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {catalog.length > 0 ? (
          <FormField label="预设音色" id="pg-tts-voice">
            {(c) => (
              <SelectInput
                {...c}
                value={selectedVoice}
                onValueChange={setSelectedVoice}
                options={catalog.map((v) => ({ value: v.id, label: `${v.label}（${v.id}）` }))}
              />
            )}
          </FormField>
        ) : null}

        {allowCustomVoiceId ? (
          <FormField label="自定义音色标识（优先）" id="pg-tts-custom-voice">
            {(c) => (
              <TextInput
                {...c}
                placeholder="留空则使用所选预设音色…"
                value={customVoiceId}
                onChange={(e) => setCustomVoiceId(e.target.value)}
              />
            )}
          </FormField>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          <FormField label="语速" id="pg-tts-speed">
            {(c) => (
              <SelectInput
                {...c}
                value={speed}
                onValueChange={setSpeed}
                options={[
                  { value: '0.8', label: '0.8x' },
                  { value: '1.0', label: '1.0x' },
                  { value: '1.2', label: '1.2x' },
                  { value: '1.5', label: '1.5x' },
                ]}
              />
            )}
          </FormField>
          <FormField label="输出格式" id="pg-tts-fmt">
            {(c) => (
              <SelectInput
                {...c}
                value={format}
                onValueChange={setFormat}
                options={formats.map((f) => ({ value: f, label: f.toUpperCase() }))}
              />
            )}
          </FormField>
        </div>
      </div>

      <Button type="button" variant="primary" loading={running} onClick={() => void handleRun()}>
        合成并试听
      </Button>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <PlaygroundExecutionSummaryBar summary={summary} />

      {result ? (
        <Surface tone="plain" border="hairline" padding="md" radius="lg" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone="blue">
              计费字符数：<Text mono>{result.billedChars}</Text>
            </Tag>
            <Tag tone="gray">
              {result.charCountMode === 'cjk_double' ? '中文按双字符计费' : '按统一字符数计费'}
            </Tag>
            <Tag tone="turquoise">音色：{result.voiceId}</Tag>
            {result.billingSummary ? (
              <Text size="label" mono tone="muted">
                估算采购成本：¥{microsToYuanString(result.billingSummary.costCnyMicros)}
              </Text>
            ) : null}
          </div>
          {result.audioDataUrl ? (
            <audio src={result.audioDataUrl} controls className="w-full" />
          ) : (
            <Text size="label" tone="muted">未返回可播放音频流</Text>
          )}
        </Surface>
      ) : null}
    </div>
  );
}
