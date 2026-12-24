import { useState } from 'react';
import { Button, Modal, toast } from '@lingshu/ui';
import type { GeoAnchorPageItemDto as Page } from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';
import { anchorPayload, initialAnchorDraft as initial, type GeoAnchorDraft as Draft } from './geo-anchor-model';

export function GeoPreview({
  page,
  draft = initial(page),
  template = page.templateCode,
}: {
  page: Page;
  draft?: Draft;
  template?: string;
}) {
  const [html, set] = useState('');
  return (
    <>
      <Button
        variant="text"
        onClick={() =>
          void geoApi.preview(anchorPayload(page, draft, template)).then((r) => set(r.data)).catch((e) => toast.error(e.message))
        }
      >
        预览官方名片
      </Button>
      <Modal open={!!html} size="xl" title="访客视角 · 预览不收集线索" onOpenChange={() => set('')}>
        <iframe sandbox="" title="官方品牌名片预览" className="h-96 w-full" srcDoc={html} />
      </Modal>
    </>
  );
}
