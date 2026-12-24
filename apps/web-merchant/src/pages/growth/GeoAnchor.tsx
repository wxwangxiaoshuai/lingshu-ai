import { useState } from 'react';
import { Button, Checkbox, Divider, Heading, StatusBadge, Surface, Text, linkClassName, toast } from '@lingshu/ui';
import { GEO_INDEX_STATE_LABELS, type GeoAnchorPageItemDto as Page, type GeoIndexState } from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { GeoAnchorModal } from './GeoAnchorModal';
import { GeoPreview } from './GeoAnchorPreview';
import { complianceLabel, displayFact, formatCount, publishBlockReason } from './geo-page-helpers';
import { anchorPayload, initialAnchorDraft as initial } from './geo-anchor-model';

export { GeoPreview };

function Fact({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text size="label" tone="muted">{label}</Text>
      <Text>{displayFact(value)}</Text>
    </div>
  );
}

type Props = { page: Page; publish: boolean; edit: boolean; reload: () => Promise<void> };

export function GeoAnchor({ page: p, publish, edit, reload }: Props) {
  const [mode, set] = useState('');
  const [tab, select] = useState('basic');
  const [d, update] = useState(initial(p));
  const [template, choose] = useState(p.templateCode);
  const [busy, wait] = useState(false);
  const route = initial(p)._route as Partial<Page> | undefined;
  const [slug, path] = useState(route?.tenantSlug ?? p.tenantSlug);
  const [branch, subpath] = useState((route ? route.storeSlug : p.storeSlug) ?? '');
  const view = initial(p);
  const live = p.indexState === 'INDEXABLE' && !p.adminForceOffline;
  const blockReason = publishBlockReason(p);

  function openEdit() {
    update(initial(p));
    choose(route?.templateCode ?? p.templateCode);
    path(route?.tenantSlug ?? p.tenantSlug);
    subpath((route ? route.storeSlug : p.storeSlug) ?? '');
    select('basic');
    set('edit');
  }

  async function submit(action: string) {
    wait(true);
    try {
      if (action === 'edit') {
        for (const k of ['coverUrl', 'wecomQrUrl']) {
          if (d[k] && !/^https:\/\/|^data:image\//i.test(String(d[k]))) throw Error('请使用 HTTPS 图片地址');
        }
        await geoApi.upsertAnchorPage(anchorPayload({ ...p, tenantSlug: slug, storeSlug: branch || null }, d, template));
        toast.success('草稿已保存，请核对后发布');
      } else if (action === 'sync') {
        await geoApi.settings(p.id, !p.autoRefreshOnCompliancePass);
        toast.success('同步设置已更新');
      } else {
        const r = await geoApi.publishAnchorPage(p.id, p.snapshotVersion);
        toast.info(r.data.indexState === 'INDEXABLE' ? '名片已上线' : GEO_INDEX_STATE_LABELS[r.data.indexState as GeoIndexState]);
      }
      set('');
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      wait(false);
    }
  }

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="lg">
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <Heading level={2} size="section">{displayFact(view.storeName || p.tenantSlug)} · V{p.snapshotVersion}</Heading>
            <Text size="label" tone="muted">{displayFact(view.city)} · {displayFact(view.mainBusiness)}</Text>
          </div>
          <StatusBadge tone={live ? 'green' : 'orange'}>
            {p.adminForceOffline ? '平台已下线' : GEO_INDEX_STATE_LABELS[p.indexState as GeoIndexState]}
          </StatusBadge>
        </div>
        {typeof view.coverUrl === 'string' && view.coverUrl ? (
          <img width={640} height={208} referrerPolicy="no-referrer" alt="名片封面" src={view.coverUrl} className="h-52 w-full object-cover" />
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Fact label="服务城市" value={view.city} />
          <Fact label="详细地址" value={view.address} />
          <Fact label="营业时间" value={view.businessHours} />
          <Fact label="主营业务" value={view.mainBusiness} />
        </div>
        <Divider />
        <div className="grid gap-4 sm:grid-cols-3">
          <Fact label="资料完整度" value={p.factsComplete ? '四项资料齐全' : '待补全名称、业务、地区及联系方式'} />
          <Fact label="合规状态" value={complianceLabel(p.complianceState)} />
          <Fact label="近 30 天抓取" value={`${p.crawlerHits30d} 次`} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Fact label="打开企微码" value={`${formatCount(p.qrOpens)} 次`} />
          <Fact label="拨号点击" value={`${formatCount(p.phoneClicks)} 次`} />
        </div>
        <Text size="label" tone="muted">点击仅表示咨询意向，不计作已添加好友或已接通。</Text>
        {live && p.publicUrl ? (
          <a className={linkClassName()} href={p.publicUrl} target="_blank" rel="noreferrer">
            {p.publicUrl} <span aria-hidden="true">↗</span>
          </a>
        ) : null}
        {edit && p.pendingDiffJson?.diff ? <Button variant="text" onClick={openEdit}>查看经营资料变更</Button> : null}
        <Checkbox
          disabled={!publish || busy}
          label="合规通过后自动同步经营资料"
          checked={p.autoRefreshOnCompliancePass}
          onCheckedChange={() => void submit('sync')}
        />
        {publish && blockReason ? <Text size="label" tone="warning">{blockReason}</Text> : null}
        <div className="flex flex-wrap items-center gap-2">
          <GeoPreview page={p} />
          {edit ? <Button variant="text" onClick={openEdit}>编辑资料</Button> : null}
          {publish ? (
            <Button variant="primary" disabled={busy || Boolean(blockReason)} onClick={() => set('publish')}>
              {live ? '核对并更新' : '确认上线'}
            </Button>
          ) : null}
        </div>
      </div>
      <GeoAnchorModal
        page={p}
        mode={mode}
        busy={busy}
        draft={d}
        template={template}
        tab={tab}
        slug={slug}
        branch={branch}
        onClose={() => set('')}
        onSubmit={() => void submit(mode)}
        onDraft={update}
        onTemplate={choose}
        onTab={select}
        onSlug={path}
        onBranch={subpath}
      />
    </Surface>
  );
}
