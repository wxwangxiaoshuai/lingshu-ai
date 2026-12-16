import type { StoreId, UserId } from './ids.js';
import type { StoreStatus, UserRole, UserStatus } from './enums.js';

export type PasswordNotice = 'PENDING' | 'SENT' | 'FAILED';
export interface TeamMemberDto {
  readonly passwordNotice?: PasswordNotice;
  readonly id: UserId;
  readonly mobile: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly roleLabel: string;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly storeStatus: StoreStatus | null;
  readonly status: UserStatus;
  readonly createdAt: string;
}

