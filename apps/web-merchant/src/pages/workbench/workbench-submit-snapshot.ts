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

export interface WorkbenchSubmitScope {
  readonly tenantId?: string | null;
  readonly userId?: string | null;
  readonly storeId?: string | null;
}

function storageKey(sessionId: string | undefined, scope?: WorkbenchSubmitScope): string {
  const sessionPart = sessionId ?? '__new__';
  if (scope?.tenantId || scope?.userId || scope?.storeId) {
    const tenantPart = scope.tenantId ?? '';
    const userPart = scope.userId ?? '';
    const storePart = scope.storeId || 'global';
    return `${WORKBENCH_SUBMIT_SNAPSHOT_KEY}:${tenantPart}:${userPart}:${storePart}:${sessionPart}`;
  }
  return `${WORKBENCH_SUBMIT_SNAPSHOT_KEY}:${sessionPart}`;
}

/** 首次发送立刻记住完整意图，回包丢失或刷新后重试仍复用同一请求身份 */
export function persistWorkbenchSubmitSnapshot(
  sessionId: string | undefined,
  snap: WorkbenchSubmitSnapshot,
  scope?: WorkbenchSubmitScope,
): void {
  const key = storageKey(sessionId, scope);
  try {
    sessionStorage.setItem(key, JSON.stringify(snap));
  } catch {
    // 浏览器禁用存储或配额不足时，仍可从当前控制器的会话快照重发。
    try {
      sessionStorage.removeItem(key);
    } catch {
      return;
    }
  }
}

export function readWorkbenchSubmitSnapshot(
  sessionId: string | undefined,
  scope?: WorkbenchSubmitScope,
): WorkbenchSubmitSnapshot | null {
  try {
    const raw = sessionStorage.getItem(storageKey(sessionId, scope));
    if (!raw) return null;
    return JSON.parse(raw) as WorkbenchSubmitSnapshot;
  } catch {
    return null;
  }
}

/** 新会话一旦拿到真实 sessionId，立刻把 __new__ 快照迁过去，不等回执成功 */
export function promoteWorkbenchSubmitSnapshot(sessionId: string, scope?: WorkbenchSubmitScope): void {
  const pending = readWorkbenchSubmitSnapshot(undefined, scope);
  if (pending) persistWorkbenchSubmitSnapshot(sessionId, pending, scope);
  try {
    sessionStorage.removeItem(storageKey(undefined, scope));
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
