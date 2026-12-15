import { useState } from 'react';
import { FileImage, FileText, Maximize2 } from 'lucide-react';
import type { KybMaterial } from '@lingshu/shared';
import { Button, DocumentPreview, Heading, Text, formatBytes } from '@lingshu/ui';
import { previewUploadedFile } from '../../api/file-api';
import { formatArchiveDateTime } from './kyb-flow';

/** 流水和当前档案共用材料清单；无关联材料时绝不借用最新单据的原件。 */
export function KybMaterials({ files = [] }: { files?: readonly KybMaterial[] }) {
  const [index, setIndex] = useState<number | null>(null);
  return (
    <section aria-label="认证附件" className="verify-materials">
      <div className="flex items-center gap-2">
        <Heading level={3} size="section">认证附件</Heading>
        <Text size="label" tone="muted">{files.length} 份</Text>
      </div>
      {!files.length && <Text as="p" tone="muted">本次记录暂无可预览的附件</Text>}
      <div className="verify-files">
        {files.map((file, i) => {
          const pdf = file.mimeType === 'application/pdf';
          const label = file.kind === 'license' ? '营业执照' : '补充材料';
          const Icon = pdf ? FileText : FileImage;
          return (
            <article className="verify-file" key={file.fileId + i}>
              <div className="flex items-center gap-2">
                <Icon className="size-5 shrink-0" aria-hidden="true" />
                <Text weight="semibold">{label}</Text>
                <Button variant="text" size="sm" className="ml-auto" onClick={() => setIndex(i)}
                  aria-label={`预览${label} ${file.name}`}>
                  <Maximize2 className="size-3.5" aria-hidden="true" />{pdf ? '预览 PDF' : '查看大图'}
                </Button>
              </div>
              <Text as="p" className="break-all">{file.name}</Text>
              <Text as="p" size="label" tone="muted">
                {file.mimeType.split('/').pop()?.toUpperCase()} · {formatBytes(file.sizeBytes)} · {formatArchiveDateTime(file.confirmedAt)}
              </Text>
            </article>
          );
        })}
      </div>
      {index !== null && <DocumentPreview files={files} index={index} resolveUrl={previewUploadedFile}
        onIndexChange={setIndex} onClose={() => setIndex(null)} />}
    </section>
  );
}
