import { describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  desktopRepository,
  storeRepository,
  viralRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { IdFactory } from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { createViralDesktopSettledHandler } from './viral-desktop-settled.handler.js';

describe('createViralDesktopSettledHandler (R2-P1-1 真机 PG 集成测试)', () => {
  it('跨批次还原 7 天同账号 peers 参与 evaluateBenchmarkHighPotential 评分、去重入库并批量抢占播报权，同时拦截风控熔断与解析降级', async () => {
    const env = requireTestEnv({ database: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });

    const tenantId = IdFactory.tenant();
    const storeId = IdFactory.store();
    const userId = IdFactory.user();
    const deviceId = IdFactory.desktopDevice();
    const monitorId = IdFactory.viralMonitor();
    const execLedger1 = IdFactory.agentLedgerEntry();
    const execLedger2 = IdFactory.agentLedgerEntry();
    const metricsLedger = IdFactory.agentLedgerEntry();
    const metricsRiskLedger = IdFactory.agentLedgerEntry();
    const metricsDegradedLedger = IdFactory.agentLedgerEntry();
    const publishItemId = IdFactory.viralPublishItem();

    const ingestMetricsSnapshot = vi.fn().mockResolvedValue(undefined);
    const settlePublishOutcome = vi.fn().mockResolvedValue(undefined);

    try {
      const now = new Date();
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await storeRepository.create(tx, { id: storeId, tenantId, name: '测试口腔店', status: 'ACTIVE' });
        await desktopRepository.insertDevice(tx, tenantId, {
          id: deviceId,
          storeId,
          deviceName: '测试主机',
          platform: 'macos',
          osVersion: '15.2',
          appVersion: '0.1.0',
          tokenHash: 'hash_925_t5',
          status: 'ACTIVE',
          paused: false,
          boundByUserId: userId,
          lastSeenAt: now,
        });
        await viralRepository.upsertMonitor(tx, tenantId, {
          id: monitorId,
          storeId,
          monitorType: 'BENCHMARK_ACCOUNT',
          platform: 'douyin',
          targetValue: 'sec_author_925',
          displayName: '对标大号',
          sensitivity: 'STANDARD',
          status: 'ACTIVE',
          createdBy: userId,
        });

        // 批次 1：5 条常规基线样本（同作者 sec_author_925，互动约 100）
        const d1 = IdFactory.desktopExecution();
        await desktopRepository.claimSlotForDispatch(
          tx,
          tenantId,
          {
            id: d1,
            deviceId,
            slotId: null,
            storeId,
            turnId: null,
            ledgerEntryId: execLedger1,
            idempotencyKey: `dexec:${execLedger1}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'viral.benchmark_sweep',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '对标巡检1',
            argsJson: { platform: 'douyin', storeId, monitorId },
            createdByUserId: userId,
          },
          now,
        );
        await desktopRepository.markExecutionTerminalResult(
          tx,
          tenantId,
          deviceId,
          d1,
          {
            status: 'COMPLETED',
            resultJson: {
              ok: true,
              data: {
                degraded: false,
                items: [1, 2, 3, 4, 5].map((n) => ({
                  workId: `w_base_${n}`,
                  authorId: 'sec_author_925',
                  authorName: '对标大号',
                  title: `常规视频${n}`,
                  url: `https://www.douyin.com/video/w_base_${n}`,
                  likes: 80 + n * 5,
                  collects: 10,
                  comments: 5,
                  publishedAtIso: new Date(now.getTime() - n * 24 * 3_600_000).toISOString(),
                })),
              },
            },
          },
          now,
        );

        // 批次 2：仅 1 条超高互动爆款（依赖批次 1 存入的 7 天 peers + metricsJson.authorId 才能评出高潜！）
        const d2 = IdFactory.desktopExecution();
        await desktopRepository.claimSlotForDispatch(
          tx,
          tenantId,
          {
            id: d2,
            deviceId,
            slotId: null,
            storeId,
            turnId: null,
            ledgerEntryId: execLedger2,
            idempotencyKey: `dexec:${execLedger2}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'viral.benchmark_sweep',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '对标巡检2',
            argsJson: { platform: 'douyin', storeId, monitorId },
            createdByUserId: userId,
          },
          now,
        );
        await desktopRepository.markExecutionTerminalResult(
          tx,
          tenantId,
          deviceId,
          d2,
          {
            status: 'COMPLETED',
            resultJson: {
              ok: true,
              data: {
                degraded: false,
                items: [
                  {
                    workId: 'w_viral_hit',
                    authorId: 'sec_author_925',
                    authorName: '对标大号',
                    title: '突然爆掉的洗牙视频',
                    url: 'https://www.douyin.com/video/w_viral_hit',
                    likes: 2500,
                    collects: 600,
                    comments: 150,
                    publishedAtIso: now.toISOString(),
                  },
                ],
              },
            },
          },
          now,
        );

        // 效果回采执行记录（下架 UNAVAILABLE）
        const d3 = IdFactory.desktopExecution();
        await desktopRepository.claimSlotForDispatch(
          tx,
          tenantId,
          {
            id: d3,
            deviceId,
            slotId: null,
            storeId,
            turnId: null,
            ledgerEntryId: metricsLedger,
            idempotencyKey: `dexec:${metricsLedger}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'viral.metrics_collect',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '作品回采',
            argsJson: { platform: 'wechat_channels', publishItemId, windowType: '24H' },
            createdByUserId: userId,
          },
          now,
        );
        await desktopRepository.markExecutionTerminalResult(
          tx,
          tenantId,
          deviceId,
          d3,
          {
            status: 'COMPLETED',
            resultJson: {
              ok: true,
              data: {
                visibility: 'UNAVAILABLE',
                impressions: null,
                plays: null,
                likes: null,
                collects: null,
                comments: null,
                shares: null,
              },
            },
          },
          now,
        );

        // 效果回采执行记录（P1-1：强风控熔断 riskCircuitOpen: true）
        const d4 = IdFactory.desktopExecution();
        await desktopRepository.claimSlotForDispatch(
          tx,
          tenantId,
          {
            id: d4,
            deviceId,
            slotId: null,
            storeId,
            turnId: null,
            ledgerEntryId: metricsRiskLedger,
            idempotencyKey: `dexec:${metricsRiskLedger}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'viral.metrics_collect',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '作品回采风控熔断',
            argsJson: { platform: 'douyin', publishItemId, windowType: '24H' },
            createdByUserId: userId,
          },
          now,
        );
        await desktopRepository.markExecutionTerminalResult(
          tx,
          tenantId,
          deviceId,
          d4,
          {
            status: 'COMPLETED',
            resultJson: {
              ok: true,
              data: {
                visibility: 'AVAILABLE',
                riskCircuitOpen: true,
                impressions: null,
                plays: null,
                likes: null,
                collects: null,
                comments: null,
                shares: null,
              },
            },
          },
          now,
        );

        // 效果回采执行记录（P2-2：解析缺失 degraded: true）
        const d5 = IdFactory.desktopExecution();
        await desktopRepository.claimSlotForDispatch(
          tx,
          tenantId,
          {
            id: d5,
            deviceId,
            slotId: null,
            storeId,
            turnId: null,
            ledgerEntryId: metricsDegradedLedger,
            idempotencyKey: `dexec:${metricsDegradedLedger}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'viral.metrics_collect',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '作品回采解析降级',
            argsJson: { platform: 'douyin', publishItemId, windowType: '24H' },
            createdByUserId: userId,
          },
          now,
        );
        await desktopRepository.markExecutionTerminalResult(
          tx,
          tenantId,
          deviceId,
          d5,
          {
            status: 'COMPLETED',
            resultJson: {
              ok: true,
              data: {
                visibility: 'AVAILABLE',
                degraded: true,
                impressions: null,
                plays: null,
                likes: null,
                collects: null,
                comments: null,
                shares: null,
              },
            },
          },
          now,
        );
      });

      const handler = createViralDesktopSettledHandler({
        db: dbHandle.db,
        viralPublishService: { settlePublishOutcome },
        viralRoiService: { ingestMetricsSnapshot },
      });

      // 执行批次 1：5 条基线入库，记录 monitorId/authorName/publishedAt/metricsJson.authorId
      const r1 = await handler({
        tenantId,
        desktopExecutionId: execLedger1,
        actionCode: 'viral.benchmark_sweep',
        storeId,
        platform: 'douyin',
        monitorId,
      });
      expect(r1).toMatchObject({ ok: true, inserted: 5 });

      // 验证 listRecentBenchmarkSamples 能完整还原 5 条历史样本的 authorId
      const history = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        viralRepository.listRecentBenchmarkSamples(tx, tenantId, storeId, 'douyin'),
      );
      expect(history).toHaveLength(5);
      expect(history.every((h) => h.authorId === 'sec_author_925')).toBe(true);

      // 执行批次 2：单条爆款结合 5 条历史 peers 命中高潜并抢占播报权
      const r2 = await handler({
        tenantId,
        desktopExecutionId: execLedger2,
        actionCode: 'viral.benchmark_sweep',
        storeId,
        platform: 'douyin',
        monitorId,
      });
      expect(r2).toMatchObject({ ok: true, inserted: 1, newlyHighPotentialCount: 1 });

      // 执行效果回采：UNAVAILABLE 透传给 viralRoiService.ingestMetricsSnapshot
      const r3 = await handler({
        tenantId,
        desktopExecutionId: metricsLedger,
        actionCode: 'viral.metrics_collect',
        publishItemId,
        windowType: '24H',
      });
      expect(r3).toMatchObject({ ok: true, visibility: 'UNAVAILABLE' });
      expect(ingestMetricsSnapshot).toHaveBeenCalledWith(
        tenantId,
        expect.objectContaining({
          publishItemId,
          windowType: '24H',
          status: 'UNAVAILABLE',
          plays: null,
          likes: null,
        }),
      );

      // P1-1 / P2-2：强风控熔断与解析缺失降级均跳过，绝不误写 COLLECTED 空快照
      ingestMetricsSnapshot.mockClear();
      const r4 = await handler({
        tenantId,
        desktopExecutionId: metricsRiskLedger,
        actionCode: 'viral.metrics_collect',
        publishItemId,
        windowType: '24H',
      });
      expect(r4).toEqual({ skipped: true, actionCode: 'viral.metrics_collect', reason: 'RISK_CIRCUIT_OPEN' });
      expect(ingestMetricsSnapshot).not.toHaveBeenCalled();

      const r5 = await handler({
        tenantId,
        desktopExecutionId: metricsDegradedLedger,
        actionCode: 'viral.metrics_collect',
        publishItemId,
        windowType: '24H',
      });
      expect(r5).toEqual({ skipped: true, actionCode: 'viral.metrics_collect', reason: 'METRICS_PARSE_DEGRADED' });
      expect(ingestMetricsSnapshot).not.toHaveBeenCalled();
    } finally {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM viral_radar_items WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM viral_monitors WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM desktop_executions WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM desktop_devices WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tenantId}'`);
      });
      await dbHandle.close();
    }
  });
});
