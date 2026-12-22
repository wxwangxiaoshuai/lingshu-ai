import type { FastifyInstance } from 'fastify';
import {
  recoveryRepository, supplementAssetReceipt, userRepository, withPlatformAdminTransaction, withTenantTransaction, type LingShuDb,
} from '@lingshu/db';
import { ApiResult, AppError, AssetRecoverySchema, RecoveryCommandSchema, RecoveryHistorySchema, RecoveryListSchema } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export function registerRecoveryRoutes(app: FastifyInstance, db: LingShuDb, guards: AuthGuards) {
  const read = guards.requireAdminAuth({ permission: 'admin.jobs.read' });
  const manage = guards.requireAdminAuth({ permission: 'admin.jobs.manage' });

  app.get('/jobs/recovery', { preHandler: read }, async req => {
    const query = RecoveryListSchema.parse(req.query);
    const rows = await withPlatformAdminTransaction(db, tx => recoveryRepository.listPlatform(tx, query));
    return ApiResult.ok(rows, req.traceId);
  });

  app.get('/jobs/recovery/history', { preHandler: read }, async req => {
    const { tenantId, caseId } = RecoveryHistorySchema.parse(req.query);
    const events = await withTenantTransaction(db, tenantId, tx => recoveryRepository.history(tx, tenantId, caseId));
    return ApiResult.ok(events.map(({ digest: _digest, idempotencyKey: _key, ...event }) => event), req.traceId);
  });

  app.post('/jobs/recovery/asset-receipt',{preHandler:manage},async req=>{
    const input=AssetRecoverySchema.parse(req.body);
    const {tenantId,caseId,claimId}=input;
    const result=await withTenantTransaction(db,tenantId,tx=>
      supplementAssetReceipt(tx,tenantId,input,req.tenantContext!.userId));
    req.log.info({traceId:req.traceId,tenantId,caseId,claimId},'素材回执补录后等待原任务复核');
    return ApiResult.ok({caseId,revision:result.revision,status:result.status},req.traceId);
  });

  app.post('/jobs/recovery/actions', { preHandler: manage }, async req => {
    const cmd = RecoveryCommandSchema.parse(req.body);
    if (cmd.action === 'ASSIGN') {
      const user = await withPlatformAdminTransaction(db, tx => userRepository.findByIdPlatform(tx, cmd.ownerId));
      if (user?.role !== 'platform_admin' || user.status !== 'ACTIVE') {
        throw AppError.validation({ ownerId: ['请选择有效的平台管理员'] });
      }
    }
    const actor = req.tenantContext!;
    const result = await withTenantTransaction(db, cmd.tenantId, tx =>
      recoveryRepository.command(tx, cmd.tenantId, cmd, actor.userId));
    req.log.info({
      traceId: req.traceId, tenantId: cmd.tenantId, caseId: cmd.caseId, action: cmd.action, revision: result.revision,
    }, '异常案件操作完成');
    return ApiResult.ok({ caseId: result.caseId, revision: result.revision, round: result.round,
      status: result.status, ownerId: result.ownerId }, req.traceId);
  });
}
