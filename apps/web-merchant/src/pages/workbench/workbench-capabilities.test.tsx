import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  type AgentCapabilitiesDto,
  type AgentSessionDetailDto,
  type FileId,
  type SessionId,
} from '@lingshu/shared';
import { TooltipProvider } from '@lingshu/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateDraftAttachmentCompatibility,
  isValidAgentCapabilitiesDto,
} from '../../hooks/use-agent-capabilities';
import { WorkbenchComposer } from './WorkbenchComposer';
import { applyCommittedMessage } from './workbench-sse-reducer';

function makeCaps(overrides?: Partial<AgentCapabilitiesDto>): AgentCapabilitiesDto {
  return {
    agentCode: 'orchestrator',
    policyFingerprint: 'fp_test_0001',
    maxAttachmentsPerMessage: 10,
    thinkingControl: 'TOGGLEABLE',
    defaultThinkingEnabled: false,
    modalities: {
      image: {
        status: 'NATIVE',
        allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.allowedMimeTypes,
        maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.maxSizeBytes,
      },
      audio: {
        status: 'BRIDGE',
        allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.allowedMimeTypes,
        maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxSizeBytes,
        maxDurationSeconds: 300,
      },
      video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
      document: {
        status: 'BRIDGE',
        allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
        maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
      },
    },
    ...overrides,
  };
}

describe('Feature 956 工作台多模态能力联动与防呆', () => {
  afterEach(cleanup);

  it('evaluateDraftAttachmentCompatibility 在模态降级时标红并返回中文原因', () => {
    const caps = makeCaps({
      modalities: {
        ...makeCaps().modalities,
        audio: {
          status: 'DEGRADED',
          allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.allowedMimeTypes,
          maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxSizeBytes,
          degradedReason: '音频识别暂时繁忙，请稍后再试',
        },
      },
    });
    const fAudio = 'file_audio1' as FileId;
    const fImg = 'file_img1' as FileId;
    const map = evaluateDraftAttachmentCompatibility(
      [
        { fileId: fAudio, fileName: '录音.wav', mimeType: 'audio/wav', sizeBytes: 1024 },
        { fileId: fImg, fileName: '图.png', mimeType: 'image/png', sizeBytes: 1024 },
      ],
      caps,
    );
    expect(map.size).toBe(1);
    expect(map.get(fAudio)).toBe('音频识别暂时繁忙，请稍后再试');
    expect(map.has(fImg)).toBe(false);
  });

  it('isValidAgentCapabilitiesDto 拦截畸形响应，防止工作台白屏崩溃（P0-1）', () => {
    expect(isValidAgentCapabilitiesDto(null)).toBe(false);
    expect(isValidAgentCapabilitiesDto({ user: { id: 'u1' } })).toBe(false);
    expect(isValidAgentCapabilitiesDto({ modalities: { image: { status: 'NATIVE' } } })).toBe(false);
    expect(isValidAgentCapabilitiesDto(makeCaps())).toBe(true);
  });

  it('WorkbenchComposer 按 thinkingControl 三态渲染深度思考按钮，并按支持环境与音频状态控制麦克风（P1-4）', () => {
    const baseProps = {
      value: '',
      onChange: vi.fn(),
      selectedSkills: [],
      onAddSkill: vi.fn(),
      onRemoveSkill: vi.fn(),
      availableSkills: [],
      attachments: [],
      onAddAttachment: vi.fn(),
      onRemoveAttachment: vi.fn(),
      thinkingMode: 'AUTO' as const,
      onToggleThinkingMode: vi.fn(),
      isStreaming: false,
      sending: false,
      onSend: vi.fn(async () => undefined),
      onStop: vi.fn(async () => undefined),
    };

    // 1. 浏览器不支持录音（默认 jsdom）时自动隐藏麦克风按钮
    const { rerender } = render(
      <TooltipProvider>
        <WorkbenchComposer {...baseProps} capabilities={makeCaps({ thinkingControl: 'HIDDEN' })} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button', { name: '深度思考' })).toBeNull();
    expect(screen.queryByRole('button', { name: '语音输入' })).toBeNull();

    // 2. 模拟安全上下文 + MediaRecorder 可用环境：BRIDGE 显示可点、DEGRADED / OFF 置灰保留入口
    const origSecure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    const origMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const origMediaRecorder = (globalThis as Record<string, unknown>)['MediaRecorder'];
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn() },
      configurable: true,
    });
    (globalThis as Record<string, unknown>)['MediaRecorder'] = class MockMediaRecorder {
      static isTypeSupported() {
        return true;
      }
    };

    try {
      rerender(
        <TooltipProvider>
          <WorkbenchComposer {...baseProps} capabilities={makeCaps({ thinkingControl: 'HIDDEN' })} />
        </TooltipProvider>,
      );
      const micBtn = screen.getByRole('button', { name: '语音输入' }) as HTMLButtonElement;
      expect(micBtn.disabled).toBe(false);

      rerender(
        <TooltipProvider>
          <WorkbenchComposer
            {...baseProps}
            capabilities={makeCaps({
              modalities: {
                ...makeCaps().modalities,
                audio: {
                  status: 'DEGRADED',
                  allowedMimeTypes: [],
                  maxSizeBytes: 0,
                  degradedReason: '音频识别暂时繁忙',
                },
              },
            })}
          />
        </TooltipProvider>,
      );
      const degradedMicBtn = screen.getByRole('button', { name: '语音输入' }) as HTMLButtonElement;
      expect(degradedMicBtn.disabled).toBe(true);

      rerender(
        <TooltipProvider>
          <WorkbenchComposer
            {...baseProps}
            capabilities={makeCaps({
              thinkingControl: 'LOCKED_ON',
              modalities: { ...makeCaps().modalities, audio: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 } },
            })}
          />
        </TooltipProvider>,
      );
      const lockedBtn = screen.getByRole('button', { name: '深度思考' }) as HTMLButtonElement;
      expect(lockedBtn.disabled).toBe(true);
      const offMicBtn = screen.getByRole('button', { name: '语音输入' }) as HTMLButtonElement;
      expect(offMicBtn.disabled).toBe(true);
    } finally {
      if (origSecure) Object.defineProperty(window, 'isSecureContext', origSecure);
      if (origMediaDevices) Object.defineProperty(navigator, 'mediaDevices', origMediaDevices);
      else delete (navigator as unknown as Record<string, unknown>)['mediaDevices'];
      if (origMediaRecorder === undefined) delete (globalThis as Record<string, unknown>)['MediaRecorder'];
      else (globalThis as Record<string, unknown>)['MediaRecorder'] = origMediaRecorder;
    }
  });

  it('能力契约失败态置灰附件并提供重试，但不阻断纯文本发送（P1-4）', () => {
    const onRefresh = vi.fn();
    const onSend = vi.fn(async () => undefined);
    render(
      <TooltipProvider>
        <WorkbenchComposer
          value="纯文本提问"
          onChange={vi.fn()}
          capabilities={null}
          capabilitiesStatus="error"
          onRefreshCapabilities={onRefresh}
          selectedSkills={[]}
          onAddSkill={vi.fn()}
          onRemoveSkill={vi.fn()}
          availableSkills={[]}
          attachments={[]}
          onAddAttachment={vi.fn()}
          onRemoveAttachment={vi.fn()}
          thinkingMode="AUTO"
          onToggleThinkingMode={vi.fn()}
          isStreaming={false}
          sending={false}
          onSend={onSend}
          onStop={vi.fn(async () => undefined)}
        />
      </TooltipProvider>,
    );

    const retryBtn = screen.getByRole('button', { name: '重试能力同步' });
    fireEvent.click(retryBtn);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(false);
    fireEvent.click(sendBtn);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('降级导致草稿附件不兼容时展示警告并支持一键移除，纯附件可直发', () => {
    const onRemoveAttachments = vi.fn();
    const onSend = vi.fn(async () => undefined);
    const fAudio = 'file_audio_bad' as FileId;

    const degradedCaps = makeCaps({
      modalities: {
        ...makeCaps().modalities,
        audio: {
          status: 'DEGRADED',
          allowedMimeTypes: [],
          maxSizeBytes: 0,
          degradedReason: '音频识别暂时繁忙，请稍后再试',
        },
      },
    });

    const { rerender } = render(
      <TooltipProvider>
        <WorkbenchComposer
          value=""
          onChange={vi.fn()}
          capabilities={degradedCaps}
          selectedSkills={[]}
          onAddSkill={vi.fn()}
          onRemoveSkill={vi.fn()}
          availableSkills={[]}
          attachments={[{ fileId: fAudio, fileName: '语音.wav', mimeType: 'audio/wav', sizeBytes: 1024 }]}
          onAddAttachment={vi.fn()}
          onRemoveAttachment={vi.fn()}
          onRemoveAttachments={onRemoveAttachments}
          thinkingMode="AUTO"
          onToggleThinkingMode={vi.fn()}
          isStreaming={false}
          sending={false}
          onSend={onSend}
          onStop={vi.fn(async () => undefined)}
        />
      </TooltipProvider>,
    );

    const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '一键移除不兼容附件' }));
    expect(onRemoveAttachments).toHaveBeenCalledWith(new Set([fAudio]));

    // 正常兼容纯附件时，空文本可直发
    rerender(
      <TooltipProvider>
        <WorkbenchComposer
          value=""
          onChange={vi.fn()}
          capabilities={makeCaps()}
          selectedSkills={[]}
          onAddSkill={vi.fn()}
          onRemoveSkill={vi.fn()}
          availableSkills={[]}
          attachments={[{ fileId: 'file_img_ok' as FileId, fileName: '门店.png', mimeType: 'image/png', sizeBytes: 1024 }]}
          onAddAttachment={vi.fn()}
          onRemoveAttachment={vi.fn()}
          thinkingMode="AUTO"
          onToggleThinkingMode={vi.fn()}
          isStreaming={false}
          sending={false}
          onSend={onSend}
          onStop={vi.fn(async () => undefined)}
        />
      </TooltipProvider>,
    );
    const sendBtn2 = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement;
    expect(sendBtn2.disabled).toBe(false);
    fireEvent.click(sendBtn2);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('applyCommittedMessage 对连续纯附件消息按 fileIds 精确去重，不误碰撞', () => {
    const f1 = 'file_1' as FileId;
    const f2 = 'file_2' as FileId;
    const prev = {
      id: 'ses_1' as SessionId,
      messages: [
        { seq: 1_700_000_000_001, role: 'user', content: '', fileIds: [f1], createdAt: '2026-01-01T00:00:00Z' },
        { seq: 1_700_000_000_002, role: 'user', content: '', fileIds: [f2], createdAt: '2026-01-01T00:00:01Z' },
      ],
    } as unknown as AgentSessionDetailDto;

    const next = applyCommittedMessage(prev, {
      seq: 12,
      role: 'user',
      content: '',
      fileIds: [f2],
      createdAt: '2026-01-01T00:00:01Z',
    });

    expect(next.messages).toHaveLength(2);
    expect(next.messages[0]!.seq).toBe(1_700_000_000_001);
    expect(next.messages[1]!.seq).toBe(12);
    expect(next.messages[1]!.fileIds).toEqual([f2]);
  });
});
