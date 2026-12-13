import { useEffect, useRef, useState } from 'react';
import type {
  AsrModelConfig,
  ImageGenModelConfig,
  ModelConfigJson,
  ModelTarget,
  ModelType,
  ModerationModelConfig,
  TtsModelConfig,
  VideoGenModelConfig,
} from '@lingshu/shared';
import {
  GUARDRAIL_IMAGE_MAX_BYTES,
  MODALITY_KEYS,
  MODALITY_KEY_LABELS,
  OCR_ENGINE_LABELS,
  THINKING_POLICY_LABELS,
} from '@lingshu/shared/model-runtime';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  AiConversation,
  AiDecisionCard,
  AiMessageBubble,
  AiPromptComposer,
  Button,
  Drawer,
  FileUploader,
  FormField,
  InlineCallout,
  LocalFilePicker,
  Progress,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Tag,
  Text,
  Textarea,
  TextInput,
  type UploadedFile,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import {
  buildPlaygroundSummary,
  PlaygroundExecutionSummaryBar,
  type PlaygroundExecutionSummary,
} from './PlaygroundExecutionSummaryBar';
import { ImageGenPlayground } from './playground/ImageGenPlayground';
import { VideoGenPlayground } from './playground/VideoGenPlayground';
import { AsrPlayground } from './playground/AsrPlayground';
import { TtsPlayground } from './playground/TtsPlayground';

export interface ModelPlaygroundDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: ModelTarget | null;
  readonly targetLabel: string;
  readonly modelType?: ModelType;
  readonly configJson?: ModelConfigJson;
  readonly modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>;
  readonly profilesByKey?: ReadonlyMap<string, AdminRoutingProfileDto>;
  readonly onSwitchToProfile?: (profile: AdminRoutingProfileDto) => void;
}

type PlaygroundMode = 'stream' | 'jev' | 'embedding' | 'rerank' | 'ocr' | 'moderation';

/** 根据模型主类型返回该模型允许试跑的能力模式（严禁展示模型不具备的无关能力） */
function getAllowedPlaygroundModes(
  modelType: ModelType,
): ReadonlyArray<{ readonly value: PlaygroundMode; readonly label: string }> {
  switch (modelType) {
    case 'embedding':
      return [{ value: 'embedding', label: '向量相似度' }];
    case 'rerank':
      return [{ value: 'rerank', label: '重排打分' }];
    case 'ocr':
      return [{ value: 'ocr', label: '文档解析' }];
    case 'moderation':
      return [{ value: 'moderation', label: '安全审核' }];
    case 'llm':
    default:
      return [
        { value: 'stream', label: '对话' },
        { value: 'jev', label: '判定' },
      ];
  }
}

interface PlaygroundTurn {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly reasoning?: string;
  readonly streaming?: boolean;
  readonly meta?: string | null;
}

const CHAT_QUICK_PROMPTS = [
  '请用一句简洁合规的中文介绍灵枢 AI 智能增长工作台。',
  '把「全场最低价，三天见效包治百病」改写为合规的门店推广文案，并列出修改点。',
];

const DECISION_QUICK_PROMPTS = [
  '判断以下推广文案是否符合广告法规范：「精选天然草本配方，温和滋润肌肤」。',
  '判断以下推广文案是否符合广告法规范：「全网第一效果，七天根治敏感肌」。',
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

/** 720px 产品级自适应上下文试跑抽屉：覆盖对话/判定/向量相似度/重排打分/文档解析/内容安全审核 */
export function ModelPlaygroundDrawer(props: ModelPlaygroundDrawerProps) {
  const [mode, setMode] = useState<PlaygroundMode>('stream');
  const [prompt, setPrompt] = useState('');
  const [turns, setTurns] = useState<readonly PlaygroundTurn[]>([]);
  const [enableThinking, setEnableThinking] = useState(false);
  const [chatAttachments, setChatAttachments] = useState<
    Array<{ type: 'image' | 'audio' | 'video' | 'file'; dataUrlOrUrl: string; mimeType: string; fileName: string }>
  >([]);
  const [videoUrlDraft, setVideoUrlDraft] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [executionSummary, setExecutionSummary] = useState<PlaygroundExecutionSummary | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Jev 状态
  const [jevResult, setJevResult] = useState<{
    readonly conclusion: string;
    readonly confidenceBps: number;
    readonly calibrated: boolean;
    readonly reason: string;
  } | null>(null);

  // Embedding 状态
  const [textA, setTextA] = useState('灵枢 AI 帮助连锁门店自动撰写合规种草文案并沉淀品牌知识库。');
  const [textB, setTextB] = useState('门店使用 AI 工具生成符合广告法的推广内容与商品卖点资料。');
  const [embDims, setEmbDims] = useState('');
  const [embResult, setEmbResult] = useState<{
    readonly dimensions: number;
    readonly vectorAPreview: readonly number[];
    readonly cosineSimilarity: number;
    readonly similarityPercent: number;
    readonly inputTokens: number;
    readonly costCnyMicros: number;
    readonly latencyMs: number;
  } | null>(null);

  // Rerank 状态
  const [rerankQuery, setRerankQuery] = useState('门店会员充值后如何申请退款？');
  const [rerankDocsText, setRerankDocsText] = useState(
    '门店营业时间为每日 09:00 至 21:00。\n会员储值卡余额未消费部分支持 7 天内原路退款，需由店长在后台发起审核。\n新客首单可享 9 折优惠券。',
  );
  const [rerankResult, setRerankResult] = useState<
    ReadonlyArray<{ index: number; relevanceScore: number; relevanceBps: number; document?: string }>
  >([]);

  // OCR 状态
  const [ocrSampleId, setOcrSampleId] = useState<'menu_table' | 'invoice_scan'>('menu_table');
  const [ocrUploaded, setOcrUploaded] = useState<readonly UploadedFile[]>([]);
  const [ocrFilePayload, setOcrFilePayload] = useState<{ base64: string; mimeType: string; fileName: string } | null>(null);
  const [ocrResult, setOcrResult] = useState<{ markdown: string; pageCount: number; engineType: string; latencyMs: number } | null>(null);

  // Moderation 状态
  const [modText, setModText] = useState('精选天然草本精华，温和舒缓肌肤，适合日常护理。');
  const [modFileUrl, setModFileUrl] = useState('');
  const [modImageUrl, setModImageUrl] = useState('');
  const [modImageFiles, setModImageFiles] = useState<readonly UploadedFile[]>([]);
  const [modSampleImage, setModSampleImage] = useState<'none' | 'clean_product' | 'promo_poster'>('none');
  const [modResult, setModResult] = useState<{
    decision: 'pass' | 'review' | 'block';
    categories: ReadonlyArray<{ category: string; label: string; scoreBps: number; flagged: boolean }>;
    reasonSummary: string;
    upstreamRequestId?: string;
    latencyMs: number;
  } | null>(null);

  const effectiveModelType: ModelType = props.modelType ?? 'llm';
  const allowedModes = getAllowedPlaygroundModes(effectiveModelType);
  const activeProfile =
    props.target?.mode === 'profile' ? props.profilesByKey?.get(props.target.profileKey) : undefined;
  const activeModel =
    props.target?.mode === 'model' ? props.modelsByKey?.get(props.target.modelKey) : undefined;
  const effectiveCaps = activeProfile?.effectiveCapabilities;
  const effectiveThinkingPolicy = activeProfile
    ? (activeProfile.thinkingPolicy ?? 'off')
    : activeModel?.thinkingMode === 'always_on'
      ? 'always_on'
      : activeModel?.thinkingMode === 'toggleable'
        ? 'user_controlled'
        : 'off';

  const canAttachImage = effectiveCaps
    ? effectiveCaps.modalities.image.mode === 'NATIVE'
    : Boolean(activeModel?.capabilities.includes('vision'));
  const canAttachAudio = effectiveCaps
    ? effectiveCaps.modalities.audio.mode === 'NATIVE'
    : Boolean(activeModel?.capabilities.includes('audio_in'));
  const canAttachVideo = effectiveCaps
    ? effectiveCaps.modalities.video.mode === 'NATIVE'
    : Boolean(activeModel?.capabilities.includes('video_in'));
  const canAttachDocument = effectiveCaps
    ? effectiveCaps.modalities.document.mode === 'NATIVE'
    : Boolean(activeModel?.capabilities.includes('file_in'));

  const moderationConfig = effectiveModelType === 'moderation'
    ? props.configJson as ModerationModelConfig | undefined
    : undefined;
  const moderationModalities = moderationConfig?.supportedModalities ?? ['text', 'image'];
  const canModerateText = moderationModalities.includes('text');
  const canModerateImage = moderationModalities.includes('image');
  const canModerateFile = moderationModalities.includes('file');
  const usesCloudImage = moderationConfig?.imageSource !== undefined;
  const modImageDataUrl = modImageFiles[0]?.previewUrl;

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    setExecutionSummary(null);
    setModResult(null);
    setModImageUrl('');
    setModFileUrl('');
    setModImageFiles([]);
    setChatAttachments([]);
    setVideoUrlDraft('');
    setEnableThinking(effectiveThinkingPolicy === 'always_on');
    const firstMode = getAllowedPlaygroundModes(props.modelType ?? 'llm')[0]?.value ?? 'stream';
    setMode(firstMode);
  }, [props.open, props.modelType, effectiveThinkingPolicy]);

  function handleStop() {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setTurns((prev) =>
      prev.map((t) => (t.streaming ? { ...t, streaming: false, meta: t.meta ?? '已主动停止生成' } : t)),
    );
  }

  function handleClear() {
    handleStop();
    setTurns([]);
    setJevResult(null);
    setEmbResult(null);
    setRerankResult([]);
    setOcrResult(null);
    setModResult(null);
    setExecutionSummary(null);
    setError(null);
  }

  async function handleRunChatOrJev() {
    const trimmed = prompt.trim();
    if (!props.target || running || !trimmed) return;
    setError(null);
    setRunning(true);

    if (mode === 'jev') {
      setJevResult(null);
      try {
        const res = await adminModelGatewayApi.playgroundJev({
          target: props.target,
          primitive: 'noul',
          prompt: trimmed,
        });
        setJevResult({
          conclusion: res.passed ? '判断通过（YES）' : '判断不通过（NO）',
          confidenceBps: res.confidenceBps,
          calibrated: res.calibrated,
          reason: res.degradedReason ? `${res.reason}（${res.degradedReason}）` : res.reason,
        });
        setExecutionSummary(buildPlaygroundSummary(props.target, res.meta, res.billingSummary, props.modelsByKey));
      } catch (err) {
        setError(err instanceof Error ? err.message : '智能判定试跑失败');
      } finally {
        setRunning(false);
      }
      return;
    }

    const userId = `u_${Date.now()}`;
    const assistantId = `a_${Date.now() + 1}`;
    setPrompt('');
    setTurns((prev) => [
      ...prev,
      { id: userId, role: 'user', content: trimmed },
      { id: assistantId, role: 'assistant', content: '', reasoning: '', streaming: true },
    ]);

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch('/api/v1/admin/model-gateway/playground/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          target: props.target,
          prompt: trimmed,
          ...(effectiveThinkingPolicy === 'user_controlled' ? { enableThinking } : {}),
          ...(chatAttachments.length > 0 ? { attachments: chatAttachments } : {}),
        }),
        signal: ac.signal,
      });
      setChatAttachments([]);
      if (!res.ok || !res.body) throw new Error(`流式试跑失败（HTTP ${res.status}）`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const evt = JSON.parse(payload) as {
              type?: string;
              delta?: string;
              message?: string;
              meta?: {
                modelKey: string;
                latencyMs: number;
                ttftMs?: number;
                attempts?: readonly import('@lingshu/shared').ModelAttemptTrace[];
                resolvedTier?: 'fast' | 'pro' | null;
                tierDecisionSource?: string | null;
              };
              billingSummary?: { costCnyMicros?: number; chargedPoints?: number };
            };
            if (evt.type === 'text-delta' && evt.delta) {
              setTurns((prev) => prev.map((t) => (t.id === assistantId ? { ...t, content: t.content + evt.delta } : t)));
            } else if (evt.type === 'reasoning-delta' && evt.delta) {
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantId ? { ...t, reasoning: (t.reasoning ?? '') + evt.delta } : t)),
              );
            } else if ((evt.type === 'finish' || evt.type === 'done') && evt.meta) {
              const built = buildPlaygroundSummary(props.target, evt.meta, evt.billingSummary, props.modelsByKey);
              setExecutionSummary(built);
              const displayModel = built?.modelDisplayName ?? evt.meta.modelKey;
              const summary = `命中模型 ${displayModel} · 首字 ${evt.meta.ttftMs ?? '-'} ms · 总耗时 ${evt.meta.latencyMs} ms`;
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantId ? { ...t, streaming: false, meta: summary } : t)),
              );
            } else if (evt.message) {
              setError(evt.message);
              setTurns((prev) => prev.filter((t) => !(t.id === assistantId && !t.content && !t.reasoning)));
            }
          } catch {
            // 忽略非 JSON 心跳行
          }
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setTurns((prev) =>
          prev.map((t) => (t.id === assistantId ? { ...t, streaming: false, meta: '已主动停止生成' } : t)),
        );
      } else {
        setError(err instanceof Error ? err.message : '流式试跑异常');
        setTurns((prev) => prev.filter((t) => !(t.id === assistantId && !t.content && !t.reasoning)));
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
      setTurns((prev) => prev.map((t) => (t.id === assistantId ? { ...t, streaming: false } : t)));
    }
  }

  async function handleRunModality() {
    if (!props.target || running) return;
    setError(null);
    if (mode === 'moderation') {
      setModResult(null);
      if (canModerateFile && !modFileUrl.trim()) {
        setError('此服务需要文件链接。只审核文本时，请选用文本输入或文本输出审核服务。');
        return;
      }
    }
    setRunning(true);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      if (mode === 'embedding') {
        const parsedDim = Number.parseInt(embDims, 10);
        const res = await adminModelGatewayApi.playgroundEmbedding(
          {
            target: props.target,
            textA: textA.trim(),
            textB: textB.trim(),
            ...(!Number.isNaN(parsedDim) && parsedDim >= 64 ? { dimensions: parsedDim } : {}),
          },
          ac.signal,
        );
        setEmbResult({
          dimensions: res.dimensions,
          vectorAPreview: res.vectorAPreview ?? [],
          cosineSimilarity: res.cosineSimilarity,
          similarityPercent: res.similarityPercent,
          inputTokens: res.meta.usage?.inputUncachedTokens ?? 0,
          costCnyMicros: res.billingSummary?.costCnyMicros ?? 0,
          latencyMs: res.meta.latencyMs,
        });
        setExecutionSummary(buildPlaygroundSummary(props.target, res.meta, res.billingSummary, props.modelsByKey));
      } else if (mode === 'rerank') {
        const docs = rerankDocsText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const res = await adminModelGatewayApi.playgroundRerank(
          { target: props.target, query: rerankQuery.trim(), documents: docs },
          ac.signal,
        );
        setRerankResult(res.results);
        setExecutionSummary(buildPlaygroundSummary(props.target, res.meta, res.billingSummary, props.modelsByKey));
      } else if (mode === 'ocr') {
        const res = await adminModelGatewayApi.playgroundOcr(
          ocrFilePayload
            ? {
                target: props.target,
                fileBase64: ocrFilePayload.base64,
                mimeType: ocrFilePayload.mimeType,
                fileName: ocrFilePayload.fileName,
                outputFormat: 'markdown',
              }
            : { target: props.target, sampleId: ocrSampleId, outputFormat: 'markdown' },
          ac.signal,
        );
        setOcrResult({
          markdown: res.markdown,
          pageCount: res.pageCount,
          engineType: res.engineType,
          latencyMs: res.meta.latencyMs,
        });
        setExecutionSummary(buildPlaygroundSummary(props.target, res.meta, res.billingSummary, props.modelsByKey));
      } else if (mode === 'moderation') {
        const res = await adminModelGatewayApi.playgroundModeration(
          {
            target: props.target,
            text: canModerateText ? modText.trim() || undefined : undefined,
            fileUrl: canModerateFile ? modFileUrl.trim() || undefined : undefined,
            imageUrl: canModerateImage && usesCloudImage && !modImageDataUrl ? modImageUrl.trim() || undefined : undefined,
            imageDataUrl: canModerateImage && usesCloudImage ? modImageDataUrl : undefined,
            sampleImageId: canModerateImage && !usesCloudImage && modSampleImage !== 'none' ? modSampleImage : undefined,
          },
          ac.signal,
        );
        setModResult({
          decision: res.decision,
          categories: res.categories,
          reasonSummary: res.reasonSummary,
          upstreamRequestId: res.upstreamRequestId,
          latencyMs: res.meta.latencyMs,
        });
        setExecutionSummary(buildPlaygroundSummary(props.target, res.meta, res.billingSummary, props.modelsByKey));
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : '试跑请求失败');
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  }

  const lastTurn = turns[turns.length - 1];
  const scrollKey = `${turns.length}_${lastTurn?.content.length ?? 0}_${lastTurn?.reasoning?.length ?? 0}`;

  return (
    <Drawer
      open={props.open}
      onOpenChange={(open) => {
        if (!open) handleStop();
        props.onOpenChange(open);
      }}
      size="lg"
      title={`在线试跑 · ${props.targetLabel}`}
      description="平台内部测试免扣商家能量点，仅记录平台采购成本与脱敏观测明细"
    >
      {props.target && props.modelType === 'image_gen' ? (
        <ImageGenPlayground
          target={props.target}
          config={props.configJson as Partial<ImageGenModelConfig> | undefined}
          modelsByKey={props.modelsByKey}
          onCloseDrawer={() => props.onOpenChange(false)}
        />
      ) : props.target && props.modelType === 'video_gen' ? (
        <VideoGenPlayground
          target={props.target}
          config={props.configJson as Partial<VideoGenModelConfig> | undefined}
          modelsByKey={props.modelsByKey}
          onCloseDrawer={() => props.onOpenChange(false)}
        />
      ) : props.target && props.modelType === 'asr' ? (
        <AsrPlayground
          target={props.target}
          config={props.configJson as Partial<AsrModelConfig> | undefined}
          modelsByKey={props.modelsByKey}
        />
      ) : props.target && props.modelType === 'tts' ? (
        <TtsPlayground
          target={props.target}
          config={props.configJson as Partial<TtsModelConfig> | undefined}
          modelsByKey={props.modelsByKey}
        />
      ) : (
      <div className="flex h-full min-h-[520px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {allowedModes.length > 1 ? (
            <SegmentedControl
              aria-label="试跑能力模式"
              size="sm"
              value={mode}
              onValueChange={(v) => {
                setMode(v as PlaygroundMode);
                setError(null);
              }}
              options={allowedModes}
            />
          ) : (
            <Tag tone="blue">{allowedModes[0]?.label ?? '在线试跑'}</Tag>
          )}
          <div className="flex items-center gap-2">
            <Tag tone="wathet">平台内部测试（不扣商家积分）</Tag>
            <Button type="button" variant="text" size="sm" onClick={handleClear}>
              清空记录
            </Button>
          </div>
        </div>

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        <PlaygroundExecutionSummaryBar summary={executionSummary} />

        {/* UI-05：对话策略生效能力摘要、原生上传入口、桥接只读胶囊与三态思考开关 */}
        {mode === 'stream' && (effectiveCaps || effectiveThinkingPolicy !== 'off' || canAttachImage || canAttachAudio || canAttachVideo || canAttachDocument) ? (
          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Text size="label" weight="semibold">
                    生效能力：
                  </Text>
                  {effectiveThinkingPolicy === 'always_on' ? (
                    <Tag tone="blue">深度思考：强制开启</Tag>
                  ) : effectiveThinkingPolicy === 'user_controlled' ? (
                    <Tag tone="blue">深度思考：{THINKING_POLICY_LABELS.user_controlled}</Tag>
                  ) : null}
                  {effectiveCaps
                    ? MODALITY_KEYS.map((mod) => {
                        const entry = effectiveCaps.modalities[mod];
                        if (entry.mode === 'OFF') return null;
                        if (entry.mode === 'NATIVE') {
                          return (
                            <Tag key={mod} tone="green">
                              {MODALITY_KEY_LABELS[mod]}（原生）
                            </Tag>
                          );
                        }
                        const bridgeTarget = entry.bridgeProfileKey
                          ? props.profilesByKey?.get(entry.bridgeProfileKey)
                          : undefined;
                        return (
                          <span key={mod} className="inline-flex items-center gap-1">
                            <Tag tone="wathet">
                              经「{entry.bridgeProfileDisplayName ?? entry.bridgeProfileKey ?? '辅助策略'}」桥接解析
                            </Tag>
                            {bridgeTarget && props.onSwitchToProfile ? (
                              <Button
                                type="button"
                                variant="text"
                                size="sm"
                                onClick={() => props.onSwitchToProfile!(bridgeTarget)}
                              >
                                试跑辅助策略
                              </Button>
                            ) : null}
                          </span>
                        );
                      })
                    : null}
                </div>

                {effectiveThinkingPolicy === 'user_controlled' ? (
                  <Switch
                    checked={enableThinking}
                    onCheckedChange={setEnableThinking}
                    label="深度思考"
                  />
                ) : null}
              </div>

              {canAttachImage || canAttachAudio || canAttachDocument || canAttachVideo ? (
                <div className="flex flex-wrap items-center gap-2">
                  {canAttachImage ? (
                    <LocalFilePicker
                      variant="toolbar"
                      label="上传图片"
                      accept={['image/png', 'image/jpeg', 'image/webp']}
                      maxSizeBytes={5 * 1024 * 1024}
                      onReject={(reason) => setError(reason)}
                      onSelect={(file) => {
                        void fileToBase64(file).then((dataUrl) => {
                          setChatAttachments((prev) => [
                            ...prev,
                            { type: 'image', dataUrlOrUrl: dataUrl, mimeType: file.type || 'image/png', fileName: file.name },
                          ]);
                        });
                      }}
                    />
                  ) : null}
                  {canAttachAudio ? (
                    <LocalFilePicker
                      variant="toolbar"
                      label="上传音频"
                      accept={['audio/wav', 'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/ogg', '.wav', '.mp3', '.m4a']}
                      maxSizeBytes={10 * 1024 * 1024}
                      onReject={(reason) => setError(reason)}
                      onSelect={(file) => {
                        void fileToBase64(file).then((dataUrl) => {
                          setChatAttachments((prev) => [
                            ...prev,
                            { type: 'audio', dataUrlOrUrl: dataUrl, mimeType: file.type || 'audio/wav', fileName: file.name },
                          ]);
                        });
                      }}
                    />
                  ) : null}
                  {canAttachDocument ? (
                    <LocalFilePicker
                      variant="toolbar"
                      label="上传文档"
                      accept={['application/pdf', 'text/plain', '.pdf', '.txt', '.md']}
                      maxSizeBytes={10 * 1024 * 1024}
                      onReject={(reason) => setError(reason)}
                      onSelect={(file) => {
                        void fileToBase64(file).then((dataUrl) => {
                          setChatAttachments((prev) => [
                            ...prev,
                            { type: 'file', dataUrlOrUrl: dataUrl, mimeType: file.type || 'application/pdf', fileName: file.name },
                          ]);
                        });
                      }}
                    />
                  ) : null}
                  {canAttachVideo ? (
                    <div className="flex items-center gap-1.5">
                      <TextInput
                        aria-label="原生视频 HTTPS 链接"
                        placeholder="粘贴视频 HTTPS 签名 URL…"
                        value={videoUrlDraft}
                        onChange={(e) => setVideoUrlDraft(e.target.value)}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={!videoUrlDraft.trim().startsWith('http')}
                        onClick={() => {
                          setChatAttachments((prev) => [
                            ...prev,
                            { type: 'video', dataUrlOrUrl: videoUrlDraft.trim(), mimeType: 'video/mp4', fileName: 'video.mp4' },
                          ]);
                          setVideoUrlDraft('');
                        }}
                      >
                        附视频
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {chatAttachments.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {chatAttachments.map((att, idx) => (
                    <Tag key={`${att.fileName}-${idx}`} tone="gray">
                      {att.fileName}
                    </Tag>
                  ))}
                  <Button type="button" variant="text" size="sm" onClick={() => setChatAttachments([])}>
                    清空附件
                  </Button>
                </div>
              ) : null}
            </div>
          </Surface>
        ) : null}

        {mode === 'stream' || mode === 'jev' ? (
          <>
            {mode === 'stream' ? (
              <AiConversation
                isEmpty={turns.length === 0}
                emptyTitle={`正在试跑：${props.targetLabel || '目标模型'}`}
                emptyDescription="点击下方快捷样例或直接输入业务提示词，实时观察深度思考过程、Markdown 排版与首字耗时。"
                autoScrollKey={scrollKey}
              >
                {turns.map((turn) => (
                  <AiMessageBubble
                    key={turn.id}
                    role={turn.role}
                    content={turn.content}
                    reasoning={turn.reasoning}
                    streaming={turn.streaming}
                    meta={turn.meta}
                  />
                ))}
              </AiConversation>
            ) : (
              <AiConversation
                isEmpty={!jevResult}
                emptyTitle="智能判定测试"
                emptyDescription="输入需要二元裁决的业务命题，查看置信度分布条与「高置信度校准 / 普通自评」状态。"
              >
                {jevResult ? (
                  <AiDecisionCard
                    conclusion={jevResult.conclusion}
                    confidenceBps={jevResult.confidenceBps}
                    calibrated={jevResult.calibrated}
                    reason={jevResult.reason}
                  />
                ) : null}
              </AiConversation>
            )}

            <AiPromptComposer
              value={prompt}
              onChange={setPrompt}
              onSubmit={() => void handleRunChatOrJev()}
              onStop={handleStop}
              running={running}
              quickPrompts={mode === 'stream' ? CHAT_QUICK_PROMPTS : DECISION_QUICK_PROMPTS}
              placeholder={
                mode === 'stream'
                  ? '输入对话提示词，按 Enter 发送，Shift + Enter 换行…'
                  : '输入待判定的合规或业务命题，按 Enter 发起判定…'
              }
            />
          </>
        ) : null}

        {mode === 'embedding' ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="对比文本 A" id="pg-emb-a">
                {(c) => <Textarea {...c} name="textA" rows={4} value={textA} onChange={(e) => setTextA(e.target.value)} />}
              </FormField>
              <FormField label="对比文本 B" id="pg-emb-b">
                {(c) => <Textarea {...c} name="textB" rows={4} value={textB} onChange={(e) => setTextB(e.target.value)} />}
              </FormField>
            </div>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <FormField label="指定输出维度（留空采用策略或模型默认）" id="pg-emb-dim">
                {(c) => (
                  <TextInput
                    {...c}
                    name="embDims"
                    type="number"
                    autoComplete="off"
                    placeholder="如 1024…"
                    value={embDims}
                    onChange={(e) => setEmbDims(e.target.value)}
                  />
                )}
              </FormField>
              <div className="flex items-center gap-2">
                {running ? (
                  <Button type="button" variant="secondary" onClick={handleStop}>停止试跑</Button>
                ) : null}
                <Button type="button" variant="primary" loading={running} onClick={() => void handleRunModality()}>
                  计算向量相似度
                </Button>
              </div>
            </div>
            {embResult ? (
              <Surface tone="subtle" padding="md" radius="lg" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Text weight="semibold">两段文本语义相似度</Text>
                  <Text mono weight="semibold">{embResult.similarityPercent.toFixed(1)}%</Text>
                </div>
                <Progress aria-label="两段文本语义相似度" value={embResult.similarityPercent} tone="brand" />
                <div className="flex flex-wrap items-center gap-3">
                  <Tag tone="wathet">校验维度 {embResult.dimensions} 维</Tag>
                  <Text size="label" tone="muted" mono>
                    输入 {embResult.inputTokens} 词元 · 估算成本 ¥{microsToYuanString(embResult.costCnyMicros)} · 耗时 {embResult.latencyMs} ms
                  </Text>
                </div>
                {embResult.vectorAPreview.length > 0 ? (
                  <div className="space-y-1">
                    <Text size="label" tone="muted">文本 A 向量前 8 维预览</Text>
                    <Text size="label" mono>
                      [{embResult.vectorAPreview.join(', ')}, …]
                    </Text>
                  </div>
                ) : null}
              </Surface>
            ) : null}
          </div>
        ) : null}

        {mode === 'rerank' ? (
          <div className="space-y-4">
            <FormField label="查询问题（Query）" id="pg-rr-q">
              {(c) => <TextInput {...c} name="rerankQuery" autoComplete="off" value={rerankQuery} onChange={(e) => setRerankQuery(e.target.value)} />}
            </FormField>
            <FormField label="候选段落（每行 1 条）" id="pg-rr-docs">
              {(c) => <Textarea {...c} name="rerankDocs" rows={5} value={rerankDocsText} onChange={(e) => setRerankDocsText(e.target.value)} />}
            </FormField>
            <div className="flex justify-end gap-2">
              {running ? (
                <Button type="button" variant="secondary" onClick={handleStop}>停止试跑</Button>
              ) : null}
              <Button type="button" variant="primary" loading={running} onClick={() => void handleRunModality()}>
                执行重排打分
              </Button>
            </div>
            {rerankResult.length > 0 ? (
              <div className="space-y-2">
                {rerankResult.map((item, rank) => {
                  const pct = Math.round(item.relevanceBps / 100);
                  return (
                    <Surface key={`${item.index}_${rank}`} tone="subtle" padding="sm" radius="md" className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <Text size="label" weight="semibold">第 {rank + 1} 名（原序 #{item.index + 1}）</Text>
                        <Text size="label" mono weight="semibold">{(item.relevanceBps / 100).toFixed(1)}%</Text>
                      </div>
                      <Progress aria-label={`第 ${rank + 1} 名相关性`} value={pct} tone="brand" />
                      {item.document ? <Text size="label" tone="muted">{item.document}</Text> : null}
                    </Surface>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {mode === 'ocr' ? (
          <div className="space-y-4">
            <InlineCallout tone="info">
              上传受控单文件（JPG / PNG / WebP / 单页 PDF，≤ 5MB）或使用内置样例测试文档解析，原图与 PDF 内容不会落库观测表。
            </InlineCallout>
            <FormField label="内置示例文档（未上传文件时使用）" id="pg-ocr-sample">
              {(c) => (
                <SelectInput
                  {...c}
                  value={ocrSampleId}
                  onValueChange={(v) => setOcrSampleId(v as 'menu_table' | 'invoice_scan')}
                  options={[
                    { value: 'menu_table', label: '示例 1：门店价目表图片' },
                    { value: 'invoice_scan', label: '示例 2：采购凭证扫描件' },
                  ]}
                />
              )}
            </FormField>
            <FileUploader
              label="上传测试文档（可选，≤ 5MB）"
              accept={['image/jpeg', 'image/png', 'image/webp', 'application/pdf']}
              maxSizeBytes={5 * 1024 * 1024}
              maxCount={1}
              value={ocrUploaded}
              onUpload={async (file, _attempt, onProgress) => {
                onProgress(0.4);
                const base64 = await fileToBase64(file);
                onProgress(1);
                setOcrFilePayload({ base64, mimeType: file.type || 'image/png', fileName: file.name });
                const item: UploadedFile = {
                  fileId: `local_${Date.now()}`,
                  name: file.name,
                  sizeBytes: file.size,
                  mimeType: file.type,
                  previewUrl: file.type.startsWith('image/') ? base64 : undefined,
                };
                setOcrUploaded([item]);
                return item;
              }}
              onPreview={async () => ocrFilePayload?.base64 ?? ''}
              onRemove={() => {
                setOcrUploaded([]);
                setOcrFilePayload(null);
              }}
            />
            <div className="flex justify-end gap-2">
              {running ? (
                <Button type="button" variant="secondary" onClick={handleStop}>停止试跑</Button>
              ) : null}
              <Button type="button" variant="primary" loading={running} onClick={() => void handleRunModality()}>
                开始解析文档
              </Button>
            </div>
            {ocrResult ? (
              <Surface tone="subtle" padding="md" radius="lg" className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Tag tone="wathet">引擎：{OCR_ENGINE_LABELS[ocrResult.engineType] ?? '文档解析引擎'}</Tag>
                  <Tag tone="gray">解析页数：{ocrResult.pageCount} 页</Tag>
                  <Text size="label" tone="muted" mono>耗时 {ocrResult.latencyMs} ms</Text>
                </div>
                <div className="max-h-64 overflow-y-auto whitespace-pre-wrap">
                  <Text size="label" mono>{ocrResult.markdown || '（无提取文本）'}</Text>
                </div>
                {/^!\[\]\(page=\d+,bbox=\[[^\]]+\]\)$/.test(ocrResult.markdown.trim()) ? (
                  <InlineCallout tone="info">
                    该图片被版面解析引擎识别为整块插图/流程图区域（如思维导图、架构图），因此仅返回坐标占位符。如需提取思维导图中的文字，建议改用多模态视觉模型，或上传文字/表格/票据类文档测试。
                  </InlineCallout>
                ) : null}
              </Surface>
            ) : null}
          </div>
        ) : null}

        {mode === 'moderation' ? (
          <div className="space-y-4">
            {canModerateText ? (
              <FormField label="待审核文本" id="pg-mod-text" description={usesCloudImage ? '最多 2000 字符。' : undefined}>
                {(c) => <Textarea {...c} name="modText" autoComplete="off" rows={4} value={modText} onChange={(e) => setModText(e.target.value)} />}
              </FormField>
            ) : null}
            {canModerateFile ? (
              <FormField label="待审核文件链接" id="pg-mod-file-url" description="此服务需要可访问的 HTTPS 文件链接，文件不超过 10 MB。">
                {(c) => (
                  <TextInput
                    {...c}
                    type="url"
                    name="fileUrl"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    placeholder="https://example.com/document.pdf…"
                    value={modFileUrl}
                    onChange={(event) => setModFileUrl(event.target.value)}
                  />
                )}
              </FormField>
            ) : null}
            {canModerateImage && usesCloudImage ? (
              <div className="space-y-3">
                <FileUploader
                  label="上传待审核图片（PNG / JPEG，最多 512 KiB）"
                  accept={['image/png', 'image/jpeg']}
                  maxSizeBytes={GUARDRAIL_IMAGE_MAX_BYTES}
                  maxCount={1}
                  value={modImageFiles}
                  onUpload={async (file, _attempt, onProgress) => {
                    const item = {
                      fileId: `local_${Date.now()}`,
                      name: file.name,
                      sizeBytes: file.size,
                      mimeType: file.type,
                      previewUrl: await fileToBase64(file),
                    };
                    setModImageFiles([item]);
                    onProgress(1);
                    return item;
                  }}
                  onPreview={async () => modImageDataUrl ?? ''}
                  onRemove={() => setModImageFiles([])}
                />
                <FormField label="或填写 HTTPS 图片链接" id="pg-mod-image-url" description="使用审核服务可访问的链接。">
                  {(c) => (
                    <TextInput
                      {...c}
                      type="url"
                      name="imageUrl"
                      disabled={modImageFiles.length > 0}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://example.com/image.png…"
                      value={modImageUrl}
                      onChange={(event) => setModImageUrl(event.target.value)}
                    />
                  )}
                </FormField>
              </div>
            ) : null}
            {canModerateImage && !usesCloudImage ? (
              <FormField label="附加示例图片（可选）" id="pg-mod-img">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={modSampleImage}
                    onValueChange={(v) => setModSampleImage(v as 'none' | 'clean_product' | 'promo_poster')}
                    options={[
                      { value: 'none', label: '不附加图片（仅审文本）' },
                      { value: 'clean_product', label: '合规商品实拍示例图' },
                      { value: 'promo_poster', label: '促销活动海报示例图' },
                    ]}
                  />
                )}
              </FormField>
            ) : null}
            <div className="flex justify-end gap-2">
              {running ? (
                <Button type="button" variant="secondary" onClick={handleStop}>停止试跑</Button>
              ) : null}
              <Button type="button" variant="primary" loading={running} onClick={() => void handleRunModality()}>
                执行安全审核
              </Button>
            </div>
            {modResult ? (
              <Surface tone="subtle" padding="md" radius="lg" className="space-y-3" aria-live="polite">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <StatusBadge
                    tone={modResult.decision === 'pass' ? 'green' : modResult.decision === 'review' ? 'orange' : 'red'}
                  >
                    {modResult.decision === 'pass'
                      ? '审核通过'
                      : modResult.decision === 'review'
                        ? '建议人工复核'
                        : '已拦截'}
                  </StatusBadge>
                  <Text size="label" tone="muted" mono>耗时 {modResult.latencyMs} ms</Text>
                </div>
                <Text size="label">{modResult.reasonSummary}</Text>
                {modResult.upstreamRequestId ? (
                  <Text size="label" tone="muted" mono>厂商请求 ID {modResult.upstreamRequestId}</Text>
                ) : null}
                {modResult.categories.length > 0 ? (
                  <div className="space-y-2">
                    {modResult.categories.map((cat) => (
                      <div key={cat.category} className="space-y-1">
                        <div className="flex items-center justify-between">
                          <Text size="label">{cat.label}</Text>
                          <Text size="label" mono>{(cat.scoreBps / 100).toFixed(1)}%</Text>
                        </div>
                        <Progress
                          aria-label={`${cat.label}风险分值`}
                          value={Math.round(cat.scoreBps / 100)}
                          tone={cat.scoreBps >= 8000 ? 'danger' : cat.scoreBps >= 4000 ? 'warning' : 'success'}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
              </Surface>
            ) : null}
          </div>
        ) : null}
      </div>
      )}
    </Drawer>
  );
}
