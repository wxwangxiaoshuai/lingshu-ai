import { createHash } from 'node:crypto';
import type { DesktopSlotId, ViralDraftSections, ViralPlatform, ViralStoryboardSegment, ViralVideoPack } from '@lingshu/shared';

function sha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** 内容层快照哈希：锁定草稿全部实质内容字段 */
export function computeContentSnapshotHash(input: {
  readonly title: string;
  readonly bodyText: string;
  readonly sections: ViralDraftSections;
  readonly hashtags: readonly string[];
  readonly storyboard: readonly ViralStoryboardSegment[];
  readonly videoPack: Partial<ViralVideoPack>;
}): string {
  return sha256(
    JSON.stringify({
      title: input.title,
      bodyText: input.bodyText,
      sections: input.sections,
      hashtags: input.hashtags,
      storyboard: input.storyboard.map((s) => ({
        segmentId: s.segmentId,
        order: s.order,
        assetId: s.assetId ?? null,
        spokenText: s.spokenText,
        aiHookEnabled: Boolean(s.aiHookEnabled),
      })),
      videoPack: {
        lightVideoPath: input.videoPack.lightVideoPath ?? null,
        voiceId: input.videoPack.voiceId ?? null,
        bgmId: input.videoPack.bgmId ?? null,
        subtitleStyle: input.videoPack.subtitleStyle ?? null,
      },
    }),
  );
}

/** 目标层快照哈希：在内容哈希之上叠加平台、账号槽位与预约排期，支持一稿多账号矩阵发布（D4） */
export function computeTargetSnapshotHash(input: {
  readonly contentSnapshotHash: string;
  readonly platform: ViralPlatform;
  readonly accountSlotId: DesktopSlotId;
  readonly scheduledAt: Date | null;
}): string {
  return sha256(
    `${input.contentSnapshotHash}|${input.platform}|${input.accountSlotId}|${input.scheduledAt?.toISOString() ?? 'NOW'}`,
  );
}

/** 分镜口播音轨缓存键哈希（规范化文本 + 音色） */
export function computeAudioTrackHash(spokenText: string, voiceId: string): string {
  const normalized = spokenText.trim().replace(/\s+/g, ' ');
  return sha256(`${normalized}|${voiceId.trim()}`);
}
