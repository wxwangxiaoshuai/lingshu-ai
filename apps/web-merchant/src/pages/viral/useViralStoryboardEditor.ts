import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViralBgmId, ViralSubtitleStyle } from '@lingshu/shared';
import { toast } from '@lingshu/ui';
import { previewUploadedFile } from '../../api/file-api';
import {
  viralApi,
  type ViralDraftView,
  type ViralRenderJobView,
  type ViralTaskDetailResponse,
} from '../../api/viral';
import type { SegmentDraft } from './ViralStoryboardPanes';

function buildSegments(draft: ViralDraftView): SegmentDraft[] {
  if (draft.storyboardJson.length > 0) {
    return draft.storyboardJson.map((seg, idx) => ({
      segmentId: seg.segmentId ?? `seg_${idx + 1}`,
      timeRangeLabel: seg.timeRangeLabel ?? `${idx * 8}-${(idx + 1) * 8}s`,
      assetId: seg.assetId ?? null,
      assetName: seg.assetName ?? seg.assetTitle ?? (seg.assetId ? '已选门店实拍' : '待选门店实拍'),
      spokenText: seg.spokenText ?? '',
    }));
  }
  if (draft.contentFormat === 'IMAGE_NOTE') {
    return Array.from({ length: 4 }, (_, idx) => ({
      segmentId: `img_${idx + 1}`,
      timeRangeLabel: `图 ${idx + 1}`,
      assetId: null,
      assetName: idx === 0 ? '待选封面实拍图' : '待选门店实拍图',
      spokenText: `图 ${idx + 1}`,
    }));
  }
  return [
    {
      segmentId: 'seg_1',
      timeRangeLabel: '0-15s',
      assetId: null,
      assetName: '待选门店实拍',
      spokenText: draft.bodyText || draft.title,
    },
  ];
}

/** 分镜编辑态、脏状态守卫、持久素材缩略图、真实视频签发与单飞渲染轮询（闭环 P0-2/P1-3/R-02/R-03/R-05） */
export function useViralStoryboardEditor(params: {
  readonly taskId: string | null;
  readonly detail: ViralTaskDetailResponse | null;
  readonly initialDraftId: string | null;
  readonly onReload: () => Promise<ViralTaskDetailResponse | null>;
}) {
  const drafts = params.detail?.drafts ?? [];
  const [draftId, setDraftId] = useState<string | null>(null);
  const [segments, setSegments] = useState<SegmentDraft[]>([]);
  const [aiHook, setAiHook] = useState(false);
  const [voiceId, setVoiceId] = useState('voice_female_warm');
  const [bgmId, setBgmId] = useState<ViralBgmId>('bgm_rhythm');
  const [subtitle, setSubtitle] = useState<ViralSubtitleStyle>('sub_clean_stroke');
  const [title, setTitle] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [hashtags, setHashtags] = useState('');
  const [ctaText, setCtaText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [assetThumbUrls, setAssetThumbUrls] = useState<Record<string, string>>({});
  const assetThumbRef = useRef<Record<string, string>>({});
  const onReloadRef = useRef(params.onReload);
  const pollFailuresRef = useRef(0);
  onReloadRef.current = params.onReload;

  const activeDraft: ViralDraftView | null =
    (draftId ? drafts.find((d) => d.id === draftId) : undefined) ??
    (params.initialDraftId ? drafts.find((d) => d.id === params.initialDraftId) : undefined) ??
    drafts[0] ??
    null;

  const latestRenderJob: ViralRenderJobView | null =
    params.detail?.renderJobs?.find((j) => j.draftId === activeDraft?.id) ?? null;

  const hydrateFromDraft = useCallback((d: ViralDraftView) => {
    setDraftId(d.id);
    setTitle(d.title);
    setBodyText(d.contentFormat === 'SPOKEN_SCRIPT' ? (d.scriptText || d.bodyText) : d.bodyText);
    setHashtags((d.hashtagsJson ?? []).join(' '));
    setCtaText(d.sectionsJson?.cta ?? '');
    const pack = d.videoPackJson ?? {};
    setVoiceId(typeof pack.voiceId === 'string' ? pack.voiceId : 'voice_female_warm');
    setBgmId((typeof pack.bgmId === 'string' ? pack.bgmId : 'bgm_rhythm') as ViralBgmId);
    setSubtitle((typeof pack.subtitleStyle === 'string' ? pack.subtitleStyle : 'sub_clean_stroke') as ViralSubtitleStyle);
    setAiHook(Boolean(d.storyboardJson[0]?.aiHookEnabled));
    setSegments(buildSegments(d));
    setDirty(false);
  }, []);

  useEffect(() => {
    if (!activeDraft) return;
    hydrateFromDraft(activeDraft);
  }, [activeDraft?.id, activeDraft?.version, hydrateFromDraft]);

  // P0-2：由编辑器统一管理已选素材缩略图生命周期，卸载弹窗时再 revoke，彻底避免选图后裂图
  useEffect(() => {
    const missingIds = [...new Set(segments.map((s) => s.assetId).filter((id): id is string => Boolean(id && !assetThumbRef.current[id])))];
    if (missingIds.length === 0) return;
    const controller = new AbortController();
    void Promise.all(
      missingIds.map(async (id) => {
        try {
          const res = await fetch(`/api/v1/merchant/assets/${encodeURIComponent(id)}/preview`, {
            credentials: 'include',
            signal: controller.signal,
          });
          if (!res.ok) return [id, ''] as const;
          const blob = await res.blob();
          return [id, URL.createObjectURL(blob)] as const;
        } catch {
          return [id, ''] as const;
        }
      }),
    ).then((pairs) => {
      if (controller.signal.aborted) return;
      const added = Object.fromEntries(pairs.filter(([, u]) => Boolean(u)));
      if (Object.keys(added).length === 0) return;
      assetThumbRef.current = { ...assetThumbRef.current, ...added };
      setAssetThumbUrls(assetThumbRef.current);
    });
    return () => controller.abort();
  }, [segments]);

  useEffect(() => {
    return () => {
      for (const url of Object.values(assetThumbRef.current)) URL.revokeObjectURL(url);
      assetThumbRef.current = {};
    };
  }, []);

  useEffect(() => {
    let active = true;
    const vidId = activeDraft?.renderedVideoFileId;
    const covId = activeDraft?.renderedCoverFileId;
    if (!vidId) setVideoUrl(null);
    else void previewUploadedFile(vidId).then((u) => { if (active) setVideoUrl(u || null); }).catch(() => { if (active) setVideoUrl(null); });
    if (!covId) setCoverUrl(null);
    else void previewUploadedFile(covId).then((u) => { if (active) setCoverUrl(u || null); }).catch(() => { if (active) setCoverUrl(null); });
    return () => { active = false; };
  }, [activeDraft?.renderedVideoFileId, activeDraft?.renderedCoverFileId]);

  // P1-3：通过 onReloadRef 稳定回调引用，避免父组件重渲染频繁重置 3s 单飞轮询
  useEffect(() => {
    const isActiveRender = latestRenderJob?.status === 'QUEUED' || latestRenderJob?.status === 'RUNNING';
    if (!params.taskId || !isActiveRender) {
      pollFailuresRef.current = 0;
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (stopped) return;
      try {
        await onReloadRef.current();
        pollFailuresRef.current = 0;
      } catch {
        pollFailuresRef.current += 1;
        if (pollFailuresRef.current >= 3) {
          toast.info('渲染进度拉取暂时受阻，请稍后手动刷新查看');
          return;
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), 3000);
    };
    timer = setTimeout(() => void tick(), 3000);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [params.taskId, latestRenderJob?.id, latestRenderJob?.status]);

  const saveCurrentDraft = useCallback(async (silent = false): Promise<ViralDraftView | null> => {
    if (!activeDraft) return null;
    setSaving(true);
    try {
      const isScript = activeDraft.contentFormat === 'SPOKEN_SCRIPT';
      const isImage = activeDraft.contentFormat === 'IMAGE_NOTE';
      const mergedText = isScript || isImage
        ? bodyText.trim() || activeDraft.bodyText
        : segments.map((s) => s.spokenText.trim()).filter(Boolean).join('\n') || activeDraft.bodyText;
      const firstLine = mergedText.split('\n')[0]?.trim() || title.trim() || activeDraft.title;

      const safeStoryboard = segments.length > 0
        ? segments.slice(0, 6).map((s, idx) => ({
            segmentId: s.segmentId,
            order: idx + 1,
            timeRangeLabel: s.timeRangeLabel,
            assetId: s.assetId as never,
            spokenText: s.spokenText.trim() || `图 ${idx + 1}`,
            aiHookEnabled: idx === 0 ? aiHook : false,
          }))
        : undefined;

      const updated = await viralApi.updateDraft(activeDraft.id, {
        expectedVersion: activeDraft.version,
        title: title.trim() || activeDraft.title,
        bodyText: mergedText,
        scriptText: mergedText,
        sections: {
          opening: activeDraft.sectionsJson?.opening?.trim() || firstLine.slice(0, 1000),
          body: mergedText.slice(0, 5000),
          cta: ctaText.trim().slice(0, 1000),
        },
        hashtags: hashtags.split(/[\s#]+/).map((t) => t.trim()).filter(Boolean).slice(0, 20),
        ...(safeStoryboard ? { storyboard: safeStoryboard } : {}),
        ...(activeDraft.contentFormat === 'LIGHT_VIDEO'
          ? { videoPack: { lightVideoPath: 'PHOTO_KEN_BURNS', voiceId, bgmId, subtitleStyle: subtitle } }
          : {}),
      });
      setDirty(false);
      if (!silent) toast.success('修改已保存，本次合规复检不消耗积分');
      // P1-3：刷新失败降级，不覆盖已成功的保存返回值
      void onReloadRef.current().catch(() => undefined);
      return updated ?? activeDraft;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存草稿修改失败');
      return null;
    } finally {
      setSaving(false);
    }
  }, [activeDraft, aiHook, bgmId, bodyText, ctaText, hashtags, segments, subtitle, title, voiceId]);

  const ensureDraftSaved = useCallback(async (): Promise<ViralDraftView | null> => {
    if (!activeDraft) return null;
    if (!dirty) return activeDraft;
    return saveCurrentDraft(true);
  }, [activeDraft, dirty, saveCurrentDraft]);

  const startRender = useCallback(async () => {
    const latest = await ensureDraftSaved();
    if (!latest) return;
    setRendering(true);
    try {
      await viralApi.renderDraft(latest.id, {
        expectedVersion: latest.version,
        idempotencyKey: `ui_render_${latest.id}_v${latest.version}_${Date.now()}`,
      });
      toast.success('已开始合成 9:16 竖屏成片，完成后将自动展示');
      await onReloadRef.current();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交成片合成失败');
    } finally {
      setRendering(false);
    }
  }, [ensureDraftSaved]);

  const cancelRender = useCallback(async () => {
    if (!latestRenderJob) return;
    try {
      await viralApi.cancelRenderJob(latestRenderJob.id);
      toast.info('已取消本次成片合成');
      await onReloadRef.current();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消合成失败');
    }
  }, [latestRenderJob]);

  return {
    drafts, activeDraft, latestRenderJob, segments, aiHook, voiceId, bgmId, subtitle,
    title, bodyText, hashtags, ctaText, dirty, saving, rendering, videoUrl, coverUrl, assetThumbUrls,
    setDraftId,
    setSegments: (updater: SegmentDraft[] | ((prev: SegmentDraft[]) => SegmentDraft[])) => { setSegments(updater); setDirty(true); },
    setAiHook: (v: boolean) => { setAiHook(v); setDirty(true); },
    setVoiceId: (v: string) => { setVoiceId(v); setDirty(true); },
    setBgmId: (v: ViralBgmId) => { setBgmId(v); setDirty(true); },
    setSubtitle: (v: ViralSubtitleStyle) => { setSubtitle(v); setDirty(true); },
    setTitle: (v: string) => { setTitle(v); setDirty(true); },
    setBodyText: (v: string) => { setBodyText(v); setDirty(true); },
    setHashtags: (v: string) => { setHashtags(v); setDirty(true); },
    setCtaText: (v: string) => { setCtaText(v); setDirty(true); },
    saveCurrentDraft, ensureDraftSaved, startRender, cancelRender,
  };
}
