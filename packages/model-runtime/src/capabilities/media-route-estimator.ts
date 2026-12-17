import {
  SYSTEM_ROUTING_PROFILE_KEYS,
  type ImageGenModelConfig,
  type TenantContext,
  type TtsModelConfig,
  type VideoGenModelConfig,
} from '@lingshu/shared';
import type { AsyncEngineDeps } from '../core/async-job-helpers.js';
import { resolveModalityCandidatePlan } from '../core/candidate-planner.js';
import {
  countTtsChars,
  resolveImageMultiplierBps,
  resolveVideoMultiplierBps,
  scaleUnitsByMultiplierBps,
  toTtsKiloCharUnits,
} from '../domain/media-metering.js';
import type { MediaRouteEstimateRequest, MediaRouteEstimateResult } from '../types.js';

const UNAVAILABLE_LABEL: Readonly<Record<MediaRouteEstimateRequest['mediaKind'], string>> = {
  image: '暂未配置图片生成模型',
  video: '暂未配置视频生成模型',
  speech: '暂未配置语音合成模型',
};

/**
 * 只读媒资路由与用量估价器（零 Hold、零外部请求）：
 * 复用 router.resolve 与 media-metering 换算公式，供 API /capabilities 自省与 open_media 动态余额预检共用。
 */
export function createMediaRouteEstimator(deps: AsyncEngineDeps) {
  return async function estimateMediaRoute(
    ctx: TenantContext,
    req: MediaRouteEstimateRequest,
  ): Promise<MediaRouteEstimateResult> {
    const profileKey =
      req.profileKey ??
      (req.mediaKind === 'image'
        ? SYSTEM_ROUTING_PROFILE_KEYS.MEDIA_IMAGE_GEN
        : req.mediaKind === 'video'
          ? SYSTEM_ROUTING_PROFILE_KEYS.MEDIA_VIDEO_GEN
          : SYSTEM_ROUTING_PROFILE_KEYS.SPEECH_TTS);
    const requiredCapability =
      req.mediaKind === 'image' ? 'image_gen' : req.mediaKind === 'video' ? 'video_gen' : 'tts';

    try {
      const snapshot = await deps.configCache.getSnapshot();
      const plan = await resolveModalityCandidatePlan({
        ctx,
        target: { mode: 'profile', profileKey },
        requiredCapability,
        forcePool: 'media_async',
        snapshot,
        circuitBreaker: deps.circuitBreaker,
      });
      const primary = plan.candidates[0];
      if (!primary) {
        return {
          available: false,
          unavailableReason: UNAVAILABLE_LABEL[req.mediaKind],
        };
      }

      const policy = await deps.billingPort.getActiveMeterPolicy(primary.modelKey);
      if (!policy.active) {
        return {
          available: false,
          unavailableReason: UNAVAILABLE_LABEL[req.mediaKind],
        };
      }

      let estimatedUnits = 1;
      if (req.mediaKind === 'image') {
        const cfg = primary.configJson as ImageGenModelConfig;
        const n = Math.max(1, Math.trunc(req.n ?? 1));
        const multiplierBps = resolveImageMultiplierBps(cfg, req.quality ?? 'standard');
        estimatedUnits = scaleUnitsByMultiplierBps(n, multiplierBps);
      } else if (req.mediaKind === 'video') {
        const cfg = primary.configJson as VideoGenModelConfig;
        const durationSeconds = req.durationSeconds ?? cfg.supportedDurations?.[0] ?? 5;
        const resolution = req.resolution ?? cfg.supportedResolutions?.[0] ?? '720p';
        const multiplierBps = resolveVideoMultiplierBps(cfg, resolution, req.generateAudio ?? false);
        estimatedUnits = scaleUnitsByMultiplierBps(durationSeconds, multiplierBps);
      } else {
        const cfg = primary.configJson as TtsModelConfig;
        const sampleText = req.text ?? 'a'.repeat(Math.max(1, req.textLength ?? 100));
        const billedChars = countTtsChars(sampleText, cfg.charCountMode);
        estimatedUnits = toTtsKiloCharUnits(billedChars);
      }

      return {
        available: true,
        modelKey: primary.modelKey,
        estimatedUnits,
        platformAbsorbed: policy.chargeStrategy === 'PLATFORM_ABSORBED',
      };
    } catch {
      return {
        available: false,
        unavailableReason: UNAVAILABLE_LABEL[req.mediaKind],
      };
    }
  };
}
