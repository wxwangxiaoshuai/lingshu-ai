import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';

type NotificationProps = {
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  id?: string;
};

const duration = 6000;

function NotificationCard({ title, description, action, toastId }: NotificationProps & { toastId: string | number }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(duration);

  useEffect(() => {
    // 键盘操作与悬停都暂停同一个计时，离开后继续剩余时间。
    if (hovered || focused) return;
    const start = performance.now();
    const timer = globalThis.setTimeout(() => toast.dismiss(toastId), remaining.current);
    return () => {
      globalThis.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [focused, hovered, toastId]);

  return (
    <div
      className="flex w-full items-start gap-3 rounded-lg border border-hairline bg-surface p-4 text-content shadow-overlay"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-body font-semibold text-content">{title}</p>
        {description && <p className="text-label text-content-muted">{description}</p>}
        {action && (
          <button
            type="button"
            className="mt-1 inline-flex rounded-sm text-label font-medium text-brand hover:text-brand-action hover:underline"
            onClick={() => {
              action.onClick();
              toast.dismiss(toastId);
            }}
          >
            {action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
        aria-label="关闭通知"
        onClick={() => toast.dismiss(toastId)}
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}

export function Notification(props: NotificationProps) {
  return toast.custom((toastId) => <NotificationCard {...props} toastId={toastId} />, {
    toasterId: 'notification',
    id: props.id,
    duration: Infinity,
    dismissible: false,
  });
}
