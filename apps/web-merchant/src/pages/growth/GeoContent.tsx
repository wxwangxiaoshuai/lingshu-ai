import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Sparkles } from 'lucide-react';
import {
  Button,
  LightTable,
  Modal,
  SegmentedControl,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS as channels,
  type GeoKeywordItemDto,
  type GeoSyndicateChannel,
  type GeoSyndicateChannelMetricsItemDto,
  type GeoSyndicateItemDto as Item,
} from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { GeoChannelMetrics } from './GeoChannelMetrics';
import { GeoContentStudioModal } from './GeoContentStudioModal';
import { normalizeChannelMetrics } from './geo-page-helpers';
import { useGeoContentStudio } from './useGeoContentStudio';

type ContentFilter = 'all' | 'pending' | 'scheduled' | 'published' | 'attention';

const STATES: Record<string, string> = {
  PUBLISHED: '已发布',
  DRAFT: '待发布',
  APPROVED: '待回填链接',
  PENDING_APPROVAL: '待确认',
  SCHEDULED: '定时排队中',
  FAILED: '发送失败',
  DISPATCHING: '电脑处理中',
  DRAFT_SAVED: '已存草稿箱',
  NEED_HUMAN: '需人工处理',
  CANCELLED: '已取消',
};

const PENDING_STATES = new Set(['DRAFT', 'PENDING_APPROVAL', 'DRAFT_SAVED', 'APPROVED']);
const ATTENTION_STATES = new Set(['FAILED', 'NEED_HUMAN']);

type Props = {
  trial: boolean;
  terms: GeoKeywordItemDto[];
  items: Item[];
  storeId?: string;
  days?: '7' | '30' | '90';
  composeReq?: { readonly keywordIds: readonly string[]; readonly nonce: number };
  edit: boolean;
  publish: boolean;
  reload: () => Promise<void>;
};

function statusTone(status: string): 'green' | 'blue' | 'red' | 'orange' {
  if (status === 'PUBLISHED') return 'green';
  if (status === 'SCHEDULED' || status === 'DISPATCHING') return 'blue';
  if (status === 'FAILED') return 'red';
  return 'orange';
}

export function GeoContent({
  trial,
  terms,
  items,
  storeId,
  days = '30',
  composeReq,
  edit,
  publish,
  reload,
}: Props) {
  const keywords = terms ?? [];
  const drafts = items ?? [];
  const [filter, setFilter] = useState<ContentFilter>('all');
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [metrics, setMetrics] = useState<readonly GeoSyndicateChannelMetricsItemDto[]>([]);
  const [seedIds, setSeedIds] = useState<readonly string[] | undefined>(composeReq?.keywordIds);

  const loadMetrics = useCallback(async () => {
    try {
      const res = await geoApi.getChannelMetrics({ storeId, windowDays: days });
      setMetrics(normalizeChannelMetrics(res.data));
    } catch {
      // 汇总指标非阻塞项，失败时保留上次数据
    }
  }, [storeId, days]);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics, drafts.length]);

  const studio = useGeoContentStudio(reload, loadMetrics);

  useEffect(() => {
    if (composeReq && composeReq.keywordIds.length > 0 && edit) {
      setSeedIds(composeReq.keywordIds);
      studio.openCompose();
    }
  }, [composeReq?.nonce, edit, studio.openCompose]);

  const totals = useMemo(() => {
    let published = 0;
    let cited = 0;
    let leads = 0;
    for (const m of metrics) {
      published += m.publishedCount;
      cited += m.citedCount;
      leads += m.leadsCount;
    }
    return { published, cited, leads };
  }, [metrics]);

  const filtered = useMemo(() => {
    if (filter === 'all') return drafts;
    if (filter === 'pending') return drafts.filter((d) => PENDING_STATES.has(d.publishStatus));
    if (filter === 'scheduled') return drafts.filter((d) => d.publishStatus === 'SCHEDULED' || d.publishStatus === 'DISPATCHING');
    if (filter === 'published') return drafts.filter((d) => d.publishStatus === 'PUBLISHED');
    return drafts.filter((d) => ATTENTION_STATES.has(d.publishStatus) || d.complianceState !== 'PASS');
  }, [drafts, filter]);

  async function cancelSchedule(contentId: string) {
    setBusy(true);
    try {
      await geoApi.cancelSchedule(contentId);
      toast.success('已取消定时排期');
      await Promise.all([reload(), loadMetrics()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '取消排期失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Surface tone="plain" border="hairline" radius="lg" padding="sm" className="flex flex-wrap items-center justify-between gap-3 px-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <div className="inline-flex items-center gap-1.5">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            <Text size="body" tone="muted">近 {days} 天各平台汇总：</Text>
          </div>
          <Text size="body">
            累计已发 <Text weight="semibold" mono>{totals.published}</Text> 篇
          </Text>
          <Text size="body">
            已被 AI 引用 <Text weight="semibold" mono>{totals.cited}</Text> 篇
          </Text>
          <Text size="body">
            带来咨询 <Text weight="semibold" mono>{totals.leads}</Text> 条
          </Text>
        </div>
        <Button variant="text" size="sm" onClick={() => setMetricsOpen(true)}>
          看每个平台的效果 →
        </Button>
      </Surface>

      <Surface tone="plain" border="hairline" radius="lg" padding="lg">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              aria-label="筛选文章状态"
              value={filter}
              onValueChange={(v) => setFilter(v as ContentFilter)}
              options={[
                { value: 'all', label: `全部 (${drafts.length})` },
                { value: 'pending', label: '待发布' },
                { value: 'scheduled', label: '定时排队' },
                { value: 'published', label: '已发布' },
                { value: 'attention', label: '需处理' },
              ]}
            />
            {edit ? (
              <Button
                variant="primary"
                disabled={!keywords.length}
                onClick={() => {
                  setSeedIds(keywords[0] ? [keywords[0].id] : undefined);
                  studio.openCompose();
                }}
              >
                <Sparkles aria-hidden="true" />
                帮我写新文章
              </Button>
            ) : null}
          </div>

          {!filtered.length ? (
            <div className="flex flex-col items-center gap-3 py-10">
              <Text tone="muted">
                {drafts.length
                  ? '当前筛选下暂无文章，切换筛选查看全部。'
                  : '还没有文章。针对顾客常问问题写几篇文章发到高引用平台，就能提升 AI 推荐率。'}
              </Text>
              {edit && !drafts.length && keywords.length > 0 ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    setSeedIds([keywords[0]!.id]);
                    studio.openCompose();
                  }}
                >
                  <Sparkles aria-hidden="true" />
                  帮我写第一篇文章
                </Button>
              ) : null}
            </div>
          ) : (
            <LightTable label="已生成的文章列表" stickyActions>
              <thead>
                <tr>
                  <th>文章标题与平台</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const needsAction =
                    PENDING_STATES.has(row.publishStatus) ||
                    ATTENTION_STATES.has(row.publishStatus) ||
                    row.complianceState !== 'PASS';
                  return (
                    <tr key={row.id}>
                      <td>
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Text weight="semibold">{row.title}</Text>
                            {(row.aiCitedCount ?? 0) > 0 ? (
                              <StatusBadge tone="blue">已被 AI 引用 · {row.aiCitedCount}</StatusBadge>
                            ) : null}
                          </div>
                          <Text size="label" tone="muted">
                            {channels[row.channel as GeoSyndicateChannel] ?? row.channel} ·{' '}
                            {row.complianceState === 'PASS' ? '内容安全已通过' : '需修改后再发'}
                            {row.scheduledAt
                              ? ` · 定时 ${new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(row.scheduledAt))}`
                              : ''}
                          </Text>
                        </div>
                      </td>
                      <td>
                        <StatusBadge tone={statusTone(row.publishStatus)}>
                          {STATES[row.publishStatus] ?? row.publishStatus}
                        </StatusBadge>
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-2">
                          {publish && row.publishStatus === 'SCHEDULED' ? (
                            <Button
                              variant="text"
                              size="sm"
                              disabled={busy}
                              onClick={() => void cancelSchedule(row.id)}
                            >
                              取消排期
                            </Button>
                          ) : null}
                          <Button variant="text" size="sm" onClick={() => studio.openSingleReview(row)}>
                            {needsAction ? '看看并发布' : '查看文章'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </LightTable>
          )}
        </div>
      </Surface>

      <Modal open={metricsOpen} title={`各平台发文效果（近 ${days} 天）`} size="lg" onOpenChange={setMetricsOpen}>
        <GeoChannelMetrics metrics={metrics} />
      </Modal>

      <GeoContentStudioModal
        open={studio.open}
        step={studio.step}
        trial={trial}
        edit={edit}
        publish={publish}
        storeId={storeId}
        terms={keywords}
        initialKeywordIds={seedIds}
        slots={studio.slots}
        activeSlot={studio.activeSlot}
        activeKey={studio.activeKey}
        streamError={studio.streamError}
        dispatching={studio.dispatching}
        onClose={studio.close}
        onBackCompose={() => studio.setStep('compose')}
        onSelectSlot={studio.setActiveKey}
        onToggleSlotCheck={studio.toggleSlotCheck}
        onSlotPublishMode={studio.setSlotPublishMode}
        onSlotItemUpdated={studio.updateSlotItem}
        onStartGenerate={studio.startStreamGenerate}
        onDispatchBatch={studio.dispatchBatch}
        onAfterAction={async () => {
          await Promise.all([reload(), loadMetrics()]);
        }}
      />
    </div>
  );
}
