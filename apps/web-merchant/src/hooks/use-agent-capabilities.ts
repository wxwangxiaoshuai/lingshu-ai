import {
  validateAttachmentAgainstCapabilities,
  type AgentCapabilitiesDto,
  type FileId,
  type SessionId,
} from '@lingshu/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { merchantAgentApi } from '../api/agent-api';

const REQUIRED_MODALITY_KEYS = ['image', 'audio', 'video', 'document'] as const;

/** 校验能力契约响应结构，防止灰度窗口/异常兜底包体导致工作台渲染崩溃 */
export function isValidAgentCapabilitiesDto(data: unknown): data is AgentCapabilitiesDto {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  const modalities = obj['modalities'];
  if (!modalities || typeof modalities !== 'object') return false;
  const modRecord = modalities as Record<string, unknown>;
  return REQUIRED_MODALITY_KEYS.every((key) => {
    const rule = modRecord[key];
    return Boolean(rule && typeof rule === 'object' && typeof (rule as Record<string, unknown>)['status'] === 'string');
  });
}

export interface UseAgentCapabilitiesResult {
  readonly capabilities: AgentCapabilitiesDto | null;
  readonly status: 'loading' | 'ready' | 'error';
  readonly refresh: () => Promise<void>;
}

/**
 * 独立于工作台页面的数字员工有效能力契约 Hook（天然支持 954 独立员工页复用）：
 * - 按 agentCode / sessionId 拉取脱敏能力契约；
 * - 窗口重新聚焦时静默刷新，感知管理端策略热变更或桥接熔断降级；
 * - 拉取失败不阻断纯文本对话发送。
 */
export function useAgentCapabilities(
  agentCode: string,
  sessionId?: SessionId | null,
): UseAgentCapabilitiesResult {
  const [capabilities, setCapabilities] = useState<AgentCapabilitiesDto | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const reqSeqRef = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    try {
      const data = await merchantAgentApi.getCapabilities({
        agentCode,
        ...(sessionId ? { sessionId } : {}),
      });
      if (reqSeqRef.current !== seq) return;
      if (!isValidAgentCapabilitiesDto(data)) {
        setStatus('error');
        return;
      }
      setCapabilities(data);
      setStatus('ready');
    } catch {
      if (reqSeqRef.current !== seq) return;
      setStatus('error');
    }
  }, [agentCode, sessionId]);

  useEffect(() => {
    setStatus((prev) => (prev === 'ready' ? 'ready' : 'loading'));
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  return { capabilities, status, refresh };
}

/** 复检草稿附件与最新能力契约的兼容性，返回不兼容 fileId 集合与对应中文原因 */
export function evaluateDraftAttachmentCompatibility(
  attachments: readonly {
    readonly fileId: FileId;
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly durationSeconds?: number;
  }[],
  capabilities: AgentCapabilitiesDto | null,
): ReadonlyMap<FileId, string> {
  const incompatible = new Map<FileId, string>();
  if (!capabilities?.modalities) return incompatible;
  for (const item of attachments) {
    const verdict = validateAttachmentAgainstCapabilities(
      {
        fileName: item.fileName,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        durationSeconds: item.durationSeconds,
      },
      capabilities,
    );
    if (!verdict.ok) {
      incompatible.set(item.fileId, verdict.reason);
    }
  }
  return incompatible;
}
