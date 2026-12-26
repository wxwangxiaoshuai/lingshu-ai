import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  FormField,
  Heading,
  InlineCallout,
  LightTable,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS as channels,
  type GeoKeywordItemDto,
  type GeoPoiAuditItemDto,
  type GeoSyndicateChannel,
  type GeoSyndicateChannelMetricsItemDto,
  type GeoSyndicateItemDto as Item,
  type MapPoiRadarSnapshotDto,
} from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { GeoChannelMetrics } from './GeoChannelMetrics';
import { GeoContentReviewModal } from './GeoContentReviewModal';
import { GeoPoiPanel } from './GeoPoiPanel';
import { normalizeChannelMetrics } from './geo-page-helpers';
import { useGeoContentReview } from './useGeoContentReview';

const STATES: Record<string, string> = {
  PUBLISHED: '已发布',
  DRAFT: '草稿',
  APPROVED: '待回填',
  PENDING_APPROVAL: '待审核',
  SCHEDULED: '定时排队中',
  FAILED: '失败',
  DISPATCHING: '桌面处理中',
  DRAFT_SAVED: '已存草稿箱',
  NEED_HUMAN: '需人工操作',
  CANCELLED: '已取消',
};

const ANTI_DIVERSION_CHANNELS = new Set<string>(['XIAOHONGSHU', 'DOUYIN_IMAGETEXT']);

type Props = {
  trial: boolean;
  terms: GeoKeywordItemDto[];
  items: Item[];
  audits: GeoPoiAuditItemDto[];
  storeId?: string;
  seed: string;
  edit: boolean;
  publish: boolean;
  reload: () => Promise<void>;
};

function statusTone(status: string): 'green' | 'blue' | 'red' | 'orange' {
  if (status === 'PUBLISHED') return 'green';
  if (status === 'SCHEDULED') return 'blue';
  if (status === 'FAILED') return 'red';
  return 'orange';
}

export function GeoContent({ trial, terms, items, audits, storeId, seed, edit, publish, reload }: Props) {
  const keywords = terms ?? [];
  const drafts = items ?? [];
  const maps = audits ?? [];
  const [kw, pick] = useState(seed || keywords[0]?.id || '');
  const [chosen, choose] = useState<string[]>(['ZHIHU']);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [metrics, setMetrics] = useState<readonly GeoSyndicateChannelMetricsItemDto[]>([]);
  const [latestSnapshot, setLatestSnapshot] = useState<MapPoiRadarSnapshotDto | null>(null);

  const loadMetrics = useCallback(async () => {
    try {
      const res = await geoApi.getChannelMetrics();
      setMetrics(normalizeChannelMetrics(res.data));
    } catch {
      // 指标卡非关键阻塞项，失败时保留上次结果
    }
  }, []);

  const loadLatestRadar = useCallback(async () => {
    if (!storeId || typeof geoApi.getLatestStoreRadar !== 'function') {
      setLatestSnapshot(null);
      return;
    }
    try {
      const res = await geoApi.getLatestStoreRadar(storeId);
      setLatestSnapshot(res.latestSnapshot ?? null);
    } catch {
      // 竞品雷达快照非阻塞项，失败时不阻断页面主内容
    }
  }, [storeId]);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics, drafts.length]);

  useEffect(() => {
    void loadLatestRadar();
  }, [loadLatestRadar, maps.length]);

  const reviewState = useGeoContentReview(reload, loadMetrics);
  const onlyAntiDiversion = chosen.length > 0 && chosen.every((c) => ANTI_DIVERSION_CHANNELS.has(c));

  async function act(fn: () => Promise<unknown>, msg: string, closeModal = true) {
    setBusy(true);
    try {
      await fn();
      toast.success(msg);
      if (closeModal) reviewState.closeAfterAct();
      await reload();
      await Promise.all([loadMetrics(), loadLatestRadar()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  function toggleChannel(key: string, checked: boolean) {
    const next = checked ? [...chosen, key] : chosen.filter((x) => x !== key);
    choose(next);
    if (next.length > 0 && next.every((c) => ANTI_DIVERSION_CHANNELS.has(c))) setCode('');
  }

  async function generateDrafts() {
    await reviewState.generateDrafts({
      keywordId: kw,
      channels: chosen,
      softAttributionCode: onlyAntiDiversion ? undefined : code.trim() || undefined,
      setBusy,
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <GeoChannelMetrics metrics={metrics} />

      <div className="grid gap-4 xl:grid-cols-[3fr_2fr]">
        <Surface tone="plain" border="hairline" radius="lg" padding="lg">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <Heading level={2} size="section">内容分发</Heading>
              <Text size="label" tone="muted">{drafts.length} 篇稿件 · 先选搜索词和渠道，再生成并核对</Text>
            </div>

            {edit ? (
              <>
                <SelectInput
                  aria-label="目标搜索词"
                  value={kw}
                  placeholder="请先添加搜索词"
                  options={keywords.map((t) => ({ value: t.id, label: t.keyword }))}
                  onValueChange={pick}
                />
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {Object.entries(channels).map(([key, label]) => (
                    <Checkbox
                      key={key}
                      label={label}
                      checked={chosen.includes(key)}
                      onCheckedChange={(checked) => toggleChannel(key, checked)}
                    />
                  ))}
                </div>
                {onlyAntiDiversion ? (
                  <InlineCallout tone="info">
                    小红书和抖音图文不允许引导站外咨询，系统不会写入咨询暗号，也不会放外链或联系方式。
                  </InlineCallout>
                ) : (
                  <FormField
                    id="geo-consult-code"
                    label="咨询暗号（可选）"
                    description="写一句顾客来咨询时会说的话，例如「看到文章来的」。系统会把它写进知乎、公众号、百家号、头条、搜狐稿件末尾，方便你认出是哪篇文章带来的咨询。小红书和抖音图文不能放。"
                  >
                    {(field) => (
                      <TextInput
                        {...field}
                        value={code}
                        placeholder="例如：看到文章来的…"
                        onChange={(e) => setCode(e.target.value)}
                      />
                    )}
                  </FormField>
                )}
                {chosen.includes('MANUAL_PACK') ? (
                  <Text size="label" tone="muted">人工图文包请复制后手动发布并回填链接。</Text>
                ) : null}
                <Button
                  variant="primary"
                  disabled={busy || !kw || chosen.length === 0 || (trial && chosen.length > 1)}
                  onClick={() => void generateDrafts()}
                >
                  生成稿件 · {trial ? '体验版限单篇' : `${chosen.length} 篇`}
                </Button>
              </>
            ) : null}

            {!drafts.length ? (
              <Text tone="muted">还没有稿件。选择顾客会搜的问题，从经营资料生成第一篇内容。</Text>
            ) : (
              <LightTable label="分发稿件" stickyActions>
                <thead>
                  <tr>
                    <th>稿件</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {drafts.map((row) => (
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
                            {row.complianceState === 'PASS' ? '合规通过' : '需修订'}
                            {row.scheduledAt ? ` · 定时 ${new Date(row.scheduledAt).toLocaleString()}` : ''}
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
                              onClick={() => void act(() => geoApi.cancelSchedule(row.id), '已取消定时排期', false)}
                            >
                              取消排期
                            </Button>
                          ) : null}
                          <Button variant="text" size="sm" onClick={() => reviewState.review(row)}>查看稿件</Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </LightTable>
            )}
          </div>
        </Surface>

        <GeoPoiPanel
          audits={maps}
          latestSnapshot={latestSnapshot}
          storeId={storeId}
          edit={edit}
          busy={busy}
          onRun={() => void act(() => geoApi.runPoiAudits(storeId), '地图信息体检完成', false)}
          onResolve={(auditId) => void act(() => geoApi.resolvePoiAudit(auditId), '已标记为改好', false)}
        />
      </div>

      <GeoContentReviewModal
        open={reviewState.reviewOpen}
        item={reviewState.item}
        title={reviewState.title}
        body={reviewState.body}
        url={reviewState.url}
        mode={reviewState.mode}
        busy={busy}
        edit={edit}
        publish={publish}
        generating={reviewState.generating}
        generateStatus={reviewState.generateStatus}
        generateError={reviewState.generateError}
        onTitle={reviewState.setTitle}
        onBody={reviewState.setBody}
        onUrl={reviewState.setUrl}
        onMode={reviewState.setMode}
        onClose={reviewState.closeReview}
        onAct={act}
        onReload={reload}
      />
    </div>
  );
}
