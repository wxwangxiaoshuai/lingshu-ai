import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  Button,
  FormField,
  LightTable,
  Modal,
  PageContainer,
  PageSkeleton,
  SelectInput,
  Tabs,
  Text,
  TextInput,
  TopBanner,
  toast,
} from '@lingshu/ui';
import { geoApi } from '../../api/geo-api';
import { useMerchantReadOnly, useMerchantSession } from '../../session/merchant-session';
import { GeoSearch } from './GeoSearch';
import { GeoAnchor, GeoPreview } from './GeoAnchor';
import { GeoContent } from './GeoContent';
import { GeoKpiStrip } from './GeoKpiStrip';
import { GeoDiagnoseButton } from './GeoDiagnoseButton';

async function fetchData(id: string | undefined, days: string, model: string) {
  const [ov, kw, pages, content, maps] = await Promise.all([
    geoApi.getOverview(id, days, model),
    geoApi.listKeywords(),
    geoApi.listAnchorPages(),
    geoApi.listSyndicate(),
    geoApi.listPoiAudits(),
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
  };
}

const money = (n: number) => (n / 100).toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' });

export function GrowthGeoPage() {
  const { currentStoreId } = useMerchantSession();
  return <Workspace key={currentStoreId} />;
}

function Workspace() {
  const { currentStoreId, stores, setCurrentStoreId, user } = useMerchantSession();
  const readOnly = useMerchantReadOnly();
  const id = currentStoreId ?? undefined;
  const edit = !readOnly && !!user && hasPermission(user.role, 'content.generate');
  const publish = !readOnly && !!user && hasPermission(user.role, 'content.publish');
  const [params, route] = useSearchParams();
  const go = useNavigate();
  const tab = params.get('tab') === 'anchors' ? 'anchors' : ['syndicate', 'poi'].includes(params.get('tab') ?? '') ? 'syndicate' : 'keywords';
  const [days, period] = useState('30');
  const [model, attribute] = useState('FIRST_TOUCH');
  const [seed, choose] = useState('');
  const [modal, set] = useState('');
  const [busy, wait] = useState(false);
  const [data, show] = useState<Awaited<ReturnType<typeof fetchData>>>();
  const [error, fail] = useState('');
  const seq = useRef(0);
  const [fields, write] = useState({
    storeName: stores.find((s) => s.id === id)?.name ?? '',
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

  async function diagnose() {
    wait(true);
    try {
      const result = await geoApi.coldStartDiagnose({ storeId: id, ...(r?.profileReady ? {} : fields) });
      toast.info(
        !result.data.validCount
          ? '名片与搜索词已准备好，云端没有有效结果，本次不计费。请检查检索服务后重试。'
          : result.data.upgradeHint || '搜索词与名片已生成，请查看各引擎存证',
      );
      set('');
      route({ tab: 'keywords' });
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '首诊失败');
    } finally {
      wait(false);
    }
  }

  const start = () => (r?.profileReady ? void diagnose() : set('diagnose'));

  return (
    <PageContainer
      title="AI 搜索获客"
      description="先诊断顾客怎么搜到你，再维护官方名片，并把内容分发到各渠道。"
      actions={
        <>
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
          <Button variant="text" onClick={() => void reload()}>刷新</Button>
          {data?.anchors[0] ? <GeoPreview page={data.anchors[0]} /> : null}
          {edit ? <GeoDiagnoseButton busy={busy} onClick={start} /> : null}
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {r?.downgradeGraceDeadlineAt ? (
          <TopBanner
            appearance="credit"
            tone="warn"
            message={'套餐降级，请于 ' + new Date(r.downgradeGraceDeadlineAt).toLocaleDateString() + ' 前选择保留的主力门店'}
            action={user?.role === 'tenant_owner' ? <Button variant="text" onClick={() => set('retain')}>选择保留门店</Button> : undefined}
          />
        ) : null}
        {data?.anchors.filter((p) => p.adminForceOffline).map((p) => (
          <TopBanner key={p.id} appearance="credit" tone="warn" message={'平台已暂停名片公开访问 · ' + (p.adminOfflineReason || '请联系平台复核')} />
        ))}
        {error ? <Text role="alert">{error}</Text> : null}
        {r && data ? (
          <>
            <GeoKpiStrip report={r} days={days} tab={tab} onLeads={() => go('/crm')} onRoi={() => set('roi')} />
            <Tabs
              ariaLabel="AI 搜索获客"
              value={tab}
              onChange={(v) => route({ tab: v })}
              items={[
                { value: 'keywords', label: 'AI 搜店诊断与搜索词' },
                { value: 'anchors', label: '官方品牌名片页' },
                { value: 'syndicate', label: '内容分发与地图核查' },
              ]}
            />
            {tab === 'keywords' ? (
              <GeoSearch
                items={data.terms}
                report={r}
                edit={edit}
                storeId={id}
                desktop={!!user && hasPermission(user.role, 'desktop.operate')}
                reload={reload}
                diagnose={start}
                compose={(v) => {
                  choose(v);
                  route({ tab: 'syndicate' });
                }}
              />
            ) : tab === 'anchors' ? (
              data.anchors.length ? (
                data.anchors.map((p) => <GeoAnchor key={p.id + p.snapshotVersion} page={p} edit={edit} publish={publish} reload={reload} />)
              ) : (
                <div className="flex flex-col items-center gap-3 py-10">
                  <Text tone="muted">完成首次搜店诊断后，即可编辑并预览本店名片。</Text>
                  {edit ? <GeoDiagnoseButton onClick={start} /> : null}
                </div>
              )
            ) : (
              <GeoContent
                trial={r.planCode === 'TRIAL'}
                terms={data.terms.filter((k) => k.status === 'ACTIVE')}
                items={data.items}
                audits={data.audits}
                storeId={id}
                seed={seed}
                edit={edit}
                publish={publish}
                reload={reload}
              />
            )}
            <Modal open={modal === 'roi'} title="搜索词带来的成交" onOpenChange={() => set('')} size="lg">
              <div className="flex flex-col gap-4">
                <Text tone="muted">看顾客是从哪个搜索词找过来，并最终咨询或成交。</Text>
                <div className="flex gap-3">
                  <SelectInput
                    aria-label="统计周期"
                    options={['7', '30', '90'].map((value) => ({ value, label: '近 ' + value + ' 天' }))}
                    value={days}
                    onValueChange={period}
                  />
                  <SelectInput
                    aria-label="成交记到哪一次接触"
                    disabled={!r.allowFullRoiFunnel}
                    value={model}
                    onValueChange={attribute}
                    options={[
                      { label: '记到第一次找来的搜索词', value: 'FIRST_TOUCH' },
                      { label: '记到成交前最后一次搜索词', value: 'LAST_TOUCH' },
                    ]}
                  />
                </div>
                {r.keywordRoiRows.length ? (
                  <LightTable label="搜索词带来的成交">
                    <thead>
                      <tr>
                        <th>搜索词</th>
                        <th>咨询</th>
                        <th>有效</th>
                        <th>成交</th>
                        <th>金额</th>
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
                  <Text>{r.allowFullRoiFunnel ? '当前周期还没有可统计的咨询或成交。' : '本套餐只统计名片上直接留下的咨询，升级后可按搜索词查看成交。'}</Text>
                )}
              </div>
            </Modal>
            <Modal open={modal === 'retain'} title="确认保留此门店，其他名片将停止收录" onOpenChange={() => set('')}>
              {data.all
                .filter((p) => p.storeId && p.indexState === 'INDEXABLE')
                .map((p) => (
                  <Button
                    key={p.id}
                    variant="text"
                    onClick={() =>
                      void geoApi.retainDowngradeStore(p.storeId!).then(() => {
                        set('');
                        void reload();
                      }).catch((e) => toast.error(e.message))
                    }
                  >
                    {String(p.publishedSnapshotJson?.storeName || p.storeSlug)}
                  </Button>
                ))}
            </Modal>
          </>
        ) : !error ? (
          <PageSkeleton variant="dashboard" label="正在读取门店数据" />
        ) : null}
        <Modal
          open={modal === 'diagnose'}
          title="发起 AI 搜店首诊"
          onOpenChange={() => set('')}
          footer={
            <Button variant="primary" disabled={busy || Object.values(fields).some((s) => !s.trim())} onClick={() => void diagnose()}>
              开始首诊
            </Button>
          }
        >
          <div className="flex flex-col gap-3">
            {(Object.keys(fields) as (keyof typeof fields)[]).map((k, i) => (
              <FormField key={k} id={'geo-' + k} label={['门店或品牌名称', '所在城市', '主营业务'][i]!}>
                {(f) => <TextInput {...f} value={fields[k]} onChange={(e) => write({ ...fields, [k]: e.target.value })} />}
              </FormField>
            ))}
          </div>
        </Modal>
      </div>
    </PageContainer>
  );
}
