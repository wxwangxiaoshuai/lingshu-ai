import type { HitlCustomCardBuilder } from '@lingshu/agent-runtime';
import { maskMobile } from '@lingshu/core-domains/infra/sms';
import type { InviteService, StoreService, TeamService } from '@lingshu/core-domains/org';
import { USER_ROLE_LABELS, type StoreId, type SystemOpConfirmDiffRow, type UserRole } from '@lingshu/shared';
import { buildSystemOpConfirmSurface } from './sys-op-cards.helpers.js';

export interface SysStoreTeamCardDeps {
  readonly storeService?: StoreService;
  readonly teamService?: TeamService;
  readonly inviteService?: InviteService;
}

function roleLabel(role: unknown): string {
  if (typeof role === 'string' && role in USER_ROLE_LABELS) {
    return USER_ROLE_LABELS[role as UserRole];
  }
  return String(role ?? '');
}

/** 为 sys_store_team 全部 12 个 L2/L3 写工具构造可读确认卡与审批中心摘要 */
export function createSysStoreTeamCardBuilders(deps: SysStoreTeamCardDeps): ReadonlyMap<string, HitlCustomCardBuilder> {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('sys_store_create', async (_ctx, input) => {
    const name = String(input.args.name ?? '');
    const city = typeof input.args.city === 'string' && input.args.city ? input.args.city : '未填写';
    const address = typeof input.args.address === 'string' && input.args.address ? input.args.address : '未填写';
    const diffRows: SystemOpConfirmDiffRow[] = [
      { label: '门店名称', after: name, highlight: true },
      { label: '所在城市', after: city },
      { label: '门店地址', after: address },
    ];
    const title = `新建门店 · ${name}`;
    const summary = `新建门店「${name}」（${city}）`;
    return {
      title,
      summary,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '新建门店',
        targetDisplayName: name,
        diffRows,
        confirmLabel: '确认新建门店',
      }),
    };
  });

  builders.set('sys_store_update', async (ctx, input) => {
    const storeId = String(input.args.storeId ?? '');
    const list = deps.storeService ? await deps.storeService.listStores(ctx).catch(() => null) : null;
    const prev = list?.items.find((s) => s.id === storeId);
    const nextName = String(input.args.name ?? prev?.name ?? '');
    const diffRows: SystemOpConfirmDiffRow[] = [
      { label: '门店名称', before: prev?.name, after: nextName, highlight: true },
      ...(input.args.city !== undefined
        ? [{ label: '所在城市', before: prev?.city ?? '未填写', after: String(input.args.city || '未填写') }]
        : []),
      ...(input.args.address !== undefined
        ? [{ label: '门店地址', before: prev?.address ?? '未填写', after: String(input.args.address || '未填写') }]
        : []),
    ];
    const title = `修改门店信息 · ${prev?.name ?? nextName}`;
    return {
      title,
      summary: `更新门店「${prev?.name ?? nextName}」的基础信息`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '修改门店信息',
        targetDisplayName: prev?.name ?? nextName,
        diffRows,
        confirmLabel: '确认保存修改',
      }),
    };
  });

  builders.set('sys_store_restore', async (ctx, input) => {
    const storeId = String(input.args.storeId ?? '');
    const list = deps.storeService ? await deps.storeService.listStores(ctx).catch(() => null) : null;
    const target = list?.items.find((s) => s.id === storeId);
    const storeName = target?.name ?? '目标门店';
    return {
      title: `恢复门店 · ${storeName}`,
      summary: `将已冻结门店「${storeName}」恢复为营业可用状态`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '恢复已冻结门店',
        targetDisplayName: storeName,
        diffRows: [{ label: '门店状态', before: '已冻结', after: '正常营业', highlight: true }],
        confirmLabel: '确认恢复门店',
      }),
    };
  });

  builders.set('sys_store_freeze', async (ctx, input) => {
    const storeId = String(input.args.storeId ?? '') as StoreId;
    const [storesRes, membersRes] = await Promise.all([
      deps.storeService ? deps.storeService.listStores(ctx).catch(() => null) : Promise.resolve(null),
      deps.teamService
        ? deps.teamService.listMembers(ctx, { storeId, status: 'ACTIVE' }).catch(() => null)
        : Promise.resolve(null),
    ]);
    const target = storesRes?.items.find((s) => s.id === storeId);
    const storeName = target?.name ?? '目标门店';
    const activeMembers = membersRes?.items ?? [];
    const affectedNames = activeMembers.map((m) => m.displayName);
    const namesText = affectedNames.slice(0, 5).join('、') + (affectedNames.length > 5 ? ' 等' : '');
    const riskNotice =
      affectedNames.length > 0
        ? `确认后将强制下线该门店 ${affectedNames.length} 名在线成员（${namesText}）`
        : '确认后该门店将被冻结，门店下成员将无法登录使用';
    return {
      title: `冻结门店 · ${storeName}`,
      summary: `冻结门店「${storeName}」（影响 ${affectedNames.length} 名活跃成员）`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: 'L3_STRONG_APPROVAL',
        operationTitle: '冻结门店',
        targetDisplayName: storeName,
        diffRows: [{ label: '门店状态', before: '正常营业', after: '已冻结', highlight: true }],
        riskNotice,
        affectedNames,
        confirmLabel: '确认冻结门店',
        confirmTone: 'danger',
        allowProgressiveTrust: false,
      }),
    };
  });

  builders.set('sys_team_create_invite', async (ctx, input) => {
    const storeId = String(input.args.storeId ?? '');
    const list = deps.storeService ? await deps.storeService.listStores(ctx).catch(() => null) : null;
    const storeName = list?.items.find((s) => s.id === storeId)?.name ?? '指定门店';
    const rLabel = roleLabel(input.args.role);
    const days = typeof input.args.expiresInDays === 'number' ? input.args.expiresInDays : 7;
    return {
      title: `生成邀请链接 · ${storeName}（${rLabel}）`,
      summary: `为门店「${storeName}」生成预设角色为「${rLabel}」的团队邀请链接（有效期 ${days} 天）`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '生成团队邀请链接',
        targetDisplayName: `${storeName} · ${rLabel}`,
        diffRows: [
          { label: '目标门店', after: storeName, highlight: true },
          { label: '预设角色', after: rLabel },
          { label: '有效期', after: `${days} 天` },
        ],
        confirmLabel: '确认生成链接',
      }),
    };
  });

  builders.set('sys_team_create_member_direct', async (ctx, input) => {
    const displayName = String(input.args.displayName ?? '');
    const masked = maskMobile(String(input.args.mobile ?? ''));
    const rLabel = roleLabel(input.args.role);
    const list = deps.storeService ? await deps.storeService.listStores(ctx).catch(() => null) : null;
    const storeName = list?.items.find((s) => s.id === input.args.storeId)?.name ?? '指定门店';
    return {
      title: `直接创建团队成员 · ${displayName}`,
      summary: `为「${storeName}」创建${rLabel}「${displayName}」（${masked}），系统自动生成初始密码并短信下发`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '直接创建团队成员',
        targetDisplayName: displayName,
        diffRows: [
          { label: '成员姓名', after: displayName, highlight: true },
          { label: '手机号', after: masked },
          { label: '角色', after: rLabel },
          { label: '所属门店', after: storeName },
        ],
        riskNotice: '初始密码将由系统自动生成并通过短信发送至成员手机',
        confirmLabel: '确认创建并发送短信',
      }),
    };
  });

  builders.set('sys_team_review_join_request', async (ctx, input) => {
    const reqId = String(input.args.requestId ?? '');
    const decision = input.args.decision === 'APPROVE' ? 'APPROVE' : 'REJECT';
    const list = deps.inviteService ? await deps.inviteService.listJoinRequests(ctx, 'ALL').catch(() => null) : null;
    const req = list?.items.find((r) => r.id === reqId);
    const applicant = req?.displayName ?? '申请人';
    const decisionText = decision === 'APPROVE' ? '通过并开通账号' : '拒绝加入申请';
    return {
      title: `${decision === 'APPROVE' ? '通过' : '拒绝'}加入申请 · ${applicant}`,
      summary: `${decisionText}：${applicant}（${req?.storeName ?? '门店'} · ${req?.roleLabel ?? ''}）`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: decision === 'APPROVE' ? '通过加入申请' : '拒绝加入申请',
        targetDisplayName: applicant,
        diffRows: [
          { label: '申请人', after: applicant, highlight: true },
          ...(req?.storeName ? [{ label: '申请门店', after: req.storeName }] : []),
          ...(req?.roleLabel ? [{ label: '申请角色', after: req.roleLabel }] : []),
          { label: '审批决定', after: decisionText },
        ],
        confirmLabel: decision === 'APPROVE' ? '确认通过申请' : '确认拒绝申请',
        confirmTone: decision === 'APPROVE' ? 'primary' : 'danger',
      }),
    };
  });

  builders.set('sys_team_update_member', async (ctx, input) => {
    const userId = String(input.args.userId ?? '');
    const [membersRes, storesRes] = await Promise.all([
      deps.teamService ? deps.teamService.listMembers(ctx, {}).catch(() => null) : Promise.resolve(null),
      deps.storeService ? deps.storeService.listStores(ctx).catch(() => null) : Promise.resolve(null),
    ]);
    const member = membersRes?.items.find((m) => m.id === userId);
    const nextStoreName = input.args.storeId
      ? (storesRes?.items.find((s) => s.id === input.args.storeId)?.name ?? '新门店')
      : undefined;
    const diffRows: SystemOpConfirmDiffRow[] = [];
    if (typeof input.args.displayName === 'string') {
      diffRows.push({ label: '成员姓名', before: member?.displayName, after: input.args.displayName, highlight: true });
    }
    if (nextStoreName) {
      diffRows.push({ label: '所属门店', before: member?.storeName ?? '未分配', after: nextStoreName, highlight: true });
    }
    const targetName = member?.displayName ?? '目标成员';
    return {
      title: `修改成员信息 · ${targetName}`,
      summary: `更新团队成员「${targetName}」的基础信息`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '修改成员信息',
        targetDisplayName: targetName,
        diffRows,
        confirmLabel: '确认保存修改',
      }),
    };
  });

  builders.set('sys_team_enable_member', async (ctx, input) => {
    const membersRes = deps.teamService ? await deps.teamService.listMembers(ctx, {}).catch(() => null) : null;
    const member = membersRes?.items.find((m) => m.id === input.args.userId);
    const targetName = member?.displayName ?? '目标成员';
    return {
      title: `启用成员账号 · ${targetName}`,
      summary: `重新启用已停用成员「${targetName}」的登录权限`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '启用成员账号',
        targetDisplayName: targetName,
        diffRows: [{ label: '账号状态', before: '已停用', after: '正常启用', highlight: true }],
        confirmLabel: '确认启用账号',
      }),
    };
  });

  builders.set('sys_team_disable_member', async (ctx, input) => {
    const membersRes = deps.teamService ? await deps.teamService.listMembers(ctx, {}).catch(() => null) : null;
    const member = membersRes?.items.find((m) => m.id === input.args.userId);
    const targetName = member?.displayName ?? '目标成员';
    return {
      title: `停用成员账号 · ${targetName}`,
      summary: `停用成员「${targetName}」并强制下线其当前所有在线会话`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: 'L3_STRONG_APPROVAL',
        operationTitle: '停用成员账号',
        targetDisplayName: targetName,
        diffRows: [{ label: '账号状态', before: '正常启用', after: '已停用', highlight: true }],
        riskNotice: '确认后将立即强制下线该成员当前登录会话，停用期间无法登录系统',
        confirmLabel: '确认停用账号',
        confirmTone: 'danger',
        allowProgressiveTrust: false,
      }),
    };
  });

  builders.set('sys_team_change_role', async (ctx, input) => {
    const membersRes = deps.teamService ? await deps.teamService.listMembers(ctx, {}).catch(() => null) : null;
    const member = membersRes?.items.find((m) => m.id === input.args.userId);
    const targetName = member?.displayName ?? '目标成员';
    const nextRole = roleLabel(input.args.role);
    return {
      title: `变更成员角色 · ${targetName}`,
      summary: `将成员「${targetName}」角色由「${member?.roleLabel ?? '原角色'}」调整为「${nextRole}」`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: 'L3_STRONG_APPROVAL',
        operationTitle: '变更成员角色',
        targetDisplayName: targetName,
        diffRows: [{ label: '角色权限', before: member?.roleLabel ?? '原角色', after: nextRole, highlight: true }],
        riskNotice: '确认后将强制下线该成员当前登录会话，需重新登录后按新角色权限生效',
        confirmLabel: '确认变更角色',
        confirmTone: 'danger',
        allowProgressiveTrust: false,
      }),
    };
  });

  builders.set('sys_team_reset_password', async (ctx, input) => {
    const membersRes = deps.teamService ? await deps.teamService.listMembers(ctx, {}).catch(() => null) : null;
    const member = membersRes?.items.find((m) => m.id === input.args.userId);
    const targetName = member?.displayName ?? '目标成员';
    return {
      title: `重置成员密码 · ${targetName}`,
      summary: `重置成员「${targetName}」登录密码，强制下线会话并由系统短信发送新密码`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: 'L3_STRONG_APPROVAL',
        operationTitle: '重置成员密码',
        targetDisplayName: targetName,
        diffRows: [
          { label: '目标成员', after: `${targetName}${member?.mobile ? `（${member.mobile}）` : ''}`, highlight: true },
        ],
        riskNotice: '确认后将立即下线该成员当前登录会话，并由系统生成新密码短信发送',
        confirmLabel: '确认重置密码',
        confirmTone: 'danger',
        allowProgressiveTrust: false,
      }),
    };
  });

  return builders;
}
