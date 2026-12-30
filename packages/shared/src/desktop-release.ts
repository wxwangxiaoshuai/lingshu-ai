import { z } from 'zod';

/** 桌面执行端安装包目标平台与芯片架构枚举（SSOT） */
export const DesktopReleaseTargetSchema = z.enum(['macos-arm64', 'macos-x64', 'windows-x64']);
export type DesktopReleaseTarget = z.infer<typeof DesktopReleaseTargetSchema>;

/** 单个平台安装包元数据（附带字节数与 SHA-256 校验和，供展示与后续自动更新复用） */
export const DesktopReleaseArtifactSchema = z.object({
  target: DesktopReleaseTargetSchema,
  label: z.string().trim().min(1).max(60),
  fileName: z.string().trim().min(1).max(160),
  downloadUrl: z.string().trim().url(),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i, 'SHA-256 校验和必须为 64 位十六进制字符'),
});
export type DesktopReleaseArtifact = z.infer<typeof DesktopReleaseArtifactSchema>;

/** 托管于 COS/CDN 的 latest.json 权威发布清单契约 */
export const DesktopReleaseManifestSchema = z.object({
  version: z.string().trim().min(1).max(32),
  publishedAt: z.string().datetime(),
  releaseNotes: z.string().trim().max(500).optional(),
  artifacts: z.array(DesktopReleaseArtifactSchema).min(1).max(6),
});
export type DesktopReleaseManifest = z.infer<typeof DesktopReleaseManifestSchema>;

/** 后端对外返回的桌面端最新版本查询响应 DTO */
export const DesktopReleaseLatestDtoSchema = z.object({
  available: z.boolean(),
  baseUrl: z.string().trim().url(),
  manifest: DesktopReleaseManifestSchema.nullable(),
  unavailableReason: z.string().trim().max(200).optional(),
});
export type DesktopReleaseLatestDto = z.infer<typeof DesktopReleaseLatestDtoSchema>;

/** 各目标平台人类可读默认标签映射 */
export const DESKTOP_RELEASE_TARGET_LABELS: Readonly<Record<DesktopReleaseTarget, string>> = {
  'macos-arm64': 'macOS（Apple 芯片）',
  'macos-x64': 'macOS（Intel 芯片）',
  'windows-x64': 'Windows（64 位）',
};
