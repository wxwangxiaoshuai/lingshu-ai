import { useMemo, useState } from 'react';
import { ChevronDown, Copy, Download } from 'lucide-react';
import type { DesktopReleaseArtifact, DesktopReleaseLatestDto } from '@lingshu/shared';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  InlineCallout,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import {
  detectPreferredDesktopTarget,
  formatInstallerSize,
  getDesktopInstallTrustHint,
  pickRecommendedArtifact,
  triggerDesktopDownload,
} from './desktop-release';

export interface DesktopDownloadActionProps {
  readonly release: DesktopReleaseLatestDto | null;
  readonly variant: 'toolbar' | 'inline-guide';
  readonly buttonVariant?: 'primary' | 'secondary';
}

/**
 * 畅营家桌面执行端原位下载引导组件：
 * - 自动识别当前操作系统并给出主下载入口
 * - 支持一键切换 macOS (Apple/Intel) / Windows (64 位) 及复制下载链接（适配跨电脑安装）
 * - 点击下载后原位展示简短首次打开信任指引，零原生控件、零色彩硬编码
 */
export function DesktopDownloadAction({
  release,
  variant,
  buttonVariant = 'secondary',
}: DesktopDownloadActionProps) {
  const preferredTarget = useMemo(() => detectPreferredDesktopTarget(), []);
  const artifacts = release?.manifest?.artifacts ?? [];
  const recommended = useMemo(
    () => pickRecommendedArtifact(release, preferredTarget),
    [release, preferredTarget],
  );
  const [downloadedArtifact, setDownloadedArtifact] = useState<DesktopReleaseArtifact | null>(null);

  const version = release?.manifest?.version;
  const available = Boolean(release?.available && recommended);

  function handleDownload(artifact: DesktopReleaseArtifact) {
    triggerDesktopDownload(artifact);
    setDownloadedArtifact(artifact);
    toast.success(`已开始下载畅营家桌面端${version ? ` v${version}` : ''}（${artifact.label}）`);
  }

  async function handleCopyLink(artifact: DesktopReleaseArtifact) {
    try {
      await navigator.clipboard.writeText(artifact.downloadUrl);
      toast.success(`已复制 ${artifact.label} 下载链接，可直接发到门店电脑打开`);
    } catch {
      toast.error('复制失败，请直接点击下载或手动重试');
    }
  }

  if (variant === 'inline-guide') {
    return (
      <Surface tone="subtle" radius="md" padding="sm" className="space-y-2 text-left">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <Text size="label" weight="medium" as="div">
              还没安装畅营家桌面端？
            </Text>
            <Text size="label" tone="muted" as="div">
              {available && recommended
                ? `最新版本 v${version} · 支持 macOS 与 Windows`
                : release?.unavailableReason ?? '安装包准备中，可联系客服获取安装文件'}
            </Text>
          </div>
          {available && recommended ? (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => handleDownload(recommended)}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                下载 {recommended.label}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label="选择其他系统安装包或复制下载链接"
                  >
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {artifacts.map((item) => {
                    const size = formatInstallerSize(item.sizeBytes);
                    return (
                      <DropdownMenuItem key={item.target} onSelect={() => handleDownload(item)}>
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {item.label}
                          {size ? ` · ${size}` : ''}
                        </span>
                      </DropdownMenuItem>
                    );
                  })}
                  <DropdownMenuItem onSelect={() => void handleCopyLink(recommended)}>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>复制当前系统下载链接</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : null}
        </div>
        {downloadedArtifact ? (
          <InlineCallout tone="info" aria-live="polite">
            <Text size="label">{getDesktopInstallTrustHint(downloadedArtifact.target)}</Text>
          </InlineCallout>
        ) : null}
      </Surface>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {available && recommended ? (
        <>
          <Button
            type="button"
            variant={buttonVariant}
            size="sm"
            onClick={() => handleDownload(recommended)}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            下载桌面端（{recommended.label}）
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-label="更多系统版本与复制下载链接"
              >
                其他系统
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {artifacts.map((item) => {
                const size = formatInstallerSize(item.sizeBytes);
                return (
                  <DropdownMenuItem key={item.target} onSelect={() => handleDownload(item)}>
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      下载 {item.label}
                      {size ? ` · ${size}` : ''}
                    </span>
                  </DropdownMenuItem>
                );
              })}
              {artifacts.map((item) => (
                <DropdownMenuItem key={`copy-${item.target}`} onSelect={() => void handleCopyLink(item)}>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>复制 {item.label} 链接</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : (
        <Button type="button" variant="secondary" size="sm" disabled>
          <Download className="h-4 w-4" aria-hidden="true" />
          安装包准备中
        </Button>
      )}
    </div>
  );
}
