import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { MessageSquare } from 'lucide-react';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  Button,
  FormField,
  InlineCallout,
  LightTable,
  Modal,
  PageContainer,
  PageSkeleton,
  SelectInput,
  StatusBadge,
  Tabs,
  Text,
  TextInput,
  TopBanner,
  toast,
} from '@lingshu/ui';
import type { MapPoiRadarSnapshotDto } from '@lingshu/shared';
import { geoApi, type DesktopOnlineStatusDto } from '../../api/geo-api';
import { useMerchantReadOnly, useMerchantSession } from '../../session/merchant-session';
import { GeoSearch } from './GeoSearch';
import { GeoAnchor } from './GeoAnchor';
import { GeoContent } from './GeoContent';
import { GeoKpiStrip } from './GeoKpiStrip';
import { GeoDiagnoseButton } from './GeoDiagnoseButton';
import { GeoOnboardingCanvas } from './GeoOnboardingCanvas';
import { GeoActionGuideBar } from './GeoActionGuideBar';
import { GeoPoiPanel } from './GeoPoiPanel';
import {
  buildGeoConciergePrompt,
  computeActionGuide,
  isFirstTimeEmpty,
  keywordMentionState,
  type GeoTabKey,
} from './geo-page-helpers';

async function fetchData(id: string | undefined, days: '7' | '30' | '90', model: string) {
  const [ov, kw, pages, content, maps, desktopStatus, radarRes] = await Promise.all([
    geoApi.getOverview(id, days, model),
    geoApi.listKeywords(),
    geoApi.listAnchorPages(),
    geoApi.listSyndicate(),
    geoApi.listPoiAudits(),
    geoApi.getDesktopOnlineStatus(id),
    id ? geoApi.getLatestStoreRadar(id).catch(() => null) : Promise.resolve(null),
  ]);
  const terms = (kw.data ?? []).filter((t) => !id || !t.storeId || t.storeId === id);
  const ids = new Set(terms.map((k) => k.id));
  return {
    r: {
      ...ov.data,
      keywordRoiRows: ov.data.keywordRoiRows ?? [],
      recentProbes: ov.data.recentProbes ?? [],
    },
    terms,
    all: pages.data ?? [],
    anchors: (pages.data ?? []).filter((p) => !id || p.storeId === id),
    items: (content.data ?? []).filter((i) => ids.has(i.keywordId)),
    audits: (maps.data ?? []).filter((a) => !id || a.storeId === id),
    desktopStatus: desktopStatus as DesktopOnlineStatusDto,
    latestSnapshot: (radarRes?.latestSnapshot ?? null) as MapPoiRadarSnapshotDto | null,
  };
}

const money = (n: number) => (n / 100).toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' });

function parseGeoTab(raw: string | null): GeoTabKey {
  if (raw === 'anchors' || raw === 'syndicate' || raw === 'poi') return raw;
  return 'keywords';
}

export function GrowthGeoPage() {
  const { currentStoreId } = useMerchantSession();
  return <Workspace key={currentStoreId} />;
}

function Workspace() {
  const { currentStoreId, stores, setCurrentStoreId, user } = useMerchantSession();
  const readOnly = useMerchantReadOnly();
  const id = currentStoreId ?? undefined;
  const storeName = stores.find((s) => s.id === id)?.name ?? '';
  const edit = !readOnly && !!user && hasPermission(user.role, 'content.generate');
  const publish = !readOnly && !!user && hasPermission(user.role, 'content.publish');
  const desktopPerm = !readOnly && !!user && hasPermission(user.role, 'desktop.operate');
  const [params, route] = useSearchParams();
  const go = useNavigate();
  const tab = parseGeoTab(params.get('tab'));
  const [days, period] = useState<'7' | '30' | '90'>('30');
  const [model, attribute] = useState('FIRST_TOUCH');
  const [composeReq, setComposeReq] = useState<{ keywordIds: readonly string[]; nonce: number }>();
  const [modal, set] = useState('');
  const [busy, wait] = useState(false);
  const [poiBusy, setPoiBusy] = useState(false);
  const [data, show] = useState<Awaited<ReturnType<typeof fetchData>>>();
  const [error, fail] = useState('');
  const seq = useRef(0);
  const [fields, write] = useState({
    storeName,
    city: stores.find((s) => s.id === id)?.city ?? '',
    mainBusiness: '',
  });

  const reload = useCallback(async () => {
    const stamp = ++seq.current;
    try {
      const next = await fetchData(id, days, model);
      if (stamp === seq.current) {
        show(next);
        fail('');
      }
    } catch (e) {
      if (stamp === seq.current) fail(e instanceof Error ? e.message : '加载失败');
    }
  }, [id, days, model]);

  useEffect(() => {
    void reload();
    return () => {
      seq.current++;
    };
  }, [reload]);

  const r = data?.r;
  const activeTerms = useMemo(() => (data?.terms ?? []).filter((t) => t.status === 'ACTIVE'), [data?.terms]);
  const mismatchPoiCount = useMemo(
    () => (data?.audits ?? []).filter((a) => a.auditStatus !== 'CONSISTENT').length,
    [data?.audits],
  );
  const unmentionedKeywordCount = useMemo(
    () => activeTerms.filter((t) => keywordMentionState(t.id, r?.recentProbes ?? []) === 'unmentioned').length,
    [activeTerms, r?.recentProbes],
  );
  const guide = useMemo(
    () => computeActionGuide({ anchor: data?.anchors[0], mismatchPoiCount, unmentionedKeywordCount }),
    [data?.anchors, mismatchPoiCount, unmentionedKeywordCount],
  );
  const firstTime = data
    ? isFirstTimeEmpty({
        termsCount: data.terms.length,
        anchorsCount: data.anchors.length,
        itemsCount: data.items.length,
      })
    : false;

  async function diagnose() {
    wait(true);
    try {
      const result = await geoApi.coldStartDiagnose({ storeId: id, ...(r?.profileReady ? {} : fields) });
      toast.info(
        !result.data.validCount
          ? '门店名片与顾客问题已准备好，云端暂未拿到有效回答，本次不扣积分，请稍后重试。'
          : result.data.upgradeHint || '顾客问题清单与官方门店名片已准备好，快看看 AI 是怎么回答的',
      );
      set('');
      route({ tab: 'keywords' });
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '诊断失败，请稍后重试');
    } finally {
      wait(false);
    }
  }

  const start = () => (r?.profileReady ? void diagnose() : set('diagnose'));

  async function runPoiAudits() {
    if (!id) return;
    setPoiBusy(true);
    try {
      await geoApi.runPoiAudits(id);
      toast.success('4 大平台门店信息核对完成');
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '核对失败，请稍后重试');
    } finally {
      setPoiBusy(false);
    }
  }

  async function resolvePoiAudit(auditId: string) {
    setPoiBusy(true);
    try {
      await geoApi.resolvePoiAudit(auditId);
      toast.success('已标记为修改完成');
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新状态失败');
    } finally {
      setPoiBusy(false);
    }
  }

  const anchorBadge = data?.anchors[0]
    ? data.anchors[0].indexState === 'INDEXABLE'
      ? { tone: 'green' as const, label: '已公开' }
      : { tone: 'orange' as const, label: '待公开' }
    : undefined;

  return (
    <PageContainer
      title="AI 搜索获客"
      description="让顾客在豆包、DeepSeek、腾讯元宝搜本地好店时，主动推荐你的门店。"
      actions={
        <>
          {!firstTime ? (
            <SelectInput
              aria-label="统计周期"
              value={days}
              onValueChange={(v) => period(v as '7' | '30' | '90')}
              options={[
                { value: '7', label: '近 7 天' },
                { value: '30', label: '近 30 天' },
                { value: '90', label: '近 90 天' },
              ]}
            />
          ) : null}
          {stores.length > 1 ? (
            <SelectInput
              aria-label="切换门店"
              value={id}
              options={stores.map((s) => ({ value: s.id, label: s.name }))}
              onValueChange={(v) => {
                const store = stores.find((s) => s.id === v);
                if (store) setCurrentStoreId(store.id);
              }}
            />
          ) : null}
          <Button
            variant="secondary"
            onClick={() => go('/workbench', { state: { prefillPrompt: buildGeoConciergePrompt(storeName, guide) } })}
          >
            <MessageSquare aria-hidden="true" />
            让总管家帮我办
          </Button>
          {edit ? <GeoDiagnoseButton busy={busy} onClick={start} /> : null}
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {r?.downgradeGraceDeadlineAt ? (
          <TopBanner
            appearance="credit"
            tone="warn"
            message={`套餐已降级，请于 ${new Intl.DateTimeFormat('zh-CN').format(new Date(r.downgradeGraceDeadlineAt))} 前选择保留的主力门店`}
            action={user?.role === 'tenant_owner' ? <Button variant="text" onClick={() => set('retain')}>选择保留门店</Button> : undefined}
          />
        ) : null}
        {data?.anchors.filter((p) => p.adminForceOffline).map((p) => (
          <TopBanner key={p.id} appearance="credit" tone="warn" message={`平台已暂停名片公开访问 · ${p.adminOfflineReason || '请联系平台复核'}`} />
        ))}
        {r?.planCode === 'TRIAL' ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="body">当前为体验版，官方门店名片尚未对外公开，单次写文章限选 1 个平台。</Text>
              <Button variant="text" size="sm" onClick={() => go('/settings/billing')}>
                升级开启全网推荐 →
              </Button>
            </div>
          </InlineCallout>
        ) : null}
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        {r && data ? (
          firstTime ? (
            <GeoOnboardingCanvas canEdit={edit} busy={busy} onStart={start} />
          ) : (
            <>
              <GeoKpiStrip report={r} days={days} tab={tab} onLeads={() => go('/crm')} onRoi={() => set('roi')} />
              <GeoActionGuideBar guide={guide} onNavigateTab={(nextTab) => route({ tab: nextTab })} />
              <Tabs
                ariaLabel="AI 搜店获客导航"
                value={tab}
                onChange={(v) => route({ tab: v })}
                items={[
                  {
                    value: 'keywords',
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>顾客怎么搜我</span>
                        <Text size="label" tone="subtle" mono>{activeTerms.length}</Text>
                      </span>
                    ),
                  },
                  {
                    value: 'anchors',
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>官方门店名片</span>
                        {anchorBadge ? <StatusBadge tone={anchorBadge.tone}>{anchorBadge.label}</StatusBadge> : null}
                      </span>
                    ),
                  },
                  {
                    value: 'syndicate',
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>发文章抢曝光</span>
                        <Text size="label" tone="subtle" mono>{data.items.length}</Text>
                      </span>
                    ),
                  },
                  {
                    value: 'poi',
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>地图信息与周边同行</span>
                        {mismatchPoiCount > 0 ? (
                          <StatusBadge tone="orange">{mismatchPoiCount} 项待改</StatusBadge>
                        ) : data.audits.length > 0 ? (
                          <StatusBadge tone="green">全部一致</StatusBadge>
                        ) : null}
                      </span>
                    ),
                  },
                ]}
              />
              {tab === 'keywords' ? (
                <GeoSearch
                  items={data.terms}
                  report={r}
                  edit={edit}
                  storeId={id}
                  desktop={desktopPerm}
                  desktopOnlineCount={data.desktopStatus.onlineCount}
                  reload={reload}
                  diagnose={start}
                  compose={(keywordIds) => {
                    setComposeReq({ keywordIds: Array.isArray(keywordIds) ? keywordIds : [keywordIds], nonce: Date.now() });
                    route({ tab: 'syndicate' });
                  }}
                />
              ) : tab === 'anchors' ? (
                data.anchors.length ? (
                  data.anchors.map((p) => <GeoAnchor key={p.id} page={p} edit={edit} publish={publish} reload={reload} />)
                ) : (
                  <div className="flex flex-col items-center gap-3 py-10">
                    <Text tone="muted">完成首次免费诊断后，系统会自动生成本店官方名片。</Text>
                    {edit ? <GeoDiagnoseButton busy={busy} onClick={start} /> : null}
                  </div>
                )
              ) : tab === 'syndicate' ? (
                <GeoContent
                  trial={r.planCode === 'TRIAL'}
                  terms={activeTerms}
                  items={data.items}
                  storeId={id}
                  days={days}
                  composeReq={composeReq}
                  edit={edit}
                  publish={publish}
                  reload={reload}
                />
              ) : (
                <GeoPoiPanel
                  audits={data.audits}
                  latestSnapshot={data.latestSnapshot}
                  storeId={id}
                  edit={edit}
                  busy={poiBusy}
                  onRun={() => void runPoiAudits()}
                  onResolve={(auditId) => void resolvePoiAudit(auditId)}
                  onCreateViralVideo={(compName, weakness, counterAngle) =>
                    go('/workbench', {
                      state: {
                        prefillPrompt: `帮我拍一条门店短视频：周边同行「${compName}」被顾客吐槽「${weakness}」，我们主打「${counterAngle}」，请先给我出分镜脚本。`,
                      },
                    })
                  }
                />
              )}
              <Modal open={modal === 'roi'} title="顾客问题带来的咨询与成交" onOpenChange={() => set('')} size="lg">
                <div className="flex flex-col gap-4">
                  <Text tone="muted">查看顾客通过哪些问题找到本店，并最终咨询或成交。</Text>
                  <div className="flex flex-wrap gap-3">
                    <SelectInput
                      aria-label="统计周期"
                      options={['7', '30', '90'].map((value) => ({ value, label: `近 ${value} 天` }))}
                      value={days}
                      onValueChange={(v) => period(v as '7' | '30' | '90')}
                    />
                    <SelectInput
                      aria-label="成交归属方式"
                      disabled={!r.allowFullRoiFunnel}
                      value={model}
                      onValueChange={attribute}
                      options={[
                        { label: '算到第一次提问的问题', value: 'FIRST_TOUCH' },
                        { label: '算到成交前最后一次提问的问题', value: 'LAST_TOUCH' },
                      ]}
                    />
                  </div>
                  {r.keywordRoiRows.length ? (
                    <LightTable label="顾客问题带来的成交">
                      <thead>
                        <tr>
                          <th>顾客常问问题</th>
                          <th>咨询</th>
                          <th>有效</th>
                          <th>成交</th>
                          <th>成交金额</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.keywordRoiRows.map((row) => (
                          <tr key={row.groupKey}>
                            <td>{row.groupKey}</td>
                            <td>{row.totalCount}</td>
                            <td>{row.qualifiedCount}</td>
                            <td>{row.wonCount}</td>
                            <td>{money(row.totalDealAmountCents)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </LightTable>
                  ) : (
                    <Text tone="muted">
                      {r.allowFullRoiFunnel
                        ? '当前周期还没有可统计的咨询或成交记录。'
                        : '当前套餐只统计名片上直接留下的咨询，升级后可按每个顾客问题查看成交明细。'}
                    </Text>
                  )}
                </div>
              </Modal>
              <Modal open={modal === 'retain'} title="确认保留此门店，其他门店名片将暂停公开" onOpenChange={() => set('')}>
                <div className="flex flex-col gap-2">
                  {data.all
                    .filter((p) => p.storeId && p.indexState === 'INDEXABLE')
                    .map((p) => (
                      <Button
                        key={p.id}
                        variant="text"
                        onClick={() =>
                          void geoApi
                            .retainDowngradeStore(p.storeId!)
                            .then(() => {
                              set('');
                              void reload();
                            })
                            .catch((e) => toast.error(e.message))
                        }
                      >
                        {String(p.publishedSnapshotJson?.storeName || p.storeSlug)}
                      </Button>
                    ))}
                </div>
              </Modal>
            </>
          )
        ) : !error ? (
          <PageSkeleton variant="dashboard" label="正在读取门店数据" />
        ) : null}
        <Modal
          open={modal === 'diagnose'}
          title="补全门店信息，开始免费查 AI 推荐"
          onOpenChange={() => set('')}
          footer={
            <Button variant="primary" disabled={busy || Object.values(fields).some((s) => !s.trim())} onClick={() => void diagnose()}>
              开始免费查询
            </Button>
          }
        >
          <div className="flex flex-col gap-3">
            {(Object.keys(fields) as (keyof typeof fields)[]).map((k, i) => (
              <FormField key={k} id={`geo-${k}`} label={['门店名称', '所在城市', '主营业务'][i]!}>
                {(f) => (
                  <TextInput
                    {...f}
                    name={k}
                    autoComplete="off"
                    value={fields[k]}
                    onChange={(e) => write({ ...fields, [k]: e.target.value })}
                  />
                )}
              </FormField>
            ))}
          </div>
        </Modal>
      </div>
    </PageContainer>
  );
}
