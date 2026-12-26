import {
  agentLedgerRepository,
  agentSignalRepository,
  desktopRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  assertPermission,
  IdFactory,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopDeviceId,
  type DesktopSlotId,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';

export interface PgDesktopHandsGatewayStore {
  readonly prepareDispatchInTx: (
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly deviceId: DesktopDeviceId;
      readonly slotId?: DesktopSlotId;
      readonly actionCode: string;
      readonly args: Record<string, unknown>;
    },
  ) => Promise<
    | { readonly ok: true; readonly desktopExecutionId: string }
    | { readonly ok: false; readonly errorCode: string; readonly errorMessage: string }
  >;
  readonly markRunningAfterAck: (tenantId: TenantId, executionId: string, timeoutMs: number) => Promise<void>;
  readonly rollbackDispatchBeforeAck: (
    tenantId: TenantId,
    executionId: string,
    errorCode: string,
    errorMessage: string,
  ) => Promise<void>;
  readonly findExecutionByLedgerId: (
    tenantId: TenantId,
    ledgerEntryId: string,
  ) => Promise<{
    readonly id: string;
    readonly deviceId: DesktopDeviceId;
    readonly storeId: StoreId | null;
    readonly status: string;
    readonly argsJson: Record<string, unknown> | null;
    readonly resultJson: Record<string, unknown> | null;
    readonly evidenceRefsJson: Record<string, unknown> | null;
    readonly errorCode: string | null;
  } | null>;
  readonly cancelQueuedOfflineIfStillQueued: (
    tenantId: TenantId,
    ledgerEntryId: string,
    reason?: string,
  ) => Promise<{
    readonly cancelled: boolean;
    readonly wakeTurnId?: string;
  }>;
}

function isTenantWideRole(role: TenantContext['role']): boolean {
  return role === 'tenant_owner' || role === 'platform_admin';
}

/**
 * 共享 PG 桌面端执行仓储适配器（供 apps/api 与 apps/agent-worker 共用，杜绝双份实现漂移）：
 * - prepareDispatchInTx 在单事务内复核设备/门店/槽位/权限并在 SAVEPOINT 内原子占槽；
 * - markRunningAfterAck 同步更新 desktop_executions.running_deadline_at 与 962 Ledger 截止时间（清除 desktopOfflineQueued）；
 * - cancelQueuedOfflineIfStillQueued 原子取消离线任务并同事务 signalTurn 唤醒 962 Turn。
 */
export function createPgDesktopHandsGatewayStore(db: LingShuDb): PgDesktopHandsGatewayStore {
  return {
    async prepareDispatchInTx(ctx, input) {
      assertPermission(ctx, 'desktop.operate');
      const now = new Date();
      return withTenantTransaction(db, ctx.tenantId, async (tx) => {
        const device = await desktopRepository.findDeviceById(tx, ctx.tenantId, input.deviceId);
        if (!device || device.status !== 'ACTIVE') {
          return { ok: false, errorCode: 'DESKTOP_OFFLINE', errorMessage: '目标桌面设备不存在或已解绑' };
        }
        if (device.paused) {
          return { ok: false, errorCode: 'DESKTOP_PAUSED', errorMessage: '该电脑已开启暂停接单，请先在桌面端恢复接单' };
        }

        let effectiveStoreId = (device.storeId as StoreId | null) ?? null;
        if (input.slotId) {
          const slot = await desktopRepository.findSlotById(tx, ctx.tenantId, input.slotId);
          if (!slot || slot.deviceId !== device.id) {
            return { ok: false, errorCode: 'RESOURCE_NOT_FOUND', errorMessage: '目标浏览器槽位不存在' };
          }
          if (slot.health !== 'READY') {
            return {
              ok: false,
              errorCode: slot.health === 'BUSY' ? 'DESKTOP_SLOT_BUSY' : 'DESKTOP_SLOT_NOT_READY',
              errorMessage: slot.health === 'BUSY' ? '该账号槽位正忙，请稍后重试' : '该账号槽位尚未就绪，请先在桌面端登录',
            };
          }
          if (slot.storeId) {
            effectiveStoreId = slot.storeId as StoreId;
          }
        }

        if (!isTenantWideRole(ctx.role) && (!ctx.storeId || (effectiveStoreId !== null && ctx.storeId !== effectiveStoreId))) {
          return { ok: false, errorCode: 'AUTH_FORBIDDEN', errorMessage: '无权调度非授权门店的桌面设备或槽位' };
        }

        if (effectiveStoreId) {
          const store = await storeRepository.findById(tx, ctx.tenantId, effectiveStoreId);
          if (!store || store.deletedAt || store.status !== 'ACTIVE') {
            return { ok: false, errorCode: 'STORE_FROZEN', errorMessage: '目标门店已停用或不存在，无法执行桌面任务' };
          }
        }

        const desktopExecutionId = IdFactory.desktopExecution();
        const claimed = await desktopRepository.claimSlotForDispatch(
          tx,
          ctx.tenantId,
          {
            id: desktopExecutionId,
            deviceId: input.deviceId,
            slotId: input.slotId ?? null,
            storeId: effectiveStoreId,
            turnId: input.turnId,
            ledgerEntryId: input.executionId,
            idempotencyKey: `dexec:${input.executionId}`,
            actionScope: input.slotId ? 'BROWSER_SLOT' : 'DEVICE_LOCAL',
            actionCode: input.actionCode,
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: String(input.args['taskTitle'] ?? input.actionCode),
            argsJson: input.args,
            createdByUserId: ctx.userId,
          },
          now,
        );
        if (!claimed.acquired) {
          return {
            ok: false,
            errorCode: 'DESKTOP_SLOT_BUSY',
            errorMessage: '目标账号槽位正在执行其他任务，请等待完成后再试',
          };
        }
        return { ok: true, desktopExecutionId: claimed.id };
      });
    },

    async markRunningAfterAck(tenantId, executionId, timeoutMs) {
      const now = new Date();
      const runningDeadlineAt = new Date(now.getTime() + timeoutMs);
      const ledgerDeadlineAt = new Date(now.getTime() + timeoutMs + 2 * 60_000);
      await withTenantTransaction(db, tenantId, async (tx) => {
        await desktopRepository.markRunningAfterAck(tx, tenantId, executionId, runningDeadlineAt, now);
        await agentLedgerRepository.updateWaitDeadlineIfWaiting(
          tx,
          tenantId,
          executionId as AgentLedgerEntryId,
          ledgerDeadlineAt,
          { clearDesktopOfflineQueued: true, now },
        );
      });
    },

    async rollbackDispatchBeforeAck(tenantId, executionId, errorCode, errorMessage) {
      await withTenantTransaction(db, tenantId, (tx) =>
        desktopRepository.rollbackDispatchBeforeAck(tx, tenantId, executionId, errorCode, errorMessage),
      );
    },

    async findExecutionByLedgerId(tenantId, ledgerEntryId) {
      const row = await withTenantTransaction(db, tenantId, (tx) =>
        desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, ledgerEntryId),
      );
      if (!row) return null;
      return {
        id: row.id,
        deviceId: row.deviceId as DesktopDeviceId,
        storeId: (row.storeId as StoreId | null) ?? null,
        status: row.status,
        argsJson: row.argsJson ?? null,
        resultJson: row.resultJson ?? null,
        evidenceRefsJson: row.evidenceRefsJson ?? null,
        errorCode: row.errorCode ?? null,
      };
    },

    async cancelQueuedOfflineIfStillQueued(tenantId, ledgerEntryId, reason) {
      const now = new Date();
      return withTenantTransaction(db, tenantId, async (tx) => {
        const cancelled = await desktopRepository.cancelQueuedOfflineByLedgerId(
          tx,
          tenantId,
          ledgerEntryId,
          reason,
          now,
        );
        if (!cancelled) return { cancelled: false };
        let wakeTurnId: AgentTurnId | undefined;
        if (cancelled.ledgerEntryId) {
          const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
            signalKey: SignalKeys.exec(cancelled.ledgerEntryId as AgentLedgerEntryId),
            idempotencyKey: `user_cancel:${cancelled.id}`,
            targetStatus: 'FAILED',
            resultJson: {
              ok: false,
              errorCode: 'USER_CANCELLED',
              output: reason ?? '用户取消了离线待领任务',
            },
            now,
          });
          if (sig.shouldPublishWake && sig.turnId) {
            wakeTurnId = sig.turnId;
          }
        }
        return { cancelled: true, wakeTurnId };
      });
    },
  };
}
