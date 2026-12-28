import { useState } from 'react';
import type { ViralContentFormat, ViralPlatform } from '@lingshu/shared';
import { Checkbox, InlineCallout, Modal, Surface, Tag, Text, ViralButton, ViralFeedComposer, toast, type ViralFeedImage } from '@lingshu/ui';
import { useFileUpload } from '../../hooks/use-file-upload';
import { viralApi } from '../../api/viral';

const IMAGE_ACCEPT = ['image/jpeg', 'image/png', 'image/webp'] as const;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

const PLATFORM_CHOICES: ReadonlyArray<{ readonly value: ViralPlatform; readonly label: string }> = [
  { value: 'douyin', label: '抖音' },
  { value: 'xiaohongshu', label: '小红书' },
  { value: 'wechat_channels', label: '微信视频号' },
];

const FORMAT_CHOICES: ReadonlyArray<{ readonly value: ViralContentFormat; readonly label: string }> = [
  { value: 'LIGHT_VIDEO', label: '自动成片短视频' },
  { value: 'IMAGE_NOTE', label: '图文笔记' },
  { value: 'SPOKEN_SCRIPT', label: '真人口播脚本' },
];

export interface ViralFeedModalProps {
  readonly open: boolean;
  readonly readOnly: boolean;
  readonly storeId?: string;
  readonly radarItemId?: string;
  readonly geneId?: string;
  readonly geneName?: string;
  readonly seedText?: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (task: { readonly id: string; readonly title: string }) => Promise<void>;
}

/** 发起追爆弹窗：链接/拖拽粘贴截图 + 可选目标平台与形式 + 模板芯片 + 分步进度 */
export function ViralFeedModal(props: ViralFeedModalProps) {
  const upload = useFileUpload({ bizDomain: 'agent', bizScene: 'chat_attachment' });
  const [mode, setMode] = useState<'link' | 'mixed'>(props.seedText || props.geneId ? 'mixed' : 'link');
  const [link, setLink] = useState('');
  const [text, setText] = useState(props.seedText ?? '');
  const [images, setImages] = useState<ViralFeedImage[]>([]);
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [previewImg, setPreviewImg] = useState<ViralFeedImage | null>(null);
  const [activeGeneId, setActiveGeneId] = useState<string | undefined>(props.geneId);
  const [platforms, setPlatforms] = useState<ViralPlatform[]>(['douyin', 'xiaohongshu']);
  const [formats, setFormats] = useState<ViralContentFormat[]>(['LIGHT_VIDEO', 'IMAGE_NOTE']);
  const [useSecretCode, setUseSecretCode] = useState(true);
  const [error, setError] = useState('');
  const [stepLabel, setStepLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const reset = () => {
    setMode('link');
    setLink('');
    setText('');
    setImages([]);
    setFileIds([]);
    setPreviewImg(null);
    setError('');
    setStepLabel('');
    setExpanded(false);
  };

  const togglePlatform = (p: ViralPlatform) => {
    setPlatforms((prev) => (prev.includes(p) ? (prev.length > 1 ? prev.filter((x) => x !== p) : prev) : [...prev, p]));
  };

  const toggleFormat = (f: ViralContentFormat) => {
    setFormats((prev) => (prev.includes(f) ? (prev.length > 1 ? prev.filter((x) => x !== f) : prev) : [...prev, f]));
  };

  const handleFiles = async (files: readonly File[]) => {
    if (files.length + images.length > 6) {
      setError('最多 6 张参考图片，请减少数量后重试。');
      return;
    }
    if (files.some((f) => !IMAGE_ACCEPT.includes(f.type as (typeof IMAGE_ACCEPT)[number]) || f.size > IMAGE_MAX_BYTES || !f.size)) {
      setError('仅支持 10 MB 以内的 JPG、PNG 或 WebP 图片。');
      return;
    }
    setError('');
    setMode('mixed');
    try {
      for (const file of files) {
        const uploaded = await upload(file, { key: `viral_feed_${file.name}_${file.size}_${Date.now()}`, putDone: false }, () => undefined, new AbortController().signal);
        setImages((prev) => [...prev, { id: uploaded.fileId, previewUrl: uploaded.previewUrl ?? '' }]);
        setFileIds((prev) => [...prev, uploaded.fileId]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '参考图片上传失败');
    }
  };

  const submit = async () => {
    if (mode === 'link' && !link.trim()) {
      setError('请先粘贴分享链接，或切换到「图文 / 口播」添加截图或文案。');
      return;
    }
    if (mode === 'mixed' && fileIds.length === 0 && !text.trim()) {
      setError('请拖入/粘贴参考截图，或输入一段爆款正文、口播主题。');
      return;
    }
    setError('');
    setBusy(true);
    try {
      setStepLabel('第 1/2 步：正在拆解爆款结构与看点…');
      const inputType = mode === 'link' ? 'MANUAL_LINK' : fileIds.length > 0 ? 'MANUAL_IMAGE' : 'MANUAL_TEXT';
      const task = await viralApi.feedTask({
        storeId: props.storeId as never,
        radarItemId: props.radarItemId as never,
        geneId: activeGeneId as never,
        inputType,
        referenceLink: mode === 'link' ? link.trim() : undefined,
        referenceText: mode === 'mixed' ? text.trim() || undefined : undefined,
        imageFileIds: fileIds.length > 0 ? (fileIds as never) : undefined,
        idempotencyKey: `ui_feed_${Date.now()}`,
      });
      setStepLabel('第 2/2 步：正在结合本店素材生成多平台草稿…');
      await viralApi.generateDrafts(task.id, {
        platforms,
        formats,
        attributionHookType: useSecretCode ? 'SECRET_CODE' : 'NONE',
        geneId: activeGeneId as never,
        idempotencyKey: `ui_gen_${task.id}`,
      });
      toast.success('已生成适合本店的多平台草稿');
      reset();
      props.onOpenChange(false);
      await props.onCreated(task);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起追爆失败');
    } finally {
      setBusy(false);
      setStepLabel('');
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset();
        props.onOpenChange(open);
      }}
      title="发起追爆"
      appearance="feed"
      viewport="stable"
      scroll="pane"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted" role="status" aria-live="polite">
            {stepLabel || `将生成 ${platforms.length} 个平台 · ${formats.length} 种形式草稿`}
          </Text>
          <div className="flex items-center gap-2">
            <ViralButton size="footer" variant="secondary" disabled={busy} onClick={() => props.onOpenChange(false)}>
              取消
            </ViralButton>
            <ViralButton size="footer" variant="primary" loading={busy} disabled={props.readOnly} onClick={() => void submit()}>
              拆解并生成草稿
            </ViralButton>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {activeGeneId && props.geneName ? (
          <InlineCallout tone="info">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone="blue">已套用模板</Tag>
                <Text size="label">{props.geneName}（补充这次想拍的主题或截图即可）</Text>
              </div>
              <ViralButton size="card" variant="ghost" onClick={() => setActiveGeneId(undefined)}>
                取消套用
              </ViralButton>
            </div>
          </InlineCallout>
        ) : null}

        <ViralFeedComposer
          mode={mode}
          onModeChange={setMode}
          linkValue={link}
          onLinkChange={setLink}
          textValue={text}
          onTextChange={setText}
          images={images}
          onFilesSelected={(files) => void handleFiles(files)}
          onRemoveImage={(id) => {
            setImages((prev) => prev.filter((img) => img.id !== id));
            setFileIds((prev) => prev.filter((fid) => fid !== id));
          }}
          onPreviewImage={(id) => setPreviewImg(images.find((i) => i.id === id) ?? null)}
          copyExpanded={expanded}
          onToggleCopyExpanded={() => setExpanded((v) => !v)}
          errorText={error}
        />

        {previewImg ? (
          <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Text size="label" weight="medium">
                参考图预览
              </Text>
              <ViralButton size="card" variant="ghost" onClick={() => setPreviewImg(null)}>
                收起预览
              </ViralButton>
            </div>
            <img src={previewImg.previewUrl} alt="" width={480} height={240} className="max-h-56 w-full object-contain" />
          </Surface>
        ) : null}

        <Surface tone="plain" radius="md" border="hairline" padding="sm" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Text size="label" weight="medium">
              目标平台
            </Text>
            {PLATFORM_CHOICES.map((p) => (
              <Checkbox
                key={p.value}
                checked={platforms.includes(p.value)}
                onCheckedChange={() => togglePlatform(p.value)}
                label={p.label}
              />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Text size="label" weight="medium">
              生成形式
            </Text>
            {FORMAT_CHOICES.map((f) => (
              <Checkbox
                key={f.value}
                checked={formats.includes(f.value)}
                onCheckedChange={() => toggleFormat(f.value)}
                label={f.label}
              />
            ))}
          </div>
          <Checkbox
            checked={useSecretCode}
            onCheckedChange={(v) => setUseSecretCode(Boolean(v))}
            label="自动在结尾嵌入评论区暗号（方便统计哪些顾客来自这条内容）"
          />
        </Surface>
      </div>
    </Modal>
  );
}
