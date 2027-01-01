import type { AgentEventRow, AgentSessionRow, HitlApprovalRow } from '@lingshu/db';
import { projectDisplayMessages, type LingshuSessionEvent } from '@lingshu/agent-runtime';
import {
  projectInviteSecretsForReader,
  projectInviteSurface,
  redactInviteSecretsInText,
  type A2UIV1Message,
  type AgentTurnId,
  type CommittedSseFrame,
  type TeamInviteId,
  type TenantContext,
} from '@lingshu/shared';
import {
  enrichRealtimeA2uiSurface,
  enrichRealtimeHitlCardForReader,
} from './agent-card-state-projection.helpers.js';
import {
  isKbCitationsSurface,
  projectKbCitationsSurfaceForReader,
  type KbCitationAccessLookup,
  type KbCitationSourceRef,
} from './agent-kb-citation-projection.helpers.js';

/** 将单条 PG agent_events 行映射为 0..N 条前端消费的事实轨 SSE 帧 */
export function mapDurableEventToSseFrames(
  row: AgentEventRow,
  payload: Record<string, unknown>,
  ctx: TenantContext,
  session: AgentSessionRow,
  turnTriggeredByMap: ReadonlyMap<string, string>,
  sessionTokens: readonly string[] = [],
  tokenToInviteId?: ReadonlyMap<string, TeamInviteId>,
  approvalById?: ReadonlyMap<string, HitlApprovalRow>,
  terminalCreditsByTurnId?: ReadonlyMap<
    string,
    { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }
  >,
  kbCitationCtx?: {
    readonly byKey: ReadonlyMap<string, KbCitationSourceRef>;
    readonly accessLookup?: KbCitationAccessLookup;
    readonly nowMs: number;
  },
): CommittedSseFrame[] {
  function projectCard(rawCard: A2UIV1Message) {
    let enriched = projectInviteSurface(
      ctx,
      enrichRealtimeA2uiSurface(rawCard, ctx, session, turnTriggeredByMap),
      tokenToInviteId,
    );
    if (isKbCitationsSurface(enriched)) {
      enriched = projectKbCitationsSurfaceForReader(
        ctx,
        enriched,
        kbCitationCtx?.byKey ?? new Map(),
        kbCitationCtx?.accessLookup,
        kbCitationCtx?.nowMs ?? Date.now(),
      );
    }
    return enriched;
  }

  const seq = row.seq;
  const frameTurnId = (row.turnId as AgentTurnId | null) ?? null;
  if (row.eventType === 'user/message' || row.eventType === 'assistant/message') {
    const projected = projectDisplayMessages([
      {
        type: row.eventType as LingshuSessionEvent['type'],
        seq,
        time: row.createdAt.getTime(),
        ...(frameTurnId ? { turnId: frameTurnId } : {}),
        data: payload,
      },
    ]);
    const msg = projected[0];
    if (!msg) return [];
    const redacted = {
      ...projectInviteSecretsForReader(ctx, msg, sessionTokens, tokenToInviteId),
      a2uiSurfaces: msg.a2uiSurfaces?.map(projectCard),
    };
    const creditSummary = frameTurnId ? terminalCreditsByTurnId?.get(frameTurnId) : undefined;
    return [
      {
        seq,
        event: 'message.committed',
        data: creditSummary
          ? {
              ...redacted,
              turnConsumedCredits: creditSummary.consumedCredits,
              turnCreditSettling: creditSummary.hasUnsettledRun,
            }
          : redacted,
      },
    ];
  }
  if (row.eventType === 'a2ui/surface') {
    const rawCard = (payload['message'] ?? payload['a2uiMessage'] ?? payload['a2uiCard']) as
      | A2UIV1Message
      | undefined;
    if (!rawCard) return [];
    const enriched = projectCard(rawCard);
    return [{ seq, event: 'a2ui.surface', data: { message: enriched, turnId: frameTurnId } }];
  }
  if (row.eventType === 'plugin:lingshu/hitl-suspended' || row.eventType === 'plugin:lingshu/auth-suspended') {
    const rawCard = payload['a2uiCard'] as A2UIV1Message | undefined;
    if (!rawCard) return [];
    const enriched =
      row.eventType === 'plugin:lingshu/hitl-suspended' && approvalById
        ? enrichRealtimeHitlCardForReader(rawCard, ctx, approvalById, Date.now())
        : rawCard;
    return [{ seq, event: 'a2ui.surface', data: { message: enriched, turnId: frameTurnId } }];
  }
  if (row.eventType === 'plugin:lingshu/compliance-annotate') {
    const annotations = Array.isArray(payload['annotations']) ? payload['annotations'] : [];
    return annotations.length > 0 ? [{ seq, event: 'compliance.annotate', data: { annotations } }] : [];
  }
  if (row.eventType === 'async_inbox/updated') {
    return [{ seq, event: 'async_inbox.updated', data: payload }];
  }
  if (row.eventType === 'turn/state_changed') {
    const tid = typeof payload['turnId'] === 'string' ? payload['turnId'] : frameTurnId;
    const creditSummary = tid ? terminalCreditsByTurnId?.get(tid) : undefined;
    const queued = payload['queuedItem'];
    if (queued && typeof queued === 'object' && 'text' in queued && typeof queued.text === 'string') {
      payload['queuedItem'] = { ...queued, text: redactInviteSecretsInText(queued.text, sessionTokens) };
    }
    const enrichedPayload = creditSummary
      ? {
          ...payload,
          consumedCredits: creditSummary.consumedCredits,
          creditSettling: creditSummary.hasUnsettledRun,
        }
      : payload;
    return [{ seq, event: 'turn.state', data: enrichedPayload }];
  }
  if (row.eventType === 'card/state_updated') {
    return [{ seq, event: 'card.state', data: payload }];
  }
  if (row.eventType === 'turn/error') {
    return [{ seq, event: 'error', data: payload }];
  }
  return [];
}
