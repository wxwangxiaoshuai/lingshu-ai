import {
  VIRAL_BGM_MANIFEST,
  VIRAL_SUBTITLE_STYLE_LABELS,
  type ViralBgmId,
  type ViralSubtitleStyle,
} from '@lingshu/shared';
import {
  InlineCallout,
  Text,
  ViralButton,
  ViralPhoneStage,
  ViralSelect,
  ViralStoryboardCard,
  type ViralPhoneRenderStatus,
  type ViralPhoneSubtitleStyle,
} from '@lingshu/ui';
import type { ViralComplianceHitView } from '../../api/viral';
import { ViralAssetPickerPanel } from './ViralAssetPickerPanel';
import { ComplianceHitsBar, type SegmentDraft } from './ViralStoryboardPanes';
import { formatDurationSec, storyboardSpokenLabel } from './viral-page-helpers';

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

export interface ViralVideoPaneProps {
  readonly storeId?: string;
  readonly segments: readonly SegmentDraft[];
  readonly voiceId: string;
  readonly bgmId: ViralBgmId;
  readonly subtitle: ViralSubtitleStyle;
  readonly bgmLabel: string;
  readonly aiHook: boolean;
  readonly rendering: boolean;
  readonly renderStatus: ViralPhoneRenderStatus;
  readonly renderError?: string | null;
  readonly videoUrl?: string | null;
  readonly coverUrl?: string | null;
  readonly staleVideoNotice: boolean;
  readonly pickerIdx: number | null;
  readonly complianceHits: readonly ViralComplianceHitView[];
  readonly onVoice: (value: string) => void;
  readonly onBgm: (value: ViralBgmId) => void;
  readonly onSubtitle: (value: ViralSubtitleStyle) => void;
  readonly onRender: () => void;
  readonly onCancelRender: () => void;
  readonly onAiHook: (value: boolean) => void;
  readonly onPick: (idx: number | null) => void;
  readonly onSpoken: (idx: number, text: string) => void;
  readonly onChooseAsset: (idx: number, asset: { readonly id: string; readonly title: string }) => void;
  readonly onGoUpload?: () => void;
}

/** 轻量短视频分镜与 9:16 竖屏成片预览面板（闭环 P1-4 合规兜底 & P1-5 单文件瘦身） */
export function ViralVideoPane(props: ViralVideoPaneProps) {
  const isBusyRender = props.rendering || props.renderStatus === 'QUEUED' || props.renderStatus === 'RUNNING';
  const unmatchedHits = props.complianceHits.filter(
    (h) => !h.matchedText || !props.segments.some((seg) => seg.spokenText.includes(h.matchedText!)),
  );

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[296px_minmax(0,1fr)]">
      <div className="flex flex-col gap-2.5">
        <ViralPhoneStage
          formatLabel="9:16 竖屏 · 自动成片"
          durationText={formatDurationSec(Math.max(props.segments.length, 1) * 8)}
          videoUrl={props.videoUrl}
          coverUrl={props.coverUrl}
          subtitleText={props.segments[0]?.spokenText ?? ''}
          bgmLabel={props.bgmLabel}
          hasAttributionHook
          subtitleStyle={subtitleUi(props.subtitle)}
          renderStatus={props.renderStatus}
          staleVideoNotice={props.staleVideoNotice}
          onCancelRender={props.onCancelRender}
        />
        {props.renderStatus === 'FAILED' ? (
          <InlineCallout tone="warn">
            上次合成失败：{props.renderError ?? '请检查实拍素材或稍后重试'}
          </InlineCallout>
        ) : null}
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
        <ViralButton variant="secondary" loading={isBusyRender} onClick={props.onRender}>
          {props.videoUrl ? '重新合成预览' : '合成成片预览'}
        </ViralButton>
        <Text size="label" tone="muted">
          点击合成前将自动保存最新修改；仅换素材/音乐/字幕不重复扣配音积分
        </Text>
      </div>

      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text weight="medium">
            分镜脚本 · {props.segments.length} 段 / {formatDurationSec(Math.max(props.segments.length, 1) * 8)}
          </Text>
          <Text size="label" tone="muted">
            已配 {props.segments.filter((s) => s.assetId).length} 段本店实拍
          </Text>
        </div>
        <ComplianceHitsBar hits={unmatchedHits} label="标题/整体合规提示" />
        {props.segments.map((seg, idx) => {
          const matchedHit = props.complianceHits.find(
            (h) => h.matchedText && seg.spokenText.includes(h.matchedText),
          );
          return (
            <div key={seg.segmentId} className="flex flex-col gap-2">
              <ViralStoryboardCard
                index={idx + 1}
                timeRangeLabel={seg.timeRangeLabel}
                assetName={seg.assetName}
                spokenText={seg.spokenText}
                spokenLabel={storyboardSpokenLabel(idx, props.segments.length)}
                showAiHookToggle={idx === 0}
                aiHookEnabled={idx === 0 ? props.aiHook : false}
                complianceNote={
                  matchedHit
                    ? {
                        status: matchedHit.severity === 'BLOCKED' ? 'BLOCKED' : 'WARNING',
                        matchedText: matchedHit.matchedText,
                      }
                    : undefined
                }
                onChangeAsset={() => props.onPick(props.pickerIdx === idx ? null : idx)}
                onChangeSpokenText={(next) => props.onSpoken(idx, next)}
                onToggleAiHook={idx === 0 ? props.onAiHook : undefined}
              />
              {props.pickerIdx === idx ? (
                <ViralAssetPickerPanel
                  storeId={props.storeId}
                  selectedAssetId={seg.assetId}
                  onChoose={(asset) => props.onChooseAsset(idx, asset)}
                  onClose={() => props.onPick(null)}
                  onGoUpload={props.onGoUpload}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
