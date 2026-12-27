import {
  OFFICIAL_AI_AGENT_CATALOG,
  type AdminTaskGraphNodeDto,
  type AdminTaskGraphStepDto,
} from '@lingshu/shared';
import type { AdminReplayEventDto } from '../../api/agent-observability-api';
import {
  extractA2uiApprovalSummary,
  formatToolLabel,
  summarizeReadablePayload,
} from './payload-formatter';

export interface AgentDisplayMeta {
  readonly displayName: string;
  readonly code: string;
  readonly unregistered: boolean;
}

/** 解析数字员工可读名，对未登记/历史测试 agentCode 做好友好兜底不裸露原始代码作为主标题 */
export function resolveAgentDisplay(agentCode: string, agentName?: string | null): AgentDisplayMeta {
  const official = OFFICIAL_AI_AGENT_CATALOG[agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  if (official) {
    return { displayName: official.name, code: agentCode, unregistered: false };
  }
  const trimmed = agentName?.trim();
  if (trimmed && trimmed !== agentCode) {
    return { displayName: trimmed, code: agentCode, unregistered: false };
  }
  return { displayName: '未登记数字员工', code: agentCode, unregistered: true };
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)} s`;
}

export function formatRatePct(numerator: number, denominator: number): string {
  if (!denominator || denominator <= 0) return '—';
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

export function formatBucketLabel(iso: string, granularity: 'hour' | 'day'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 16);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  if (granularity === 'day') return `${mm}-${dd}`;
  const hh = String(d.getHours()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:00`;
}

const ROLE_LABELS: Record<string, string> = {
  tenant_owner: '企业主理人',
  store_manager: '门店店长',
  store_operator: '门店运营',
  platform_admin: '平台管理员',
  platform_ops: '平台运维',
};

export function formatRoleLabel(role: string | null | undefined): string {
  if (!role) return '未知角色';
  return ROLE_LABELS[role] ?? '团队成员';
}

const APPROVAL_STATUS_LABELS: Record<string, { readonly label: string; readonly tone: 'green' | 'blue' | 'orange' | 'red' | 'gray' }> = {
  APPROVED: { label: '直接通过', tone: 'green' },
  APPROVED_WITH_EDITS: { label: '微调后通过', tone: 'blue' },
  PENDING: { label: '待审批', tone: 'orange' },
  REJECTED: { label: '已拒绝', tone: 'red' },
  EXPIRED: { label: '已超时', tone: 'gray' },
  CANCELLED: { label: '已取消', tone: 'gray' },
};

export function formatApprovalStatus(status: string) {
  return APPROVAL_STATUS_LABELS[status] ?? { label: status, tone: 'gray' as const };
}

/** 统一执行步骤状态中文映射，避免非终态暴露后端裸英文枚举或错误标绿 */
export function formatStepStatus(
  status: string,
): { readonly label: string; readonly tone: 'green' | 'red' | 'blue' | 'gray' } {
  if (status === 'COMPLETED') return { label: '已完成', tone: 'green' };
  if (status === 'FAILED') return { label: '失败', tone: 'red' };
  if (status === 'NEEDS_RECONCILE') return { label: '待核实', tone: 'red' };
  if (status === 'CANCELLED') return { label: '已取消', tone: 'gray' };
  if (status === 'PLANNED' || status === 'DISPATCHED' || status === 'WAITING') {
    return { label: '进行中', tone: 'blue' };
  }
  return { label: '处理中', tone: 'gray' };
}

export interface ConversationEntry {
  readonly seq: number;
  readonly time: number;
  readonly turnId: string | null;
  readonly kind: 'user' | 'assistant' | 'tool' | 'notice' | 'error' | 'card';
  readonly title: string;
  readonly body: string;
  readonly status?: 'ok' | 'error' | 'pending';
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly attachmentCount?: number;
}

const IGNORED_EVENT_TYPES = new Set([
  'turn/start',
  'turn/end',
  'turn/state_changed',
  'step/start',
  'step/end',
  'card/state_updated',
  'session/title',
  'session/end-seed',
  'attachment/materialized',
]);

function readStr(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  }
  return '';
}

/** 按后端真实 LingshuSessionEvent 载荷将脱敏事件流投影为人类可读对话流（合并同 toolCallId 并去裸 JSON） */
export function projectConversationItems(events: readonly AdminReplayEventDto[]): readonly ConversationEntry[] {
  const result: ConversationEntry[] = [];
  const toolIndexByCallId = new Map<string, number>();

  for (const ev of events) {
    if (IGNORED_EVENT_TYPES.has(ev.type)) continue;
    const d = ev.data ?? {};
    const turnId = ev.turnId ?? null;

    if (ev.type === 'user/message' || ev.type === 'user/steer') {
      const fileIds = Array.isArray(d.fileIds) ? d.fileIds.length : 0;
      result.push({
        seq: ev.seq,
        time: ev.time,
        turnId,
        kind: 'user',
        title: ev.type === 'user/steer' ? '用户中途插话' : '用户',
        body: readStr(d, 'text', 'content', 'message') || (fileIds > 0 ? '（发送了附件）' : '（空内容）'),
        attachmentCount: fileIds,
      });
      continue;
    }

    if (ev.type === 'assistant/message') {
      const text = readStr(d, 'text', 'content', 'message');
      const hasToolCalls = Array.isArray(d.toolCalls) && d.toolCalls.length > 0;
      if (!text && hasToolCalls) continue;
      result.push({
        seq: ev.seq,
        time: ev.time,
        turnId,
        kind: 'assistant',
        title: '数字员工',
        body: text || '（无正文输出）',
      });
      continue;
    }

    if (ev.type === 'tool/call') {
      const toolName = readStr(d, 'toolName', 'name') || '未命名工具';
      const toolCallId = readStr(d, 'toolCallId', 'id') || undefined;
      const idx = result.length;
      if (toolCallId) toolIndexByCallId.set(toolCallId, idx);
      result.push({
        seq: ev.seq,
        time: ev.time,
        turnId,
        kind: 'tool',
        status: 'pending',
        title: formatToolLabel(toolName),
        body: summarizeReadablePayload(d.args ?? d.input) || `调用 ${toolName}`,
        toolName,
        toolCallId,
      });
      continue;
    }

    if (ev.type === 'tool/result') {
      const toolName = readStr(d, 'toolName', 'name') || '工具返回';
      const toolCallId = readStr(d, 'toolCallId', 'id') || undefined;
      const spilled = d.spilledTruncated === true;
      const rawOut = d.output ?? d.result ?? d.summary;
      const isErr = d.ok === false || (typeof rawOut === 'object' && rawOut !== null && (rawOut as Record<string, unknown>).ok === false);
      const summary = spilled
        ? '载荷过大已省略，可导出 JSONL 查看完整数据'
        : summarizeReadablePayload(rawOut) || '执行完成';

      const prevIdx = toolCallId ? toolIndexByCallId.get(toolCallId) : undefined;
      if (prevIdx !== undefined && result[prevIdx]) {
        result[prevIdx] = {
          ...result[prevIdx]!,
          time: ev.time,
          status: isErr ? 'error' : 'ok',
          body: summary,
        };
      } else {
        result.push({
          seq: ev.seq,
          time: ev.time,
          turnId,
          kind: 'tool',
          status: isErr ? 'error' : 'ok',
          title: formatToolLabel(toolName),
          body: summary,
          toolName,
          toolCallId,
        });
      }
      continue;
    }

    if (ev.type === 'turn/error') {
      result.push({
        seq: ev.seq,
        time: ev.time,
        turnId,
        kind: 'error',
        status: 'error',
        title: '执行异常',
        body: readStr(d, 'message', 'error', 'errorCode') || '本轮执行发生异常',
      });
      continue;
    }

    if (ev.type === 'a2ui/surface') {
      const cardSummary = extractA2uiApprovalSummary(d) || readStr(d, 'title', 'cardType', 'surfaceType');
      result.push({
        seq: ev.seq,
        time: ev.time,
        turnId,
        kind: 'card',
        title: '输出交互卡片',
        body: cardSummary || '已向工作台输出结构化卡片',
      });
      continue;
    }

    const a2uiText = extractA2uiApprovalSummary(d);
    const noticeText =
      readStr(d, 'summaryText', 'summary', 'message', 'reason', 'text') ||
      a2uiText ||
      summarizeReadablePayload(d);
    if (noticeText) {
      const noticeTitle = ev.type.includes('hitl-suspended')
        ? '等待人工确认'
        : ev.type.includes('hitl-resumed')
          ? '人工确认完成'
          : ev.type.includes('hitl')
            ? '人工审批'
            : ev.type.includes('compliance')
              ? '合规检查'
              : ev.type.includes('auth')
                ? '授权状态变更'
                : ev.type.includes('handoff')
                  ? '跨员工交接'
                  : '系统事件';
      result.push({
        seq: ev.seq,
        time: ev.time,
        turnId,
        kind: 'notice',
        status: ev.type.includes('resumed') ? 'ok' : undefined,
        title: noticeTitle,
        body: noticeText,
      });
    }
  }
  return result;
}

/** 递归在 TaskGraph 树中按 toolCallId（兜底 turnId + toolName）精确查找步骤，用于对话流联动体检 */
export function findStepInTaskGraphs(
  nodes: readonly AdminTaskGraphNodeDto[],
  target: { readonly toolCallId?: string; readonly turnId?: string | null; readonly toolName?: string },
): { readonly node: AdminTaskGraphNodeDto; readonly step: AdminTaskGraphStepDto } | null {
  const allPairs: { readonly node: AdminTaskGraphNodeDto; readonly step: AdminTaskGraphStepDto }[] = [];
  const walk = (list: readonly AdminTaskGraphNodeDto[]) => {
    for (const node of list) {
      for (const step of node.steps) allPairs.push({ node, step });
      walk(node.children);
    }
  };
  walk(nodes);

  if (target.toolCallId) {
    const exact = allPairs.find((p) => p.step.toolCallId && p.step.toolCallId === target.toolCallId);
    if (exact) return exact;
  }
  if (target.turnId && target.toolName) {
    const byTurnTool = allPairs.find(
      (p) => p.node.turnId === target.turnId && p.step.toolName === target.toolName,
    );
    if (byTurnTool) return byTurnTool;
  }
  if (target.toolName) {
    return allPairs.find((p) => p.step.toolName === target.toolName) ?? null;
  }
  return null;
}

export function formatPrettyJsonOrText(raw: string | undefined): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
