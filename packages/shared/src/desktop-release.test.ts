import { describe, expect, it } from 'vitest';
import {
  DESKTOP_RELEASE_TARGET_LABELS,
  DesktopReleaseLatestDtoSchema,
  DesktopReleaseManifestSchema,
  RedisKeys,
} from './index.js';

describe('DesktopReleaseManifestSchema', () => {
  const validSha = 'a'.repeat(64);

  it('校验合法的多平台发布清单并通过', () => {
    const parsed = DesktopReleaseManifestSchema.parse({
      version: '0.1.0',
      publishedAt: '2026-12-30T12:00:00.000Z',
      releaseNotes: '首个种子商家内测版本',
      artifacts: [
        {
          target: 'macos-arm64',
          label: DESKTOP_RELEASE_TARGET_LABELS['macos-arm64'],
          fileName: 'ChangYingJia-0.1.0-arm64.dmg',
          downloadUrl: 'https://cdn.cyjhub.com/desktop-releases/v0.1.0/ChangYingJia-0.1.0-arm64.dmg',
          sizeBytes: 104_857_600,
          sha256: validSha,
        },
        {
          target: 'windows-x64',
          label: DESKTOP_RELEASE_TARGET_LABELS['windows-x64'],
          fileName: 'ChangYingJia-0.1.0-x64.exe',
          downloadUrl: 'https://cdn.cyjhub.com/desktop-releases/v0.1.0/ChangYingJia-0.1.0-x64.exe',
          sizeBytes: 98_566_144,
          sha256: validSha,
        },
      ],
    });
    expect(parsed.artifacts).toHaveLength(2);
  });

  it('拒绝非法 SHA-256 与空产物清单', () => {
    expect(() =>
      DesktopReleaseManifestSchema.parse({
        version: '0.1.0',
        publishedAt: '2026-12-30T12:00:00.000Z',
        artifacts: [],
      }),
    ).toThrow();

    expect(() =>
      DesktopReleaseManifestSchema.parse({
        version: '0.1.0',
        publishedAt: '2026-12-30T12:00:00.000Z',
        artifacts: [
          {
            target: 'macos-arm64',
            label: 'macOS',
            fileName: 'a.dmg',
            downloadUrl: 'https://cdn.cyjhub.com/a.dmg',
            sizeBytes: 1024,
            sha256: 'not-a-valid-sha256',
          },
        ],
      }),
    ).toThrow();
  });

  it('支持降级不可用 DTO 与平台级 RedisKey', () => {
    const dto = DesktopReleaseLatestDtoSchema.parse({
      available: false,
      baseUrl: 'https://cdn.cyjhub.com/desktop-releases',
      manifest: null,
      unavailableReason: '安装包准备中',
    });
    expect(dto.available).toBe(false);
    expect(RedisKeys.desktopReleaseLatest()).toBe('ls:platform:desktop:release:latest');
  });
});
