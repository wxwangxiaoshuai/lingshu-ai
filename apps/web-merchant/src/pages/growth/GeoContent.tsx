import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  InlineCallout,
  MetricCapsule,
  Modal,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  Textarea,
  toast,
} from '@lingshu/ui';
import {
  GEO_POI_PLATFORM_LABELS as platforms,
  GEO_SYNDICATE_CHANNEL_LABELS as channels,
  type GeoKeywordItemDto,
  type GeoPoiAuditItemDto,
  type GeoPoiPlatform,
  type GeoSyndicateChannel,
  type GeoSyndicateItemDto as Item,
} from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';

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
const INFOCARD_CHANNELS = new Set<string>(['XIAOHONGSHU', 'DOUYIN_IMAGETEXT']);

interface ChannelMetricItem {
  readonly channel: string;
  readonly publishedCount: number;
  readonly aiCitedCount: number;
  readonly leadsCount: number;
}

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

export function GeoContent({ trial, terms, items, audits, storeId, seed, edit, publish, reload }: Props) {
  const [kw, pick] = useState(seed || terms[0]?.id || '');
  const [chosen, choose] = useState<string[]>(['ZHIHU']);
  const [code, setCode] = useState('');
  const [item, open] = useState<Item>();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [url, setUrl] = useState('');
  const [mode, setMode] = useState('');
  const [busy, setBusy] = useState(false);
  const [metrics, setMetrics] = useState<readonly ChannelMetricItem[]>([]);

  const loadMetrics = useCallback(async () => {
    try {
      const res = await geoApi.getChannelMetrics();
      setMetrics(res.data ?? []);
    } catch {
      // 指标卡非关键阻塞项，静默降级
    }
  }, []);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics, items.length]);

  const onlyAntiDiversion = chosen.length > 0 && chosen.every((c) => ANTI_DIVERSION_CHANNELS.has(c));

  function review(i: Item) {
    open(i);
    setTitle(i.title);
    setBody(i.bodyMarkdown);
    setUrl(i.publishedUrl ?? '');
    setMode(i.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : i.publishMode);
  }

  async function act(fn: () => Promise<unknown>, msg: string, closeModal = true) {
    setBusy(true);
    try {
      await fn();
      toast.success(msg);
      if (closeModal) open(undefined);
      await reload();
      await loadMetrics();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  const manual = item?.channel === 'MANUAL_PACK';
  const supportsInfoCards = item ? INFOCARD_CHANNELS.has(item.channel) : false;

  return (
    <div className="flex flex-col gap-4">
      {metrics.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {metrics.slice(0, 7).map((m) => (
            <MetricCapsule
              key={m.channel}
              label={channels[m.channel as GeoSyndicateChannel] ?? m.channel}
              value={String(m.publishedCount)}
              subText={`AI 引用 ${m.aiCitedCount} · 线索 ${m.leadsCount}`}
            />
          ))}
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[3fr_2fr]">
        <Surface padding="lg">
          <div className="flex flex-col gap-4">
            <Text>内容分发 · {items.length} 篇</Text>

            {edit ? (
              <>
                <SelectInput
                  aria-label="目标搜索词"
                  value={kw}
                  placeholder="请先添加搜索词"
                  options={terms.map((t) => ({ value: t.id, label: t.keyword }))}
                  onValueChange={pick}
                />
                <div className="flex flex-wrap gap-2">
                  {Object.entries(channels).map(([key, label]) => (
                    <Button
                      key={key}
                      size="sm"
                      variant={chosen.includes(key) ? 'primary' : 'secondary'}
                      onClick={() => {
                        const next = chosen.includes(key) ? chosen.filter((x) => x !== key) : [...chosen, key];
                        choose(next);
                        if (next.length > 0 && next.every((c) => ANTI_DIVERSION_CHANNELS.has(c))) {
                          setCode('');
                        }
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>

                {onlyAntiDiversion ? (
                  <InlineCallout tone="info">
                    小红书与抖音图文严格反站外导流，系统已自动隐藏归因口令并禁用外链/联系方式。
                  </InlineCallout>
                ) : (
                  <TextInput
                    aria-label="渠道归因口令"
                    value={code}
                    placeholder="归因口令（可选，仅用于知乎/公众号/百家号/头条/搜狐）"
                    onChange={(e) => setCode(e.target.value)}
                  />
                )}

                {chosen.includes('MANUAL_PACK') ? (
                  <Text size="label" tone="muted">
                    人工图文包请复制后手动发布并回填链接。
                  </Text>
                ) : null}

                <Button
                  disabled={busy || !kw || chosen.length === 0 || (trial && chosen.length > 1)}
                  onClick={() =>
                    void act(async () => {
                      const res = await geoApi.batchGenerate({
                        keywordIds: [kw],
                        channels: chosen,
                        softAttributionCode: onlyAntiDiversion ? undefined : code.trim() || undefined,
                        idempotencyKey: crypto.randomUUID(),
                      });
                      if (res.data.failed.length > 0) {
                        toast.warning(`部分渠道生成未完成（${res.data.failed.length} 篇），已保留成功稿件`);
                      }
                    }, '稿件已生成，请核对后分发')
                  }
                >
                  生成稿件 · {trial ? '体验版限单篇' : `${chosen.length} 篇`}
                </Button>
              </>
            ) : null}

            <div className="divide-y">
              {items.map((i) => (
                <div key={i.id} className="flex flex-wrap items-center gap-3 py-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text>{i.title}</Text>
                      {(i.aiCitedCount ?? 0) > 0 ? (
                        <StatusBadge tone="blue">已被 AI 引用 · {i.aiCitedCount}</StatusBadge>
                      ) : null}
                    </div>
                    <Text size="label" tone="muted">
                      {channels[i.channel as GeoSyndicateChannel] ?? i.channel} ·{' '}
                      {i.complianceState === 'PASS' ? '合规通过' : '需修订'}
                      {i.scheduledAt ? ` · 定时 ${new Date(i.scheduledAt).toLocaleString()}` : ''}
                    </Text>
                  </div>
                  <StatusBadge
                    tone={
                      i.publishStatus === 'PUBLISHED'
                        ? 'green'
                        : i.publishStatus === 'SCHEDULED'
                          ? 'blue'
                          : i.publishStatus === 'FAILED'
                            ? 'red'
                            : 'orange'
                    }
                  >
                    {STATES[i.publishStatus] ?? i.publishStatus}
                  </StatusBadge>
                  <div className="flex items-center gap-2">
                    {publish && i.publishStatus === 'SCHEDULED' ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => void act(() => geoApi.cancelSchedule(i.id), '已取消定时排期', false)}
                      >
                        取消排期
                      </Button>
                    ) : null}
                    <Button variant="secondary" size="sm" onClick={() => review(i)}>
                      查看稿件
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Surface>

        <Surface padding="lg">
          <div className="flex flex-col gap-4">
            <Text>地图信息核查</Text>
            <Text tone="muted">对照官方资料，逐个平台确认公开信息是否一致。</Text>
            {edit ? (
              <Button
                variant="secondary"
                disabled={busy || !storeId}
                onClick={() => void act(() => geoApi.runPoiAudits(storeId), '已更新核查清单', false)}
              >
                发起四平台体检
              </Button>
            ) : null}
            {Object.entries(platforms).map(([key, label]) => {
              const a = audits.find((audit) => audit.platform === (key as GeoPoiPlatform));
              return (
                <div className="flex flex-col gap-2" key={key}>
                  <div className="flex justify-between">
                    <Text>{label}</Text>
                    <Text tone="muted">
                      {!a ? '未体检' : a.auditStatus === 'CONSISTENT' ? '已核对' : '待人工核对'}
                    </Text>
                  </div>
                  {a ? (
                    <>
                      <Text size="label" tone="muted">
                        {a.fixCopyPack}
                      </Text>
                      <div className="flex gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            void navigator.clipboard
                              .writeText(a.fixCopyPack ?? '')
                              .then(() => toast.success('已复制'))
                              .catch(() => toast.error('请手动复制'))
                          }
                        >
                          复制修正文案
                        </Button>
                        {edit && a.auditStatus !== 'CONSISTENT' ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => void act(() => geoApi.resolvePoiAudit(a.id), '核对完成', false)}
                          >
                            已核对一致
                          </Button>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Surface>
      </div>

      <Modal size="lg" open={Boolean(item)} onOpenChange={() => open(undefined)} title="稿件审核与发布">
        {item ? (
          <div className="flex flex-col gap-3">
            <Text>
              {channels[item.channel as GeoSyndicateChannel] ?? item.channel} ·{' '}
              {STATES[item.publishStatus] ?? item.publishStatus}{' '}
              {item.softAttributionCode ?? ''}
            </Text>
            <TextInput aria-label="稿件标题" value={title} onChange={(e) => setTitle(e.target.value)} />
            <Textarea aria-label="正文" rows={10} value={body} onChange={(e) => setBody(e.target.value)} />

            {item.channel === 'WECHAT_MP' ? (
              <>
                <SelectInput
                  aria-label="公众号发布方式"
                  value={mode}
                  onValueChange={setMode}
                  options={[
                    { value: 'WECHAT_DRAFT_ONLY', label: '仅存草稿箱' },
                    { value: 'WECHAT_MASS_SEND', label: '正式群发 · 每日一次，需管理员扫码' },
                  ]}
                />
                {item.desktopExecutionId &&
                publish &&
                ['DISPATCHING', 'NEED_HUMAN'].includes(item.publishStatus) ? (
                  <PublicationCode
                    id={item.desktopExecutionId}
                    finish={() => {
                      open(undefined);
                      void reload();
                    }}
                  />
                ) : null}
              </>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {edit && !['PUBLISHED', 'DISPATCHING'].includes(item.publishStatus) ? (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      () =>
                        geoApi.updateVariant(item.id, {
                          title,
                          bodyMarkdown: body,
                          expectedUpdatedAt: item.updatedAt ?? new Date().toISOString(),
                        }),
                      '已保存稿件修改并重新完成合规检查',
                      false,
                    )
                  }
                >
                  保存修改
                </Button>
              ) : null}

              {edit && supportsInfoCards && item.complianceState === 'PASS' ? (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void act(() => geoApi.regenerateInfoCards(item.id), '已重新生成 3:4 干货信息卡', false)
                  }
                >
                  重新生成信息卡
                </Button>
              ) : null}

              {publish && !['PUBLISHED', 'DISPATCHING', 'APPROVED'].includes(item.publishStatus) ? (
                <Button
                  disabled={busy || item.complianceState !== 'PASS'}
                  onClick={() =>
                    void act(
                      () => geoApi.publish(item.id, { editedTitle: title, editedBodyMarkdown: body, publishMode: mode }),
                      manual ? '已核准，可复制并回填' : '已提交桌面端，请等待执行结果',
                    )
                  }
                >
                  {manual
                    ? '审核图文包'
                    : mode === 'WECHAT_MASS_SEND'
                      ? '确认向全部关注者群发'
                      : mode === 'WECHAT_DRAFT_ONLY' || mode === 'AUTO_DRAFT'
                        ? '确认存入草稿箱'
                        : '确认发布'}
                </Button>
              ) : null}

              {item.complianceState === 'PASS' ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(`${item.title}\n${item.bodyMarkdown}`)
                      .then(() => toast.success('已复制已审核版本'))
                      .catch(() => toast.error('复制失败'))
                  }
                >
                  复制已审核图文
                </Button>
              ) : null}
            </div>

            {item.publishedUrl && /^https?:\/\//i.test(item.publishedUrl) ? (
              <a rel="noreferrer" target="_blank" href={item.publishedUrl}>
                查看已发布内容 ↗
              </a>
            ) : null}

            {publish &&
            ['PUBLISHED', 'APPROVED', 'DRAFT_SAVED', 'NEED_HUMAN'].includes(item.publishStatus) &&
            item.complianceState === 'PASS' ? (
              <div className="flex gap-2">
                <TextInput
                  aria-label="发布链接"
                  placeholder="https://…"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <Button
                  variant="secondary"
                  disabled={busy || !/^https?:\/\//i.test(url)}
                  onClick={() => void act(() => geoApi.submitBacklink(item.id, url), '已回填链接')}
                >
                  回填链接
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function PublicationCode({ id, finish }: { id: string; finish: () => void }) {
  const [code, set] = useState<{ downloadUrl: string; expiresAtIso: string } | null>(null);
  const [locked, lock] = useState(false);
  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const result = await geoApi.publicationCode(id);
        if (current) set(result.data);
      } catch {
        if (current) set(null);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [id]);
  return (
    <div className="flex flex-col gap-3">
      {code && Date.parse(code.expiresAtIso) > Date.now() ? (
        <>
          <img
            className="h-52 object-contain"
            referrerPolicy="no-referrer"
            alt="公众号管理员本次群发确认码"
            src={code.downloadUrl}
          />
          <Text>扫码后请在桌面端继续。有效至 {new Date(code.expiresAtIso).toLocaleTimeString()}</Text>
        </>
      ) : (
        <Text>暂无有效群发确认码。请检查桌面端任务，登录验证需在本机完成。</Text>
      )}
      <div className="flex gap-2">
        <Button
          disabled={locked}
          variant="secondary"
          onClick={() => {
            lock(true);
            void geoApi
              .refreshVerifyMedia(id)
              .then(() => toast.info('已请求重新获取验证码'))
              .catch((e: Error) => toast.error(e.message));
            setTimeout(() => lock(false), 15000);
          }}
        >
          刷新验证码
        </Button>
        <Button
          variant="danger"
          onClick={() => void geoApi.cancel(id).then(finish).catch((e: Error) => toast.error(e.message))}
        >
          取消发布
        </Button>
      </div>
    </div>
  );
}
