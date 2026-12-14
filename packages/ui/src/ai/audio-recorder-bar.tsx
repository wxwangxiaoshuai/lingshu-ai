import { ArrowUp, Paperclip, Trash2 } from 'lucide-react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export interface AudioRecorderBarProps {
  /** 已录制秒数（等宽 tabular-nums 渲染为 mm:ss） */
  readonly elapsedSeconds: number;
  /** 最大允许秒数（最后 10 秒柔切暖橙语义色） */
  readonly maxSeconds: number;
  /** 剩余警戒秒数，默认 10 */
  readonly warningThresholdSeconds?: number;
  /** 上传提交中状态 */
  readonly uploading?: boolean;
  readonly onCancel: () => void;
  /** 停止录制并挂入草稿附件胶囊（支持试听与补充文字） */
  readonly onAttach: () => void;
  /** 停止录制、上传并直接发送（一步直发） */
  readonly onSend: () => void;
}

function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * 工作台输入区原位录音控制条（零紫色，严格遵循三层语义 Token 与 prefers-reduced-motion）：
 * 展示脉动录音指示点、等宽计时器、到限前暖橙预警与「取消 / 挂入草稿 / 发送语音」三操作。
 */
export function AudioRecorderBar({
  elapsedSeconds,
  maxSeconds,
  warningThresholdSeconds = 10,
  uploading = false,
  onCancel,
  onAttach,
  onSend,
}: AudioRecorderBarProps) {
  const remaining = Math.max(0, maxSeconds - elapsedSeconds);
  const isNearLimit = !uploading && remaining <= warningThresholdSeconds;

  return (
    <div
      role="region"
      aria-label="语音录制控制条"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-subtle px-3.5 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            'size-2.5 shrink-0 rounded-full',
            uploading ? 'bg-brand motion-safe:animate-pulse' : 'bg-danger motion-safe:animate-pulse',
          )}
        />
        <span aria-live="polite" className="text-body font-medium text-content">
          {uploading ? '正在上传语音…' : isNearLimit ? '即将达到时长上限' : '正在录音'}
        </span>
        <span
          role="timer"
          aria-live="off"
          className={cn(
            'num text-label font-medium',
            isNearLimit ? 'text-warning' : 'text-content-muted',
          )}
        >
          {formatDuration(elapsedSeconds)} / {formatDuration(maxSeconds)}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={uploading}
          onClick={onCancel}
          aria-label="取消录音"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          取消
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={uploading}
          onClick={onAttach}
          aria-label="挂入草稿附件"
        >
          <Paperclip className="size-3.5" aria-hidden="true" />
          挂入草稿
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={uploading}
          disabled={uploading}
          onClick={onSend}
          aria-label="发送语音"
        >
          <ArrowUp className="size-3.5" aria-hidden="true" />
          发送语音
        </Button>
      </div>
    </div>
  );
}
