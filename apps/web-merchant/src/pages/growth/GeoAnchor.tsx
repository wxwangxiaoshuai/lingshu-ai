import { useCallback, useEffect, useState } from 'react';
import { Copy, ExternalLink, RefreshCw } from 'lucide-react';
import {
  Button,
  Checkbox,
  Divider,
  Heading,
  InlineCallout,
  Progress,
  SegmentedControl,
  StatusBadge,
  Surface,
  Text,
  linkClassName,
  toast,
} from '@lingshu/ui';
import { GEO_INDEX_STATE_LABELS, type GeoAnchorPageItemDto as Page, type GeoIndexState } from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { GeoAnchorModal } from './GeoAnchorModal';
import { GeoPreview } from './GeoAnchorPreview';
import {
  complianceLabel,
  computeAnchorCompleteness,
  displayFact,
  formatCount,
  publishBlockReason,
} from './geo-page-helpers';
import { anchorPayload, initialAnchorDraft as initial } from './geo-anchor-model';

export { GeoPreview };

function MetricMini({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="flex flex-col gap-1">
      <Text size="label" tone="muted">{label}</Text>
      <Text size="section" weight="semibold" mono>{value}</Text>
    </Surface>
  );
}

type Props = { page: Page; publish: boolean; edit: boolean; reload: () => Promise<void> };

export function GeoAnchor({ page: p, publish, edit, reload }: Props) {
  const [mode, setMode] = useState<'' | 'edit' | 'publish'>('');
  const [tab, setTab] = useState('basic');
  const [draft, setDraft] = useState(initial(p));
  const [template, setTemplate] = useState(p.templateCode);
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState('');
  const [pendingPublishPage, setPendingPublishPage] = useState<Page | null>(null);
  const [deviceView, setDeviceView] = useState<'mobile' | 'desktop'>('mobile');
  const [previewHtml, setPreviewHtml] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);

  const route = initial(p)._route as Partial<Page> | undefined;
  const [slug, setSlug] = useState(route?.tenantSlug ?? p.tenantSlug);
  const [branch, setBranch] = useState((route ? route.storeSlug : p.storeSlug) ?? '');

  const view = initial(p);
  const live = p.indexState === 'INDEXABLE' && !p.adminForceOffline;
  const blockReason = publishBlockReason(p);
  const completeness = computeAnchorCompleteness(view);
  const pendingDiffCount = Object.keys(p.pendingDiffJson?.diff ?? {}).length;

  const loadPreview = useCallback(async (target: Page) => {
    setPreviewLoading(true);
    try {
      const res = await geoApi.preview(anchorPayload(target, initial(target), target.templateCode));
      setPreviewHtml(res.data ?? '');
    } catch {
      setPreviewHtml('');
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPreview(p);
  }, [p.id, p.snapshotVersion, loadPreview]);

  function openEdit() {
    const nextDraft = initial(p);
    const nextRoute = nextDraft._route as Partial<Page> | undefined;
    setDraft(nextDraft);
    setTemplate(nextRoute?.templateCode ?? p.templateCode);
    setSlug(nextRoute?.tenantSlug ?? p.tenantSlug);
    setBranch((nextRoute ? nextRoute.storeSlug : p.storeSlug) ?? '');
    setTab('basic');
    setInlineError('');
    setPendingPublishPage(null);
    setMode('edit');
  }

  function openPublishOnly() {
    setPendingPublishPage(p);
    setInlineError('');
    setMode('publish');
  }

  async function handleSaveDraft(goConfirmPublish: boolean) {
    setBusy(true);
    setInlineError('');
    try {
      for (const k of ['coverUrl', 'wecomQrUrl']) {
        if (draft[k] && !/^https:\/\/|^data:image\//i.test(String(draft[k]))) {
          throw new Error('请使用 HTTPS 图片地址');
        }
      }
      const res = await geoApi.upsertAnchorPage(
        anchorPayload({ ...p, tenantSlug: slug, storeSlug: branch || null }, draft, template),
      );
      const saved = (res.data && 'id' in res.data ? res.data : p) as Page;
      setPendingPublishPage(saved);
      await reload();
      if (!goConfirmPublish) {
        toast.success('名片草稿已保存');
        setMode('');
        return;
      }
      const reason = publishBlockReason(saved);
      if (reason) {
        setInlineError(`草稿已保存，但暂不能公开：${reason}`);
        return;
      }
      setMode('publish');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmPublish() {
    const target = pendingPublishPage ?? p;
    setBusy(true);
    try {
      const r = await geoApi.publishAnchorPage(target.id, target.snapshotVersion);
      toast.success(
        r.data.indexState === 'INDEXABLE'
          ? '官方门店名片已公开上线'
          : GEO_INDEX_STATE_LABELS[r.data.indexState as GeoIndexState] ?? '名片状态已更新',
      );
      setMode('');
      setPendingPublishPage(null);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '公开失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function toggleAutoSync() {
    setBusy(true);
    try {
      await geoApi.settings(p.id, !p.autoRefreshOnCompliancePass);
      toast.success('自动同步设置已更新');
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新设置失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      <Surface tone="plain" border="hairline" radius="lg" padding="lg" className="flex flex-col gap-4 lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <Heading level={2} size="section">顾客点开看到的样子</Heading>
            <Text size="label" tone="muted">实时预览公开名片效果，修改并保存后会自动刷新。</Text>
          </div>
          <div className="flex items-center gap-2">
            <SegmentedControl
              aria-label="切换名片预览设备"
              value={deviceView}
              onValueChange={(v) => setDeviceView(v as 'mobile' | 'desktop')}
              options={[
                { value: 'mobile', label: '手机上' },
                { value: 'desktop', label: '电脑上' },
              ]}
            />
            <Button
              variant="text"
              size="icon"
              aria-label="刷新名片预览"
              disabled={previewLoading}
              onClick={() => void loadPreview(p)}
            >
              <RefreshCw aria-hidden="true" />
            </Button>
          </div>
        </div>
        <Surface tone="subtle" border="hairline" radius="lg" padding="md" className="flex justify-center">
          <div className={deviceView === 'mobile' ? 'w-full max-w-sm' : 'w-full'}>
            <Surface tone="plain" border="hairline" radius="lg" elevation="card" className="overflow-hidden">
              {previewHtml ? (
                <iframe
                  sandbox=""
                  title="官方门店名片实时预览"
                  className="h-96 w-full"
                  srcDoc={previewHtml}
                />
              ) : (
                <div className="flex h-96 items-center justify-center px-4 text-center">
                  <Text tone="muted">{previewLoading ? '正在加载名片实时预览…' : '暂无可预览内容，请先完善名片资料。'}</Text>
                </div>
              )}
            </Surface>
          </div>
        </Surface>
      </Surface>

      <Surface tone="plain" border="hairline" radius="lg" padding="lg" className="flex flex-col gap-4 lg:col-span-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <Heading level={3} size="section">{displayFact(view.storeName || p.tenantSlug)}</Heading>
            <Text size="label" tone="muted">
              {displayFact(view.city)} · {displayFact(view.mainBusiness)}
            </Text>
          </div>
          <StatusBadge tone={live ? 'green' : 'orange'}>
            {p.adminForceOffline ? '平台已暂停公开' : live ? '已公开上线' : '尚未公开'}
          </StatusBadge>
        </div>

        {edit && pendingDiffCount > 0 ? (
          <InlineCallout tone="info">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="body">经营资料有 {pendingDiffCount} 项更新，建议核对后同步到名片。</Text>
              <Button variant="text" size="sm" onClick={openEdit}>核对并同步</Button>
            </div>
          </InlineCallout>
        ) : null}

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">名片资料完善度</Text>
            <Text size="label" weight="semibold" mono>
              {completeness.filled} / {completeness.total}（{completeness.percent}%）
            </Text>
          </div>
          <Progress
            aria-label="名片资料完善度"
            value={completeness.percent}
            tone={completeness.percent === 100 ? 'success' : 'brand'}
          />
          {completeness.missing.length > 0 ? (
            <Text size="label" tone="muted">待补全：{completeness.missing.join('、')}</Text>
          ) : (
            <Text size="label" tone="success">核心资料齐全，{complianceLabel(p.complianceState)}</Text>
          )}
        </div>

        {live && p.publicUrl ? (
          <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="flex flex-wrap items-center justify-between gap-2">
            <a className={`${linkClassName()} min-w-0 flex-1 truncate`} href={p.publicUrl} target="_blank" rel="noreferrer">
              {p.publicUrl} <ExternalLink className="inline h-3.5 w-3.5" aria-hidden="true" />
            </a>
            <Button
              variant="text"
              size="sm"
              onClick={() =>
                void navigator.clipboard
                  .writeText(p.publicUrl!)
                  .then(() => toast.success('已复制名片链接'))
                  .catch(() => toast.error('复制失败，请手动复制'))
              }
            >
              <Copy aria-hidden="true" />
              复制链接
            </Button>
          </Surface>
        ) : null}

        <Divider />

        <div className="grid grid-cols-3 gap-2">
          <MetricMini label="30天 AI 读取" value={`${p.crawlerHits30d} 次`} />
          <MetricMini label="打开企微码" value={`${formatCount(p.qrOpens)} 次`} />
          <MetricMini label="拨号点击" value={`${formatCount(p.phoneClicks)} 次`} />
        </div>
        <Text size="label" tone="subtle">扫码与拨号点击表示顾客咨询意向，不计作已添加好友或已接通。</Text>

        <Checkbox
          disabled={!publish || busy}
          label="内容安全检查通过后，自动同步门店经营资料"
          checked={p.autoRefreshOnCompliancePass}
          onCheckedChange={() => void toggleAutoSync()}
        />

        {publish && blockReason ? <InlineCallout tone="warn">{blockReason}</InlineCallout> : null}

        <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
          {edit ? (
            <Button variant={publish ? 'secondary' : 'primary'} onClick={openEdit}>
              修改名片内容
            </Button>
          ) : null}
          {publish ? (
            <Button variant="primary" disabled={busy || Boolean(blockReason)} onClick={openPublishOnly}>
              {live ? '核对并公开更新' : '核对并公开上线'}
            </Button>
          ) : null}
        </div>
      </Surface>

      <GeoAnchorModal
        page={pendingPublishPage ?? p}
        mode={mode}
        busy={busy}
        canPublish={publish}
        inlineError={inlineError}
        draft={draft}
        template={template}
        tab={tab}
        slug={slug}
        branch={branch}
        onClose={() => {
          setMode('');
          setInlineError('');
          setPendingPublishPage(null);
        }}
        onSaveDraft={() => void handleSaveDraft(false)}
        onSaveAndPublish={() => void handleSaveDraft(true)}
        onConfirmPublish={() => void handleConfirmPublish()}
        onDraft={setDraft}
        onTemplate={setTemplate}
        onTab={setTab}
        onSlug={setSlug}
        onBranch={setBranch}
      />
    </div>
  );
}
