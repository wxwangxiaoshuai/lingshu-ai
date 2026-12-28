import { describe, expect, it } from 'vitest';
import { resolveChatAttachmentPicker } from './chat-attachment-picker.js';
import { CHAT_ATTACHMENT_MODALITY_DEFAULTS } from './multimodal-capabilities.js';

describe('resolveChatAttachmentPicker', () => {
  it('仅汇总 NATIVE/BRIDGE 模态的扩展名，关闭与降级能力不进入选择器', () => {
    const spec = resolveChatAttachmentPicker({
      modalities: {
        image: {
          status: 'NATIVE',
          allowedMimeTypes: ['image/png', 'image/jpeg'],
          maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.maxSizeBytes,
        },
        document: {
          status: 'DEGRADED',
          allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
          maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
          degradedReason: '文档识别暂时繁忙，请稍后再试',
        },
        audio: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
        video: {
          status: 'BRIDGE',
          allowedMimeTypes: ['video/mp4'],
          maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.video.maxSizeBytes,
        },
      },
    });

    expect(spec.enabled).toBe(true);
    expect(spec.modalityLabels).toEqual(['图片', '视频']);
    expect(spec.extensions).toEqual(['png', 'jpg', 'jpeg', 'mp4']);
    expect(spec.accept).toBe('.png,.jpg,.jpeg,.mp4');
    expect(spec.accept).not.toContain('.pdf');
    expect(spec.accept).not.toContain('.mp3');
  });

  it('全部模态关闭时选择器不可用', () => {
    const spec = resolveChatAttachmentPicker({
      modalities: {
        image: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
        document: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
        audio: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
        video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
      },
    });
    expect(spec.enabled).toBe(false);
    expect(spec.accept).toBe('');
    expect(spec.modalityLabels).toEqual([]);
  });
});
