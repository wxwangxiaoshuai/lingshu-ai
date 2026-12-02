import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  MerchantSubRoleSchema,
  StoreIdSchema,
  TeamInviteIdSchema,
  TeamJoinRequestIdSchema,
  UserIdSchema,
  UserRoleSchema,
  UserStatusSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { InviteService } from './invite.service.js';
import type { TeamService } from './team.service.js';

const MobileSchema = z
  .string()
  .trim()
  .regex(/^1[3-9]\d{9}$/, '请输入正确的 11 位手机号');

const SmsCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, '请输入 6 位数字验证码');

const PasswordSchema = z
  .string()
  .min(8, '密码需为 8~32 位，且同时包含字母和数字')
  .max(32, '密码需为 8~32 位，且同时包含字母和数字')
  .regex(/[A-Za-z]/, '密码需为 8~32 位，且同时包含字母和数字')
  .regex(/\d/, '密码需为 8~32 位，且同时包含字母和数字');

const ListMembersQuerySchema = z.object({
  keyword: z.string().trim().max(40).optional(),
  role: z.preprocess((v) => (v === '' ? undefined : v), UserRoleSchema.optional()),
  status: z.preprocess((v) => (v === '' ? undefined : v), UserStatusSchema.optional()),
  storeId: z.preprocess((v) => (v === '' ? undefined : v), StoreIdSchema.optional()),
});

const CreateMemberBodySchema = z.object({
  mobile: MobileSchema,
  displayName: z.string().trim().min(2, '姓名需为 2~20 字').max(20, '姓名需为 2~20 字'),
  role: MerchantSubRoleSchema,
  storeId: StoreIdSchema,
});

const UpdateMemberBodySchema = z.object({
  displayName: z.string().trim().min(2, '姓名需为 2~20 字').max(20, '姓名需为 2~20 字').optional(),
  role: MerchantSubRoleSchema.optional(),
  storeId: StoreIdSchema.optional(),
});

const CreateInviteBodySchema = z.object({
  role: MerchantSubRoleSchema,
  storeId: StoreIdSchema,
  expiresInHours: z.union([z.literal(24), z.literal(168), z.literal(720)]).optional(),
});

const ListJoinRequestsQuerySchema = z.object({
  status: z.enum(['PENDING', 'ALL']).default('PENDING'),
});

const ApproveJoinRequestBodySchema = z
  .object({
    role: MerchantSubRoleSchema.optional(),
    storeId: StoreIdSchema.optional(),
  })
  .optional();

const RejectJoinRequestBodySchema = z
  .object({
    rejectReason: z.string().trim().max(100, '拒绝原因不超过 100 字').optional(),
  })
  .optional();

const SubmitPublicJoinRequestBodySchema = z.object({
  mobile: MobileSchema,
  code: SmsCodeSchema,
  displayName: z.string().trim().min(2, '姓名需为 2~20 字').max(20, '姓名需为 2~20 字'),
  password: PasswordSchema,
});

/** 商家端团队成员与邀请审批路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantTeamRoutes(
  app: FastifyInstance,
  deps: { teamService: TeamService; inviteService: InviteService; guards: AuthGuards },
): void {
  // ---- 团队成员管理 ----
  app.get(
    '/team/members',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage' })] },
    async (req) => {
      const query = ListMembersQuerySchema.parse(req.query);
      const res = await deps.teamService.listMembers(req.tenantContext!, query);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/team/members',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req, reply) => {
      const body = CreateMemberBodySchema.parse(req.body);
      const res = await deps.teamService.createMemberDirect(req.tenantContext!, body);
      return reply.status(201).send(ApiResult.ok(res, req.traceId));
    },
  );

  app.patch(
    '/team/members/:userId',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { userId: string };
      const userId = UserIdSchema.parse(params.userId);
      const body = UpdateMemberBodySchema.parse(req.body);
      const res = await deps.teamService.updateMember(req.tenantContext!, userId, body);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/team/members/:userId/disable',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { userId: string };
      const userId = UserIdSchema.parse(params.userId);
      const res = await deps.teamService.disableMember(req.tenantContext!, userId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/team/members/:userId/enable',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { userId: string };
      const userId = UserIdSchema.parse(params.userId);
      const res = await deps.teamService.enableMember(req.tenantContext!, userId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/team/members/:userId/reset-password',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { userId: string };
      const userId = UserIdSchema.parse(params.userId);
      const res = await deps.teamService.resetMemberPassword(req.tenantContext!, userId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  // ---- 邀请链接管理 ----
  app.get(
    '/team/invites',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage' })] },
    async (req) => {
      const res = await deps.inviteService.listInvites(req.tenantContext!);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/team/invites',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req, reply) => {
      const body = CreateInviteBodySchema.parse(req.body);
      const res = await deps.inviteService.createInvite(req.tenantContext!, body);
      return reply.status(201).send(ApiResult.ok(res, req.traceId));
    },
  );

  app.post(
    '/team/invites/:inviteId/revoke',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { inviteId: string };
      const inviteId = TeamInviteIdSchema.parse(params.inviteId);
      const res = await deps.inviteService.revokeInvite(req.tenantContext!, inviteId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  // ---- 加入申请审批 ----
  app.get(
    '/team/join-requests',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage' })] },
    async (req) => {
      const query = ListJoinRequestsQuerySchema.parse(req.query);
      const res = await deps.inviteService.listJoinRequests(req.tenantContext!, query.status);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/team/join-requests/:requestId/approve',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { requestId: string };
      const requestId = TeamJoinRequestIdSchema.parse(params.requestId);
      const body = ApproveJoinRequestBodySchema.parse(req.body);
      const res = await deps.inviteService.approveJoinRequest(req.tenantContext!, requestId, body);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/team/join-requests/:requestId/reject',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'team.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { requestId: string };
      const requestId = TeamJoinRequestIdSchema.parse(params.requestId);
      const body = RejectJoinRequestBodySchema.parse(req.body);
      const res = await deps.inviteService.rejectJoinRequest(req.tenantContext!, requestId, body?.rejectReason);
      return ApiResult.ok(res, req.traceId);
    },
  );
}

/** 公开受邀加入路由（挂入 prefix: /api/v1/public） */
export function registerPublicInviteRoutes(
  app: FastifyInstance,
  deps: { inviteService: InviteService },
): void {
  app.get('/invites/:token', async (req) => {
    const params = req.params as { token: string };
    const res = await deps.inviteService.getPublicInvite(params.token);
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/invites/:token/join-requests', async (req, reply) => {
    const params = req.params as { token: string };
    const body = SubmitPublicJoinRequestBodySchema.parse(req.body);
    const res = await deps.inviteService.submitPublicJoinRequest({
      token: params.token,
      mobile: body.mobile,
      code: body.code,
      displayName: body.displayName,
      password: body.password,
      traceId: req.traceId,
    });
    return reply.status(201).send(ApiResult.ok(res, req.traceId));
  });
}
