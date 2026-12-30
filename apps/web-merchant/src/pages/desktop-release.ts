import type {
  DesktopReleaseArtifact,
  DesktopReleaseLatestDto,
  DesktopReleaseTarget,
} from '@lingshu/shared';

/** 根据浏览器 UA/平台信息推断推荐的桌面端安装包架构，识别失败时默认推荐 macOS Apple 芯片 */
export function detectPreferredDesktopTarget(
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  platform: string = typeof navigator !== 'undefined' ? navigator.platform : '',
): DesktopReleaseTarget {
  const ua = `${userAgent} ${platform}`.toLowerCase();
  if (ua.includes('win')) {
    return 'windows-x64';
  }
  if (ua.includes('mac')) {
    // 现代 macOS 浏览器多数会隐藏芯片型号，默认优先推荐 Apple 芯片（可在下拉中切换 Intel 版）
    return 'macos-arm64';
  }
  return 'macos-arm64';
}

/** 从发布清单中挑选与当前系统最匹配的安装包；若未匹配则回退第一项 */
export function pickRecommendedArtifact(
  release: DesktopReleaseLatestDto | null,
  preferredTarget: DesktopReleaseTarget,
): DesktopReleaseArtifact | null {
  const artifacts = release?.manifest?.artifacts;
  if (!artifacts || artifacts.length === 0) return null;
  return artifacts.find((item) => item.target === preferredTarget) ?? artifacts[0] ?? null;
}

/** 格式化安装包文件大小（如 98.4 MB） */
export function formatInstallerSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '';
  const mb = sizeBytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
}

/** 内测未签名安装包首次打开的简短信任指引，避免商家误判为拦截故障 */
export function getDesktopInstallTrustHint(target: DesktopReleaseTarget): string {
  if (target === 'windows-x64') {
    return '首次安装若弹出 Windows 防护提示，请点击「更多信息」→「仍要运行」即可完成安装。';
  }
  return '首次打开若 macOS 提示「无法验证开发者」，请在应用中右键点击「打开」或在「系统设置 → 隐私与安全性」中点击「仍要打开」。';
}

/** 触发浏览器原生下载而不跳转离开当前页面 */
export function triggerDesktopDownload(artifact: DesktopReleaseArtifact): void {
  const link = document.createElement('a');
  link.href = artifact.downloadUrl;
  link.download = artifact.fileName;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
