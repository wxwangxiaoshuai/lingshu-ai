import { describe, expect, it } from 'vitest';
import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  inferModalityFromMime,
  resolveEffectiveEnableThinking,
  toAgentCapabilitiesDto,
  validateAttachmentAgainstCapabilities,
  type EffectiveCapabilities,
} from './multimodal-capabilities.js';

function makeEffective(): EffectiveCapabilities {
  return {
    profileKey: 'llm_chat_default',
    policyFingerprint: 'abc123def456',
    thinkingPolicy: 'user_controlled',
    thinkingControl: 'TOGGLEABLE',
    defaultThinkingEnabled: false,
    effectiveContextWindowTokens: 128_000,
    maxAttachmentsPerMessage: CHAT_ATTACHMENT_MODALITY_DEFAULTS.maxAttachmentsPerMessage,
    modalities: {
      image: {
        status: 'NATIVE',
        allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.allowedMimeTypes,
        maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.maxSizeBytes,
      },
      audio: {
        status: 'BRIDGE',
        bridgeProfileKey: 'asr_default',
        bridgeStrategyVersion: 'v1234567890ab',
        allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.allowedMimeTypes,
        maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxSizeBytes,
        maxDurationSeconds: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxDurationSeconds,
      },
      video: {
        status: 'OFF',
        allowedMimeTypes: [],
        maxSizeBytes: 0,
      },
      document: {
        status: 'DEGRADED',
        allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
        maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
        degradedReason: '文档识别暂时繁忙，请稍后再试',
      },
    },
  };
}

describe('multimodal-capabilities', () => {
  it('toAgentCapabilitiesDto 严格剥离所有内部路由与策略字段', () => {
    const dto = toAgentCapabilitiesDto('orchestrator', makeEffective());
    const serialized = JSON.stringify(dto);
    expect(dto.agentCode).toBe('orchestrator');
    expect(dto.thinkingControl).toBe('TOGGLEABLE');
    expect(dto.modalities.audio.status).toBe('BRIDGE');
    expect(dto.modalities.document.degradedReason).toBe('文档识别暂时繁忙，请稍后再试');
    expect(serialized).not.toContain('llm_chat_default');
    expect(serialized).not.toContain('asr_default');
    expect(serialized).not.toContain('v1234567890ab');
    expect(serialized).not.toContain('profileKey');
    expect(serialized).not.toContain('bridgeProfileKey');
    expect(serialized).not.toContain('effectiveContextWindowTokens');
  });

  it('inferModalityFromMime 支持去除 codecs 参数并正确归类', () => {
    expect(inferModalityFromMime('audio/webm;codecs=opus')).toBe('audio');
    expect(inferModalityFromMime('image/PNG')).toBe('image');
    expect(inferModalityFromMime('video/quicktime')).toBe('video');
    expect(inferModalityFromMime('application/pdf')).toBe('document');
    expect(inferModalityFromMime('application/x-unknown')).toBeNull();
  });

  it('resolveEffectiveEnableThinking 正确归一化三档思考策略', () => {
    expect(resolveEffectiveEnableThinking('off', 'DEEP')).toBe(false);
    expect(resolveEffectiveEnableThinking('always_on', 'AUTO')).toBe(true);
    expect(resolveEffectiveEnableThinking('always_on', undefined)).toBe(true);
    expect(resolveEffectiveEnableThinking('user_controlled', 'DEEP')).toBe(true);
    expect(resolveEffectiveEnableThinking('user_controlled', 'AUTO')).toBe(false);
    expect(resolveEffectiveEnableThinking('user_controlled', undefined)).toBe(false);
  });

  it('validateAttachmentAgainstCapabilities 覆盖 OFF / DEGRADED / MIME / 大小 / 时长', () => {
    const dto = toAgentCapabilitiesDto('orchestrator', makeEffective());

    expect(
      validateAttachmentAgainstCapabilities(
        { fileName: 'voice.webm', mimeType: 'audio/webm;codecs=opus', sizeBytes: 1024, durationSeconds: 45 },
        dto,
      ),
    ).toEqual({ ok: true, modality: 'audio' });

    expect(
      validateAttachmentAgainstCapabilities(
        { fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 1024 },
        dto,
      ),
    ).toEqual({ ok: false, reason: '当前数字员工暂不支持上传视频文件' });

    expect(
      validateAttachmentAgainstCapabilities(
        { fileName: 'contract.pdf', mimeType: 'application/pdf', sizeBytes: 1024 },
        dto,
      ),
    ).toEqual({ ok: false, reason: '文档识别暂时繁忙，请稍后再试' });

    expect(
      validateAttachmentAgainstCapabilities(
        { fileName: 'long.mp3', mimeType: 'audio/mpeg', sizeBytes: 1024, durationSeconds: 301 },
        dto,
      ),
    ).toEqual({ ok: false, reason: '音频「long.mp3」超过 5 分钟时长限制' });

    expect(
      validateAttachmentAgainstCapabilities(
        { fileName: 'huge.png', mimeType: 'image/png', sizeBytes: 11 * 1024 * 1024 },
        dto,
      ),
    ).toEqual({ ok: false, reason: '图片「huge.png」超过 10MB 限制' });
  });
});
