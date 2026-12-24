import { useState } from 'react';
import { Modal, ViralButton, ViralFeedComposer, toast, type ViralFeedImage } from '@lingshu/ui';
import { useFileUpload } from '../../hooks/use-file-upload';
import { viralApi } from '../../api/viral';

const IMAGE_ACCEPT = ['image/jpeg', 'image/png', 'image/webp'] as const;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

export interface ViralFeedModalProps {
  readonly open: boolean;
  readonly readOnly: boolean;
  readonly storeId?: string;
  readonly radarItemId?: string;
  readonly geneId?: string;
  readonly seedText?: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (task: { readonly id: string; readonly title: string }) => Promise<void>;
}

/** 发起追爆弹窗：链接或图文/口播，提交后拆解并生成多平台草稿 */
export function ViralFeedModal(props: ViralFeedModalProps) {
  const upload = useFileUpload({ bizDomain: 'agent', bizScene: 'chat_attachment' });
  const [mode, setMode] = useState<'link' | 'mixed'>(props.seedText ? 'mixed' : 'link');
  const [link, setLink] = useState('');
  const [text, setText] = useState(props.seedText ?? '');
  const [images, setImages] = useState<ViralFeedImage[]>([]);
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const reset = () => {
    setMode('link');
    setLink('');
    setText('');
    setImages([]);
    setFileIds([]);
    setError('');
    setExpanded(false);
  };

  const handleFiles = async (files: readonly File[]) => {
    if (files.length + images.length > 6) {
      setError('最多 6 张，本次未添加。请减少图片数量后重试。');
      return;
    }
    if (files.some((f) => !IMAGE_ACCEPT.includes(f.type as (typeof IMAGE_ACCEPT)[number]) || f.size > IMAGE_MAX_BYTES || !f.size)) {
      setError('本次未添加。请选择不超过 10 MB 的 JPG、PNG 或 WebP 图片。');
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
      setError('请先粘贴链接，或切换到「图文 / 口播」添加内容。');
      return;
    }
    if (mode === 'mixed' && fileIds.length === 0 && !text.trim()) {
      setError('请添加参考图片，或输入正文、口播稿。');
      return;
    }
    setBusy(true);
    try {
      const inputType = mode === 'link' ? 'MANUAL_LINK' : fileIds.length > 0 ? 'MANUAL_IMAGE' : 'MANUAL_TEXT';
      const task = await viralApi.feedTask({
        storeId: props.storeId as never,
        radarItemId: props.radarItemId as never,
        geneId: props.geneId as never,
        inputType,
        referenceLink: mode === 'link' ? link.trim() : undefined,
        referenceText: mode === 'mixed' ? text.trim() || undefined : undefined,
        imageFileIds: fileIds.length > 0 ? (fileIds as never) : undefined,
        idempotencyKey: `ui_feed_${Date.now()}`,
      });
      await viralApi.generateDrafts(task.id, {
        platforms: ['douyin', 'xiaohongshu', 'wechat_channels'],
        formats: ['LIGHT_VIDEO', 'IMAGE_NOTE', 'SPOKEN_SCRIPT'],
        attributionHookType: 'SECRET_CODE',
        geneId: props.geneId as never,
        idempotencyKey: `ui_gen_${task.id}`,
      });
      toast.success('已完成爆款拆解并生成多平台草稿');
      reset();
      props.onOpenChange(false);
      await props.onCreated(task);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起追爆失败');
    } finally {
      setBusy(false);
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
        <div className="flex items-center justify-end gap-2">
          <ViralButton size="footer" variant="secondary" disabled={busy} onClick={() => props.onOpenChange(false)}>
            取消
          </ViralButton>
          <ViralButton size="footer" variant="primary" loading={busy} disabled={props.readOnly} onClick={() => void submit()}>
            拆解并追爆
          </ViralButton>
        </div>
      }
    >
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
        copyExpanded={expanded}
        onToggleCopyExpanded={() => setExpanded((v) => !v)}
        errorText={error}
      />
    </Modal>
  );
}
