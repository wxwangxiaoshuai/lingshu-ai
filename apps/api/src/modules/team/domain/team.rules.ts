import { USER_ROLE_LABELS } from '@lingshu/shared';
import { maskMobile } from '../../../infra/sms/sms.port.js';
import type { TeamMemberDto, TeamMemberEntity, TeamMembersFilter } from './team.types.js';

export const COPY_MOBILE_CONFLICT = '该手机号已注册，暂不支持重复加入，请联系企业主理人或平台客服处理。';
export const COPY_INVITE_INVALID = '邀请链接已失效，请联系企业主理人重新获取';

export function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === '23505' || record.cause?.code === '23505';
}

export function applyMemberFilter(
  list: readonly TeamMemberEntity[],
  filter: TeamMembersFilter,
): TeamMemberEntity[] {
  return list.filter((m) => {
    if (filter.role && m.role !== filter.role) return false;
    if (filter.status && m.status !== filter.status) return false;
    if (filter.storeId && m.storeId !== filter.storeId) return false;
    if (filter.keyword && filter.keyword.trim().length > 0) {
      const kw = filter.keyword.trim().toLowerCase();
      if (!m.displayName.toLowerCase().includes(kw) && !m.mobile.includes(kw)) {
        return false;
      }
    }
    return true;
  });
}

export function toMaskedMemberDto(entity: TeamMemberEntity): TeamMemberDto {
  return {
    id: entity.id,
    passwordNotice: entity.passwordNotice,
    mobile: maskMobile(entity.mobile),
    displayName: entity.displayName,
    role: entity.role,
    roleLabel: USER_ROLE_LABELS[entity.role],
    storeId: entity.storeId,
    storeName: entity.role === 'tenant_owner' ? '全部门店' : entity.storeName,
    storeStatus: entity.storeStatus,
    status: entity.status,
    createdAt: entity.createdAt.toISOString(),
  };
}
