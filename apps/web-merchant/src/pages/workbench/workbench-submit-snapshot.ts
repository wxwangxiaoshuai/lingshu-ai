import type {
  A2UIUserAction,
  AgentThinkingMode,
  ConnectorId,
  FileId,
  WebSearchMode,
} from '@lingshu/shared';
import type { UploadedAttachmentItem } from './WorkbenchComposer';

export const WORKBENCH_SUBMIT_SNAPSHOT_KEY = 'ls.workbench.lastSubmit';

export interface WorkbenchSubmitSnapshot {
  readonly clientRequestId: string;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly skillCodes: readonly string[];
  readonly a2uiAction?: A2UIUserAction;
  readonly connectorMode: 'AUTO' | 'CUSTOM';
  readonly connectorIds: readonly ConnectorId[];
  readonly thinkingMode: AgentThinkingMode;
  readonly webSearchMode: WebSearchMode;
  readonly attachmentMetas: readonly {
    readonly fileId: FileId;
    readonly declaredDurationSeconds?: number;
  }[];
  readonly attachments: readonly UploadedAttachmentItem[];
}

function storageKey(sessionId: string | undefined): string {
  return `${WORKBENCH_SUBMIT_SNAPSHOT_KEY}:${sessionId ?? '__new__'}`;
}

/** 首次发送立刻记住完整意图，回包丢失或刷新后重试仍复用同一请求身份 */
export function persistWorkbenchSubmitSnapshot(
  sessionId: string | undefined,
  snap: WorkbenchSubmitSnapshot,
): void {
  try {
    sessionStorage.setItem(storageKey(sessionId), JSON.stringify(snap));
  } catch {
    // 浏览器禁用存储或配额不足时，仍可从当前控制器的会话快照重发。
    try {
      sessionStorage.removeItem(storageKey(sessionId));
    } catch {
      return;
    }
  }
}

export function readWorkbenchSubmitSnapshot(sessionId: string | undefined): WorkbenchSubmitSnapshot | null {
  try {
    const raw = sessionStorage.getItem(storageKey(sessionId));
    if (!raw) return null;
    return JSON.parse(raw) as WorkbenchSubmitSnapshot;
  } catch {
    return null;
  }
}

/** 新会话一旦拿到真实 sessionId，立刻把 __new__ 快照迁过去，不等回执成功 */
export function promoteWorkbenchSubmitSnapshot(sessionId: string): void {
  const pending = readWorkbenchSubmitSnapshot(undefined);
  if (pending) persistWorkbenchSubmitSnapshot(sessionId, pending);
  try {
    sessionStorage.removeItem(storageKey(undefined));
  } catch {
    // 存储不可用不影响新会话绑定。
  }
}

/** 已有轮次编号走原轮次重试；否则复用首次发送的完整意图和请求身份 */
export function planWorkbenchRetry(
  failedTurnId: string | undefined,
  snap: WorkbenchSubmitSnapshot | null,
):
  | { readonly kind: 'retryTurn'; readonly turnId: string }
  | { readonly kind: 'resend'; readonly snap: WorkbenchSubmitSnapshot }
  | { readonly kind: 'noop' } {
  if (failedTurnId?.startsWith('atrn_')) return { kind: 'retryTurn', turnId: failedTurnId };
  if (!snap) return { kind: 'noop' };
  return { kind: 'resend', snap };
}
