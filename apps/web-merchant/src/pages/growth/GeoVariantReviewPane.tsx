import { useEffect, useState } from 'react';
import { Copy, ImagePlus, RefreshCw } from 'lucide-react';
import {
  AiMarkdown,
  Button,
  Divider,
  FileUploader,
  FormField,
  InlineCallout,
  RadioGroup,
  SegmentedControl,
  Surface,
  Text,
  TextInput,
  Textarea,
  toast,
} from '@lingshu/ui';
import type { AssetView, GeoSyndicateItemDto, GeoSyndicatePublishMode, LegalMarketingPlatform } from '@lingshu/shared';
import { previewUploadedFile } from '../../api/file-api';
import { geoApi } from '../../api/geo-api';
import { useFileUpload } from '../../hooks/use-file-upload';
import { LegalAuditInlinePane } from '../legal/LegalAuditInlinePane';
import { AssetLibraryPicker } from './GeoAnchorMedia';
import { GeoPublicationCode } from './GeoPublicationCode';

const INFOCARD_CHANNELS = new Set(['XIAOHONGSHU', 'DOUYIN_IMAGETEXT']);
const BACKLINK_STATUSES = new Set(['PUBLISHED', 'APPROVED', 'DRAFT_SAVED', 'NEED_HUMAN']);

export interface GeoVariantReviewPaneProps {
  readonly item: GeoSyndicateItemDto;
  readonly storeId?: string | null;
  readonly edit: boolean;
  readonly publish: boolean;
  readonly showPublishControls?: boolean;
  readonly publishMode?: GeoSyndicatePublishMode;
  readonly onPublishModeChange?: (mode: GeoSyndicatePublishMode) => void;
  readonly onItemUpdated: (next: GeoSyndicateItemDto) => void;
  readonly onAfterAction?: () => Promise<void>;
}

function mapGeoChannelToLegal(channel: string): LegalMarketingPlatform {
  if (channel === 'XIAOHONGSHU') return 'XHS';
  if (channel === 'DOUYIN_IMAGETEXT') return 'DOUYIN';
  if (channel === 'WECHAT_MP') return 'WECHAT';
  return 'OFFLINE';
}

/** 统一的文章审稿精修面板：被主页面多平台弹窗与工作台 GeoVariantEditor 共享 */
export function GeoVariantReviewPane({
  item,
  storeId,
  edit,
  publish,
  showPublishControls = true,
  publishMode,
  onPublishModeChange,
  onItemUpdated,
  onAfterAction,
}: GeoVariantReviewPaneProps) {
  const [viewMode, setViewMode] = useState<'preview' | 'edit'>(item.complianceState !== 'PASS' ? 'edit' : 'preview');
  const [title, setTitle] = useState(item.title);
  const [body, setBody] = useState(item.bodyMarkdown);
  const [topics, setTopics] = useState((item.tags ?? item.tagsJson ?? []).join('，'));
  const [media, setMedia] = useState<readonly string[]>(item.mediaFileIds ?? item.mediaFileIdsJson ?? []);
  const [mediaDirty, setMediaDirty] = useState(false);
  const [backlink, setBacklink] = useState(item.publishedUrl ?? '');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [legalAuditOpen, setLegalAuditOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const upload = useFileUpload({ bizDomain: 'geo', bizScene: 'syndicate_media' });

  useEffect(() => {
    setTitle(item.title);
    setBody(item.bodyMarkdown);
    setTopics((item.tags ?? item.tagsJson ?? []).join('，'));
    setMedia(item.mediaFileIds ?? item.mediaFileIdsJson ?? []);
    setMediaDirty(false);
    setBacklink(item.publishedUrl ?? '');
    setLibraryOpen(false);
    setLegalAuditOpen(false);
    if (item.complianceState !== 'PASS') setViewMode('edit');
  }, [item.id, item.updatedAt, item.complianceState]);

  const isWechat = item.channel === 'WECHAT_MP';
  const isManual = item.channel === 'MANUAL_PACK';
  const showWechatCode =
    isWechat &&
    Boolean(item.desktopExecutionId) &&
    (item.publishStatus === 'DISPATCHING' || item.publishStatus === 'NEED_HUMAN');
  const showBacklink =
    item.complianceState === 'PASS' && (isManual || BACKLINK_STATUSES.has(item.publishStatus));

  async function saveChanges(redrawCards = false) {
    if (!item.updatedAt || busy) return;
    setBusy(true);
    try {
      const { data: { content } } = await geoApi.updateVariant(item.id, {
        title: title.trim(),
        bodyMarkdown: body.trim(),
        tags: topics.split(/[,，、]/).map((t) => t.trim()).filter(Boolean),
        ...(mediaDirty
          ? { mediaFileIds: [...media], mediaSource: media.length ? ('UPLOADED' as const) : ('NONE' as const) }
          : {}),
        expectedUpdatedAt: item.updatedAt,
      });
      setMediaDirty(false);
      onItemUpdated(content);
      if (content.complianceState !== 'PASS') {
        toast.error('内容安全检查尚未通过，请继续调整后再保存');
        return;
      }
      if (redrawCards) {
        const { data } = await geoApi.regenerateInfoCards(content.id);
        setMedia(data.content.mediaFileIdsJson ?? data.content.mediaFileIds ?? []);
        onItemUpdated(data.content);
        toast.success('配图卡已重新生成');
        return;
      }
      toast.success('已保存并通过内容安全检查');
      if (onAfterAction) await onAfterAction();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败，请刷新最新稿件后重试');
    } finally {
      setBusy(false);
    }
  }

  /** 从门店素材库选图：读取预览 Blob 并经 useFileUpload 转存为合规 FileId（F-04） */
  async function handlePickAsset(asset: AssetView) {
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/merchant/assets/${encodeURIComponent(asset.id)}/preview`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error('无法读取所选素材图片');
      const blob = await res.blob();
      const mime = blob.type || 'image/png';
      const ext = mime.includes('jpeg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
      const file = new File([blob], `${asset.title || 'asset'}.${ext}`, { type: mime });
      const uploaded = await upload(
        file,
        { key: crypto.randomUUID(), putDone: false },
        () => undefined,
        new AbortController().signal,
      );
      setMedia((prev) => [...prev, uploaded.fileId]);
      setMediaDirty(true);
      setLibraryOpen(false);
      toast.success('已添加门店素材库图片，记得点击保存修改');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '素材图片导入失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitBacklink() {
    if (!backlink.trim() || busy) return;
    setBusy(true);
    try {
      const res = await geoApi.submitBacklink(item.id, backlink.trim());
      onItemUpdated(res.data);
      toast.success('文章链接已保存，系统将持续跟踪 AI 引用情况');
      if (onAfterAction) await onAfterAction();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存链接失败，请检查网址格式');
    } finally {
      setBusy(false);
    }
  }

  if (legalAuditOpen) {
    return (
      <LegalAuditInlinePane
        sourceChannel="GEO"
        sourceRefId={item.id}
        platform={mapGeoChannelToLegal(item.channel)}
        initialText={body}
        onBack={() => setLegalAuditOpen(false)}
        onApplyText={(nextText) => {
          setBody(nextText);
          setViewMode('edit');
        }}
      />
    );
  }

  if (libraryOpen) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <Text weight="semibold">从门店素材库选图</Text>
          <Button variant="secondary" size="sm" onClick={() => setLibraryOpen(false)}>返回文章审稿</Button>
        </div>
        <AssetLibraryPicker open storeId={storeId ?? null} onPick={(asset) => void handlePickAsset(asset)} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {item.complianceState !== 'PASS' ? (
        <InlineCallout tone="error">
          这篇文章未通过内容安全检查，暂不能直接发布。请切到「我要改文字」修正夸大或敏感表述，点击「保存修改并重检」通过后即可恢复勾选。
        </InlineCallout>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label="切换预览或编辑文章"
          value={viewMode}
          onValueChange={(v) => setViewMode(v as 'preview' | 'edit')}
          options={[
            { value: 'preview', label: '先看看效果' },
            ...(edit ? [{ value: 'edit', label: '我要改文字' }] : []),
          ]}
        />
        <div className="flex items-center gap-2">
          {edit ? (
            <Button variant="secondary" size="sm" onClick={() => setLegalAuditOpen(true)}>
              法务深度体检
            </Button>
          ) : null}
          <Button
            variant="text"
            size="sm"
            onClick={() =>
              void navigator.clipboard
                .writeText(`${title}\n\n${body}`)
                .then(() => toast.success('已复制全文，可直接粘贴到平台发布'))
                .catch(() => toast.error('复制失败，请手动复制'))
            }
          >
            <Copy aria-hidden="true" />
            复制全文
          </Button>
          {edit && (viewMode === 'edit' || mediaDirty) ? (
            <Button variant="primary" size="sm" disabled={busy || !title.trim() || !body.trim()} onClick={() => void saveChanges(false)}>
              {busy ? '保存中…' : '保存修改并重检'}
            </Button>
          ) : null}
        </div>
      </div>

      {viewMode === 'preview' ? (
        <Surface tone="subtle" radius="lg" border="hairline" padding="md" className="flex flex-col gap-3">
          <Text size="section" weight="semibold">{title}</Text>
          <AiMarkdown content={body} />
          {topics.trim() ? (
            <Text size="label" tone="brand">{topics.split(/[,，、]/).filter(Boolean).map((t) => `#${t.trim()}`).join(' ')}</Text>
          ) : null}
        </Surface>
      ) : (
        <div className="flex flex-col gap-3">
          <FormField id={`geo-title-${item.id}`} label="文章标题">
            {(f) => <TextInput {...f} name="title" autoComplete="off" disabled={busy} value={title} onChange={(e) => setTitle(e.target.value)} />}
          </FormField>
          <FormField id={`geo-body-${item.id}`} label="文章正文">
            {(f) => <Textarea {...f} name="bodyMarkdown" autoComplete="off" disabled={busy} rows={8} value={body} onChange={(e) => setBody(e.target.value)} />}
          </FormField>
          <FormField id={`geo-tags-${item.id}`} label="话题标签（多个用逗号分隔）">
            {(f) => <TextInput {...f} name="tags" autoComplete="off" disabled={busy} value={topics} placeholder="例如：本地好店，周末探店" onChange={(e) => setTopics(e.target.value)} />}
          </FormField>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted" weight="medium">文章配图（最多 9 张）</Text>
          {edit ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="text" size="sm" disabled={busy || media.length >= 9} onClick={() => setLibraryOpen(true)}>
                <ImagePlus aria-hidden="true" />
                从门店素材库选图
              </Button>
              {INFOCARD_CHANNELS.has(item.channel) ? (
                <Button variant="text" size="sm" disabled={busy} onClick={() => void saveChanges(true)}>
                  <RefreshCw aria-hidden="true" />
                  重新生成配图卡
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <FileUploader
          label="预览、上传或替换配图"
          accept={['image/png', 'image/jpeg', 'image/webp']}
          maxCount={9}
          maxSizeBytes={10 * 1024 * 1024}
          disabled={!edit || busy}
          previewInModal
          value={media.map((fileId, i) => ({ fileId, name: `配图 ${i + 1}`, sizeBytes: 0, mimeType: 'image/png' }))}
          onPreview={previewUploadedFile}
          onRemove={(id) => {
            setMedia((prev) => prev.filter((v) => v !== id));
            setMediaDirty(true);
          }}
          onUpload={async (...args) => {
            setBusy(true);
            try {
              const file = await upload(...args);
              setMedia((prev) => [...prev, file.fileId]);
              setMediaDirty(true);
              return file;
            } finally {
              setBusy(false);
            }
          }}
        />
      </div>

      {showPublishControls && publish && publishMode && onPublishModeChange ? (
        <>
          <Divider />
          <div className="flex flex-col gap-2">
            <Text size="label" tone="muted" weight="medium">本平台发布方式</Text>
            {isWechat ? (
              <>
                <RadioGroup
                  aria-label="微信公众号发布方式"
                  value={publishMode}
                  onValueChange={(v) => onPublishModeChange(v as GeoSyndicatePublishMode)}
                  options={[
                    { value: 'WECHAT_DRAFT_ONLY', label: '先存到公众号草稿箱（推荐）' },
                    { value: 'WECHAT_MASS_SEND', label: '正式群发（每日 1 次，不可撤回，需管理员扫码）' },
                  ]}
                />
                {publishMode === 'WECHAT_MASS_SEND' ? (
                  <InlineCallout tone="warn">
                    正式群发会直接推送给关注粉丝且占用当日群发配额，发起后需微信管理员扫码确认。
                  </InlineCallout>
                ) : null}
              </>
            ) : isManual ? (
              <Text size="body" tone="muted">人工图文包：点击上方「复制全文」手动粘贴发布，发布后在下方回填文章链接即可。</Text>
            ) : (
              <RadioGroup
                aria-label="平台发布方式"
                orientation="horizontal"
                value={publishMode}
                onValueChange={(v) => onPublishModeChange(v as GeoSyndicatePublishMode)}
                options={[
                  { value: 'AUTO_DRAFT', label: '先存平台草稿箱' },
                  { value: 'AUTO_PUBLISH', label: '直接发布' },
                  { value: 'MANUAL_COPY_PACK', label: '自己复制去发' },
                ]}
              />
            )}
          </div>
        </>
      ) : null}

      {showWechatCode && item.desktopExecutionId ? (
        <Surface tone="warning" radius="lg" border="hairline" padding="md">
          <GeoPublicationCode
            id={item.desktopExecutionId}
            finish={() => {
              if (onAfterAction) void onAfterAction();
            }}
          />
        </Surface>
      ) : null}

      {showPublishControls && showBacklink && edit ? (
        <>
          <Divider />
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <FormField id={`geo-backlink-${item.id}`} label="回填已发布的文章链接（可选）">
                {(f) => (
                  <TextInput
                    {...f}
                    name="publishedUrl"
                    type="url"
                    autoComplete="url"
                    value={backlink}
                    placeholder="https://…"
                    onChange={(e) => setBacklink(e.target.value)}
                  />
                )}
              </FormField>
            </div>
            <Button variant="secondary" disabled={busy || !backlink.trim()} onClick={() => void handleSubmitBacklink()}>
              保存文章链接
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
