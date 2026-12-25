import type { FastifyInstance } from 'fastify';
import {
  recoveryRepository, supplementAssetReceipt, userRepository, wecomGroupRepository,
  withPlatformAdminTransaction, withTenantTransaction, type LingShuDb,
} from '@lingshu/db';
import {
  ApiResult, AppError, AssetRecoverySchema, RecoveryCommandSchema, RecoveryHistorySchema, RecoveryListSchema,
  ResolveWecomGroupBroadcastRecoveryBodySchema,
} from '@lingshu/shared';
import { finalizeGroupBroadcastStatusInTx } from '@lingshu/core-domains/wecom';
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

  /**
   * 952 企微客户群精准群发 UNKNOWN 批次三态裁决写回（R3-P1-6 / R4-P1-2 / R4-P1-7）：
   * 1) 锁核 recovery_cases(id, kind, objectId) 案件-对象绑定；
   * 2) 先调 recoveryRepository.command(REQUEST_REVIEW) 识别幂等重放（清洗限长 evidenceRef）；
   * 3) 仅新建事件时锁核 dispatchStatus === 'UNKNOWN'，三态写回（ATTACH_MSGID 回填非空 dispatchedAt）并收敛主单状态。
   */
  app.post('/jobs/recovery/wecom-group-broadcast', { preHandler: manage }, async (req) => {
    const input = ResolveWecomGroupBroadcastRecoveryBodySchema.parse(req.body);
    const actor = req.tenantContext!;
    const now = new Date();
    const safeMsg = (input.wecomMsgId ?? 'none').replace(/[^\w.-]/g, '_').slice(0, 64);
    const evidenceRef = `wgbd:${input.dispatchId}:${input.action}:${safeMsg}`.slice(0, 160);

    const outcome = await withTenantTransaction(db, input.tenantId, async (tx) => {
      const incident = await recoveryRepository.lockByIdKindAndObject(
        tx,
        input.tenantId,
        input.caseId,
        'WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN',
        input.dispatchId,
      );
      if (!incident) {
        throw AppError.conflict('异常案件与客户群群发派发单不匹配');
      }
      const beforeRevision = incident.revision;

      const cmdRes = await recoveryRepository.command(
        tx,
        input.tenantId,
        {
          tenantId: input.tenantId,
          caseId: input.caseId,
          action: 'REQUEST_REVIEW',
          round: input.round,
          revision: input.revision,
          evidenceRef,
          idempotencyKey: input.idempotencyKey,
        },
        actor.userId,
      );

      // 若命中同一 idempotencyKey 幂等重放（revision 已前移），直接幂等返回不再改动派发单
      if (beforeRevision !== input.revision) {
        return { replayed: true, caseStatus: cmdRes.status, revision: cmdRes.revision };
      }

      const dispatch = await wecomGroupRepository.lockDispatchById(tx, input.tenantId, input.dispatchId);
      if (!dispatch || dispatch.dispatchStatus !== 'UNKNOWN') {
        throw AppError.conflict('目标客户群群发派发单当前不处于待核实（UNKNOWN）状态');
      }

      if (input.action === 'ATTACH_MSGID') {
        await wecomGroupRepository.updateDispatch(tx, input.tenantId, input.dispatchId, {
          dispatchStatus: 'DISPATCHED',
          wecomMsgId: input.wecomMsgId!.trim(),
          dispatchedAt: now,
          resolutionNote: input.reason ?? '管理员补录企微消息 ID 待回执轮询',
        });
      } else if (input.action === 'CONFIRM_FAILED') {
        await wecomGroupRepository.updateDispatch(tx, input.tenantId, input.dispatchId, {
          dispatchStatus: 'FAILED',
          resolutionNote: input.reason ?? '管理员核实该批次未送达企微，已释放当日群发槽位',
        });
        await wecomGroupRepository.updateTargetsStatusByDispatch(
          tx,
          input.tenantId,
          input.dispatchId,
          ['QUEUED'],
          'FAILED',
          { rejectReasonText: input.reason ?? '管理员裁决发送失败' },
        );
      } else {
        await wecomGroupRepository.updateDispatch(tx, input.tenantId, input.dispatchId, {
          dispatchStatus: 'CONFIRMED',
          sentGroupCount: dispatch.chatIdsJson.length,
          confirmedAt: now,
          resolutionNote: input.reason ?? '管理员核实该批次已由群主确认送达',
        });
        await wecomGroupRepository.updateTargetsStatusByDispatch(
          tx,
          input.tenantId,
          input.dispatchId,
          ['QUEUED'],
          'DELIVERED',
          { sentAt: now },
        );
      }

      await finalizeGroupBroadcastStatusInTx(tx, input.tenantId, dispatch.broadcastId, now);
      return { replayed: false, caseStatus: cmdRes.status, revision: cmdRes.revision };
    });

    req.log.info(
      { traceId: req.traceId, tenantId: input.tenantId, caseId: input.caseId, dispatchId: input.dispatchId, action: input.action },
      '企微客户群群发异常批次裁决完成',
    );
    return ApiResult.ok(outcome, req.traceId);
  });
}
