import {
  ProactiveBriefPropsSchema,
  type ProactiveBriefProps,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { proactiveBroadcastRepository, userRepository, type TenantTx } from '@lingshu/db';

const SHANGHAI_OFFSET_MS = 8 * 3_600_000;

/** 格式化东八区可读时间戳标签（供 ProactiveBriefPropsSchema 必填 timestampLabel 使用） */
export function formatShanghaiTimestampLabel(date: Date = new Date()): string {
  const cst = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const mm = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(cst.getUTCDate()).padStart(2, '0');
  const hh = String(cst.getUTCHours()).padStart(2, '0');
  const mi = String(cst.getUTCMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export interface LeadAlertMemberLike {
  readonly id: string;
  readonly status: string;
  readonly role: string;
  readonly storeId: string | null;
}

/** 纯函数：基于已批量拉取的租户成员列表确定性解析接收人（避免循环内 N+1 查询） */
export function resolveLeadAlertRecipientsFromMembers(
  members: readonly LeadAlertMemberLike[],
  storeId: StoreId,
  assigneeUserId: UserId | null,
): UserId[] {
  const active = members.filter((m) => m.status === 'ACTIVE');
  if (assigneeUserId) {
    const assignee = active.find((m) => m.id === assigneeUserId);
    if (assignee) return [assignee.id as UserId];
  }
  const managersAndOwners = active.filter(
    (m) => m.role === 'tenant_owner' || (m.role === 'store_manager' && m.storeId === storeId),
  );
  if (managersAndOwners.length > 0) {
    return managersAndOwners.map((m) => m.id as UserId);
  }
  return active[0] ? [active[0].id as UserId] : [];
}

/**
 * 确定性解析防漏单 / 后台降级播报接收人（FR-09）：
 * - 线索已有在职 assigneeUserId：推给该跟进人；
 * - 否则：推给该门店在职 store_manager 与租户在职 tenant_owner。
 */
export async function resolveLeadAlertRecipients(
  tx: TenantTx,
  tenantId: TenantId,
  storeId: StoreId,
  assigneeUserId: UserId | null,
): Promise<UserId[]> {
  const members = await userRepository.listByTenant(tx, tenantId);
  return resolveLeadAlertRecipientsFromMembers(members, storeId, assigneeUserId);
}

/** 批量写入 0 积分 946 管家播报收件箱（经 ProactiveBriefPropsSchema 严格校验） */
export async function pushLeadBroadcastAlertsInTx(
  tx: TenantTx,
  tenantId: TenantId,
  recipients: readonly UserId[],
  payload: ProactiveBriefProps,
): Promise<number> {
  if (recipients.length === 0) return 0;
  const validated = ProactiveBriefPropsSchema.parse(payload);
  const items = recipients.map((userId) => ({
    userId,
    routineId: null,
    runId: null,
    broadcastKind: validated.broadcastKind,
    title: validated.title,
    cardPayload: validated,
  }));
  const inserted = await proactiveBroadcastRepository.insertMany(tx, tenantId, items);
  return inserted.length;
}
