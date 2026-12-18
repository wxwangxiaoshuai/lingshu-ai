import { agentHandoffRepository, withTenantTransaction, type AgentHandoffRow, type LingShuDb, type TenantTx } from '@lingshu/db';
import type { HandoffId, LeadId, TenantId } from '@lingshu/shared';

export type LeadExpiryHandler = (
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    readonly handoffId: HandoffId;
    readonly leadId: LeadId;
    readonly toAgentCode: string;
    readonly sourceSessionId?: string | null;
    readonly sourceThreadId?: string | null;
    readonly sourceTurnId?: string | null;
  },
) => Promise<{ readonly cardStateSeq?: number | null }>;

/** 交接单、线索与回放事件必须同事务提交，失败时保留下一轮巡检的重试机会。 */
export function expireHandoff(db: LingShuDb, row: AgentHandoffRow, now: Date, settle?: LeadExpiryHandler) {
  const tenantId = row.tenantId as TenantId;
  const handoffId = row.id as HandoffId;
  return withTenantTransaction(db, tenantId, async (tx) => {
    if (!(await agentHandoffRepository.markExpired(tx, tenantId, handoffId, now))) return null;
    if (row.bizEntityType !== 'LEAD') return { cardStateSeq: null };
    if (!row.bizEntityId || !settle) throw new Error('线索交接缺失业务主键或过期处理器');
    return settle(tx, tenantId, {
      handoffId,
      leadId: row.bizEntityId as LeadId,
      toAgentCode: row.toAgentCode,
      sourceSessionId: row.sourceSessionId,
      sourceThreadId: row.sourceThreadId,
      sourceTurnId: row.sourceTurnId,
    });
  });
}
