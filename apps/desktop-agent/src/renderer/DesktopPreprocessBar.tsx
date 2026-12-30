import type { DesktopPreprocessBinStatus, PreprocessPreferences } from '@lingshu/shared';
import { Button, Surface, Switch, Tag, Text } from '@lingshu/ui';
import { formatBytes } from './DesktopSyncQueuePane.js';

export interface DesktopPreprocessBarProps {
  readonly prefs: PreprocessPreferences;
  readonly totalSavedBytes: number;
  readonly binStatus?: {
    readonly status: DesktopPreprocessBinStatus;
    readonly percent?: number;
    readonly errorZh?: string;
  };
  readonly busy: boolean;
  readonly onChangePrefs: (patch: Partial<PreprocessPreferences>) => void;
  readonly onRetryBin: () => void;
}

function renderBinStatus(
  binStatus: DesktopPreprocessBarProps['binStatus'],
  busy: boolean,
  onRetryBin: () => void,
) {
  const status = binStatus?.status ?? 'NOT_INSTALLED';
  if (status === 'READY') {
    return <Tag tone="green" className="shrink-0">组件已就绪</Tag>;
  }
  if (status === 'DOWNLOADING') {
    const pct = binStatus?.percent ?? 0;
    return (
      <Text size="label" tone="brand" className="shrink-0 tabular-nums" role="status" aria-live="polite">
        准备中 {pct}%
      </Text>
    );
  }
  if (status === 'ERROR') {
    return (
      <div className="flex shrink-0 items-center gap-1.5" role="status" aria-live="polite">
        <Tag tone="orange">组件准备失败</Tag>
        <Button size="sm" variant="text" disabled={busy} onClick={onRetryBin}>
          重试
        </Button>
      </div>
    );
  }
  return <Text size="label" tone="subtle" className="shrink-0">按需自动准备</Text>;
}

/**
 * 921 精简预处理设置条（UI-01）：
 * 位于拖放投递区下方、同步文件夹上方；仅暴露视频/图片两枚开关与组件状态/累计省空间，零专业编码参数。
 */
export function DesktopPreprocessBar({
  prefs,
  totalSavedBytes,
  binStatus,
  busy,
  onChangePrefs,
  onRetryBin,
}: DesktopPreprocessBarProps) {
  return (
    <Surface
      as="section"
      aria-label="本机压缩设置"
      border="hairline"
      radius="lg"
      padding="sm"
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex flex-wrap items-center gap-4">
        <Switch
          checked={prefs.compressVideo}
          disabled={busy}
          label={<Text size="label" weight="medium">大视频自动高清压缩</Text>}
          aria-label="大视频自动高清压缩"
          onCheckedChange={(checked) => onChangePrefs({ compressVideo: checked })}
        />
        <Switch
          checked={prefs.compressImage}
          disabled={busy}
          label={<Text size="label" weight="medium">高清大图自动压缩</Text>}
          aria-label="高清大图自动压缩"
          onCheckedChange={(checked) => onChangePrefs({ compressImage: checked })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        {totalSavedBytes > 0 && (
          <Text size="label" tone="muted" className="shrink-0 tabular-nums">
            已省 {formatBytes(totalSavedBytes)}
          </Text>
        )}
        {renderBinStatus(binStatus, busy, onRetryBin)}
      </div>
    </Surface>
  );
}
