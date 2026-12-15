import { ArrowLeft, ArrowUpRight, Image as ImageIcon } from 'lucide-react';
import type { KbChunkAssetId } from '@lingshu/shared';
import {
  Button,
  Divider,
  KnowledgeHighlightText,
  KnowledgeSourcePaper,
  Tag,
  Text,
} from '@lingshu/ui';
import type { KbDocumentDto, KbParentChunkDto } from '../../../api/kb-api';

interface KbSourcePreviewPaneProps {
  readonly doc: KbDocumentDto | null;
  readonly focusChunk: KbParentChunkDto | null;
  readonly pageChunks: readonly KbParentChunkDto[];
  readonly urls: Readonly<Record<string, string>>;
  readonly canDownloadRaw: boolean;
  readonly onBack: () => void;
  readonly onOpenDownload: (pageNo?: number | null) => void;
  readonly onOpenLightbox: (assetId: KbChunkAssetId, caption: string) => void;
}

/** 分片弹窗内原件纸张对照视图（聚合该页片段并高亮当前片段） */
export function KbSourcePreviewPane(props: KbSourcePreviewPaneProps) {
  const pageNo = props.focusChunk?.pageNo ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="text" size="sm" onClick={props.onBack}>
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          返回分片
        </Button>
        {props.canDownloadRaw ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => props.onOpenDownload(pageNo)}>
            打开原件文件
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <KnowledgeSourcePaper>
        <div className="flex items-center justify-between gap-2">
          <Text size="label" tone="muted">{props.doc?.title}</Text>
          {pageNo ? <Tag tone="blue">第 {pageNo} 页</Tag> : null}
        </div>
        <Divider />
        {props.pageChunks.map((chunk) => {
          const isFocused = props.focusChunk?.id === chunk.id;
          return (
            <div key={chunk.id} className="space-y-2">
              {chunk.sectionPath.length > 0 ? (
                <Text as="h3" size="label" weight="semibold">
                  {chunk.sectionPath.join(' / ')}
                </Text>
              ) : null}
              <KnowledgeHighlightText text={chunk.content} highlightAll={isFocused} />
              {(chunk.assets?.length ?? 0) > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {chunk.assets!.map((asset) => {
                    const thumbUrl = props.urls[asset.id];
                    const label = asset.caption || (asset.pageNo ? `第 ${asset.pageNo} 页附图` : '内嵌附图');
                    return (
                      <Button
                        key={asset.id}
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => props.onOpenLightbox(asset.id, label)}
                      >
                        {thumbUrl ? (
                          <img src={thumbUrl} alt={label} width={24} height={24} className="size-5 object-cover" />
                        ) : (
                          <ImageIcon className="size-3.5" aria-hidden="true" />
                        )}
                        <span>{label}</span>
                      </Button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </KnowledgeSourcePaper>
    </div>
  );
}
