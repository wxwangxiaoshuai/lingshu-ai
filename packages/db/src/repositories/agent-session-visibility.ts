import type {
  AgentSessionStatus,
  AgentSessionTitleSource,
  AgentSessionVisibility,
  AgentSpawnSource,
  HandoffId,
  PresetTestSnapshotDto,
  SessionId,
  StoreId,
  TraceId,
  UserId,
  UserRole,
} from '@lingshu/shared';
import type { agentSessions } from '../schema/agent.js';

export type AgentSessionRow = typeof agentSessions.$inferSelect;

export interface AgentSessionVisibilityActor {
  readonly userId: UserId;
  readonly role: UserRole;
  readonly storeId?: StoreId;
}

export interface CreateAgentSessionInput {
  readonly id: SessionId;
  readonly storeId?: StoreId | null;
  readonly createdBy: UserId;
  readonly agentCode?: string;
  readonly presetVersion?: number | null;
  readonly presetConfigRevision?: number | null;
  readonly presetSnapshotJson?: PresetTestSnapshotDto | null;
  readonly title: string;
  readonly titleSource?: AgentSessionTitleSource;
  readonly visibilityScope?: AgentSessionVisibility;
  readonly spawnSource?: AgentSpawnSource;
  readonly parentSessionId?: SessionId | null;
  readonly rootSessionId?: SessionId | null;
  readonly rootTraceId?: TraceId | null;
  readonly handoffId?: HandoffId | null;
  readonly leadId?: string | null;
  readonly inheritedEventCount?: number;
}

export interface ListVisibleAgentSessionsFilter extends AgentSessionVisibilityActor {
  readonly status?: AgentSessionStatus;
  readonly agentCode?: string;
  readonly includeStoreShared?: boolean;
  /** 默认仅白名单返回 USER_CHAT 会话，隔离 SCHEDULED_JOB/HANDOFF/HEADLESS_API/SUBAGENT（Feature 954/946/944） */
  readonly includeBackgroundSessions?: boolean;
  /** @deprecated 兼容旧调用方，等价于 includeBackgroundSessions */
  readonly includeScheduledJobs?: boolean;
  readonly keyword?: string;
  readonly cursor?: { readonly lastActiveAt: Date; readonly id: SessionId };
  readonly limit: number;
}

/** 校验当前操作人是否拥有该会话的读权限（tenant_owner 可审计全租户未删会话） */
export function canReadAgentSession(
  row: Pick<AgentSessionRow, 'createdBy' | 'storeId' | 'visibilityScope' | 'deletedAt'>,
  actor: AgentSessionVisibilityActor,
): boolean {
  if (row.deletedAt) return false;
  if (actor.role === 'tenant_owner' || actor.role === 'platform_admin') return true;
  if (row.visibilityScope === 'TENANT_SHARED') return true;
  if (row.visibilityScope === 'PRIVATE') return row.createdBy === actor.userId;
  if (row.visibilityScope === 'STORE_SHARED') {
    return Boolean(actor.storeId && row.storeId && row.storeId === actor.storeId);
  }
  return false;
}

/** 校验当前操作人是否拥有该会话的写权限（PRIVATE 仅创建人可写，老板只读审计） */
export function canWriteAgentSession(
  row: Pick<AgentSessionRow, 'createdBy' | 'storeId' | 'visibilityScope' | 'deletedAt'>,
  actor: AgentSessionVisibilityActor,
): boolean {
  if (row.deletedAt) return false;
  if (row.visibilityScope === 'PRIVATE') {
    return row.createdBy === actor.userId;
  }
  if (actor.role === 'tenant_owner' || actor.role === 'platform_admin') return true;
  if (row.visibilityScope === 'TENANT_SHARED') return true;
  if (row.visibilityScope === 'STORE_SHARED') {
    return Boolean(actor.storeId && row.storeId && row.storeId === actor.storeId);
  }
  return false;
}

/** 转义 SQL LIKE/ILIKE 通配符，防止用户搜索词中的 % / _ / \ 注入通配行为 */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}
