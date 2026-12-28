import { X } from 'lucide-react';
import { useState } from 'react';
import type { AssetAction, AssetComplianceAnnotation, AssetShotRole, AssetView, BrandAnchorSlot } from '@lingshu/shared';
import { BRAND_ANCHOR_LABELS } from '@lingshu/shared';
import { Button, LibraryPreview, Modal, SelectInput, StatusBadge, Surface, Text, TextInput, Textarea, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { useMerchantReadOnly, useMerchantSession } from '../session/merchant-session';
import { SHOT_ROLE_LABELS } from './AssetFilterBar';
import { AssetUnderstand } from './AssetUnderstand';

export interface AssetActionsProps {
  readonly asset: AssetView;
  readonly compact?: boolean;
  readonly stepIndex?: number;
  readonly stepTotal?: number;
  readonly onPrev?: () => void;
  readonly onNext?: () => void;
  readonly boundSlots?: readonly BrandAnchorSlot[];
  readonly onManageAnchor?: (slot: BrandAnchorSlot) => void;
  readonly close?: () => void;
  readonly done: () => void;
}

export function AssetActions({
  asset,
  done,
  compact,
  close,
  stepIndex,
  stepTotal,
  onPrev,
  onNext,
  boundSlots = [],
  onManageAnchor,
}: AssetActionsProps) {
  const { user, currentStoreId, stores } = useMerchantSession();
  const frozen = useMerchantReadOnly();
  const canManage = !frozen && (
    user?.role === 'tenant_owner' || (user?.role === 'store_manager' && !!currentStoreId && currentStoreId === asset.storeId)
  );
  const canEdit = canManage || (!frozen && asset.isUploader && !!currentStoreId && currentStoreId === asset.storeId);
  const [store, setStore] = useState<string>(asset.storeId ?? '');
  const [title, setTitle] = useState(asset.title);
  const [description, setDescription] = useState(asset.description);
  const [shotRole, setShotRole] = useState<AssetShotRole>(asset.shotRole);
  const [tagList, setTagList] = useState<string[]>(() => [...new Set(asset.tags)]);
  const [tagDraft, setTagDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<AssetAction>();
  const [refs, setRefs] = useState<string[]>([]);
  const path = '/api/v1/merchant/assets/' + asset.id;

  const storeChanged = store !== (asset.storeId ?? '');
  const dirty = title !== asset.title
    || description !== asset.description
    || shotRole !== asset.shotRole
    || storeChanged
    || tagList.join('\0') !== [...new Set(asset.tags)].join('\0');

  function addTagFromDraft() {
    const pieces = tagDraft.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (!pieces.length) return;
    setTagList((old) => [...new Set([...old, ...pieces])]);
    setTagDraft('');
  }

  function adoptReplacement(hit: AssetComplianceAnnotation) {
    if (!hit.suggestedReplacement) return;
    if (hit.field === 'title') setTitle((v) => v.replaceAll(hit.matchedText, hit.suggestedReplacement!));
    else if (hit.field === 'description') setDescription((v) => v.replaceAll(hit.matchedText, hit.suggestedReplacement!));
    else if (hit.field === 'tags') {
      setTagList((old) => [...new Set(old.map((t) => t.replaceAll(hit.matchedText, hit.suggestedReplacement!)))]);
    }
    toast.success(`已将「${hit.matchedText}」替换为「${hit.suggestedReplacement}」，保存后即免费复检`);
  }

  async function request(action?: AssetAction) {
    setBusy(true);
    try {
      const key = { revision: asset.revision, idempotencyKey: crypto.randomUUID() };
      if (action && action !== 'restore' && action !== confirm) {
        const names = await merchantFetch<{ name: string }[]>(path + '/references');
        setRefs(names.map((x) => x.name));
        setConfirm(action);
        return;
      }
      const pendingTags = tagDraft.trim() ? [...new Set([...tagList, tagDraft.trim()])] : tagList;
      const input = action
        ? { ...key, archiveConfirmed: refs.length > 0 }
        : {
            ...key,
            title,
            description,
            shotRole,
            tags: pendingTags,
            target: !storeChanged ? undefined : store ? { scope: 'STORE_ONLY', storeId: store } : { scope: 'BRAND_SHARED', storeId: null },
          };
      await merchantFetch(path + (action ? '/' + action : ''), { method: action ? 'POST' : 'PATCH', body: JSON.stringify(input) });
      toast.success(action === 'restore' ? '已恢复至全部素材' : action === 'purge' ? '已彻底清除' : action === 'trash' ? '已移入回收站' : '已保存并完成免费复检');
      done();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '素材更新失败');
    } finally {
      setBusy(false);
    }
  }

  if (confirm && refs.length) {
    return (
      <Modal
        appearance="library"
        open
        title="将素材转为归档保护？"
        onOpenChange={(open) => { if (!open && !busy) setConfirm(undefined); }}
        footer={
          <>
            <Button disabled={busy} onClick={() => setConfirm(undefined)}>取消</Button>
            <Button variant="primary" disabled={busy} onClick={() => request(confirm)}>转为归档保护</Button>
          </>
        }
      >
        <div className="library-protection grid gap-4">
          <div className="library-reference">
            {asset.mediaType !== 'AUDIO' && <img alt="" src={path + '/preview' + (asset.mediaType === 'VIDEO' ? '?cover=1' : '')} />}
            <div>
              <small>正在引用此素材的内容</small>
              {refs.map((name, i) => <strong key={i}>{name}</strong>)}
            </div>
          </div>
          <div className="library-effects grid gap-2.5">
            <p><b>线上展示</b>已发布的内容继续使用这份素材。</p>
            <p><b>新任务</b>搜索结果中隐藏这份素材。</p>
            <p><b>存储空间</b>仍占用空间。换图或下线后可彻底删除。</p>
          </div>
        </div>
      </Modal>
    );
  }

  const confirmation = confirm && (
    <div className="grid gap-3" role="alert">
      <Text>{confirm === 'purge' ? '彻底清除后无法恢复，并立即释放存储空间。' : '移入回收站后保留 7 天，期间仍占用空间。'}</Text>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => setConfirm(undefined)}>取消</Button>
        <Button variant="danger" disabled={busy} onClick={() => request(confirm)}>
          {confirm === 'purge' ? '彻底清除' : '移入回收站'}
        </Button>
      </div>
    </div>
  );

  if (compact) {
    return (
      <div className="library-retained-actions flex items-center justify-between gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => request('restore')}>
          {asset.status === 'ARCHIVED_REF' ? '恢复至全部素材' : '恢复'}
        </Button>
        {asset.status === 'TRASHED' && (
          <Button size="sm" variant="danger-outline" disabled={busy} onClick={() => request('purge')}>彻底清除</Button>
        )}
        {confirm && (
          <Modal appearance="library" open title="确认清除素材" onOpenChange={(v) => { if (!v) setConfirm(undefined); }}>
            {confirmation}
          </Modal>
        )}
      </div>
    );
  }

  const editing = asset.status === 'ACTIVE' && canEdit;
  const anchorSummary = asset.status === 'ACTIVE' && (
    <Surface tone="subtle" padding="sm" radius="sm" className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Text size="label" tone="muted">已绑定品牌锚点：</Text>
        {boundSlots.length > 0 ? (
          boundSlots.map((slot) => <StatusBadge key={slot} tone="blue">{BRAND_ANCHOR_LABELS[slot]}</StatusBadge>)
        ) : (
          <Text size="label">未绑定</Text>
        )}
      </div>
      {canManage && onManageAnchor && (
        <Button size="sm" variant="ghost" onClick={() => onManageAnchor(boundSlots[0] ?? 'HERO_PRODUCT')}>
          {boundSlots.length > 0 ? '去管理' : '绑定锚点'}
        </Button>
      )}
    </Surface>
  );

  const footer = confirmation || (
    <>
      {canManage && asset.status !== 'TRASHED' && (
        <Button className="mr-auto" variant="ghost" disabled={busy} onClick={() => request('trash')}>移入回收站</Button>
      )}
      {canManage && asset.status !== 'ACTIVE' && (
        <>
          <Button disabled={busy} onClick={() => request('restore')}>恢复</Button>
          <Button variant="danger-outline" disabled={busy} onClick={() => request('purge')}>彻底清除</Button>
        </>
      )}
      <Button variant="ghost" onClick={() => window.location.assign(path + '/download')}>下载原件</Button>
      {editing && (
        <>
          <AssetUnderstand assets={[asset]} done={done} />
          <Button disabled={busy || !title.trim() || (!dirty && !tagDraft.trim())} variant="primary" onClick={() => request()}>
            {storeChanged ? '确认调整归属' : dirty || tagDraft.trim() ? '保存并免费复检' : '内容未修改'}
          </Button>
        </>
      )}
    </>
  );

  return (
    <LibraryPreview
      asset={asset}
      url={path + '/preview'}
      onClose={close ?? done}
      footer={footer}
      stepIndex={stepIndex}
      stepTotal={stepTotal}
      onPrev={onPrev}
      onNext={onNext}
      anchorSummary={anchorSummary}
      onAdoptReplacement={editing ? adoptReplacement : undefined}
    >
      {editing ? (
        <div className="library-fields grid gap-3">
          <label className="grid gap-1">
            <Text size="label" weight="medium">素材标题</Text>
            <TextInput name="title" value={title} autoComplete="off" onChange={(e) => setTitle(e.target.value)} />
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {user?.role === 'tenant_owner' && stores.length > 1 && (
              <label className="grid gap-1">
                <Text size="label" weight="medium">归属门店</Text>
                <SelectInput
                  aria-label="归属门店"
                  value={store}
                  options={[{ value: '', label: '全品牌通用' }, ...stores.map((s) => ({ value: s.id, label: s.name }))]}
                  onValueChange={setStore}
                />
              </label>
            )}
            <label className="grid gap-1">
              <Text size="label" weight="medium">镜头角色</Text>
              <SelectInput
                aria-label="镜头角色"
                value={shotRole}
                options={Object.entries(SHOT_ROLE_LABELS).map(([value, label]) => ({ value, label }))}
                onValueChange={(v) => setShotRole(v as AssetShotRole)}
              />
            </label>
          </div>
          {storeChanged && store && (
            <Text tone="warning" size="label" role="status">改为门店专属后，将从全品牌和其他门店的锚点移除。</Text>
          )}
          <label className="grid gap-1">
            <Text size="label" weight="medium">描述</Text>
            <Textarea name="description" value={description} autoComplete="off" onChange={(e) => setDescription(e.target.value)} />
          </label>
          <div className="grid gap-1.5">
            <Text size="label" weight="medium">自定义标签（输入后按回车添加）</Text>
            <div className="library-tag-editor flex flex-wrap items-center gap-1.5">
              {tagList.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1">
                  <StatusBadge tone="gray">{tag}</StatusBadge>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-5 px-1"
                    aria-label={'移除标签' + tag}
                    onClick={() => setTagList((old) => old.filter((t) => t !== tag))}
                  >
                    <X aria-hidden size={12} />
                  </Button>
                </span>
              ))}
              <TextInput
                name="tagDraft"
                aria-label="添加自定义标签"
                autoComplete="off"
                placeholder="输入标签按回车…"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addTagFromDraft();
                  }
                }}
                onBlur={addTagFromDraft}
                className="min-w-[120px] flex-1"
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          <Text weight="semibold">{asset.title}</Text>
          <Text size="label" tone="muted">镜头角色：{SHOT_ROLE_LABELS[asset.shotRole] ?? asset.shotRole}</Text>
          {asset.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {asset.tags.map((t) => <StatusBadge key={t} tone="gray">{t}</StatusBadge>)}
            </div>
          )}
        </div>
      )}
    </LibraryPreview>
  );
}
