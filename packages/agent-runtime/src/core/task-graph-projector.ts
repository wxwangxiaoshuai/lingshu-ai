import {
  OFFICIAL_AI_AGENT_CATALOG,
  type AdminTaskGraphNodeDto,
  type AdminTaskGraphStepDto,
  type AgentLedgerEntryId,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type DelegationMode,
  type EvidenceRefItem,
  type MerchantTaskGraphDto,
  type MerchantTaskGraphStepDto,
  type SessionId,
  type TraceId,
} from '@lingshu/shared';
import type { SessionTaskGraphRawBundle } from '@lingshu/db';
import { redactSensitiveData } from './redaction.js';

function resolveAgentName(agentCode: string, agentNameMap?: ReadonlyMap<string, string>): string {
  const fromMap = agentNameMap?.get(agentCode);
  if (fromMap) return fromMap;
  const official = OFFICIAL_AI_AGENT_CATALOG[agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  return official?.name ?? agentCode;
}

function readPinnedEvidences(evidenceRefsJson: Record<string, unknown> | null): EvidenceRefItem[] {
  if (!evidenceRefsJson) return [];
  const arr = evidenceRefsJson.pinnedEvidences;
  if (!Array.isArray(arr)) return [];
  return arr as EvidenceRefItem[];
}

function mapFailureReasonZh(errorCode: string | null | undefined, rawSummary?: string | null): string | null {
  if (!errorCode && !rawSummary) return null;
  if (errorCode === 'WAIT_TIMEOUT') return '协同任务等待超时已自动结束';
  if (errorCode === 'PARENT_WAIT_TIMEOUT') return '主任务等待超时，已自动停止该协同任务';
  if (errorCode === 'USER_ABORTED') return '任务已手动取消';
  if (errorCode === 'ADMIN_KILLED') return '任务已被平台管理员中止';
  if (errorCode === 'BILLING_INSUFFICIENT_CREDITS') return '企业可用积分不足，充值后可重试';
  if (rawSummary) return String(redactSensitiveData(rawSummary)).slice(0, 200);
  return '任务执行异常，可点击重试补充完成';
}

function mapMerchantStepStatus(
  entryStatus: string,
  childTurnStatus?: string | null,
  hasPendingApproval?: boolean,
): MerchantTaskGraphStepDto['status'] {
  if (hasPendingApproval) return 'WAITING_APPROVAL';
  if (entryStatus === 'COMPLETED' || childTurnStatus === 'COMPLETED') return 'COMPLETED';
  if (entryStatus === 'CANCELLED' || childTurnStatus === 'CANCELLED') return 'CANCELLED';
  if (entryStatus === 'FAILED' || childTurnStatus === 'FAILED') return 'FAILED';
  if (childTurnStatus === 'RUNNING') return 'RUNNING';
  if (childTurnStatus === 'WAITING') return 'WAITING_APPROVAL';
  return 'QUEUED';
}

/**
 * 商家端 Turn 级 TaskGraph 纯函数投影：
 * - 隐藏 runId / threadId / 原始堆栈，全部使用可读数字员工名称
 * - depth=2 孙任务压平为单行浅灰轻附属摘要（nestedSummary），前端绝不渲染多层树
 */
export function projectMerchantTaskGraph(
  bundle: SessionTaskGraphRawBundle,
  input: {
    readonly sessionId: SessionId;
    readonly turnId: AgentTurnId;
    readonly agentNameMap?: ReadonlyMap<string, string>;
  },
): MerchantTaskGraphDto {
  const turnsById = new Map(bundle.turns.map((t) => [t.id, t]));
  const runsByTurn = new Map<string, typeof bundle.runs[number][]>();
  for (const r of bundle.runs) {
    const list = runsByTurn.get(r.turnId) ?? [];
    list.push(r);
    runsByTurn.set(r.turnId, list);
  }
  const pendingApprovalByTurn = new Map<string, string>();
  for (const a of bundle.approvals) {
    if (a.status === 'PENDING' && a.turnId) {
      pendingApprovalByTurn.set(a.turnId, a.id);
    }
  }

  const delegations = bundle.ledgerEntries.filter(
    (e) => e.turnId === input.turnId && e.entryKind === 'DELEGATION',
  );

  // 收集 depth=2 孙任务（按父 threadId 分组）
  const childThreadsByParent = new Map<string, typeof bundle.threads[number][]>();
  for (const th of bundle.threads) {
    if (th.parentThreadId) {
      const list = childThreadsByParent.get(th.parentThreadId) ?? [];
      list.push(th);
      childThreadsByParent.set(th.parentThreadId, list);
    }
  }

  const steps: MerchantTaskGraphStepDto[] = delegations.map((entry) => {
    const inp = (entry.inputJson ?? {}) as Record<string, unknown>;
    const res = (entry.resultJson ?? {}) as Record<string, unknown>;
    const delegationId = String(inp.delegationId ?? entry.id);
    const agentCode = String(inp.toAgentCode ?? 'orchestrator');
    const agentName = resolveAgentName(agentCode, input.agentNameMap);
    const goal = String(inp.goal ?? '执行协同任务').slice(0, 400);
    const mode: DelegationMode = inp.mode === 'ASYNC_DELEGATE' ? 'ASYNC_DELEGATE' : 'SYNC_WAIT';
    const childThreadId = typeof inp.childThreadId === 'string' ? inp.childThreadId : null;
    const childTurnId = typeof inp.childTurnId === 'string' ? inp.childTurnId : null;
    const childTurn = childTurnId ? turnsById.get(childTurnId) : undefined;
    const childRuns = childTurnId ? (runsByTurn.get(childTurnId) ?? []) : [];
    const pendingApprovalId = childTurnId ? (pendingApprovalByTurn.get(childTurnId) ?? null) : null;

    const status = mapMerchantStepStatus(entry.status, childTurn?.status, Boolean(pendingApprovalId));
    const consumedCredits = childRuns.reduce((sum, r) => sum + r.consumedCredits, 0);
    const durationMs = childRuns.reduce((sum, r) => sum + (r.totalDurationMs ?? 0), 0) || null;

    // 统计子 Turn 固定证据数
    const childEntries = childTurnId
      ? bundle.ledgerEntries.filter((e) => e.turnId === childTurnId)
      : [];
    const evidenceCount = childEntries.reduce((sum, e) => sum + readPinnedEvidences(e.evidenceRefsJson).length, 0);

    // 压平 depth=2 孙任务为单行摘要
    let nestedSummary: string | null = null;
    if (childThreadId) {
      const grandChildren = childThreadsByParent.get(childThreadId) ?? [];
      if (grandChildren.length > 0) {
        const names = grandChildren.map((g) => resolveAgentName(g.agentCode, input.agentNameMap));
        const allDone = grandChildren.every((g) => g.status === 'COMPLETED');
        nestedSummary = `↳ 已协同 ${names.join('、')}${allDone ? ' 完成复核' : ' 协助处理中'}`;
      }
    }

    const resultSummary =
      typeof res.summary === 'string' && res.summary.trim().length > 0
        ? String(redactSensitiveData(res.summary)).slice(0, 2000)
        : null;

    return {
      delegationId,
      agentCode,
      agentName,
      goal,
      mode,
      status,
      durationMs,
      consumedCredits,
      resultSummary,
      failureReasonZh:
        status === 'FAILED' || status === 'CANCELLED'
          ? mapFailureReasonZh(childTurn?.errorCode ?? (typeof res.errorCode === 'string' ? res.errorCode : null), resultSummary)
          : null,
      nestedSummary,
      pendingApprovalId,
      canRetry: status === 'FAILED' || status === 'CANCELLED',
      canCancel: status === 'QUEUED' || status === 'RUNNING' || status === 'WAITING_APPROVAL',
      evidenceCount,
    };
  });

  const primaryMode: DelegationMode = steps.some((s) => s.mode === 'ASYNC_DELEGATE')
    ? 'ASYNC_DELEGATE'
    : 'SYNC_WAIT';
  const completedCount = steps.filter((s) => s.status === 'COMPLETED').length;

  return {
    sessionId: input.sessionId,
    turnId: input.turnId,
    mode: primaryMode,
    totalCount: steps.length,
    completedCount,
    steps,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 管理端完整技术视角 TaskGraph 树投影（敏感数据脱敏，保留 runId/stepSeq/evidence/traceId）
 */
export function projectAdminTaskGraph(
  bundle: SessionTaskGraphRawBundle,
  input: {
    readonly turnId?: AgentTurnId;
    readonly agentNameMap?: ReadonlyMap<string, string>;
  } = {},
): AdminTaskGraphNodeDto[] {
  const runsByTurn = new Map<string, typeof bundle.runs[number][]>();
  for (const r of bundle.runs) {
    const list = runsByTurn.get(r.turnId) ?? [];
    list.push(r);
    runsByTurn.set(r.turnId, list);
  }
  const entriesByTurn = new Map<string, typeof bundle.ledgerEntries[number][]>();
  for (const e of bundle.ledgerEntries) {
    const list = entriesByTurn.get(e.turnId) ?? [];
    list.push(e);
    entriesByTurn.set(e.turnId, list);
  }
  const threadById = new Map(bundle.threads.map((t) => [t.id, t]));
  const turnsByThread = new Map<string, typeof bundle.turns[number][]>();
  for (const t of bundle.turns) {
    const list = turnsByThread.get(t.threadId) ?? [];
    list.push(t);
    turnsByThread.set(t.threadId, list);
  }
  const childThreadsByParent = new Map<string, typeof bundle.threads[number][]>();
  for (const th of bundle.threads) {
    if (th.parentThreadId) {
      const list = childThreadsByParent.get(th.parentThreadId) ?? [];
      list.push(th);
      childThreadsByParent.set(th.parentThreadId, list);
    }
  }

  function buildNode(turn: typeof bundle.turns[number]): AdminTaskGraphNodeDto {
    const thread = threadById.get(turn.threadId);
    const turnRuns = runsByTurn.get(turn.id) ?? [];
    const turnEntries = entriesByTurn.get(turn.id) ?? [];
    const agentCode = thread?.agentCode ?? turnRuns[0]?.agentCode ?? 'orchestrator';

    const steps: AdminTaskGraphStepDto[] = turnEntries.map((e) => {
      const pinned = readPinnedEvidences(e.evidenceRefsJson);
      const resObj = (e.resultJson ?? {}) as Record<string, unknown>;
      return {
        entryId: e.id as AgentLedgerEntryId,
        stepSeq: e.stepSeq,
        entryKind: e.entryKind,
        toolName: e.toolName,
        toolCallId: e.toolCallId ?? null,
        status: e.status,
        errorCode: typeof resObj.errorCode === 'string' ? resObj.errorCode : null,
        evidenceCount: pinned.length,
        pinnedEvidences: pinned.map((p) => ({
          ...p,
          snippetDigest: String(redactSensitiveData(p.snippetDigest)),
        })),
        durationMs: typeof resObj.durationMs === 'number' ? resObj.durationMs : null,
        inputSummary: e.inputJson ? String(redactSensitiveData(JSON.stringify(e.inputJson))).slice(0, 300) : undefined,
        resultSummary: e.resultJson ? String(redactSensitiveData(JSON.stringify(e.resultJson))).slice(0, 300) : undefined,
      };
    });

    // 定位该 Turn 派生的子 Turn
    const spawnedChildTurnIds = new Set(
      turnEntries
        .filter((e) => e.entryKind === 'DELEGATION')
        .map((e) => (e.inputJson as { childTurnId?: string } | null)?.childTurnId)
        .filter((id): id is string => Boolean(id)),
    );
    const childNodes: AdminTaskGraphNodeDto[] = [];
    if (thread) {
      for (const childThread of childThreadsByParent.get(thread.id) ?? []) {
        for (const ct of turnsByThread.get(childThread.id) ?? []) {
          if (spawnedChildTurnIds.size === 0 || spawnedChildTurnIds.has(ct.id)) {
            childNodes.push(buildNode(ct));
          }
        }
      }
    }

    return {
      threadId: turn.threadId as AgentThreadId,
      parentThreadId: (thread?.parentThreadId ?? null) as AgentThreadId | null,
      depth: thread?.depth ?? 0,
      agentCode,
      agentName: resolveAgentName(agentCode, input.agentNameMap),
      turnId: turn.id as AgentTurnId,
      runIds: turnRuns.map((r) => r.id as AgentRunId),
      traceId: turn.traceId as TraceId,
      status: turn.status,
      totalDurationMs: turnRuns.reduce((sum, r) => sum + (r.totalDurationMs ?? 0), 0),
      consumedCredits: turnRuns.reduce((sum, r) => sum + r.consumedCredits, 0),
      steps,
      children: childNodes,
    };
  }

  const rootTurns = input.turnId
    ? bundle.turns.filter((t) => t.id === input.turnId)
    : bundle.turns.filter((t) => {
        const th = threadById.get(t.threadId);
        return !th || th.parentThreadId === null;
      });

  return rootTurns.map((t) => buildNode(t));
}
