import type { AgentThinkingMode, WebSearchMode } from '@lingshu/shared';

export interface WorkbenchUserPrefs {
  readonly thinkingMode: AgentThinkingMode;
  readonly webSearchMode: WebSearchMode;
}

export interface WorkbenchDraftScope {
  readonly tenantId?: string | null;
  readonly userId?: string | null;
  readonly storeId?: string | null;
  readonly sessionId?: string | null;
}

const DEFAULT_PREFS: WorkbenchUserPrefs = {
  thinkingMode: 'AUTO',
  webSearchMode: 'AUTO',
};

function isThinkingMode(v: unknown): v is AgentThinkingMode {
  return v === 'AUTO' || v === 'DEEP';
}

function isWebSearchMode(v: unknown): v is WebSearchMode {
  return v === 'AUTO' || v === 'ON' || v === 'OFF';
}

/** 构造用户+企业级偏好 localStorage 键（D6 / FR-09） */
export function buildWorkbenchPrefsKey(tenantId?: string | null, userId?: string | null): string | null {
  if (!tenantId || !userId) return null;
  return `ls.workbench.prefs:${tenantId}:${userId}`;
}

/** 构造会话+用户+企业+门店级草稿 sessionStorage 键（D6 / FR-09） */
export function buildWorkbenchDraftKey(scope: WorkbenchDraftScope): string | null {
  if (!scope.tenantId || !scope.userId) return null;
  const storePart = scope.storeId || 'global';
  const sessionPart = scope.sessionId || '__new__';
  return `ls.workbench.draft:${scope.tenantId}:${scope.userId}:${storePart}:${sessionPart}`;
}

/** 读取当前用户在当前企业的思考/联网偏好 */
export function readWorkbenchPrefs(tenantId?: string | null, userId?: string | null): WorkbenchUserPrefs {
  const key = buildWorkbenchPrefsKey(tenantId, userId);
  if (!key) return DEFAULT_PREFS;
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      thinkingMode: isThinkingMode(parsed['thinkingMode']) ? parsed['thinkingMode'] : 'AUTO',
      webSearchMode: isWebSearchMode(parsed['webSearchMode']) ? parsed['webSearchMode'] : 'AUTO',
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

/** 持久化当前用户在当前企业的思考/联网偏好 */
export function writeWorkbenchPrefs(
  tenantId: string | null | undefined,
  userId: string | null | undefined,
  prefs: WorkbenchUserPrefs,
): void {
  const key = buildWorkbenchPrefsKey(tenantId, userId);
  if (!key) return;
  try {
    globalThis.localStorage?.setItem(
      key,
      JSON.stringify({
        thinkingMode: prefs.thinkingMode,
        webSearchMode: prefs.webSearchMode,
      }),
    );
  } catch {
    // 隐私模式或存储配额满时静默降级，不阻塞工作台交互
  }
}

/** 读取指定作用域下的未发送草稿正文 */
export function readWorkbenchDraftText(scope: WorkbenchDraftScope): string {
  const key = buildWorkbenchDraftKey(scope);
  if (!key) return '';
  try {
    return globalThis.sessionStorage?.getItem(key) ?? '';
  } catch {
    return '';
  }
}

/** 写入或清理指定作用域下的未发送草稿正文 */
export function writeWorkbenchDraftText(scope: WorkbenchDraftScope, text: string): void {
  const key = buildWorkbenchDraftKey(scope);
  if (!key) return;
  try {
    if (text.length === 0) {
      globalThis.sessionStorage?.removeItem(key);
    } else {
      globalThis.sessionStorage?.setItem(key, text);
    }
  } catch {
    // 忽略存储异常
  }
}
