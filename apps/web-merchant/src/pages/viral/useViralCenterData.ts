import { useCallback, useEffect, useRef, useState } from 'react';
import { previewUploadedFile } from '../../api/file-api';
import {
  viralApi,
  type ViralGeneView,
  type ViralMonitorsResponse,
  type ViralRadarItemView,
  type ViralRoiOverviewResponse,
  type ViralTaskDetailResponse,
  type ViralTaskSummaryView,
} from '../../api/viral';
import { toast } from '@lingshu/ui';

export const DEFAULT_GENERATE = {
  platforms: ['douyin', 'xiaohongshu'] as Array<'douyin' | 'xiaohongshu' | 'wechat_channels'>,
  formats: ['LIGHT_VIDEO', 'IMAGE_NOTE'] as Array<'LIGHT_VIDEO' | 'IMAGE_NOTE' | 'SPOKEN_SCRIPT'>,
  attributionHookType: 'SECRET_CODE' as const,
};

/** 追爆中心数据加载、封面签发与任务草稿直达打开 */
export function useViralCenterData(scopedStoreId: string | undefined) {
  const [loading, setLoading] = useState(true);
  const [monitors, setMonitors] = useState<ViralMonitorsResponse | null>(null);
  const [radarItems, setRadarItems] = useState<readonly ViralRadarItemView[]>([]);
  const [tasks, setTasks] = useState<readonly ViralTaskSummaryView[]>([]);
  const [genes, setGenes] = useState<readonly ViralGeneView[]>([]);
  const [roi, setRoi] = useState<ViralRoiOverviewResponse | null>(null);
  const [coverUrls, setCoverUrls] = useState<Record<string, string>>({});
  const [editorTask, setEditorTask] = useState<ViralTaskSummaryView | null>(null);
  const [editorDetail, setEditorDetail] = useState<ViralTaskDetailResponse | null>(null);
  const [editorInitialDraftId, setEditorInitialDraftId] = useState<string | null>(null);
  const [editorLoading, setEditorLoading] = useState(false);
  const openSeqRef = useRef(0);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [m, r, t, g, ro] = await Promise.all([
          viralApi.getMonitors(scopedStoreId, signal),
          viralApi.listRadar({ storeId: scopedStoreId, includeIgnored: true }, signal),
          viralApi.listTasks(scopedStoreId, signal),
          viralApi.listGenes(scopedStoreId, signal),
          viralApi.getRoiOverview(scopedStoreId, signal),
        ]);
        if (signal?.aborted) return;
        setMonitors(m);
        setRadarItems(r.items);
        setTasks(t.items);
        setGenes(g.items);
        setRoi(ro);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        toast.error('加载追爆中心数据失败，请稍后重试');
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [scopedStoreId],
  );

  useEffect(() => {
    let cancelled = false;
    const ids = [...new Set(radarItems.map((i) => i.coverFileId).filter((id): id is string => Boolean(id)))];
    if (ids.length === 0) return;
    void Promise.all(ids.map(async (id) => [id, await previewUploadedFile(id).catch(() => '')] as const)).then((pairs) => {
      if (!cancelled) setCoverUrls(Object.fromEntries(pairs.filter(([, url]) => url)));
    });
    return () => { cancelled = true; };
  }, [radarItems]);

  const openEditorForTask = useCallback(async (row: ViralTaskSummaryView, targetDraftId?: string | null) => {
    const seq = ++openSeqRef.current;
    setEditorTask(row);
    setEditorInitialDraftId(targetDraftId ?? null);
    setEditorDetail(null);
    setEditorLoading(true);
    try {
      let detail = await viralApi.getTaskDetail(row.id);
      if (seq !== openSeqRef.current) return;
      if (detail.drafts.length === 0 && row.status !== 'DECONSTRUCT_FAILED') {
        await viralApi.generateDrafts(row.id, { ...DEFAULT_GENERATE, idempotencyKey: `ui_gen_${row.id}` });
        if (seq !== openSeqRef.current) return;
        detail = await viralApi.getTaskDetail(row.id);
      }
      if (seq === openSeqRef.current) setEditorDetail(detail);
    } catch (err) {
      if (seq === openSeqRef.current) toast.error(err instanceof Error ? err.message : '加载任务草稿失败');
    } finally {
      if (seq === openSeqRef.current) setEditorLoading(false);
    }
  }, []);

  return {
    loading,
    setLoading,
    monitors,
    radarItems,
    tasks,
    genes,
    roi,
    coverUrls,
    editorTask,
    editorDetail,
    editorInitialDraftId,
    editorLoading,
    setEditorTask,
    setEditorDetail,
    setEditorInitialDraftId,
    loadAll,
    openEditorForTask,
  };
}
