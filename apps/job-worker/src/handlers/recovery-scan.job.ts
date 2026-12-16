import {
  auditRepository,
  recoveryAuditRepository,
  recoveryRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { IdFactory, type Logger, type TenantId, type TraceId, type UserId } from '@lingshu/shared';

const DEFAULT_ONCALL_OWNER_ID = 'usr_platform_oncall' as UserId;
const DEFAULT_ONCALL_SUPERVISOR_ID = 'usr_platform_oncall_lead' as UserId;

/** 异常案件通知待发送事件（来自 recovery_events.notify_pending） */
export interface RecoveryNoticeInput {
  readonly eventId: string;
  readonly caseId: string;
  readonly action: string;
  readonly evidenceRef: string | null;
  readonly recipientId: UserId;
  readonly recipientRole: 'OWNER' | 'SUPERVISOR';
  readonly traceId: TraceId;
}

/**
 * 通知端口：在调用方的租户事务内落可追踪的发送记录，抛错即整笔回滚，事件保持待通知。
 * 外部通道（短信/IM）后续以适配器接入，仍须遵循「成功后才标记已通知」。
 */
export interface RecoveryNoticePort {
  deliver(tx: Parameters<typeof auditRepository.append>[0], tenantId: TenantId, input: RecoveryNoticeInput): Promise<void>;
}

/** 默认适配器：向责任人写入可追踪的审计通知记录，管理端待办按接收人读取 */
export const auditRecoveryNoticePort: RecoveryNoticePort = {
  async deliver(tx, tenantId, input) {
    await auditRepository.append(tx, {
      tenantId,
      actorUserId: input.recipientId,
      action: 'recovery.notice.sent',
      targetType: 'recovery_case',
      targetId: input.caseId,
      traceId: input.traceId,
      afterSnapshot: {
        eventId: input.eventId, caseAction: input.action, recipientRole: input.recipientRole,
        recipientId: input.recipientId, evidenceRef: input.evidenceRef,
      },
    });
  },
};

export interface RecoveryScanJobDeps {
  readonly db: LingShuDb;
  readonly logger: Logger;
  readonly defaultOwnerId?: UserId;
  /** 超时升级后的上级接收人；未配置时只通知案件责任人 */
  readonly supervisorId?: UserId;
  readonly noticePort?: RecoveryNoticePort;
}

/**
 * 952 AC-34 / AC-51 / BR-19 七组全量对账异常采集与复核验证任务：
 * 1) 跨租户只读枚举七组异常（付款未履约、已退未回收、工具失败净扣、成功未结、冻结超时、文档超时排队与退役向量、月赠逾期），
 *    按租户并发 4 进入租户事务登记案件，单家失败不阻断其他企业；
 * 2) 消费处于 REVIEW 状态的案件，重读真实领域凭据，确认消除才关闭（VERIFIED），否则退回（REJECTED）。
 */
export function createRecoveryScanJob(deps: RecoveryScanJobDeps) {
  const defaultOwnerId = deps.defaultOwnerId ?? DEFAULT_ONCALL_OWNER_ID;
  const supervisorId = deps.supervisorId ?? DEFAULT_ONCALL_SUPERVISOR_ID;

  return {
    async runOnce(opts?: { readonly batchSize?: number; readonly now?: Date }) {
      const batchSize = Math.min(100, Math.max(10, opts?.batchSize ?? 100));
      const now = opts?.now ?? new Date();

      const discovered = await withPlatformAdminTransaction(deps.db, (tx) =>
        recoveryAuditRepository.scanSevenGroupsPlatform(tx, now, batchSize),
      );

      // 按租户聚合，并发 4 登记异常案件，单租户失败记录日志不阻断其他租户
      const byTenant = new Map<TenantId, (typeof discovered)[number][]>();
      for (const item of discovered) {
        const list = byTenant.get(item.tenantId) ?? [];
        list.push(item);
        byTenant.set(item.tenantId, list);
      }

      const tenantIds = Array.from(byTenant.keys());
      let casesRecorded = 0;
      let discoveryFailures = 0;
      const countsByKind: Record<string, number> = {};

      for (let i = 0; i < tenantIds.length; i += 4) {
        const slice = tenantIds.slice(i, i + 4);
        await Promise.all(
          slice.map(async (tenantId) => {
            const items = byTenant.get(tenantId) ?? [];
            try {
              await withTenantTransaction(deps.db, tenantId, async (tx) => {
                for (const item of items) {
                  await recoveryRepository.discover(tx, tenantId, {
                    kind: item.kind,
                    objectId: item.objectId,
                    evidenceRef: item.evidenceRef,
                    ownerId: defaultOwnerId,
                    deadline: item.deadline,
                  });
                  casesRecorded += 1;
                  countsByKind[item.kind] = (countsByKind[item.kind] ?? 0) + 1;
                }
              });
            } catch (err) {
              discoveryFailures += 1;
              deps.logger.error({ tenantId, err }, '异常对账案件登记失败，已隔离跳过单租户');
            }
          }),
        );
      }

      // 阶段 B：复核验证消费者（逐案件重读真实领域凭据决定 VERIFIED / REJECTED）
      const reviewing = await withPlatformAdminTransaction(deps.db, (tx) =>
        recoveryRepository.listReviewingPlatform(tx, batchSize),
      );
      let verifiedCount = 0;
      let rejectedCount = 0;

      for (const row of reviewing) {
        const tenantId = row.tenantId as TenantId;
        try {
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            const stillPresent = await recoveryAuditRepository.isAnomalyStillPresent(
              tx,
              tenantId,
              row.kind,
              row.objectId,
            );
            const action = stillPresent ? 'REJECTED' : 'VERIFIED';
            await recoveryRepository.review(tx, tenantId, {
              caseId: row.id,
              round: row.round,
              revision: row.revision,
              evidenceRef: `${row.kind}:${row.objectId}:r${row.round}:rev${row.revision}:${action.toLowerCase()}`,
              idempotencyKey: `review:${row.id}:r${row.round}:rev${row.revision}`,
              action,
            });
            if (action === 'VERIFIED') verifiedCount += 1;
            else rejectedCount += 1;
          });
        } catch (err) {
          deps.logger.warn({ tenantId, caseId: row.id, kind: row.kind, err }, '异常案件复核核验失败，留待下轮重试');
        }
      }

      const overdue = await withPlatformAdminTransaction(deps.db, (tx) =>
        recoveryRepository.listOverduePlatform(tx, now, batchSize),
      );
      let escalated = 0;
      for (const row of overdue) {
        try {
          await withTenantTransaction(deps.db, row.tenantId as TenantId, (tx) =>
            recoveryRepository.escalate(tx, row.tenantId as TenantId, row.id));
          escalated += 1;
        } catch (err) {
          deps.logger.warn({ tenantId: row.tenantId, caseId: row.id, err }, '异常案件超时升级失败');
        }
      }
      const pendingNotices = await withPlatformAdminTransaction(deps.db, (tx) =>
        recoveryRepository.listNotifyPendingPlatform(tx, batchSize),
      );
      let noticesDispatched = 0;
      const noticePort = deps.noticePort ?? auditRecoveryNoticePort;
      for (const event of pendingNotices) {
        try {
          // 通知记录与「已通知」标记同事务：发送失败整笔回滚，事件保持待通知等待下轮重试
          await withTenantTransaction(deps.db, event.tenantId as TenantId, async (tx) => {
            const traceId = IdFactory.trace();
            const base = {
              eventId: event.id, caseId: event.caseId, action: event.action,
              evidenceRef: event.evidenceRef ?? null, traceId,
            };
            await noticePort.deliver(tx, event.tenantId as TenantId, {
              ...base, recipientId: event.ownerId as UserId, recipientRole: 'OWNER',
            });
            if (event.action === 'ESCALATE' && supervisorId) {
              await noticePort.deliver(tx, event.tenantId as TenantId, {
                ...base, recipientId: supervisorId, recipientRole: 'SUPERVISOR',
              });
            }
            await recoveryRepository.markNotified(tx, event.tenantId as TenantId, event.id);
          });
          noticesDispatched += 1;
        } catch (err) {
          deps.logger.warn({ tenantId: event.tenantId, eventId: event.id, err }, '异常案件通知发送失败，保持待通知');
        }
      }

      return {
        scannedAnomalies: discovered.length,
        escalated,
        noticesDispatched,
        casesRecorded,
        discoveryFailures,
        countsByKind,
        reviewed: reviewing.length,
        verifiedCount,
        rejectedCount,
      };
    },
  };
}
