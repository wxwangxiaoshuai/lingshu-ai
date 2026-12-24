import {
  VIRAL_BGM_MANIFEST,
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_SUBTITLE_STYLE_LABELS,
  type ViralBgmId,
  type ViralSubtitleStyle,
} from '@lingshu/shared';
import {
  Surface,
  Text,
  Textarea,
  TextInput,
  ViralButton,
  ViralPhoneStage,
  ViralSelect,
  ViralStoryboardCard,
  toast,
  type ViralPhoneSubtitleStyle,
} from '@lingshu/ui';
import { formatDurationSec, storyboardSpokenLabel } from './viral-page-helpers';

export interface SegmentDraft {
  segmentId: string;
  timeRangeLabel: string;
  assetId: string | null;
  assetName: string;
  spokenText: string;
}

const VOICE_OPTIONS = [
  { value: 'voice_female_warm', label: '温暖女声' },
  { value: 'voice_male_calm', label: '沉稳男声' },
  { value: 'voice_seed_lively', label: '活力种草' },
];

function subtitleUi(style: ViralSubtitleStyle): ViralPhoneSubtitleStyle {
  if (style === 'sub_warm_highlight') return 'warm';
  if (style === 'sub_white_capsule') return 'capsule';
  return 'stroke';
}

export function ViralScriptPane(props: {
  readonly title: string;
  readonly scriptText: string;
  readonly onScriptText: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text weight="medium">真人口播 · {props.title}</Text>
        <Text size="label" tone="muted">
          独立脚本 · 无需合成视频
        </Text>
      </div>
      <Text size="label" tone="muted">
        按段拍摄，保存后可直接复制到提词器
      </Text>
      <Textarea aria-label="口播脚本" name="viralSpeechScript" autoComplete="off" rows={10} value={props.scriptText} onChange={(e) => props.onScriptText(e.target.value)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="label" tone="muted">
          已保存 · 不消耗积分
        </Text>
        <ViralButton
          variant="secondary"
          onClick={() =>
            void navigator.clipboard.writeText(props.scriptText).then(
              () => toast.success('已复制口播脚本'),
              () => toast.info('请手动复制脚本'),
            )
          }
        >
          复制脚本
        </ViralButton>
      </div>
    </div>
  );
}

export function ViralImagePane(props: {
  readonly segments: readonly SegmentDraft[];
  readonly title: string;
  readonly body: string;
  readonly hashtags: string;
  readonly hookText: string;
  readonly onTitle: (value: string) => void;
  readonly onBody: (value: string) => void;
  readonly onHashtags: (value: string) => void;
  readonly onHookText: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <div className="grid grid-cols-2 gap-2.5">
        {props.segments.slice(0, 6).map((seg, idx) => (
          <Surface key={seg.segmentId} tone="subtle" radius="md" padding="sm" className="flex aspect-[1.25] flex-col justify-end gap-1">
            <Text size="label" weight="medium">
              图 {idx + 1}
              {idx === 0 ? ' 封面' : ''}
            </Text>
            <Text size="label" tone="muted">
              {seg.assetName}
            </Text>
          </Surface>
        ))}
      </div>
      <div className="flex flex-col gap-3">
        <Text size="label" tone="muted">
          跨平台文案对照 · 保存后将复检开场和主体差异
        </Text>
        <TextInput aria-label="差异化标题" name="viralImageTitle" autoComplete="off" value={props.title} onChange={(e) => props.onTitle(e.target.value)} />
        <Textarea aria-label="正文内容" name="viralImageBody" autoComplete="off" rows={6} value={props.body} onChange={(e) => props.onBody(e.target.value)} />
        <TextInput
          aria-label="归因钩子与话题标签"
          name="viralImageHashtags"
          autoComplete="off"
          value={props.hashtags}
          onChange={(e) => props.onHashtags(e.target.value)}
          placeholder="话题标签与线索暗号…"
        />
        <TextInput
          aria-label="归因钩子说明"
          name="viralImageHook"
          autoComplete="off"
          value={props.hookText}
          onChange={(e) => props.onHookText(e.target.value)}
          placeholder="评论区暗号或到店礼说明…"
        />
        <Text size="label" tone="muted">
          {VIRAL_CONTENT_FORMAT_LABELS.IMAGE_NOTE} · 保存后将复检跨平台差异
        </Text>
      </div>
    </div>
  );
}

export function ViralVideoPane(props: {
  readonly segments: readonly SegmentDraft[];
  readonly voiceId: string;
  readonly bgmId: ViralBgmId;
  readonly subtitle: ViralSubtitleStyle;
  readonly bgmLabel: string;
  readonly aiHook: boolean;
  readonly rendering: boolean;
  readonly pickerIdx: number | null;
  readonly assets: ReadonlyArray<{ id: string; title: string }>;
  readonly onVoice: (value: string) => void;
  readonly onBgm: (value: ViralBgmId) => void;
  readonly onSubtitle: (value: ViralSubtitleStyle) => void;
  readonly onRender: () => void;
  readonly onAiHook: (value: boolean) => void;
  readonly onPick: (idx: number) => void;
  readonly onSpoken: (idx: number, text: string) => void;
  readonly onChooseAsset: (idx: number, asset: { id: string; title: string }) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
      <div className="flex flex-col gap-2.5">
        <ViralPhoneStage
          formatLabel="9:16 竖屏 · 自动混剪"
          durationText={formatDurationSec(Math.max(props.segments.length, 1) * 8)}
          subtitleText={props.segments[0]?.spokenText ?? ''}
          bgmLabel={props.bgmLabel}
          hasAttributionHook
          subtitleStyle={subtitleUi(props.subtitle)}
        />
        <div className="grid grid-cols-3 gap-2">
          <ViralSelect compact={false} aria-label="配音音色" value={props.voiceId} onValueChange={props.onVoice} options={VOICE_OPTIONS} />
          <ViralSelect
            compact={false}
            aria-label="免版权背景音乐"
            value={props.bgmId}
            onValueChange={(v) => props.onBgm(v as ViralBgmId)}
            options={VIRAL_BGM_MANIFEST.map((b) => ({ value: b.id, label: b.label }))}
          />
          <ViralSelect
            compact={false}
            aria-label="字幕样式"
            value={props.subtitle}
            onValueChange={(v) => props.onSubtitle(v as ViralSubtitleStyle)}
            options={Object.entries(VIRAL_SUBTITLE_STYLE_LABELS).map(([value, label]) => ({ value, label }))}
          />
        </div>
        <ViralButton variant="secondary" loading={props.rendering} onClick={props.onRender}>
          重新合成预览
        </ViralButton>
        <Text size="label" tone="muted">
          仅换素材、调字幕或换音乐不重跑配音，不重复扣除配音积分
        </Text>
      </div>
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text weight="medium">
            分镜脚本 · {props.segments.length} 段 / {formatDurationSec(Math.max(props.segments.length, 1) * 8)}
          </Text>
          <Text size="label" tone="muted">
            {props.segments.filter((s) => s.assetId).length} 段本店实拍
          </Text>
        </div>
        {props.segments.map((seg, idx) => (
          <div key={seg.segmentId} className="flex flex-col gap-2">
            <ViralStoryboardCard
              index={idx + 1}
              timeRangeLabel={seg.timeRangeLabel}
              assetName={seg.assetName}
              spokenText={seg.spokenText}
              spokenLabel={storyboardSpokenLabel(idx, props.segments.length)}
              showAiHookToggle={idx === 0}
              aiHookEnabled={idx === 0 ? props.aiHook : false}
              onChangeAsset={() => props.onPick(idx)}
              onChangeSpokenText={(next) => props.onSpoken(idx, next)}
              onToggleAiHook={idx === 0 ? props.onAiHook : undefined}
            />
            {props.pickerIdx === idx ? (
              <div className="flex flex-wrap gap-2">
                {props.assets.length === 0 ? (
                  <Text size="label" tone="muted">
                    当前门店暂无可用实拍素材，请先前往素材库上传
                  </Text>
                ) : (
                  props.assets.map((asset) => (
                    <ViralButton
                      key={asset.id}
                      size="card"
                      variant={seg.assetId === asset.id ? 'primary' : 'secondary'}
                      onClick={() => props.onChooseAsset(idx, asset)}
                    >
                      {asset.title}
                    </ViralButton>
                  ))
                )}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
