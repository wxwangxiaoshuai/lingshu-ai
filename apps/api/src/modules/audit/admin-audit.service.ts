import {
  AUDIT_TARGET_TYPE_LABELS,
  AppError,
  PLATFORM_TENANT_ID,
  PagedResult,
  SYSTEM_CREDIT_ACTOR_ID,
  auditActionLabel,
  buildAuditSummary,
  defaultAuditTimeRange,
  diffAuditSnapshots,
  redactAuditSnapshot,
  snapshotDisplayName,
  type AuditLogDetailDto,
  type AuditLogListItemDto,
  type AuditLogListQuery,
  type AuditNamedRef,
  type StoreId,
  type TenantId,
  type Logger,
  type UserId,
} from '@lingshu/shared';
import {
  auditRepository,
  storeRepository,
  tenantRepository,
  userRepository,
  withPlatformAdminTransaction,
  type AuditLogRow,
  type LingShuDb,
} from '@lingshu/db';

const ID_PREFIX = /^(aud_|trc_|tn_|usr_|sto_)/;

export function createAdminAuditService(deps: { readonly db: LingShuDb; readonly logger: Logger }) {
  return {
    async list(query: AuditLogListQuery, traceId: string): Promise<PagedResult<AuditLogListItemDto>> {
      const range = resolveRange(query);
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const keyword = query.q ? await resolveKeyword(tx, query.q) : undefined;
        const { rows, total } = await auditRepository.listPlatform(tx, {
          from: range.from,
          to: range.to,
          action: query.action,
          keyword,
          limit: query.pageSize,
          offset: (query.page - 1) * query.pageSize,
        });
        const items = await projectRows(tx, rows);
        deps.logger.info({ traceId, count: items.length, total }, '管理端审计列表查询完成');
        return PagedResult.of(items, { page: query.page, pageSize: query.pageSize, total });
      });
    },

    async getDetail(id: string, traceId: string): Promise<AuditLogDetailDto> {
      if (!id.startsWith('aud_')) throw AppError.notFound('审计记录不存在');
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const row = await auditRepository.findByIdPlatform(tx, id);
        if (!row) throw AppError.notFound('审计记录不存在');
        deps.logger.info({ traceId, auditId: id }, '管理端审计详情查询完成');
        const [item] = await projectRows(tx, [row]);
        const before = redactAuditSnapshot(row.beforeSnapshot);
        const after = redactAuditSnapshot(row.afterSnapshot);
        return {
          ...item!,
          traceId: row.traceId,
          clientIp: row.clientIp,
          summary: buildAuditSummary({
            action: row.action,
            actorName: item!.actor.name,
            tenantName: item!.tenant.name,
            targetName: item!.target.name,
            after,
          }),
          changes: diffAuditSnapshots(before, after),
          raw: { before, after },
        };
      });
    },

    async hasAny(): Promise<boolean> {
      return withPlatformAdminTransaction(deps.db, async (tx) => (await auditRepository.countPlatform(tx)) > 0);
    },
  };
}

export type AdminAuditService = ReturnType<typeof createAdminAuditService>;

function resolveRange(query: AuditLogListQuery): { from: Date; to: Date } {
  if (query.allTime === 'true') {
    return { from: new Date('1970-01-01T00:00:00.000Z'), to: new Date('9999-12-31T23:59:59.999Z') };
  }
  const fallback = defaultAuditTimeRange();
  const from = query.from ? new Date(query.from) : fallback.from;
  const to = query.to ? new Date(query.to) : fallback.to;
  if (from.getTime() > to.getTime()) {
    throw AppError.validation({ from: ['开始时间不能晚于结束时间'] }, '开始时间不能晚于结束时间');
  }
  return { from, to };
}

async function resolveKeyword(
  tx: Parameters<typeof auditRepository.listPlatform>[0],
  raw: string,
) {
  const q = raw.trim();
  if (q.startsWith('aud_')) return { auditId: q };
  if (q.startsWith('trc_')) return { traceId: q };
  if (ID_PREFIX.test(q)) return { exactId: q };
  const tenantIds = await tenantRepository.findIdsByNameLikePlatform(tx, q);
  const actorIds = await userRepository.findIdsByNameLikePlatform(tx, q);
  const storeIds = await storeRepository.findIdsByNameLikePlatform(tx, q);
  return {
    tenantIds: tenantIds.slice(0, 50),
    actorIds,
    targetIds: [...actorIds, ...storeIds],
    snapshotName: q,
  };
}

async function projectRows(
  tx: Parameters<typeof auditRepository.listPlatform>[0],
  rows: readonly AuditLogRow[],
): Promise<AuditLogListItemDto[]> {
  const tenantIds = [...new Set(rows.map((row) => row.tenantId))] as TenantId[];
  const userIds = [...new Set(rows.flatMap((row) => [row.actorUserId, row.targetId]))] as UserId[];
  const storeIds = rows.filter((row) => row.targetType === 'store').map((row) => row.targetId);
  const tenantNames = await tenantRepository.findNamesByIdsPlatform(tx, tenantIds);
  const userNames = await userRepository.findNamesByIdsPlatform(tx, userIds);
  const storeNames = await storeRepository.findNamesByIdsPlatform(tx, storeIds as StoreId[]);
  return rows.map((row) => {
    const action = auditActionLabel(row.action);
    return {
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      action: row.action,
      actionLabel: action.primary,
      ...(action.secondary ? { actionCode: action.secondary } : {}),
      actor: actorRef(row.actorUserId, userNames),
      tenant: tenantRef(row.tenantId, tenantNames),
      target: targetRef(row, tenantNames, userNames, storeNames),
    };
  });
}

function actorRef(id: string, names: Map<string, string>): AuditNamedRef {
  // 系统身份显示「系统」；真人账号已删时与对象口径一致，显示「已删除对象」。
  if (id === SYSTEM_CREDIT_ACTOR_ID || id.startsWith('usr_system')) {
    return { name: '系统', id };
  }
  if (!names.has(id)) return { name: '已删除对象', id };
  return { name: names.get(id)!, id };
}

function tenantRef(id: string, names: Map<string, string>): AuditNamedRef {
  if (id === PLATFORM_TENANT_ID) return { name: '平台', id };
  return { name: names.get(id) ?? '已删除对象', id };
}

function targetRef(
  row: AuditLogRow,
  tenantNames: Map<string, string>,
  userNames: Map<string, string>,
  storeNames: Map<string, string>,
): AuditNamedRef {
  if (row.targetId === row.tenantId) return tenantRef(row.targetId, tenantNames);
  if (userNames.has(row.targetId)) return { name: userNames.get(row.targetId)!, id: row.targetId };
  if (storeNames.has(row.targetId)) return { name: storeNames.get(row.targetId)!, id: row.targetId };
  const snapshotName = snapshotDisplayName(redactAuditSnapshot(row.afterSnapshot) ?? redactAuditSnapshot(row.beforeSnapshot));
  if (snapshotName) return { name: snapshotName, id: row.targetId };
  if (row.targetType === 'user' || row.targetType === 'store' || row.targetType === 'tenant') {
    return { name: '已删除对象', id: row.targetId };
  }
  return { name: AUDIT_TARGET_TYPE_LABELS[row.targetType] ?? '其他对象', id: row.targetId };
}
