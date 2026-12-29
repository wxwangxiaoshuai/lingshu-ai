import { AppError } from './errors.js';
import type { UserRole } from './enums.js';
import type { TenantContext } from './tenant.js';

/**
 * 灵枢 AI 原子权限包（RBAC + 单/多门店正交解耦）
 * 即使租户当前仅 1 家默认门店，也通过权限包严格隔离“老板财务/认证/发布审批”与“一线执行”职责
 */
export const PERMISSION_CODES = [
  // 平台管理端 Control Plane
  'admin.overview.read',
  'admin.tenants.manage',
  'admin.orders.manage',
  'admin.billing.adjust',
  'admin.pricing.manage',
  'admin.kyb.review',
  'admin.audit.read',
  'admin.jobs.read',
  'admin.jobs.manage',
  'admin.compliance.manage',
  'admin.model_gateway.read',
  'admin.model_gateway.manage',
  'admin.kb.read',
  'admin.kb.manage',
  'admin.agent.read',
  'admin.agent.manage',
  // 商家租户治理与账务（老板独占）
  'kyb.submit',
  'billing.view',
  'billing.manage',
  'team.manage',
  'store.manage',
  'compliance.manage',
  'legal.marketing.audit',
  'legal.contract.review',
  'legal.sensitive.manage',
  // AI 工作台与经营动作
  'workspace.chat',
  'content.generate',
  'content.publish',
  'lead.view',
  'lead.follow',
  'lead.handoff',
  'kb.manage',
  'asset.manage',
  'agent.config.manage',
  'connector.manage',
  'desktop.bind',
  'desktop.operate',
  'brief.view',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

/** 角色到原子权限包的权威映射表（SSOT） */
export const ROLE_PERMISSIONS: Record<UserRole, readonly PermissionCode[]> = {
  /** 平台运营管理员：仅访问 Control Plane，不越权操作商家日常营销业务 */
  platform_admin: [
    'admin.overview.read',
    'admin.tenants.manage',
    'admin.orders.manage',
    'admin.billing.adjust',
    'admin.pricing.manage',
    'admin.kyb.review',
    'admin.audit.read',
    'admin.jobs.read',
    'admin.jobs.manage',
    'admin.compliance.manage',
    'admin.model_gateway.read',
    'admin.model_gateway.manage',
    'admin.kb.read',
    'admin.kb.manage',
    'admin.agent.read',
    'admin.agent.manage',
  ],

  /** 租户老板/主理人：全租户最高权限，覆盖全部门店与财务/认证/成员管理 */
  tenant_owner: [
    'kyb.submit',
    'billing.view',
    'billing.manage',
    'team.manage',
    'store.manage',
    'compliance.manage',
    'legal.marketing.audit',
    'legal.contract.review',
    'legal.sensitive.manage',
    'workspace.chat',
    'content.generate',
    'content.publish',
    'lead.view',
    'lead.follow',
    'lead.handoff',
    'kb.manage',
    'asset.manage',
    'agent.config.manage',
    'connector.manage',
    'desktop.bind',
    'desktop.operate',
    'brief.view',
  ],

  /** 店长/运营主管：负责本店经营闭环与 L2 HITL 发布拍板，不接触公司认证、充值买套餐与删成员 */
  store_manager: [
    'billing.view',
    'compliance.manage',
    'legal.marketing.audit',
    'legal.contract.review',
    'workspace.chat',
    'content.generate',
    'content.publish',
    'lead.view',
    'lead.follow',
    'lead.handoff',
    'kb.manage',
    'asset.manage',
    'agent.config.manage',
    'connector.manage',
    'desktop.bind',
    'desktop.operate',
    'brief.view',
  ],

  /** 门店执行专员：一线日常操作与线索跟进，内容发布必须提交上级 HITL 审批 */
  store_operator: [
    'legal.marketing.audit',
    'workspace.chat',
    'content.generate',
    'lead.view',
    'lead.follow',
    'brief.view',
  ],
};

const ROLE_PERMISSION_SETS: Record<UserRole, ReadonlySet<PermissionCode>> = {
  platform_admin: new Set(ROLE_PERMISSIONS.platform_admin),
  tenant_owner: new Set(ROLE_PERMISSIONS.tenant_owner),
  store_manager: new Set(ROLE_PERMISSIONS.store_manager),
  store_operator: new Set(ROLE_PERMISSIONS.store_operator),
};

/** 判断角色是否拥有指定原子权限 */
export function hasPermission(role: UserRole, permission: PermissionCode): boolean {
  return ROLE_PERMISSION_SETS[role].has(permission);
}

/** 判断角色是否拥有给定权限列表中的任一权限（空列表或未传表示不限权限） */
export function hasAnyPermission(
  role: UserRole,
  permissions?: readonly PermissionCode[],
): boolean {
  if (!permissions || permissions.length === 0) return true;
  return permissions.some((permission) => hasPermission(role, permission));
}

/** 判断角色是否同时拥有给定权限列表中的全部权限（空列表或未传表示不限权限） */
export function hasAllPermissions(
  role: UserRole,
  permissions?: readonly PermissionCode[],
): boolean {
  if (!permissions || permissions.length === 0) return true;
  return permissions.every((permission) => hasPermission(role, permission));
}

/** 校验当前执行上下文是否具备指定权限，缺失时抛出标准 403 AppError */
export function assertPermission(
  ctx: Pick<TenantContext, 'role'>,
  permission: PermissionCode,
  message = '当前账号角色无权执行此操作',
): void {
  if (!hasPermission(ctx.role, permission)) {
    throw AppError.forbidden(message);
  }
}

/** 判断角色是否具备跨全租户门店视角（单店租户下前端可隐藏门店切换器） */
export function isTenantWideRole(role: UserRole): boolean {
  return role === 'platform_admin' || role === 'tenant_owner';
}
