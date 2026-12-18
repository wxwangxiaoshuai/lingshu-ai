import { randomUUID } from 'node:crypto';
import {
  createDbPool,
  recoveryRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createLogger, type TenantId, type UserId } from '@lingshu/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createRecoveryScanJob, type RecoveryNoticePort } from './recovery-scan.job.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env['TEST_DATABASE_URL'];
const describePg = describe;

describePg('recovery-scan.job 异常通知投递真机集成（P1-3 / AC-51）', () => {
  let pool: DbPoolHandle;
  const tenants: TenantId[] = [];
  const logger = createLogger('recovery-scan-test');

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    pool = createDbPool({ connectionString: TEST_DB_URL!, max: 4 });
    await assertTestPing(await pool.ping(), 'PostgreSQL');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!pool) return;
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      for (const tenantId of tenants) {
        await client.query(`DELETE FROM audit_logs WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM recovery_events WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM recovery_cases WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
      }
      await client.query('COMMIT');
    } finally {
      client.release();
      await pool.close();
    }
  });

  async function seedOverdueCase(label: string) {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
    const tenantId = `tn_rec952_${label}_${suffix}` as TenantId;
    const ownerId = `usr_owner_${suffix}` as UserId;
    const supervisorId = `usr_lead_${suffix}` as UserId;
    tenants.push(tenantId);
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE')`, [tenantId, `952通知_${label}`]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const pastDeadline = new Date(Date.now() - 600_000);
    await withTenantTransaction(pool.db, tenantId, (tx) =>
      recoveryRepository.discover(tx, tenantId, {
        kind: 'REFUND_PLAN_MANUAL_REVIEW',
        objectId: `rfp_${suffix}`,
        evidenceRef: `rfp:rfp_${suffix}:manual_review`,
        ownerId,
        deadline: pastDeadline,
      }),
    );
    return { tenantId, ownerId, supervisorId };
  }

  it('超时升级后向责任人与上级写入可追踪通知再标记已通知', async () => {
    const { tenantId, ownerId, supervisorId } = await seedOverdueCase('ok');
    const job = createRecoveryScanJob({ db: pool.db, logger, supervisorId });
    const res = await job.runOnce({ batchSize: 50 });
    expect(res.escalated).toBeGreaterThanOrEqual(1);
    expect(res.noticesDispatched).toBeGreaterThanOrEqual(1);

    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const eventsRes = await client.query(
        `SELECT action, notify_pending FROM recovery_events WHERE tenant_id = $1`,
        [tenantId],
      );
      expect(eventsRes.rows.every((r) => r.notify_pending === false)).toBe(true);
      expect(eventsRes.rows.some((r) => r.action === 'ESCALATE')).toBe(true);

      const auditsRes = await client.query(
        `SELECT actor_user_id, after_snapshot FROM audit_logs WHERE tenant_id = $1 AND action = 'recovery.notice.sent'`,
        [tenantId],
      );
      const escalateNotices = auditsRes.rows.filter(
        (r) => (r.after_snapshot as { caseAction?: string })?.caseAction === 'ESCALATE',
      );
      const recipients = escalateNotices.map((r) => r.actor_user_id).sort();
      expect(recipients).toEqual([ownerId, supervisorId].sort());
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it('通知端口发送失败时整笔回滚，事件保持待通知', async () => {
    const { tenantId, supervisorId } = await seedOverdueCase('fail');
    const failingPort: RecoveryNoticePort = {
      async deliver() {
        throw new Error('模拟通知通道不可用');
      },
    };
    const job = createRecoveryScanJob({ db: pool.db, logger, supervisorId, noticePort: failingPort });
    await job.runOnce({ batchSize: 50 });

    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const eventsRes = await client.query(
        `SELECT notify_pending FROM recovery_events WHERE tenant_id = $1`,
        [tenantId],
      );
      expect(eventsRes.rows.length).toBeGreaterThanOrEqual(1);
      expect(eventsRes.rows.every((r) => r.notify_pending === true)).toBe(true);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });
});
