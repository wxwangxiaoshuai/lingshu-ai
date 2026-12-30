import type {
  LegalLedgerNodeInput,
  LegalLedgerStatus,
} from '@lingshu/shared';
import { addDaysToDateKey, diffDateKeys } from '@lingshu/db';

/** 获取东八区自然日 YYYY-MM-DD */
export function formatShanghaiDateKey(now: Date = new Date()): string {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  return cst.toISOString().slice(0, 10);
}

/**
 * 计算合同履约台账当前状态（纯函数）：
 * - RENEWED / TERMINATED 保持终态；
 * - 无未完成节点且缺 expiryDate -> PENDING_DATE；
 * - 存在 PENDING 节点且最早剩余天数 <= 30 -> EXPIRING_SOON；
 * - 其余 -> ACTIVE。
 */
export function computeLedgerStatus(input: {
  readonly currentStatus?: LegalLedgerStatus;
  readonly expiryDate: string | null;
  readonly nodes: readonly { readonly status: string; readonly dueDate: string }[];
  readonly todayCn: string;
}): LegalLedgerStatus {
  if (input.currentStatus === 'RENEWED' || input.currentStatus === 'TERMINATED') {
    return input.currentStatus;
  }
  const pendingNodes = input.nodes.filter((n) => n.status === 'PENDING');
  if (pendingNodes.length === 0 && !input.expiryDate) {
    return 'PENDING_DATE';
  }
  const minDaysLeft = pendingNodes.reduce((min, n) => {
    const d = diffDateKeys(n.dueDate, input.todayCn);
    return d < min ? d : min;
  }, Number.POSITIVE_INFINITY);
  if (minDaysLeft <= 30) {
    return 'EXPIRING_SOON';
  }
  return 'ACTIVE';
}

/** 根据合同到期日与自动续约提前通知天数，自动补齐默认关键履约节点 */
export function buildAutoNodesForLedger(input: {
  readonly expiryDate: string | null | undefined;
  readonly autoRenew: boolean;
  readonly autoRenewNoticeDays: number | null | undefined;
  readonly existingNodes: readonly LegalLedgerNodeInput[];
}): LegalLedgerNodeInput[] {
  const out = [...input.existingNodes];
  if (input.expiryDate && !out.some((n) => n.nodeType === 'CONTRACT_EXPIRY')) {
    out.push({
      nodeType: 'CONTRACT_EXPIRY',
      label: '合同到期日',
      dueDate: input.expiryDate,
    });
  }
  if (
    input.expiryDate &&
    input.autoRenew &&
    input.autoRenewNoticeDays &&
    input.autoRenewNoticeDays > 0 &&
    !out.some((n) => n.nodeType === 'AUTO_RENEW_NOTICE')
  ) {
    out.push({
      nodeType: 'AUTO_RENEW_NOTICE',
      label: `自动续约解约通知截止（提前 ${input.autoRenewNoticeDays} 天）`,
      dueDate: addDaysToDateKey(input.expiryDate, -input.autoRenewNoticeDays),
    });
  }
  return out.slice(0, 12);
}
