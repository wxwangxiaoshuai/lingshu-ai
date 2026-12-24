import { useCallback, useEffect, useState } from 'react';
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

const DEFAULT_GENERATE = {
  platforms: ['douyin', 'xiaohongshu', 'wechat_channels'] as Array<'douyin' | 'xiaohongshu' | 'wechat_channels'>,
  formats: ['LIGHT_VIDEO', 'IMAGE_NOTE', 'SPOKEN_SCRIPT'] as Array<'LIGHT_VIDEO' | 'IMAGE_NOTE' | 'SPOKEN_SCRIPT'>,
  attributionHookType: 'SECRET_CODE' as const,
};

/** 追爆中心列表加载、封面签发与任务草稿打开 */
export function useViralCenterData(scopedStoreId: string | undefined, includeIgnored: boolean) {
  const [loading, setLoading] = useState(true);
  const [monitors, setMonitors] = useState<ViralMonitorsResponse | null>(null);
  const [radarItems, setRadarItems] = useState<readonly ViralRadarItemView[]>([]);
  const [tasks, setTasks] = useState<readonly ViralTaskSummaryView[]>([]);
  const [genes, setGenes] = useState<readonly ViralGeneView[]>([]);
  const [roi, setRoi] = useState<ViralRoiOverviewResponse | null>(null);
  const [coverUrls, setCoverUrls] = useState<Record<string, string>>({});
  const [editorTask, setEditorTask] = useState<ViralTaskSummaryView | null>(null);
  const [editorDetail, setEditorDetail] = useState<ViralTaskDetailResponse | null>(null);
  const [editorLoading, setEditorLoading] = useState(false);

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
    [scopedStoreId, includeIgnored],
  );

  useEffect(() => {
    const ids = [...new Set(radarItems.map((i) => i.coverFileId).filter((id): id is string => Boolean(id)))];
    if (ids.length === 0) return;
    void Promise.all(ids.map(async (id) => [id, await previewUploadedFile(id).catch(() => '')] as const)).then((pairs) => {
      setCoverUrls(Object.fromEntries(pairs.filter(([, url]) => url)));
    });
  }, [radarItems]);

  const openEditorForTask = useCallback(async (row: ViralTaskSummaryView) => {
    setEditorTask(row);
    setEditorDetail(null);
    setEditorLoading(true);
    try {
      let detail = await viralApi.getTaskDetail(row.id);
      if (detail.drafts.length === 0) {
        await viralApi.generateDrafts(row.id, { ...DEFAULT_GENERATE, idempotencyKey: `ui_gen_${row.id}` });
        detail = await viralApi.getTaskDetail(row.id);
      }
      setEditorDetail(detail);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载任务草稿失败');
    } finally {
      setEditorLoading(false);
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
    editorLoading,
    setEditorTask,
    setEditorDetail,
    loadAll,
    openEditorForTask,
  };
}

export { DEFAULT_GENERATE };
