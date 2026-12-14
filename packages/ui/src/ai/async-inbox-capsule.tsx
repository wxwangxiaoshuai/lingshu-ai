import { Inbox } from 'lucide-react';
import { Button } from '../button.js';

export interface AsyncInboxCapsuleProps {
  readonly count: number;
  readonly onPreview: () => void;
}

/** 工作台输入区上方单行异步协同收件箱轻胶囊（COPY-03，零打断提示） */
export function AsyncInboxCapsule({ count, onPreview }: AsyncInboxCapsuleProps) {
  if (count <= 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle px-3 py-1.5"
    >
      <div className="flex items-center gap-2 text-label text-content-secondary tabular-nums">
        <Inbox className="h-4 w-4 text-brand shrink-0" aria-hidden="true" />
        <span>后台协同已完成 {count} 项任务，待当前对话空闲后自动汇总</span>
      </div>
      <Button variant="ghost" size="sm" onClick={onPreview}>
        查看摘要
      </Button>
    </div>
  );
}
