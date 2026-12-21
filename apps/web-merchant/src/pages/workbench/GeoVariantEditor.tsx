import { useState } from 'react';
import type { GeoSyndicateItemDto } from '@lingshu/shared';
import { Button, FileUploader, Modal, Textarea, toast } from '@lingshu/ui';
import { previewUploadedFile } from '../../api/file-api';
import { geoApi } from '../../api/geo-api';
import { useFileUpload } from '../../hooks/use-file-upload';

export function GeoVariantEditor({ item, onSaved, onClose }: {
  item: GeoSyndicateItemDto;
  onSaved: (row: GeoSyndicateItemDto) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(item);
  const [topics, setTopics] = useState((item.tags ?? item.tagsJson ?? []).join('，'));
  const [media, setMedia] = useState(item.mediaFileIds ?? item.mediaFileIdsJson ?? []);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const upload = useFileUpload({ bizDomain: 'geo', bizScene: 'syndicate_media' });

  async function save(redraw: boolean) {
    if (!draft.updatedAt || busy) return;
    setBusy(true);
    try {
      const { data: { content } } = await geoApi.updateVariant(draft.id, {
        title: draft.title, summary: draft.summary, bodyMarkdown: draft.bodyMarkdown,
        tags: topics.split(/[,，]/).map(tag => tag.trim()).filter(Boolean),
        ...(changed ? { mediaFileIds: media, mediaSource: media.length ? 'UPLOADED' as const : 'NONE' as const } : {}),
        expectedUpdatedAt: draft.updatedAt,
      });
      setDraft(content);
      setChanged(false);
      onSaved(content);
      if (content.complianceState !== 'PASS') {
        toast.error('仍有合规风险，请继续修改');
        return;
      }
      if (redraw) {
        const { data } = await geoApi.regenerateInfoCards(content.id);
        setDraft(data.content);
        setMedia(data.content.mediaFileIdsJson ?? data.content.mediaFileIds ?? []);
        onSaved(data.content);
        toast.success('已重绘，请预览配图');
        return;
      }
      toast.success('已保存并通过合规检查');
      onClose();
    } catch {
      toast.error('操作失败，请重新打开稿件核对最新版本');
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || !draft.title.trim() || !draft.bodyMarkdown.trim();
  return (
    <Modal open title="精修渠道稿件" size="lg" onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <div className="flex flex-col gap-3">
        <Textarea disabled={busy} aria-label="标题" value={draft.title} rows={1}
          onChange={e => setDraft({ ...draft, title: e.target.value })} />
        <Textarea disabled={busy} aria-label="摘要" value={draft.summary} rows={3}
          onChange={e => setDraft({ ...draft, summary: e.target.value })} />
        <Textarea disabled={busy} aria-label="正文" value={draft.bodyMarkdown} rows={8}
          onChange={e => setDraft({ ...draft, bodyMarkdown: e.target.value })} />
        <Textarea disabled={busy} aria-label="话题标签" placeholder="多个标签用逗号分隔" rows={1}
          value={topics} onChange={e => setTopics(e.target.value)} />
        <FileUploader label="预览或替换配图" accept={['image/png','image/jpeg','image/webp']}
          maxCount={9} maxSizeBytes={10 * 1024 * 1024} disabled={busy} previewInModal
          value={media.map((fileId, i) => ({ fileId, name: `配图 ${i + 1}`, sizeBytes: 0, mimeType: 'image/png' }))}
          onPreview={previewUploadedFile}
          onRemove={id => { setMedia(prev => prev.filter(value => value !== id)); setChanged(true); }}
          onUpload={async (...args) => {
            setBusy(true);
            try {
              const file = await upload(...args);
              setMedia(prev => [...prev, file.fileId]);
              setChanged(true);
              return file;
            } finally { setBusy(false); }
          }} />
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={disabled} onClick={() => void save(true)}>保存并重绘信息卡</Button>
          <Button disabled={disabled} onClick={() => void save(false)}>保存并重新检查</Button>
        </div>
      </div>
    </Modal>
  );
}
