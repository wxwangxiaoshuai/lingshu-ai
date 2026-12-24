import { useId, useState, type ReactNode } from 'react';
import { Button } from '../button.js';

export interface ViralReviewNoteProps {
  readonly title: string;
  readonly children: ReactNode;
}

/** 统计口径：原型同款 13px 文字展开，避免整块折叠卡片把字阶撑大 */
export function ViralReviewNote({ title, children }: ViralReviewNoteProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="text"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="h-auto justify-start px-0 text-auth-note font-normal text-brand-hover"
      >
        {title}
      </Button>
      <div id={panelId} hidden={!open} className="text-auth-note leading-relaxed text-content-muted">
        {open ? children : null}
      </div>
    </div>
  );
}
