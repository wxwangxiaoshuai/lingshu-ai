import type { AgentThinkingMode, WebSearchMode } from '@lingshu/shared';

export interface WorkbenchUserPrefs {
  readonly thinkingMode: AgentThinkingMode;
  readonly webSearchMode: WebSearchMode;
}

export interface WorkbenchToolScope {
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

/** 工具沿用本轮的会话范围，空数组表示明确屏蔽全部连接器，null 表示自动。 */
export interface WorkbenchToolSelection {
  readonly skillCodes: readonly string[];
  readonly connectorIds: readonly string[] | null;
}

const EMPTY_TOOLS: WorkbenchToolSelection = { skillCodes: [], connectorIds: null };

function scopeKey({ tenantId, userId, storeId, sessionId }: WorkbenchToolScope) {
  if (!tenantId || !userId) return null;
  return `${tenantId}:${userId}:${storeId || 'global'}:${sessionId || '__new__'}`;
}

function uniqueCodes(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((v): v is string => typeof v === 'string' && Boolean(v.trim())))];
}

export function readWorkbenchTools(scope: WorkbenchToolScope): WorkbenchToolSelection {
  const key = scopeKey(scope);
  if (!key) return EMPTY_TOOLS;
  try {
    // 旧版未发送正文只清理，不回读。重试用的已提交快照走独立路径。
    globalThis.sessionStorage?.removeItem(`ls.workbench.draft:${key}`);
    const raw = globalThis.sessionStorage?.getItem(`ls.workbench.tools:${key}`);
    if (!raw) return EMPTY_TOOLS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      skillCodes: uniqueCodes(parsed['skillCodes']),
      connectorIds: parsed['connectorIds'] == null ? null : uniqueCodes(parsed['connectorIds']),
    };
  } catch {
    return EMPTY_TOOLS;
  }
}

export function writeWorkbenchTools(scope: WorkbenchToolScope, selection: WorkbenchToolSelection) {
  const key = scopeKey(scope);
  if (!key) return;
  const { skillCodes, connectorIds } = selection;
  try {
    if (!skillCodes.length && connectorIds === null) {
      globalThis.sessionStorage?.removeItem(`ls.workbench.tools:${key}`);
      return;
    }
    // 显式白名单，严禁序列化整个草稿、附件、凭证或技能内容。
    globalThis.sessionStorage?.setItem(`ls.workbench.tools:${key}`, JSON.stringify({ skillCodes, connectorIds }));
  } catch {
    // 浏览器不允许存储时，当前页面仍可使用选择器。
  }
}
