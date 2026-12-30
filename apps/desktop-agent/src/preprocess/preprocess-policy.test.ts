import { describe, expect, it } from 'vitest';
import {
  buildPreprocessCacheKey,
  classifyMimeToMediaType,
  computeSafeTrimSeconds,
  computeVideoBitratePlan,
  decideAfterVideoProbe,
  isAssetQuotaFull,
  isOriginalEligibleForDirectFallback,
  resolvePlanMediaLimits,
  rewriteProcessedFileMeta,
  routeCandidateBeforeProbe,
} from './preprocess-policy.js';

const MIB = 1024 * 1024;

describe('921 纯领域预处理策略（preprocess-policy）', () => {
  it('空间满最前置拦截判断准确', () => {
    expect(isAssetQuotaFull(undefined)).toBe(false);
    expect(isAssetQuotaFull({ usedBytes: 0, quotaBytes: 0 })).toBe(false);
    expect(isAssetQuotaFull({ usedBytes: 99, quotaBytes: 100 })).toBe(false);
    expect(isAssetQuotaFull({ usedBytes: 100, quotaBytes: 100 })).toBe(true);
    expect(isAssetQuotaFull({ usedBytes: 120, quotaBytes: 100 })).toBe(true);
  });

  it('复用 shared 套餐单文件上限真源（体验版 vs 付费版）', () => {
    expect(resolvePlanMediaLimits('VIDEO', 'TRIAL')).toEqual({ bytes: 100 * MIB, durationMs: 180_000 });
    expect(resolvePlanMediaLimits('VIDEO', 'GROWTH')).toEqual({ bytes: 200 * MIB, durationMs: 300_000 });
    expect(resolvePlanMediaLimits('IMAGE', 'TRIAL')).toEqual({ bytes: 20 * MIB, durationMs: null });
    expect(classifyMimeToMediaType('audio/mpeg')).toBe('AUDIO');
    expect(classifyMimeToMediaType('video/quicktime')).toBe('VIDEO');
    expect(classifyMimeToMediaType('image/heic')).toBe('IMAGE');
  });

  it('音频与小图直传不触发组件下载（AC-02），图片开关关闭时严禁静默压损（AC-03）', () => {
    const defaultPrefs = { compressVideo: true, compressImage: false };

    // 音频始终直传
    expect(
      routeCandidateBeforeProbe({ mimeType: 'audio/mpeg', sizeBytes: 40 * MIB, prefs: defaultPrefs, binReady: false }),
    ).toEqual({ kind: 'DIRECT_UPLOAD' });

    // 2 MB 普通 JPG 无论图片开关开/关均直传，不触发下载
    expect(
      routeCandidateBeforeProbe({ mimeType: 'image/jpeg', sizeBytes: 2 * MIB, prefs: defaultPrefs, binReady: false }),
    ).toEqual({ kind: 'DIRECT_UPLOAD' });
    expect(
      routeCandidateBeforeProbe({
        mimeType: 'image/jpeg',
        sizeBytes: 2 * MIB,
        prefs: { compressVideo: true, compressImage: true },
        binReady: false,
      }),
    ).toEqual({ kind: 'DIRECT_UPLOAD' });

    // 图片开关关闭：8 MB 原图直传；26 MB 超限图或 HEIC 进入待确认队列
    expect(
      routeCandidateBeforeProbe({ mimeType: 'image/jpeg', sizeBytes: 8 * MIB, prefs: defaultPrefs, binReady: false }),
    ).toEqual({ kind: 'DIRECT_UPLOAD' });
    expect(
      routeCandidateBeforeProbe({ mimeType: 'image/jpeg', sizeBytes: 26 * MIB, prefs: defaultPrefs, binReady: false }),
    ).toEqual({ kind: 'PENDING_IMAGE_DECISION', isHeic: false, isOversize: true });
    expect(
      routeCandidateBeforeProbe({ mimeType: 'image/heic', sizeBytes: 4 * MIB, prefs: defaultPrefs, binReady: false }),
    ).toEqual({ kind: 'PENDING_IMAGE_DECISION', isHeic: true, isOversize: false });

    // 图片开关开启：>5 MB 或 HEIC 进入压缩
    expect(
      routeCandidateBeforeProbe({
        mimeType: 'image/jpeg',
        sizeBytes: 8 * MIB,
        prefs: { compressVideo: true, compressImage: true },
        binReady: false,
      }),
    ).toEqual({ kind: 'COMPRESS_IMAGE' });
    expect(
      routeCandidateBeforeProbe({
        mimeType: 'image/heic',
        sizeBytes: 3 * MIB,
        prefs: { compressVideo: true, compressImage: true },
        binReady: false,
      }),
    ).toEqual({ kind: 'COMPRESS_IMAGE' });
  });

  it('视频探测前路由兼顾组件未安装零打扰与已安装全量超长拦截', () => {
    const onPrefs = { compressVideo: true, compressImage: false };
    const offPrefs = { compressVideo: false, compressImage: false };

    // 组件未安装：5 MB 小 mp4 直传；80 MB 或 .mov 触发探测
    expect(
      routeCandidateBeforeProbe({ mimeType: 'video/mp4', sizeBytes: 5 * MIB, prefs: onPrefs, binReady: false }),
    ).toEqual({ kind: 'DIRECT_UPLOAD' });
    expect(
      routeCandidateBeforeProbe({ mimeType: 'video/mp4', sizeBytes: 80 * MIB, prefs: onPrefs, binReady: false }),
    ).toEqual({ kind: 'PROBE_VIDEO', allowCompress: true });
    expect(
      routeCandidateBeforeProbe({ mimeType: 'video/quicktime', sizeBytes: 4 * MIB, prefs: onPrefs, binReady: false }),
    ).toEqual({ kind: 'PROBE_VIDEO', allowCompress: true });

    // 组件已安装且关闭压缩：仍对视频执行轻量探测防 80 MB 8 分钟超长漏检
    expect(
      routeCandidateBeforeProbe({ mimeType: 'video/mp4', sizeBytes: 80 * MIB, prefs: offPrefs, binReady: true }),
    ).toEqual({ kind: 'PROBE_VIDEO', allowCompress: false });

    // 组件未安装且关闭压缩：仅超套餐上限体积触发探测
    expect(
      routeCandidateBeforeProbe({
        mimeType: 'video/mp4',
        sizeBytes: 80 * MIB,
        prefs: offPrefs,
        planCode: 'TRIAL',
        binReady: false,
      }),
    ).toEqual({ kind: 'DIRECT_UPLOAD' });
    expect(
      routeCandidateBeforeProbe({
        mimeType: 'video/mp4',
        sizeBytes: 120 * MIB,
        prefs: offPrefs,
        planCode: 'TRIAL',
        binReady: false,
      }),
    ).toEqual({ kind: 'PROBE_VIDEO', allowCompress: false });
  });

  it('decideAfterVideoProbe 覆盖无效时长、超长挂起、压缩、截取与关闭压缩超限拒收', () => {
    // 无效时长
    expect(
      decideAfterVideoProbe({
        mimeType: 'video/mp4',
        sizeBytes: 50 * MIB,
        probe: { durationSec: 0, width: 1920, height: 1080, codecName: 'h264' },
        allowCompress: true,
        trimSeconds: null,
        planCode: 'GROWTH',
      }),
    ).toEqual({ kind: 'PROBE_INVALID' });

    // 超出付费版 5 分钟且未截取 → 无论开关开/关均挂起待确认
    expect(
      decideAfterVideoProbe({
        mimeType: 'video/mp4',
        sizeBytes: 80 * MIB,
        probe: { durationSec: 500, width: 1920, height: 1080, codecName: 'h264' },
        allowCompress: false,
        trimSeconds: null,
        planCode: 'GROWTH',
      }),
    ).toEqual({ kind: 'PENDING_OVERLENGTH', maxDurationSec: 300, maxMinutes: 5 });

    // 已授权截取 → 强制压缩
    expect(
      decideAfterVideoProbe({
        mimeType: 'video/mp4',
        sizeBytes: 80 * MIB,
        probe: { durationSec: 500, width: 1920, height: 1080, codecName: 'h264' },
        allowCompress: false,
        trimSeconds: 299.5,
        planCode: 'GROWTH',
      }),
    ).toEqual({ kind: 'COMPRESS_VIDEO' });

    // 开启压缩：4K / >30MB / .mov / hevc 触发压缩；15MB 1080p h264 mp4 直传
    expect(
      decideAfterVideoProbe({
        mimeType: 'video/mp4',
        sizeBytes: 15 * MIB,
        probe: { durationSec: 40, width: 3840, height: 2160, codecName: 'h264' },
        allowCompress: true,
        trimSeconds: null,
        planCode: 'GROWTH',
      }),
    ).toEqual({ kind: 'COMPRESS_VIDEO' });
    expect(
      decideAfterVideoProbe({
        mimeType: 'video/mp4',
        sizeBytes: 15 * MIB,
        probe: { durationSec: 40, width: 1920, height: 1080, codecName: 'h264' },
        allowCompress: true,
        trimSeconds: null,
        planCode: 'GROWTH',
      }),
    ).toEqual({ kind: 'DIRECT_UPLOAD' });

    // 关闭压缩但体积超限 → 拒收并提示开启压缩，不静默压损
    const rejected = decideAfterVideoProbe({
      mimeType: 'video/mp4',
      sizeBytes: 150 * MIB,
      probe: { durationSec: 90, width: 1920, height: 1080, codecName: 'h264' },
      allowCompress: false,
      trimSeconds: null,
      planCode: 'TRIAL',
    });
    expect(rejected.kind).toBe('REJECT_OVERSIZE_COMPRESS_DISABLED');
  });

  it('动态码率规划、格式改写、缓存键与安全截取时长计算正确', () => {
    const first = computeVideoBitratePlan({ durationSec: 180, maxBytes: 100 * MIB, attempt: 1 });
    const second = computeVideoBitratePlan({ durationSec: 180, maxBytes: 100 * MIB, attempt: 2 });
    expect(first.videoBitrateKbps).toBeGreaterThan(second.videoBitrateKbps);
    expect(first.videoBitrateKbps).toBeLessThanOrEqual(6000);
    expect(second.videoBitrateKbps).toBeGreaterThanOrEqual(400);

    expect(rewriteProcessedFileMeta('探店视频.MOV', 'VIDEO_MP4')).toEqual({
      fileName: '探店视频.mp4',
      mimeType: 'video/mp4',
    });
    expect(rewriteProcessedFileMeta('IMG_001.HEIC', 'IMAGE_JPEG')).toEqual({
      fileName: 'IMG_001.jpg',
      mimeType: 'image/jpeg',
    });
    expect(rewriteProcessedFileMeta('logo.png', 'IMAGE_PNG')).toEqual({
      fileName: 'logo.png',
      mimeType: 'image/png',
    });

    expect(buildPreprocessCacheKey('abc123', null)).toBe('abc123:v1:t0');
    expect(buildPreprocessCacheKey('abc123', 179.5)).toBe('abc123:v1:t1795');
    expect(computeSafeTrimSeconds(180_000)).toBe(179.5);
    expect(computeSafeTrimSeconds(300_000)).toBe(299.5);

    expect(
      isOriginalEligibleForDirectFallback({
        mimeType: 'video/mp4',
        sizeBytes: 60 * MIB,
        durationSec: 120,
        planCode: 'TRIAL',
      }),
    ).toBe(true);
    expect(
      isOriginalEligibleForDirectFallback({
        mimeType: 'video/mp4',
        sizeBytes: 120 * MIB,
        durationSec: 120,
        planCode: 'TRIAL',
      }),
    ).toBe(false);
  });
});
