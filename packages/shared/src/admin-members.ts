import { z } from 'zod';
import { UserStatusSchema, type UserStatus } from './enums.js';
import { UserIdSchema, type UserId } from './ids.js';
import { PageQuerySchema } from './result.js';

const MAINLAND_MOBILE = /^1[3-9]\d{9}$/;

export const AdminMemberListQuerySchema = PageQuerySchema.extend({
  q: z.string().trim().max(64).optional(),
  status: UserStatusSchema.optional(),
});
export type AdminMemberListQuery = z.input<typeof AdminMemberListQuerySchema>;

export const AdminMemberCreateBodySchema = z.object({
  displayName: z.string().trim().min(1, '请填写成员姓名').max(32, '姓名不超过 32 个字'),
  mobile: z.string().trim().regex(MAINLAND_MOBILE, '请输入正确的 11 位手机号'),
});
export type AdminMemberCreateBody = z.infer<typeof AdminMemberCreateBodySchema>;

export const AdminMemberIdParamsSchema = z.object({
  userId: UserIdSchema,
});

export interface AdminMemberListItemDto {
  readonly id: UserId;
  readonly displayName: string;
  readonly mobileMasked: string;
  readonly status: UserStatus;
  readonly statusLabel: string;
  readonly createdAt: string;
  readonly isSelf: boolean;
}

export interface AdminMemberSecretDto {
  readonly member: AdminMemberListItemDto;
  readonly initialPassword: string;
}

export function adminMemberStatusLabel(status: UserStatus): string {
  return status === 'ACTIVE' ? '正常' : '已停用';
}
