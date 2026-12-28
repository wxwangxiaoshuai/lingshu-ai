import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button, Checkbox, FormField, InlineCallout, Modal, SelectInput, Surface, Tabs, Text, TextInput } from '@lingshu/ui';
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
  canPublish,
  inlineError,
  draft: d,
  template,
  tab,
  slug,
  branch,
  onClose,
  onSaveDraft,
  onSaveAndPublish,
  onConfirmPublish,
  onDraft,
  onTemplate,
  onTab,
  onSlug,
  onBranch,
}: {
  page: Page;
  mode: '' | 'edit' | 'publish';
  busy: boolean;
  canPublish: boolean;
  inlineError?: string;
  draft: Draft;
  template: string;
  tab: string;
  slug: string;
  branch: string;
  onClose: () => void;
  onSaveDraft: () => void;
  onSaveAndPublish: () => void;
  onConfirmPublish: () => void;
  onDraft: (next: Draft | ((prev: Draft) => Draft)) => void;
  onTemplate: (value: string) => void;
  onTab: (value: string) => void;
  onSlug: (value: string) => void;
  onBranch: (value: string) => void;
}) {
  const route = initial(p)._route as Partial<Page> | undefined;
  const [scrmEntries, setScrmEntries] = useState<ScrmChannelEntryDto[]>([]);
  const [showMore, setShowMore] = useState(false);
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
      title={libraryOpen ? '从素材库选择图片' : mode === 'edit' ? '修改官方门店名片' : '核对并公开更新'}
      description={libraryOpen ? '点选一张图片作为当前封面。没有合适图片时，返回后可本地上传。' : undefined}
      size="lg"
      viewport="stable"
      footer={
        libraryOpen ? (
          <Button variant="secondary" onClick={() => setLibraryOpen(false)}>返回编辑</Button>
        ) : mode === 'edit' ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <GeoPreview page={p} draft={d} template={template} />
            <div className="flex items-center gap-2">
              <Button variant={canPublish ? 'secondary' : 'primary'} disabled={busy} onClick={onSaveDraft}>
                先存草稿
              </Button>
              {canPublish ? (
                <Button
                  variant="primary"
                  disabled={busy || p.adminForceOffline}
                  onClick={onSaveAndPublish}
                >
                  保存并核对公开 →
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <GeoPreview page={p} draft={initial(p)} template={p.templateCode} />
            <Button variant="primary" disabled={busy} onClick={onConfirmPublish}>
              {busy ? '正在公开…' : '确认公开更新'}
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
          {inlineError ? <InlineCallout tone="error">{inlineError}</InlineCallout> : null}
          {Object.entries(p.pendingDiffJson?.diff ?? {}).map(([k, v]) => (
            <Surface key={k} tone="selected" radius="md" border="hairline" padding="sm" className="flex items-center justify-between gap-2">
              <Text size="body">{labels[k] ?? k}：{String(v.before ?? '—')} → {String(v.after ?? '—')}</Text>
              <Button variant="text" size="sm" onClick={() => put(k, v.after)}>一键采用</Button>
            </Surface>
          ))}
          <Tabs
            ariaLabel="名片编辑分栏"
            value={tab}
            onChange={onTab}
            items={[
              { label: '基本资料', value: 'basic' },
              { label: '信任背书', value: 'proof' },
              { label: '联系方式', value: 'contact' },
            ]}
          />
          {tab === 'basic' ? (
            <FormField id="geo-anchor-tpl" label="门店展示模板">
              {(field) => (
                <SelectInput
                  {...field}
                  value={template}
                  onValueChange={onTemplate}
                  options={Object.entries(GEO_TEMPLATE_LABELS).map(([value, label]) => ({ value, label }))}
                />
              )}
            </FormField>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(groups[tab]!).map(([k, label]) => (
              <FormField key={k} id={'geo-' + k} label={label}>
                {(field) => (
                  <TextInput
                    {...field}
                    name={k}
                    autoComplete="off"
                    value={String(d[k] ?? '')}
                    onChange={(e) => put(k, e.target.value)}
                  />
                )}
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
                      name={`faq-${i}-${k}`}
                      autoComplete="off"
                      aria-label={k === 'q' ? '问题' : '回答'}
                      placeholder={k === 'q' ? '顾客常问的问题' : '门店标准回答'}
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
          {tab === 'basic' ? (
            <div className="flex flex-col gap-2">
              <Button
                variant="text"
                size="sm"
                className="self-start"
                aria-expanded={showMore}
                onClick={() => setShowMore((prev) => !prev)}
              >
                {showMore ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                更多设置（自定义名片网址路径）
              </Button>
              {showMore ? (
                <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="flex flex-col gap-2">
                  <Text size="label" tone="muted">上线后旧网址会自动跳转到新网址，一般保持默认即可。</Text>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <TextInput name="storeSlug" autoComplete="off" aria-label="企业路径" value={slug} onChange={(e) => onSlug(e.target.value)} />
                    <TextInput name="branchSlug" autoComplete="off" aria-label="门店路径" placeholder="门店路径（可选）" value={branch} onChange={(e) => onBranch(e.target.value)} />
                  </div>
                </Surface>
              ) : null}
            </div>
          ) : null}
          {tab === 'contact' && scrmEntries.length > 0 ? (
            <FormField id="geo-wecom-entry" label="挂载企微活码或微信客服入口（可选）">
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
      <Text tone="muted">请核对本次变动内容（当前公开版本 → 本次更新），确认后立即对外公开。</Text>
      {route ? (
        <Text size="label" tone="muted">
          访问路径：/{p.tenantSlug}/{p.storeSlug} → /{route.tenantSlug}/{route.storeSlug} · 模板{' '}
          {GEO_TEMPLATE_LABELS[(route.templateCode ?? p.templateCode) as keyof typeof GEO_TEMPLATE_LABELS]}
        </Text>
      ) : null}
      {Object.entries(labels).map(([k, l]) => {
        const old = p.publishedSnapshotJson?.[k];
        const next = initial(p)[k];
        if (JSON.stringify(old) === JSON.stringify(next)) return null;
        return (
          <Surface key={k} tone="subtle" radius="md" border="hairline" padding="sm" className="grid grid-cols-3 gap-2 break-all">
            <Text weight="medium">{l}</Text>
            <Text tone="muted">{renderDiffValue(k, l, old)}</Text>
            <Text>{renderDiffValue(k, l, next)}</Text>
          </Surface>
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
