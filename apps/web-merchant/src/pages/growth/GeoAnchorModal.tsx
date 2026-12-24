import { useEffect, useState } from 'react';
import { Button, Checkbox, FormField, Modal, SelectInput, Tabs, Text, TextInput } from '@lingshu/ui';
import { GEO_TEMPLATE_LABELS, type GeoAnchorPageItemDto as Page } from '@lingshu/shared';
import { scrmApi, type ScrmChannelEntryDto } from '../scrm/scrm.api';
import { GeoAnchorMedia } from './GeoAnchorMedia';
import { GeoPreview } from './GeoAnchorPreview';
import {
  GEO_ANCHOR_GROUPS as groups,
  GEO_ANCHOR_LABELS as labels,
  initialAnchorDraft as initial,
  type GeoAnchorDraft as Draft,
} from './geo-anchor-model';

export function GeoAnchorModal({
  page: p,
  mode,
  busy,
  draft: d,
  template,
  tab,
  slug,
  branch,
  onClose,
  onSubmit,
  onDraft,
  onTemplate,
  onTab,
  onSlug,
  onBranch,
}: {
  page: Page;
  mode: string;
  busy: boolean;
  draft: Draft;
  template: string;
  tab: string;
  slug: string;
  branch: string;
  onClose: () => void;
  onSubmit: () => void;
  onDraft: (next: Draft | ((prev: Draft) => Draft)) => void;
  onTemplate: (value: string) => void;
  onTab: (value: string) => void;
  onSlug: (value: string) => void;
  onBranch: (value: string) => void;
}) {
  const route = initial(p)._route as Partial<Page> | undefined;
  const [scrmEntries, setScrmEntries] = useState<ScrmChannelEntryDto[]>([]);
  useEffect(() => {
    if (mode === 'edit' && tab === 'contact') {
      void scrmApi.listChannelEntries(p.storeId ?? undefined).then((r) => setScrmEntries(r.items.filter((e) => e.isEnabled))).catch(() => undefined);
    }
  }, [mode, tab, p.storeId]);
  const put = (key: string, value: unknown) => onDraft((prev) => ({ ...prev, [key]: value }));
  const faq = Array.isArray(d.faq) ? (d.faq as { q: string; a: string }[]) : [];
  const media = tab === 'basic' ? 'coverUrl' : 'wecomQrUrl';
  const mediaAssetKey = tab === 'basic' ? 'coverAssetId' : 'wecomQrAssetId';
  const [libraryOpen, setLibraryOpen] = useState(false);

  return (
    <Modal
      open={!!mode}
      onOpenChange={(o) => {
        if (!o && !busy) {
          setLibraryOpen(false);
          onClose();
        }
      }}
      title={libraryOpen ? '从素材库选择图片' : mode === 'edit' ? '编辑官方品牌名片' : '核对公开内容'}
      description={libraryOpen ? '点选一张图片作为当前封面。没有合适图片时，返回后可本地上传。' : undefined}
      size="lg"
      viewport={libraryOpen ? 'stable' : 'hug'}
      footer={
        libraryOpen ? (
          <Button variant="secondary" onClick={() => setLibraryOpen(false)}>返回编辑</Button>
        ) : (
          <div className="flex justify-end gap-2">
            <GeoPreview page={p} draft={mode === 'edit' ? d : initial(p)} template={mode === 'edit' ? template : p.templateCode} />
            <Button variant="primary" disabled={busy} onClick={onSubmit}>
              {mode === 'edit' ? '保存草稿' : '确认发布'}
            </Button>
          </div>
        )
      }
    >
      {mode === 'edit' && libraryOpen ? (
        <GeoAnchorMedia
          key={media}
          label={labels[media]!}
          value={String(d[media] ?? '')}
          assetId={typeof d[mediaAssetKey] === 'string' ? String(d[mediaAssetKey]) : undefined}
          storeId={p.storeId}
          qr={tab === 'contact'}
          libraryOpen
          onLibraryOpenChange={setLibraryOpen}
          change={(v, aid) => onDraft((prev) => ({ ...prev, [media]: v, [mediaAssetKey]: aid ?? null }))}
        />
      ) : mode === 'edit' ? (
        <div className="flex flex-col gap-4">
          {Object.entries(p.pendingDiffJson?.diff ?? {}).map(([k, v]) => (
            <div key={k} className="flex items-center gap-2">
              <Text>{labels[k] ?? k}　{String(v.before ?? '—')} → {String(v.after ?? '—')}</Text>
              <Button variant="text" onClick={() => put(k, v.after)}>采用</Button>
            </div>
          ))}
          <Tabs
            ariaLabel="名片编辑"
            value={tab}
            onChange={onTab}
            items={[
              { label: '基本资料', value: 'basic' },
              { label: '信任背书', value: 'proof' },
              { label: '转化组件', value: 'contact' },
            ]}
          />
          {tab === 'basic' ? (
            <div className="flex flex-col gap-2">
              <Text>访问路径 · 上线后原地址自动跳转</Text>
              <div className="flex gap-2">
                <TextInput aria-label="企业路径" value={slug} onChange={(e) => onSlug(e.target.value)} />
                <TextInput aria-label="门店路径" placeholder="门店路径（可选）" value={branch} onChange={(e) => onBranch(e.target.value)} />
              </div>
            </div>
          ) : null}
          {tab === 'basic' ? (
            <SelectInput
              aria-label="行业模板"
              value={template}
              onValueChange={onTemplate}
              options={Object.entries(GEO_TEMPLATE_LABELS).map(([value, label]) => ({ value, label }))}
            />
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(groups[tab]!).map(([k, label]) => (
              <FormField key={k} id={'geo-' + k} label={label}>
                {(field) => <TextInput {...field} value={String(d[k] ?? '')} onChange={(e) => put(k, e.target.value)} />}
              </FormField>
            ))}
          </div>
          {tab === 'proof' ? (
            <>
              {faq.map((item, i) => (
                <div key={i} className="flex gap-2">
                  {(['q', 'a'] as const).map((k) => (
                    <TextInput
                      key={k}
                      aria-label={k === 'q' ? '问题' : '回答'}
                      placeholder={k === 'q' ? '问题' : '回答'}
                      value={item[k]}
                      onChange={(e) => put('faq', faq.map((a, j) => (i === j ? { ...a, [k]: e.target.value } : a)))}
                    />
                  ))}
                  <Button variant="text" onClick={() => put('faq', faq.filter((_, j) => i !== j))}>移除</Button>
                </div>
              ))}
              <Button variant="text" onClick={() => put('faq', [...faq, { q: '', a: '' }])}>添加常见问题</Button>
            </>
          ) : (
            <GeoAnchorMedia
              key={media}
              label={labels[media]!}
              value={String(d[media] ?? '')}
              assetId={typeof d[mediaAssetKey] === 'string' ? String(d[mediaAssetKey]) : undefined}
              storeId={p.storeId}
              qr={tab === 'contact'}
              libraryOpen={false}
              onLibraryOpenChange={setLibraryOpen}
              change={(v, aid) => onDraft((prev) => ({ ...prev, [media]: v, [mediaAssetKey]: aid ?? null }))}
            />
          )}
          {tab === 'contact' && scrmEntries.length > 0 ? (
            <FormField id="geo-wecom-entry" label="挂载私域活码或微信客服入口（可选）">
              {(field) => (
                <SelectInput
                  {...field}
                  value={String(d.wecomChannelEntryId || '__NONE__')}
                  onValueChange={(v) => {
                    if (v === '__NONE__') {
                      onDraft((prev) => ({ ...prev, wecomChannelEntryId: undefined, wecomKfUrl: '' }));
                      return;
                    }
                    const found = scrmEntries.find((e) => e.id === v);
                    if (found) {
                      onDraft((prev) => ({
                        ...prev,
                        wecomChannelEntryId: found.id,
                        ...(found.qrCodeUrl ? { wecomQrUrl: found.qrCodeUrl } : {}),
                        ...(found.kfUrl ? { wecomKfUrl: found.kfUrl } : {}),
                      }));
                    }
                  }}
                  options={[
                    { value: '__NONE__', label: '手动配置二维码/电话' },
                    ...scrmEntries.map((e) => ({
                      value: e.id,
                      label: `${e.name}（${e.entryType === 'KF_LINK' ? '微信客服' : '好友活码'}）`,
                    })),
                  ]}
                />
              )}
            </FormField>
          ) : null}
          {tab === 'contact'
            ? ['leadFormEnabled', 'noteEnabled'].map((k) => (
                <Checkbox key={k} label={labels[k]} checked={d[k] !== false} onCheckedChange={(v) => put(k, v)} />
              ))
            : null}
        </div>
      ) : (
        <PublishDiff page={p} route={route} />
      )}
    </Modal>
  );
}

function PublishDiff({ page: p, route }: { page: Page; route?: Partial<Page> }) {
  return (
    <div className="flex flex-col gap-3">
      <Text tone="muted">当前线上 → 待发布版本 · 发布前重新检查合规与套餐额度</Text>
      {route ? (
        <Text>
          路径 /{p.tenantSlug}/{p.storeSlug} → /{route.tenantSlug}/{route.storeSlug}　模板{' '}
          {GEO_TEMPLATE_LABELS[(route.templateCode ?? p.templateCode) as keyof typeof GEO_TEMPLATE_LABELS]}
        </Text>
      ) : null}
      {Object.entries(labels).map(([k, l]) => {
        const old = p.publishedSnapshotJson?.[k];
        const next = initial(p)[k];
        if (JSON.stringify(old) === JSON.stringify(next)) return null;
        return (
          <div key={k} className="grid grid-cols-3 gap-2 break-all">
            <Text>{l}</Text>
            <Text tone="muted">{renderDiffValue(k, l, old)}</Text>
            <Text>{renderDiffValue(k, l, next)}</Text>
          </div>
        );
      })}
    </div>
  );
}

function renderDiffValue(key: string, label: string, value: unknown) {
  if (!value && value !== false) return '—';
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (key.endsWith('Url')) {
    return <img width={160} height={96} alt={label} src={String(value)} className="h-24 object-contain" referrerPolicy="no-referrer" />;
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      typeof entry === 'object' && entry && 'q' in entry
        ? `${String((entry as { q?: unknown }).q ?? '')}：${String((entry as { a?: unknown }).a ?? '')}`
        : String(entry),
    ).join('；') || '—';
  }
  return typeof value === 'string' ? value : String(value);
}
