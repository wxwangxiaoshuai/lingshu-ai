import {
  A2UI_PROTOCOL_VERSION,
  SurfaceIdSchema,
  type A2UIV1Message,
  type MediaGenerationCardProps,
  type OpenMediaKind,
} from '@lingshu/shared';

const MEDIA_ETA_BY_KIND: Readonly<Record<OpenMediaKind, string>> = {
  image: '预计约 15-30 秒',
  video: '预计约 1-3 分钟',
  speech: '预计约 10-20 秒',
};

function makeMediaSurfaceId(anchor: string): ReturnType<typeof SurfaceIdSchema.parse> {
  const safe = anchor.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'media';
  return SurfaceIdSchema.parse(`sfc_media_${safe}`);
}

/** 构造余额不足受信任卡片（与 ToolPlane 既有 credit_insufficient 契约一致） */
export function buildMediaCreditInsufficientCard(
  requiredPoints: number,
  availablePoints: number,
): A2UIV1Message {
  const surfaceId = SurfaceIdSchema.parse(`sfc_credit_${Date.now().toString(36)}`);
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId,
      rootComponentId: 'credit_insufficient_root',
      components: [
        {
          id: 'credit_insufficient_root',
          component: 'credit_insufficient',
          props: {
            requiredPoints,
            availablePoints,
            suggestedSkuCode: 'CREDIT_PACK_100',
          },
        },
      ],
    },
  };
}

/** 构造 L1 媒资派发中（GENERATING）受信任卡片（或 L2 无 approvalId 时的兜底卡） */
export function buildMediaGeneratingCard(input: {
  readonly executionId: string;
  readonly mediaKind: OpenMediaKind;
  readonly promptSummary: string;
  readonly aspectRatio?: '1:1' | '3:4' | '4:3' | '9:16' | '16:9';
  readonly durationSeconds?: number;
  readonly resolution?: '480p' | '720p' | '1080p';
  readonly estimatedPoints?: number;
}): A2UIV1Message {
  const props: MediaGenerationCardProps = {
    mediaKind: input.mediaKind,
    status: 'GENERATING',
    executionId: input.executionId,
    promptSummary: input.promptSummary.slice(0, 500),
    ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
    ...(input.durationSeconds ? { durationSeconds: input.durationSeconds } : {}),
    ...(input.resolution ? { resolution: input.resolution } : {}),
    ...(input.estimatedPoints !== undefined ? { estimatedPoints: input.estimatedPoints } : {}),
    etaText: MEDIA_ETA_BY_KIND[input.mediaKind],
    compliancePassed: true,
  };
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: makeMediaSurfaceId(input.executionId),
      rootComponentId: `media_${input.executionId}`,
      components: [
        {
          id: `media_${input.executionId}`,
          component: 'media_generation',
          props,
        },
      ],
    },
  };
}

/** 构造 L2 生视频待确认（AWAITING_CONFIRM）受信任卡片（固定 surfaceId = sfc_media_<approvalId>） */
export function buildMediaConfirmCard(input: {
  readonly approvalId: string;
  readonly mediaKind: OpenMediaKind;
  readonly promptSummary: string;
  readonly aspectRatio?: '1:1' | '3:4' | '4:3' | '9:16' | '16:9';
  readonly durationSeconds?: number;
  readonly resolution?: '480p' | '720p' | '1080p';
  readonly estimatedPoints?: number;
}): A2UIV1Message {
  const props: MediaGenerationCardProps = {
    mediaKind: input.mediaKind,
    status: 'AWAITING_CONFIRM',
    approvalId: input.approvalId,
    promptSummary: input.promptSummary.slice(0, 500),
    ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
    ...(input.durationSeconds ? { durationSeconds: input.durationSeconds } : {}),
    ...(input.resolution ? { resolution: input.resolution } : {}),
    ...(input.estimatedPoints !== undefined ? { estimatedPoints: input.estimatedPoints } : {}),
    etaText: MEDIA_ETA_BY_KIND[input.mediaKind],
    compliancePassed: true,
    canDecide: true,
  };
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: makeMediaSurfaceId(input.approvalId),
      rootComponentId: `media_${input.approvalId}`,
      components: [
        {
          id: `media_${input.approvalId}`,
          component: 'media_generation',
          props,
        },
      ],
    },
  };
}
