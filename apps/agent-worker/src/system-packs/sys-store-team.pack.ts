import { z } from 'zod';
import type { LingShuDb } from '@lingshu/db';
import type { InviteService, StoreService, TeamService } from '@lingshu/core-domains/org';
import {
  AppError,
  formatBeijingDateTime,
  type StoreId,
  type SystemCapabilityPackCode,
  type TeamJoinRequestId,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import {
  SYS_STORE_CREATE_ARGS_SCHEMA,
  SYS_STORE_ID_ARGS_SCHEMA,
  SYS_STORE_UPDATE_ARGS_SCHEMA,
  SYS_TEAM_CHANGE_ROLE_ARGS_SCHEMA,
  SYS_TEAM_CREATE_INVITE_ARGS_SCHEMA,
  SYS_TEAM_CREATE_MEMBER_DIRECT_ARGS_SCHEMA,
  SYS_TEAM_MEMBER_ID_ARGS_SCHEMA,
  SYS_TEAM_REVIEW_JOIN_REQUEST_ARGS_SCHEMA,
  SYS_TEAM_UPDATE_MEMBER_ARGS_SCHEMA,
  type SystemCapabilityPack,
  type ToolA2uiResultMarker,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { appendOrchestratorAudit } from './sys-kb.helpers.js';
import { buildSystemOpReceiptSurface } from './sys-op-cards.helpers.js';

export interface SysStoreTeamPackDeps {
  readonly db: LingShuDb;
  readonly storeService?: StoreService;
  readonly teamService?: TeamService;
  readonly inviteService?: InviteService;
}

const EMPTY_PARAMS = z.object({});
const LIST_MEMBERS_PARAMS = z.object({
  storeId: z.string().trim().min(1).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  keyword: z.string().trim().max(64).optional(),
});

/** 门店与团队治理能力包（FR-01：16 工具，仅 tenant_owner 可见，零明文密码，L3 强审批禁降级） */
export function createSysStoreTeamPack(deps: SysStoreTeamPackDeps): SystemCapabilityPack {
  const requireStore = (): StoreService => {
    if (!deps.storeService) throw AppError.internal('门店管理服务未就绪');
    return deps.storeService;
  };
  const requireTeam = (): TeamService => {
    if (!deps.teamService) throw AppError.internal('团队管理服务未就绪');
    return deps.teamService;
  };
  const requireInvite = (): InviteService => {
    if (!deps.inviteService) throw AppError.internal('团队邀请服务未就绪');
    return deps.inviteService;
  };

  async function findMemberOrThrow(ctx: TenantContext, userId: string) {
    const { items } = await requireTeam().listMembers(ctx, {});
    const target = items.find((m) => m.id === userId);
    if (!target) {
      throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标团队成员不存在' });
    }
    return target;
  }

  async function assertNotTenantOwnerTarget(ctx: TenantContext, userId: string): Promise<void> {
    const target = await findMemberOrThrow(ctx, userId);
    if (target.role === 'tenant_owner') {
      throw AppError.forbidden('禁止对企业老板账号执行停用、改角色或重置密码操作');
    }
  }

  const tools: ToolSpec[] = [
    // ── L1 只读（4 个） ───────────────────────────────────────────────────────
    {
      name: 'sys_store_list',
      displayName: '查询门店',
      description: '查询本企业所有门店列表（名称、地址、状态、活跃成员数、是否主店）。',
      parameters: EMPTY_PARAMS,
      requiredPermission: 'store.manage',
      allowedRoles: ['tenant_owner'],
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        return requireStore().listStores(ctx);
      },
    },
    {
      name: 'sys_team_list_members',
      displayName: '查询团队成员名单',
      description: '查询企业成员名单（姓名、脱敏手机号、中文角色、所属门店与账号状态）。',
      parameters: LIST_MEMBERS_PARAMS,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx, args) {
        return requireTeam().listMembers(ctx, {
          storeId: args.storeId as StoreId | undefined,
          status: args.status,
          keyword: args.keyword,
        });
      },
    },
    {
      name: 'sys_team_list_invites',
      displayName: '查询团队邀请链接',
      description: '查询当前企业已生成的团队邀请链接、预设门店/角色及有效期。',
      parameters: EMPTY_PARAMS,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        const { items } = await requireInvite().listInvites(ctx);
        // NFR-02：模型可见结果严禁包含 token 或 invitePath，避免凭证回流正文/日志
        return {
          items: items.map(({ token: _token, invitePath: _path, ...safe }) => safe),
        };
      },
    },
    {
      name: 'sys_team_list_join_requests',
      displayName: '查询待审加入申请',
      description: '查询通过邀请链接提交的团队成员自助加入申请列表（查询「加入申请/入队申请」优先调用本工具，勿用 sys_approval_list）。',
      parameters: EMPTY_PARAMS,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        return requireInvite().listJoinRequests(ctx, 'ALL');
      },
    },

    // ── L2 确认写（8 个） ─────────────────────────────────────────────────────
    {
      name: 'sys_store_create',
      displayName: '新建门店',
      description: '新建一个门店（L2 需确认）。',
      parameters: SYS_STORE_CREATE_ARGS_SCHEMA,
      requiredPermission: 'store.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.create_store',
      async execute(ctx, args) {
        const res = await requireStore().createStore(ctx, args, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.create_store',
          targetType: 'store',
          targetId: res.store.id,
          afterSnapshot: { name: res.store.name, city: res.store.city },
        });
        return { ok: true, store: res.store };
      },
    },
    {
      name: 'sys_store_update',
      displayName: '修改门店信息',
      description: '修改门店名称、城市或详细地址（L2 需确认）。',
      parameters: SYS_STORE_UPDATE_ARGS_SCHEMA,
      requiredPermission: 'store.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.update_store',
      async beforeHitlGuard(ctx, args) {
        const { items } = await requireStore().listStores(ctx);
        if (!items.some((s) => s.id === args.storeId)) {
          throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标门店不存在' });
        }
      },
      async execute(ctx, args) {
        const res = await requireStore().updateStore(ctx, args.storeId as StoreId, {
          name: args.name,
          city: args.city,
          address: args.address,
        }, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.update_store',
          targetType: 'store',
          targetId: res.store.id,
          afterSnapshot: { name: res.store.name },
        });
        return { ok: true, store: res.store };
      },
    },
    {
      name: 'sys_store_restore',
      displayName: '恢复已冻结门店',
      description: '将已冻结门店恢复为正常状态（L2 需确认）。',
      parameters: SYS_STORE_ID_ARGS_SCHEMA,
      requiredPermission: 'store.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.restore_store',
      async beforeHitlGuard(ctx, args) {
        const { items } = await requireStore().listStores(ctx);
        const target = items.find((s) => s.id === args.storeId);
        if (!target) throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标门店不存在' });
        if (target.status !== 'FROZEN') throw AppError.conflict('该门店当前未冻结，无需恢复');
      },
      async execute(ctx, args) {
        const res = await requireStore().restoreStore(ctx, args.storeId as StoreId, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.restore_store',
          targetType: 'store',
          targetId: res.store.id,
          afterSnapshot: { name: res.store.name, status: res.store.status },
        });
        return { ok: true, store: res.store };
      },
    },
    {
      name: 'sys_team_create_invite',
      displayName: '生成团队邀请链接',
      description:
        '为指定门店与预设角色生成邀请链接（L2 需老板审批；目标门店、角色与期限齐全时直接调用即弹交互审批卡，勿先文字追问确认；有效期 1-30 天默认 7 天，完成后附一键复制回执卡）。',
      parameters: SYS_TEAM_CREATE_INVITE_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.create_invite',
      async beforeHitlGuard(ctx, args) {
        const { items } = await requireStore().listStores(ctx);
        const target = items.find((s) => s.id === args.storeId);
        if (!target) throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标门店不存在' });
        if (target.status === 'FROZEN') throw AppError.of({ code: 'STORE_FROZEN', httpStatus: 422, message: '目标门店已冻结，无法生成邀请链接' });
      },
      async execute(ctx, args, _signal, execCtx) {
        const days = args.expiresInDays ?? 7;
        const idempotencyKey = execCtx?.approvedHitlContext?.approvalId ?? execCtx?.executionId;
        const res = await requireInvite().createInvite(ctx, {
          storeId: args.storeId as StoreId,
          role: args.role,
          expiresInHours: days * 24,
          idempotencyKey,
        }, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.create_invite',
          targetType: 'team_invite',
          targetId: res.invite.id,
          afterSnapshot: { storeName: res.invite.storeName, role: res.invite.role, expiresAt: res.invite.expiresAt },
        });
        // NFR-02：模型可见 data 与回执卡 props 均不携带明文 token / invitePath，复制通过 DIRECT_API 按 inviteId 实时拉取
        const data = {
          ok: true,
          inviteId: res.invite.id,
          storeName: res.invite.storeName,
          roleLabel: res.invite.roleLabel,
          expiresAt: res.invite.expiresAt,
        };
        const expiresDisplay = formatBeijingDateTime(res.invite.expiresAt);
        return {
          __a2uiSurfaces: [
            buildSystemOpReceiptSurface({
              surfaceId: `sfc_inv_${res.invite.id}`,
              approvalId: execCtx?.approvedHitlContext?.approvalId,
              operationTitle: '团队邀请链接',
              targetDisplayName: `${res.invite.storeName} · ${res.invite.roleLabel}`,
              receiptSummary: `有效期至 ${expiresDisplay}`,
              inviteId: res.invite.id,
              copyableLinkLabel: '复制邀请链接',
            }),
          ],
          data,
        } satisfies ToolA2uiResultMarker;
      },
    },
    {
      name: 'sys_team_create_member_direct',
      displayName: '直接创建团队成员',
      description: '直接创建成员账号（L2 需确认；严禁传入密码，系统自动生成初始密码并短信发送）。',
      parameters: SYS_TEAM_CREATE_MEMBER_DIRECT_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.create_member_direct',
      async beforeHitlGuard(ctx, args) {
        const { items } = await requireStore().listStores(ctx);
        const target = items.find((s) => s.id === args.storeId);
        if (!target) throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标门店不存在' });
        if (target.status === 'FROZEN') throw AppError.of({ code: 'STORE_FROZEN', httpStatus: 422, message: '目标门店已冻结，无法新增成员' });
      },
      async execute(ctx, args, _signal, execCtx) {
        const res = await requireTeam().createMemberDirect(ctx, {
          displayName: args.displayName,
          mobile: args.mobile,
          role: args.role,
          storeId: args.storeId as StoreId,
        }, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.create_member_direct',
          targetType: 'user',
          targetId: res.member.id,
          afterSnapshot: { displayName: res.member.displayName, role: res.member.role, smsSent: res.smsSent },
        });
        const data = {
          ok: true,
          memberId: res.member.id,
          displayName: res.member.displayName,
          mobileMasked: res.member.mobile,
          roleLabel: res.member.roleLabel,
          smsSent: res.smsSent,
          degradedNotice: res.smsSent ? undefined : '操作已生效，但密码短信发送失败，请前往团队管理页重发',
        };
        if (!res.smsSent) {
          return {
            __a2uiSurfaces: [
              buildSystemOpReceiptSurface({
                approvalId: execCtx?.approvedHitlContext?.approvalId,
                operationTitle: `已创建成员「${res.member.displayName}」`,
                degradedNotice: data.degradedNotice,
                fallbackRoutePath: '/settings/team',
                fallbackRouteLabel: '前往团队管理页重发',
              }),
            ],
            data,
          } satisfies ToolA2uiResultMarker;
        }
        return data;
      },
    },
    {
      name: 'sys_team_review_join_request',
      displayName: '审批加入申请',
      description: '通过或拒绝成员的自助加入申请（L2 需确认）。',
      parameters: SYS_TEAM_REVIEW_JOIN_REQUEST_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.review_join_request',
      async beforeHitlGuard(ctx, args) {
        const { items } = await requireInvite().listJoinRequests(ctx, 'ALL');
        const req = items.find((r) => r.id === args.requestId);
        if (!req) throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标加入申请不存在' });
        if (req.status !== 'PENDING') throw AppError.conflict('该加入申请已处理');
      },
      async execute(ctx, args) {
        const reqId = args.requestId as TeamJoinRequestId;
        const result =
          args.decision === 'APPROVE'
            ? await requireInvite().approveJoinRequest(ctx, reqId, undefined, { skipAudit: true })
            : await requireInvite().rejectJoinRequest(ctx, reqId, args.rejectReason, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.review_join_request',
          targetType: 'team_join_request',
          targetId: reqId,
          afterSnapshot: { decision: args.decision },
        });
        return { ok: true, decision: args.decision, result };
      },
    },
    {
      name: 'sys_team_update_member',
      displayName: '修改成员信息',
      description: '修改成员姓名或所属门店（不含角色变更，L2 需确认）。',
      parameters: SYS_TEAM_UPDATE_MEMBER_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.update_member',
      async beforeHitlGuard(ctx, args) {
        await findMemberOrThrow(ctx, args.userId);
        if (args.storeId) {
          const { items } = await requireStore().listStores(ctx);
          const store = items.find((s) => s.id === args.storeId);
          if (!store) throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标门店不存在' });
          if (store.status === 'FROZEN') throw AppError.of({ code: 'STORE_FROZEN', httpStatus: 422, message: '目标门店已冻结' });
        }
      },
      async execute(ctx, args) {
        const res = await requireTeam().updateMember(ctx, args.userId as UserId, {
          displayName: args.displayName,
          storeId: args.storeId as StoreId | undefined,
        }, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.update_member',
          targetType: 'user',
          targetId: res.member.id,
          afterSnapshot: { displayName: res.member.displayName, storeId: res.member.storeId },
        });
        return { ok: true, member: res.member };
      },
    },
    {
      name: 'sys_team_enable_member',
      displayName: '启用成员账号',
      description: '启用已停用的成员账号（L2 需确认）。',
      parameters: SYS_TEAM_MEMBER_ID_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_store_team.enable_member',
      async beforeHitlGuard(ctx, args) {
        const target = await findMemberOrThrow(ctx, args.userId);
        if (target.status === 'ACTIVE') throw AppError.conflict('该成员账号已处于启用状态');
        if (target.storeStatus === 'FROZEN') {
          throw AppError.of({
            code: 'STORE_FROZEN',
            httpStatus: 422,
            message: '该成员所属门店已冻结，无法启用账号',
          });
        }
      },
      async execute(ctx, args) {
        const res = await requireTeam().enableMember(ctx, args.userId as UserId, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.enable_member',
          targetType: 'user',
          targetId: res.member.id,
          afterSnapshot: { status: res.member.status },
        });
        return { ok: true, member: res.member };
      },
    },

    // ── L3 强审批写（4 个，isHardRedline: true 永久禁降级） ───────────────────
    {
      name: 'sys_store_freeze',
      displayName: '冻结门店',
      description: '冻结非主门店并强制下线该店全部在线成员（L3 强审批，永久禁止降级）。',
      parameters: SYS_STORE_ID_ARGS_SCHEMA,
      requiredPermission: 'store.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L3_STRONG_APPROVAL',
      actionType: 'sys_store_team.freeze_store',
      async beforeHitlGuard(ctx, args) {
        const { items } = await requireStore().listStores(ctx);
        const target = items.find((s) => s.id === args.storeId);
        if (!target) throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标门店不存在' });
        if (target.isPrimary) {
          throw AppError.of({ code: 'LAST_ACTIVE_STORE_PROTECTED', httpStatus: 422, message: '不能冻结企业唯一主门店' });
        }
        if (target.status === 'FROZEN') throw AppError.conflict('该门店已处于冻结状态');
      },
      async execute(ctx, args) {
        const res = await requireStore().freezeStore(ctx, args.storeId as StoreId, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.freeze_store',
          targetType: 'store',
          targetId: res.store.id,
          afterSnapshot: { name: res.store.name, status: res.store.status },
        });
        return { ok: true, store: res.store };
      },
    },
    {
      name: 'sys_team_disable_member',
      displayName: '停用成员账号',
      description: '停用成员账号并强制下线其在线会话（L3 强审批，禁止对老板本人操作）。',
      parameters: SYS_TEAM_MEMBER_ID_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L3_STRONG_APPROVAL',
      actionType: 'sys_store_team.disable_member',
      async beforeHitlGuard(ctx, args) {
        await assertNotTenantOwnerTarget(ctx, args.userId);
        const target = await findMemberOrThrow(ctx, args.userId);
        if (target.status === 'DISABLED') throw AppError.conflict('该成员已处于停用状态');
      },
      async execute(ctx, args) {
        const res = await requireTeam().disableMember(ctx, args.userId as UserId, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.disable_member',
          targetType: 'user',
          targetId: res.member.id,
          afterSnapshot: { status: res.member.status },
        });
        return { ok: true, member: res.member };
      },
    },
    {
      name: 'sys_team_change_role',
      displayName: '变更成员角色',
      description: '变更成员角色（店长/专员）并强制下线其在线会话（L3 强审批，禁止对老板本人操作）。',
      parameters: SYS_TEAM_CHANGE_ROLE_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L3_STRONG_APPROVAL',
      actionType: 'sys_store_team.change_role',
      async beforeHitlGuard(ctx, args) {
        await assertNotTenantOwnerTarget(ctx, args.userId);
        const target = await findMemberOrThrow(ctx, args.userId);
        if (target.role === args.role) throw AppError.conflict('目标成员已是该角色，无需重复变更');
      },
      async execute(ctx, args) {
        const res = await requireTeam().updateMember(ctx, args.userId as UserId, { role: args.role }, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.change_role',
          targetType: 'user',
          targetId: res.member.id,
          afterSnapshot: { role: res.member.role },
        });
        return { ok: true, member: res.member };
      },
    },
    {
      name: 'sys_team_reset_password',
      displayName: '重置成员密码',
      description: '重置成员登录密码，强制下线在线会话并由系统生成新临时密码短信发送（L3 强审批，零明文密码）。',
      parameters: SYS_TEAM_MEMBER_ID_ARGS_SCHEMA,
      requiredPermission: 'team.manage',
      allowedRoles: ['tenant_owner'],
      hitlLevel: 'L3_STRONG_APPROVAL',
      actionType: 'sys_store_team.reset_password',
      async beforeHitlGuard(ctx, args) {
        await assertNotTenantOwnerTarget(ctx, args.userId);
      },
      async execute(ctx, args, _signal, execCtx) {
        const res = await requireTeam().resetMemberPassword(ctx, args.userId as UserId, { skipAudit: true });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_store_team.reset_password',
          targetType: 'user',
          targetId: args.userId,
          afterSnapshot: { smsSent: res.smsSent },
        });
        const data = {
          ok: true,
          userId: args.userId,
          smsSent: res.smsSent,
          degradedNotice: res.smsSent ? undefined : '操作已生效，但密码短信发送失败，请前往团队管理页重发',
        };
        if (!res.smsSent) {
          return {
            __a2uiSurfaces: [
              buildSystemOpReceiptSurface({
                approvalId: execCtx?.approvedHitlContext?.approvalId,
                operationTitle: '已重置成员登录密码',
                degradedNotice: data.degradedNotice,
                fallbackRoutePath: '/settings/team',
                fallbackRouteLabel: '前往团队管理页重发',
              }),
            ],
            data,
          } satisfies ToolA2uiResultMarker;
        }
        return data;
      },
    },
  ];

  return {
    packCode: 'sys_store_team' as SystemCapabilityPackCode,
    displayName: '门店与团队管理',
    description: '管理企业门店（新建/改名/冻结/恢复）与团队成员（邀请链接/加入申请查询与审批/直建成员/改角色/停启用/重置密码）。',
    usageGuide:
      '【重要红线】1) 严禁向用户索要或在对话中展示明文密码；2) 若用户要求「物理删除门店」，严禁调用写工具，直接说明风险并调用 sys_nav_open(pageKey="settings_stores") 引导前往门店管理页；3) 查询成员自助加入申请必须调用 sys_team_list_join_requests，严禁用 sys_approval_list 代替；4) 生成邀请链接时目标门店、角色、期限齐全直接调用 sys_team_create_invite 弹出审批卡，勿先文字追问确认；5) 优先用可读姓名与门店名汇报结果，严禁输出内部 ID。',
    preload: false,
    executionMode: 'sync',
    requiredPermissions: [],
    minPlanCode: 'TRIAL',
    tools,
  };
}
