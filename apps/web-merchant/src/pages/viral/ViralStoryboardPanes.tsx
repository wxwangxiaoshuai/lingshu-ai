import {
  Surface,
  Text,
  Textarea,
  TextInput,
  TextMark,
  ViralButton,
  toast,
} from '@lingshu/ui';
import type { ViralComplianceHitView } from '../../api/viral';
import { ViralAssetPickerPanel } from './ViralAssetPickerPanel';

export interface SegmentDraft {
  segmentId: string;
  timeRangeLabel: string;
  assetId: string | null;
  assetName: string;
  spokenText: string;
}

export function ComplianceHitsBar(props: { readonly hits: readonly ViralComplianceHitView[]; readonly label: string }) {
  if (props.hits.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Text size="label" tone="muted">
        {props.label}：
      </Text>
      {props.hits.map((h, idx) => (
        <TextMark key={`${h.matchedText ?? idx}-${idx}`} tone={h.severity === 'BLOCKED' ? 'danger' : 'warning'}>
          {h.matchedText ?? '敏感词'}
          {h.suggestion ? `（建议改为：${h.suggestion}）` : ''}
        </TextMark>
      ))}
    </div>
  );
}

export function ViralScriptPane(props: {
  readonly title: string;
  readonly scriptText: string;
  readonly complianceHits: readonly ViralComplianceHitView[];
  readonly onScriptText: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text weight="medium">真人口播 · {props.title}</Text>
        <Text size="label" tone="muted">
          无需合成视频 · 保存后直接复制到提词器开拍
        </Text>
      </div>
      <ComplianceHitsBar hits={props.complianceHits} label="合规提示" />
      <Textarea
        aria-label="口播脚本"
        name="viralSpeechScript"
        autoComplete="off"
        rows={11}
        value={props.scriptText}
        onChange={(e) => props.onScriptText(e.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="label" tone="muted">
          修改脚本并保存不消耗积分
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
          复制全部脚本
        </ViralButton>
      </div>
    </div>
  );
}

export function ViralImagePane(props: {
  readonly storeId?: string;
  readonly segments: readonly SegmentDraft[];
  readonly assetThumbUrls: Readonly<Record<string, string>>;
  readonly title: string;
  readonly body: string;
  readonly hashtags: string;
  readonly ctaText: string;
  readonly pickerIdx: number | null;
  readonly complianceHits: readonly ViralComplianceHitView[];
  readonly onTitle: (value: string) => void;
  readonly onBody: (value: string) => void;
  readonly onHashtags: (value: string) => void;
  readonly onCtaText: (value: string) => void;
  readonly onOpenPicker: (idx: number | null) => void;
  readonly onChooseAsset: (idx: number, asset: { readonly id: string; readonly title: string }) => void;
  readonly onRemoveAsset: (idx: number) => void;
  readonly onGoUpload?: () => void;
}) {
  const titleHits = props.complianceHits.filter((h) => h.field === 'title');
  const bodyHits = props.complianceHits.filter((h) => h.field !== 'title');

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <Text size="label" weight="medium">
              图文配图（第 1 张为封面）
            </Text>
            <Text size="label" tone="muted">
              已选 {props.segments.filter((s) => s.assetId).length} / {Math.min(props.segments.length, 6)} 张
            </Text>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {props.segments.slice(0, 6).map((seg, idx) => {
              const thumb = seg.assetId ? props.assetThumbUrls[seg.assetId] : undefined;
              return (
                <Surface key={seg.segmentId} tone="subtle" radius="md" border="hairline" padding="sm" className="flex flex-col justify-between gap-2">
                  <div className="flex h-24 w-full items-center justify-center overflow-hidden">
                    {thumb ? (
                      <img src={thumb} alt="" width={200} height={96} className="h-full w-full object-cover" />
                    ) : (
                      <Text size="label" tone="muted">
                        图 {idx + 1}
                        {idx === 0 ? ' · 封面' : ''}
                      </Text>
                    )}
                  </div>
                  <Text size="label" className="truncate">
                    {seg.assetName}
                  </Text>
                  <div className="flex items-center gap-1.5">
                    <ViralButton size="card" variant="secondary" onClick={() => props.onOpenPicker(props.pickerIdx === idx ? null : idx)}>
                      {seg.assetId ? '换图' : '选图'}
                    </ViralButton>
                    {seg.assetId ? (
                      <ViralButton size="card" variant="ghost" onClick={() => props.onRemoveAsset(idx)}>
                        移除
                      </ViralButton>
                    ) : null}
                  </div>
                </Surface>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <Text size="label" weight="medium">
            标题与正文（保存后自动复检合规与跨平台差异）
          </Text>
          <TextInput aria-label="图文标题" name="viralImageTitle" autoComplete="off" value={props.title} onChange={(e) => props.onTitle(e.target.value)} placeholder="输入吸睛标题…" />
          <ComplianceHitsBar hits={titleHits} label="标题合规提示" />
          <Textarea aria-label="正文内容" name="viralImageBody" autoComplete="off" rows={7} value={props.body} onChange={(e) => props.onBody(e.target.value)} />
          <ComplianceHitsBar hits={bodyHits} label="正文合规提示" />
          <TextInput aria-label="话题标签" name="viralImageHashtags" autoComplete="off" value={props.hashtags} onChange={(e) => props.onHashtags(e.target.value)} placeholder="话题标签（空格分隔）…" />
          <TextInput aria-label="结尾引导与评论区暗号" name="viralImageCta" autoComplete="off" value={props.ctaText} onChange={(e) => props.onCtaText(e.target.value)} placeholder="结尾行动引导、评论区暗号或到店礼说明…" />
        </div>
      </div>

      {props.pickerIdx != null ? (
        <ViralAssetPickerPanel
          storeId={props.storeId}
          defaultMediaType="IMAGE"
          selectedAssetId={props.segments[props.pickerIdx]?.assetId}
          onChoose={(asset) => props.onChooseAsset(props.pickerIdx!, asset)}
          onClose={() => props.onOpenPicker(null)}
          onGoUpload={props.onGoUpload}
        />
      ) : null}
    </div>
  );
}
