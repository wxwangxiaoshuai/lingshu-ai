import { downgradeHandsEntryToReconcileInTx } from '@lingshu/agent-runtime';
import { agentSignalRepository, type TenantTx } from '@lingshu/db';
import {
  isGeoDesktopActionCode,
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopDeviceId,
  type Logger,
  type TenantId,
} from '@lingshu/shared';
import type { RedisHandle } from '@lingshu/redis';

type DesktopRedisClient = RedisHandle['client'];

export const REVOKED_BLACKLIST_TTL_SEC = 120;

const GETDEL_ONLINE_LUA = `
local raw = redis.call('GET', KEYS[1])
if raw then
  redis.call('DEL', KEYS[1])
end
return raw
`;

export interface DesktopUnbindCleanupItem {
  readonly id: string;
  readonly turnId: string | null;
  readonly ledgerEntryId: string | null;
  readonly actionCode: string;
  readonly argsJson: Record<string, unknown> | null;
}

export interface GeoDesktopSettledItem {
  readonly tenantId: TenantId;
  readonly desktopExecutionId?: string;
  readonly probeResultId?: string;
  readonly terminalClass: 'CANCELLED' | 'RECONCILE_REQUIRED';
}

export interface DesktopUnbindSettleResult {
  readonly wakes: string[];
  readonly committed: Array<{ sessionId: string; lastSeq: number }>;
  readonly geoSettledItems: GeoDesktopSettledItem[];
}

function safeParseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function probeResultIdOf(argsJson: Record<string, unknown> | null): string | undefined {
  return typeof argsJson?.['probeResultId'] === 'string' ? argsJson['probeResultId'] : undefined;
}

/** 解绑事务内：取消待领任务并唤醒 Turn，在途任务降为待人工核实 */
export async function settleDesktopUnbindInTx(
  tx: TenantTx,
  tenantId: TenantId,
  cleanup: {
    readonly cancelledOffline: readonly DesktopUnbindCleanupItem[];
    readonly inFlightReconcile: readonly DesktopUnbindCleanupItem[];
  },
  now: Date,
): Promise<DesktopUnbindSettleResult> {
  const wakes: string[] = [];
  const committed: Array<{ sessionId: string; lastSeq: number }> = [];
  const geoSettledItems: GeoDesktopSettledItem[] = [];

  for (const item of cleanup.cancelledOffline) {
    if (isGeoDesktopActionCode(item.actionCode)) {
      geoSettledItems.push({
        tenantId,
        desktopExecutionId: item.ledgerEntryId ?? item.id,
        probeResultId: probeResultIdOf(item.argsJson),
        terminalClass: 'CANCELLED',
      });
    }
    if (!item.ledgerEntryId) continue;
    const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
      signalKey: SignalKeys.exec(item.ledgerEntryId as AgentLedgerEntryId),
      idempotencyKey: `device_unbound:${item.id}`,
      targetStatus: 'FAILED',
      resultJson: { ok: false, errorCode: 'DEVICE_UNBOUND', output: '设备已解绑，待领任务自动取消' },
      now,
    });
    if (sig.shouldPublishWake && sig.turnId) wakes.push(sig.turnId);
  }

  for (const item of cleanup.inFlightReconcile) {
    if (isGeoDesktopActionCode(item.actionCode)) {
      geoSettledItems.push({
        tenantId,
        desktopExecutionId: item.ledgerEntryId ?? item.id,
        probeResultId: probeResultIdOf(item.argsJson),
        terminalClass: 'RECONCILE_REQUIRED',
      });
    }
    if (!item.turnId || !item.ledgerEntryId) continue;
    const downgraded = await downgradeHandsEntryToReconcileInTx(
      tx,
      tenantId,
      item.turnId as AgentTurnId,
      item.ledgerEntryId as AgentLedgerEntryId,
      now,
      { reason: 'DEVICE_UNBOUND_IN_FLIGHT', summary: '任务执行期间设备被解绑，请人工核实平台状态' },
    );
    if (downgraded) committed.push(downgraded);
  }

  return { wakes, committed, geoSettledItems };
}

/** 事务提交后写撤销黑名单、清心跳并按最新实例路由强踢 */
export async function kickRevokedDesktopDevice(deps: {
  readonly redis: DesktopRedisClient;
  readonly logger: Logger;
  readonly tenantId: TenantId;
  readonly deviceId: DesktopDeviceId;
}): Promise<void> {
  const { redis, logger, tenantId, deviceId } = deps;
  await redis.set(RedisKeys.desktopRevoked(tenantId, deviceId), '1', 'EX', REVOKED_BLACKLIST_TTL_SEC);
  const onlineKey = RedisKeys.desktopOnline(tenantId, deviceId);
  const latestRouteRaw = (await redis.eval(GETDEL_ONLINE_LUA, 1, onlineKey)) as string | null;
  const latestRoute = safeParseJson<{ instanceId?: string }>(latestRouteRaw);
  if (!latestRoute?.instanceId) return;
  await redis
    .publish(
      RedisKeys.desktopInstanceChannel(latestRoute.instanceId),
      JSON.stringify({ kind: 'KICK', tenantId, deviceId }),
    )
    .catch((err) => {
      logger.warn({ err, tenantId, deviceId }, '发布桌面端 KICK 强踢信号失败');
    });
}

export async function publishDesktopUnbindFollowups(deps: {
  readonly redis: DesktopRedisClient;
  readonly logger: Logger;
  readonly tenantId: TenantId;
  readonly deviceId: DesktopDeviceId;
  readonly wakes: readonly string[];
  readonly committed: ReadonlyArray<{ sessionId: string; lastSeq: number }>;
}): Promise<void> {
  const { redis, logger, tenantId, deviceId, wakes, committed } = deps;
  if (committed.length > 0) {
    const res = await Promise.allSettled(
      committed.map((s) =>
        redis.publish(RedisKeys.agentSessionCommittedChannel(tenantId, s.sessionId as never), String(s.lastSeq)),
      ),
    );
    const failed = res.filter((r) => r.status === 'rejected').length;
    if (failed > 0) logger.warn({ tenantId, deviceId, failed }, '解绑后发布会话提交通知部分失败');
  }
  if (wakes.length === 0) return;
  const res = await Promise.allSettled(wakes.map((t) => redis.publish(RedisKeys.agentTurnWakeChannel(), t)));
  const failed = res.filter((r) => r.status === 'rejected').length;
  if (failed > 0) logger.warn({ tenantId, deviceId, failed }, '解绑后发布 Turn 唤醒通知部分失败');
}
