import { AppError, type FileId, type TurnInputSegment } from '@lingshu/shared';
import type { AgentTurnRow } from '../schema/agent-durable.js';

export function isPlaceholderTurn(turn: AgentTurnRow): boolean {
  const opts = turn.executionOptionsJson ?? {};
  return opts.blocked === true || opts.creditBlocked === true;
}

function sameFileIds(left: readonly FileId[] | undefined, right: readonly FileId[]): boolean {
  const a = left ?? [];
  if (a.length !== right.length) return false;
  return a.every((id, idx) => id === right[idx]);
}

function skillCodesOf(opts: Record<string, unknown> | undefined): readonly string[] {
  const raw = opts?.selectedSkillCodes;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
}

function assetIdsOf(opts: Record<string, unknown> | undefined): readonly string[] {
  const raw = opts?.selectedAssetIds;
  return Array.isArray(raw) ? [...new Set(raw.filter((item): item is string => typeof item === 'string'))] : [];
}

function connectorIdsOf(opts: Record<string, unknown> | undefined): readonly string[] | undefined {
  if (!opts || !('selectedConnectorIds' in opts)) return undefined;
  const raw = opts.selectedConnectorIds;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
}

function sameConnectors(left: Record<string, unknown> | undefined, right: Record<string, unknown> | undefined): boolean {
  const a = connectorIdsOf(left);
  const b = connectorIdsOf(right);
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  return a.every((id, idx) => id === b[idx]);
}

function stableJson(value: unknown): string {
  return JSON.stringify(canonicalize(value ?? null));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

/** 占位回执只比较正文、附件和动作，不拿占位旗标或未落库的模式字段做冲突。 */
export function assertSamePlaceholderIntent(
  turn: AgentTurnRow,
  input: {
    readonly clientRequestId: string;
    readonly content: string;
    readonly fileIds: readonly FileId[];
    readonly executionOptions?: Record<string, unknown>;
  },
): void {
  const segments = Array.isArray(turn.inputSegmentsJson) ? (turn.inputSegmentsJson as TurnInputSegment[]) : [];
  const hit = segments.find((seg) => seg.clientRequestId === input.clientRequestId);
  const sameSegment = hit ? hit.content === input.content && sameFileIds(hit.fileIds, input.fileIds) : false;
  const isPrimary = turn.clientRequestId === input.clientRequestId;
  const stored = (turn.executionOptionsJson ?? {}) as Record<string, unknown>;
  const incoming = input.executionOptions ?? {};
  const sameAction =
    !isPrimary ||
    (stableJson(stored.a2uiAction) === stableJson(incoming.a2uiAction) &&
      JSON.stringify(assetIdsOf(stored)) === JSON.stringify(assetIdsOf(incoming)));
  if (!hit || !sameSegment || !sameAction) {
    throw AppError.conflict('同一请求身份对应了不同的发送内容', 'AGENT_TURN_REQUEST_CONFLICT');
  }
}

/** 已受理 Turn 的同键意图比较。占位旗标、traceparent、entitlements 不参与。 */
export function assertSameTurnIntent(
  turn: AgentTurnRow,
  input: {
    readonly clientRequestId: string;
    readonly content: string;
    readonly fileIds: readonly FileId[];
    readonly executionOptions?: Record<string, unknown>;
  },
): void {
  const segments = Array.isArray(turn.inputSegmentsJson) ? (turn.inputSegmentsJson as TurnInputSegment[]) : [];
  const hit = segments.find((seg) => seg.clientRequestId === input.clientRequestId);
  const sameSegment = hit ? hit.content === input.content && sameFileIds(hit.fileIds, input.fileIds) : false;
  const isPrimary = turn.clientRequestId === input.clientRequestId;
  const stored = (turn.executionOptionsJson ?? {}) as Record<string, unknown>;
  const incoming = input.executionOptions ?? {};
  const sameOptions =
    !isPrimary ||
    (stableJson(stored.a2uiAction) === stableJson(incoming.a2uiAction) &&
      JSON.stringify(skillCodesOf(stored)) === JSON.stringify(skillCodesOf(incoming)) &&
      JSON.stringify(assetIdsOf(stored)) === JSON.stringify(assetIdsOf(incoming)) &&
      sameConnectors(stored, incoming) &&
      (stored.thinkingMode ?? 'AUTO') === (incoming.thinkingMode ?? 'AUTO') &&
      (stored.webSearchMode ?? 'AUTO') === (incoming.webSearchMode ?? 'AUTO'));
  if (!hit || !sameSegment || !sameOptions) {
    throw AppError.conflict('同一请求身份对应了不同的发送内容', 'AGENT_TURN_REQUEST_CONFLICT');
  }
}
