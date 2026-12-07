import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { parseModelConfigByType, type ImageGenModelConfig, type VideoGenModelConfig } from '@lingshu/shared';
import {
  countTtsChars,
  resolveImageMultiplierBps,
  resolveVideoMultiplierBps,
  scaleUnitsByMultiplierBps,
  toAsrBilledSeconds,
  toTtsKiloCharUnits,
} from './media-metering.js';
import {
  assertSafeRemoteMediaUrl,
  createByteLimitTransform,
  isPrivateOrReservedIp,
} from './ssrf-guard.js';
import { MODEL_PRESET_SPECS, resolveModelPresetConfig } from '../protocols/model-preset-specs.js';

describe('T3: 规格倍率换算与 TTS 双口径计数 (AC-04)', () => {
  it('视频 5 秒 1080P 原生有声按 27000 bps 精确换算等效 14 秒且无浮点误差', () => {
    const cfg = parseModelConfigByType('video_gen', {
      supportedResolutions: ['720p', '1080p'],
      supportedDurations: [5, 10],
      resolutionMultipliers: { '720p': 10_000, '1080p': 18_000 },
      audioMultiplier: 15_000,
    }) as VideoGenModelConfig;

    const bps = resolveVideoMultiplierBps(cfg, '1080p', true);
    expect(bps).toBe(27_000);
    expect(scaleUnitsByMultiplierBps(5, bps)).toBe(14);
    expect(scaleUnitsByMultiplierBps(0, bps)).toBe(3); // rawUnits 至少保底 1 -> ceil(27000/10000)=3
  });

  it('图像画质倍率与缺省回退正确', () => {
    const cfg = parseModelConfigByType('image_gen', {
      qualityMultipliers: { standard: 10_000, hd: 15_000 },
    }) as ImageGenModelConfig;
    expect(resolveImageMultiplierBps(cfg, 'standard')).toBe(10_000);
    expect(resolveImageMultiplierBps(cfg, 'hd')).toBe(15_000);
    expect(resolveImageMultiplierBps(cfg, 'ultra')).toBe(10_000);
  });

  it('TTS 双模式精确计数（含 SSML 剔除与千字符向上取整）', () => {
    expect(countTtsChars('你好AI', 'cjk_double')).toBe(6);
    expect(countTtsChars('你好AI', 'unicode')).toBe(4);
    expect(countTtsChars('<speak>你好<break time="500ms"/>AI</speak>', 'cjk_double')).toBe(6);
    expect(toTtsKiloCharUnits(6)).toBe(1);
    expect(toTtsKiloCharUnits(1001)).toBe(2);
    expect(toAsrBilledSeconds(15_200)).toBe(16);
  });
});

describe('T3: SSRF 防护与字节上限流守卫 (AC-06 / NFR-03)', () => {
  it('阻断全部 IPv4/IPv6 私网、回环、元数据与 IPv6 方括号地址', async () => {
    const blockedIps = [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      '[::1]',
      '::ffff:127.0.0.1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'fe81::abcd',
      'febf::1',
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} blocked`).toBe(true);
    }
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIp('203.0.113.10')).toBe(false);

    await expect(assertSafeRemoteMediaUrl('http://127.0.0.1/evil.png', { allowHttpForLocalMock: true })).rejects.toMatchObject({
      code: 'MODEL_MEDIA_TRANSFER_FAILED',
    });
    await expect(assertSafeRemoteMediaUrl('https://[::1]/evil.png')).rejects.toMatchObject({
      code: 'MODEL_MEDIA_TRANSFER_FAILED',
    });
    await expect(assertSafeRemoteMediaUrl('file:///etc/passwd')).rejects.toMatchObject({
      code: 'MODEL_MEDIA_TRANSFER_FAILED',
    });
  });

  it('createByteLimitTransform 超出上限立即报错中断', async () => {
    const { stream, getBytesRead } = createByteLimitTransform(10);
    const source = Readable.from([Buffer.alloc(6), Buffer.alloc(6)]);
    source.pipe(stream);
    await expect(
      new Promise<void>((resolve, reject) => {
        stream.on('data', () => undefined);
        stream.on('end', resolve);
        stream.on('error', reject);
      }),
    ).rejects.toMatchObject({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 413 });
    expect(getBytesRead()).toBe(12);
  });
});

describe('T3: 19 组内置模型规格与音色预设 (FR-09 / AC-10)', () => {
  it('包含 19 组预设并能正确命中主流模型前缀', () => {
    expect(MODEL_PRESET_SPECS).toHaveLength(19);

    const wan27 = resolveModelPresetConfig('video_gen', 'dashscope_video_async', 'wan2.7-i2v');
    expect(wan27.matchedPresetId).toBe('vid:bailian_wan_pro');
    expect((wan27.config as VideoGenModelConfig).supportsAudio).toBe(true);

    const cog3 = resolveModelPresetConfig('video_gen', 'zhipu_video_async', 'cogvideox-3');
    expect(cog3.matchedPresetId).toBe('vid:zhipu_cogvideox3');
    expect((cog3.config as VideoGenModelConfig).supportsAudio).toBe(false);

    const qwenTts = resolveModelPresetConfig('tts', 'dashscope_tts', 'qwen3-tts-flash');
    expect(qwenTts.matchedPresetId).toBe('tts:bailian_qwen_tts');

    const fallback = resolveModelPresetConfig('image_gen', 'image_openai', 'unknown-custom-img');
    expect(fallback.matchedPresetId).toBeNull();
  });
});
