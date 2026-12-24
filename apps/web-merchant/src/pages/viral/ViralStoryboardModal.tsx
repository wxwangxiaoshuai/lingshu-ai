import { useEffect, useState } from 'react';
import { VIRAL_BGM_MANIFEST, type ViralBgmId, type ViralContentFormat, type ViralSubtitleStyle } from '@lingshu/shared';
import { EmptyState, InlineCallout, Modal, SegmentedControl, StatusBadge, Text, ViralButton, toast } from '@lingshu/ui';
import { viralApi, type ViralDraftView, type ViralTaskDetailResponse, type ViralTaskSummaryView } from '../../api/viral';
import { ViralImagePane, ViralScriptPane, ViralVideoPane, type SegmentDraft } from './ViralStoryboardPanes';

type EditorFormat = 'video' | 'script' | 'image';

function formatTab(format: ViralContentFormat): EditorFormat {
  if (format === 'IMAGE_NOTE') return 'image';
  if (format === 'SPOKEN_SCRIPT') return 'script';
  return 'video';
}

export interface ViralStoryboardModalProps {
  readonly task: ViralTaskSummaryView | null;
  readonly detail: ViralTaskDetailResponse | null;
  readonly loading: boolean;
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly storeId?: string;
  readonly onClose: () => void;
  readonly onReload: () => Promise<void>;
}

/** 零时间轴分镜大弹窗：短视频 / 口播 / 图文三态，保存复检后发布或送审 */
export function ViralStoryboardModal(props: ViralStoryboardModalProps) {
  const drafts = props.detail?.drafts ?? [];
  const [draftId, setDraftId] = useState<string | null>(null);
  const [format, setFormat] = useState<EditorFormat>('video');
  const [segments, setSegments] = useState<SegmentDraft[]>([]);
  const [aiHook, setAiHook] = useState(false);
  const [voiceId, setVoiceId] = useState('voice_female_warm');
  const [bgmId, setBgmId] = useState<ViralBgmId>('bgm_rhythm');
  const [subtitle, setSubtitle] = useState<ViralSubtitleStyle>('sub_clean_stroke');
  const [scriptText, setScriptText] = useState('');
  const [title, setTitle] = useState('');
  const [hashtags, setHashtags] = useState('');
  const [hookText, setHookText] = useState('');
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [pickerIdx, setPickerIdx] = useState<number | null>(null);
  const [assets, setAssets] = useState<ReadonlyArray<{ id: string; title: string }>>([]);

  const draft: ViralDraftView | null = (draftId ? drafts.find((d) => d.id === draftId) : undefined) ?? drafts[0] ?? null;

  useEffect(() => {
    if (!draft) return;
    setDraftId(draft.id);
    setFormat(formatTab(draft.contentFormat));
    setTitle(draft.title);
    setScriptText(draft.scriptText || draft.bodyText);
    setHashtags((draft.hashtagsJson ?? []).join(' '));
    setHookText('');
    const pack = draft.videoPackJson ?? {};
    setVoiceId(typeof pack.voiceId === 'string' ? pack.voiceId : 'voice_female_warm');
    setBgmId((typeof pack.bgmId === 'string' ? pack.bgmId : 'bgm_rhythm') as ViralBgmId);
    setSubtitle((typeof pack.subtitleStyle === 'string' ? pack.subtitleStyle : 'sub_clean_stroke') as ViralSubtitleStyle);
    setSegments(
      draft.storyboardJson.length > 0
        ? draft.storyboardJson.map((seg, idx) => ({
            segmentId: seg.segmentId ?? `seg_${idx + 1}`,
            timeRangeLabel: seg.timeRangeLabel ?? `${idx * 8}-${(idx + 1) * 8}s`,
            assetId: seg.assetId ?? null,
            assetName: seg.assetName ?? (seg.assetId ? '已选实拍素材' : '待选门店实拍素材'),
            spokenText: seg.spokenText ?? '',
          }))
        : [{ segmentId: 'seg_1', timeRangeLabel: '0-15s', assetId: null, assetName: '待选门店实拍素材', spokenText: draft.bodyText }],
    );
  }, [draft?.id, props.detail]);

  const bgmLabel = VIRAL_BGM_MANIFEST.find((b) => b.id === bgmId)?.label ?? '轻快节奏';
  const missingMedia = segments.every((s) => !s.assetId);

  const switchFormat = (next: string) => {
    const tab = next as EditorFormat;
    setFormat(tab);
    const match = drafts.find((d) => formatTab(d.contentFormat) === tab);
    if (match) setDraftId(match.id);
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const merged = format === 'script' ? scriptText : segments.map((s) => s.spokenText).filter(Boolean).join('\n');
      await viralApi.updateDraft(draft.id, {
        expectedVersion: draft.version,
        title: title.trim() || draft.title,
        bodyText: merged || draft.bodyText,
        scriptText: merged || draft.bodyText,
        hashtags: hashtags.split(/[\s#]+/).map((t) => t.trim()).filter(Boolean).slice(0, 20),
        storyboard: segments.map((s, idx) => ({
          segmentId: s.segmentId,
          order: idx + 1,
          timeRangeLabel: s.timeRangeLabel,
          assetId: s.assetId as never,
          spokenText: s.spokenText,
          aiHookEnabled: idx === 0 ? aiHook : false,
        })),
        videoPack: { lightVideoPath: 'PHOTO_KEN_BURNS', voiceId, bgmId, subtitleStyle: subtitle },
      });
      toast.success('修改已保存，本次复检不扣积分');
      await props.onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存分镜修改失败');
    } finally {
      setSaving(false);
    }
  };

  const publish = async () => {
    if (!props.task || !draft) return;
    setPublishing(true);
    try {
      const slotsRes = await viralApi.listDesktopSlots(draft.platform).catch(() => ({ items: [] }));
      const readySlot = slotsRes.items.find((s) => s.platform === draft.platform && s.health === 'READY') ?? slotsRes.items[0];
      const accountSlotId = readySlot?.id ?? props.detail?.publishItems.find((p) => p.platform === draft.platform)?.accountSlotId;
      if (!accountSlotId) {
        toast.info('请先在桌面端绑定该平台发布账号槽位后再发起发布');
        return;
      }
      await viralApi.publishTask(props.task.id, {
        targets: [{
          draftId: draft.id as never,
          expectedVersion: draft.version,
          contentSnapshotHash: draft.contentSnapshotHash,
          accountSlotId: accountSlotId as never,
        }],
        idempotencyKey: `ui_pub_${draft.id}_v${draft.version}`,
      });
      toast.success(props.canPublish ? '已安排桌面端错峰发布' : '已提交至老板/店长审批中心');
      props.onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起发布或送审失败');
    } finally {
      setPublishing(false);
    }
  };

  const openPicker = async (idx: number) => {
    setPickerIdx(idx);
    if (assets.length > 0) return;
    try {
      const res = await viralApi.listCandidateAssets(props.storeId);
      setAssets(res.items ?? []);
    } catch {
      toast.error('加载本店实拍素材失败，请稍后重试');
    }
  };

  const footer = (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Text size="label" tone="muted">合规总览</Text>
        <StatusBadge tone={draft?.complianceStatus === 'BLOCKED' ? 'red' : draft?.complianceStatus === 'WARNING' ? 'orange' : 'green'}>
          {draft?.complianceStatus === 'PASS' ? '通过' : draft?.complianceStatus === 'WARNING' ? '建议优化' : '待复检'}
        </StatusBadge>
      </div>
      <div className="flex flex-wrap gap-2">
        {format !== 'script' ? (
          <ViralButton variant="secondary" disabled={props.readOnly || !draft} onClick={() => void publish()}>立即发布</ViralButton>
        ) : null}
        <ViralButton variant="secondary" loading={saving} disabled={props.readOnly || !draft} onClick={() => void save()}>保存修改</ViralButton>
        {format !== 'script' ? (
          <ViralButton variant="primary" loading={publishing} disabled={props.readOnly || !draft} onClick={() => void publish()}>
            {props.canPublish ? '确认矩阵发布' : '提交审批'}
          </ViralButton>
        ) : null}
      </div>
    </div>
  );

  return (
    <Modal
      open={Boolean(props.task)}
      onOpenChange={(open) => { if (!open) props.onClose(); }}
      title={props.task ? `${props.task.title} · 创作预览` : '创作预览'}
      size="xl"
      viewport="stable"
      scroll="pane"
      headerActions={
        <SegmentedControl
          aria-label="创作形态"
          value={format}
          onValueChange={switchFormat}
          options={[
            { value: 'video', label: '短视频' },
            { value: 'script', label: '口播脚本' },
            { value: 'image', label: '图文笔记' },
          ]}
        />
      }
      footer={footer}
    >
      {props.loading ? (
        <div className="py-12 text-center" role="status" aria-live="polite"><Text tone="muted">正在加载分镜草稿…</Text></div>
      ) : !draft ? (
        <EmptyState title="当前任务尚未生成草稿" description="请先完成拆解并生成多平台草稿后再微调。" />
      ) : (
        <div className="flex flex-col gap-4">
          {missingMedia && format !== 'script' ? (
            <InlineCallout tone="warn">当前门店素材不足时，图文与脚本仍可编辑；合成短视频建议先补齐本店实拍。</InlineCallout>
          ) : null}
          {format === 'script' ? <ViralScriptPane title={draft.title} scriptText={scriptText} onScriptText={setScriptText} /> : null}
          {format === 'video' ? (
            <ViralVideoPane
              segments={segments}
              voiceId={voiceId}
              bgmId={bgmId}
              subtitle={subtitle}
              bgmLabel={bgmLabel}
              aiHook={aiHook}
              rendering={rendering}
              pickerIdx={pickerIdx}
              assets={assets}
              onVoice={setVoiceId}
              onBgm={setBgmId}
              onSubtitle={setSubtitle}
              onRender={() => {
                if (!draft) return;
                setRendering(true);
                void viralApi
                  .renderDraft(draft.id, { expectedVersion: draft.version, idempotencyKey: `ui_render_${draft.id}_v${draft.version}` })
                  .then(() => toast.success('已提交重新合成预览'))
                  .catch((err) => toast.error(err instanceof Error ? err.message : '重新合成失败'))
                  .finally(() => setRendering(false));
              }}
              onAiHook={setAiHook}
              onPick={(idx) => void openPicker(idx)}
              onSpoken={(idx, text) => setSegments((prev) => prev.map((item, i) => (i === idx ? { ...item, spokenText: text } : item)))}
              onChooseAsset={(idx, asset) => {
                setSegments((prev) => prev.map((item, i) => (i === idx ? { ...item, assetId: asset.id, assetName: asset.title } : item)));
                setPickerIdx(null);
              }}
            />
          ) : null}
          {format === 'image' ? (
            <ViralImagePane
              segments={segments}
              title={title}
              body={scriptText}
              hashtags={hashtags}
              hookText={hookText}
              onTitle={setTitle}
              onBody={setScriptText}
              onHashtags={setHashtags}
              onHookText={setHookText}
            />
          ) : null}
        </div>
      )}
    </Modal>
  );
}
