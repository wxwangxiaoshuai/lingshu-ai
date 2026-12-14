import {
  agentEventRepository,
  agentSessionRepository,
  agentTaskGraphRepository,
  toLingshuSessionEvent,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  type AgentTurnId,
  type EvidenceRefItem,
  type SessionId,
  type TenantId,
} from '@lingshu/shared';
import { redactSensitiveData } from '../core/redaction.js';
import { projectAdminTaskGraph } from '../core/task-graph-projector.js';
import type {
  DatasetCandidateLabel,
  SessionDatasetExportLine,
  SessionDatasetExportPort,
} from '../ports/dataset-export.port.js';

/**
 * 脱敏只读会话样本导出适配器（FR-12 / NFR-03）：
 * - 每条主 Thread Turn 输出 1 行 NDJSON
 * - 全量经过 redactSensitiveData 强脱敏（手机号/身份证/营业执照/银行卡/密钥/敏感键）
 * - 自动推导候选评测标签（FIRST_PASS / HUMAN_EDITED / TOOL_FAILED / HITL_REJECTED / HAS_DELEGATION / HAS_HANDOFF）
 */
export function createSessionDatasetExportAdapter(deps: {
  readonly db: LingShuDb;
}): SessionDatasetExportPort {
  return {
    async exportSessionJsonl(input: { readonly tenantId: TenantId; readonly sessionId: SessionId }) {
      const { session, bundle, eventRows } = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const s = await agentSessionRepository.findByIdPlatform(tx, input.tenantId, input.sessionId);
        if (!s) {
          throw AppError.of({
            code: 'AGENT_SESSION_NOT_FOUND',
            httpStatus: 404,
            message: '目标会话不存在',
          });
        }
        const [rawBundle, evts] = await Promise.all([
          agentTaskGraphRepository.querySessionTaskGraphsPlatform(tx, input.tenantId, input.sessionId),
          agentEventRepository.listBySessionPlatform(tx, input.tenantId, input.sessionId, 0),
        ]);
        return { session: s, bundle: rawBundle, eventRows: evts };
      });

      const exportedAt = new Date().toISOString();
      const adminNodes = projectAdminTaskGraph(bundle);
      const nodeByTurnId = new Map(adminNodes.map((n) => [n.turnId, n]));
      const primaryThreadIds = new Set(bundle.threads.filter((t) => t.parentThreadId === null).map((t) => t.id));
      const rootTurns = bundle.turns.filter((t) => primaryThreadIds.size === 0 || primaryThreadIds.has(t.threadId));

      const lines: SessionDatasetExportLine[] = rootTurns.map((turn) => {
        const turnId = turn.id as AgentTurnId;
        const graph = nodeByTurnId.get(turnId) ?? null;

        const turnEvents = eventRows
          .filter((e) => e.turnId === turn.id || (rootTurns.length === 1 && e.turnId === null))
          .map((e) => {
            const view = toLingshuSessionEvent(e);
            return {
              seq: view.seq ?? e.seq,
              type: view.type,
              data: redactSensitiveData(view.data) as Record<string, unknown>,
            };
          });

        const turnEntries = bundle.ledgerEntries.filter((e) => e.turnId === turn.id);
        const pinnedEvidences: EvidenceRefItem[] = [];
        for (const entry of turnEntries) {
          const arr = entry.evidenceRefsJson?.pinnedEvidences;
          if (Array.isArray(arr)) {
            for (const ev of arr as EvidenceRefItem[]) {
              pinnedEvidences.push({
                ...ev,
                snippetDigest: String(redactSensitiveData(ev.snippetDigest)),
              });
            }
          }
        }

        const turnApprovals = bundle.approvals.filter((a) => a.turnId === turn.id);
        const hitlEditDiffs = turnApprovals.map((a) => ({
          approvalId: a.id,
          actionType: a.actionType,
          status: a.status,
          editDiff: redactSensitiveData(a.editDiff),
          editDistanceBps: a.editDistanceBps,
        }));

        const labels = new Set<DatasetCandidateLabel>();
        const hasEdited = turnApprovals.some((a) => a.status === 'APPROVED_WITH_EDITS');
        const hasRejected = turnApprovals.some((a) => a.status === 'REJECTED');
        const hasToolFailed = turnEntries.some((e) => e.entryKind === 'TOOL_CALL' && e.status === 'FAILED');
        const hasDelegation = turnEntries.some((e) => e.entryKind === 'DELEGATION');
        const hasHandoff = bundle.handoffs.some((h) => h.sourceTurnId === turn.id);

        if (hasEdited) labels.add('HUMAN_EDITED');
        if (hasRejected) labels.add('HITL_REJECTED');
        if (hasToolFailed) labels.add('TOOL_FAILED');
        if (hasDelegation) labels.add('HAS_DELEGATION');
        if (hasHandoff) labels.add('HAS_HANDOFF');
        if (turn.status === 'COMPLETED' && !hasEdited && !hasRejected && !hasToolFailed) {
          labels.add('FIRST_PASS');
        }

        const line: SessionDatasetExportLine = {
          schemaVersion: 1,
          exportedAt,
          sessionMeta: {
            sessionId: session.id as SessionId,
            tenantId: session.tenantId as TenantId,
            agentCode: session.agentCode,
            presetVersion: session.presetVersion,
            spawnSource: session.spawnSource,
          },
          turnId,
          traceId: turn.traceId,
          taskGraph: graph,
          messages: turnEvents,
          pinnedEvidences,
          hitlEditDiffs,
          candidateLabels: [...labels],
        };
        return redactSensitiveData(line) as SessionDatasetExportLine;
      });

      const ndjson = lines.map((l) => JSON.stringify(l)).join('\n');
      return {
        fileName: `session-${session.id}-dataset.jsonl`,
        lineCount: lines.length,
        lines,
        ndjson,
      };
    },
  };
}
