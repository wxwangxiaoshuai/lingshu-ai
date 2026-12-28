import { useState } from 'react';
import { Button } from '../button.js';
import { Modal } from '../dialog.js';

export function StoryboardPreview({ thumbs }: { readonly thumbs: readonly string[] }) {
  const [index, setIndex] = useState<number | null>(null);
  const selected = index === null ? undefined : thumbs[index];
  return (
    <div className="a2ui-shot-grid">
      {thumbs.map((thumb, i) => (
        <Button key={i} variant="ghost" className="h-auto overflow-hidden p-0"
          aria-label={`预览分镜 ${i + 1}`} onClick={() => setIndex(i)}>
          <img src={thumb} alt="" width={120} height={90} className="aspect-[4/3] w-full rounded-md object-cover" />
        </Button>
      ))}
      <Modal open={Boolean(selected)} onOpenChange={open => { if (!open) setIndex(null); }}
        title={`分镜 ${(index ?? 0) + 1} / ${thumbs.length}`}>
        {selected && <img src={selected} alt="分镜预览" width={640} height={480}
          className="max-h-[60vh] w-full rounded-md object-contain" />}
      </Modal>
    </div>
  );
}
