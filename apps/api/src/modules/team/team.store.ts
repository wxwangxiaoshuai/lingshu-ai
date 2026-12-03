import type { LingShuDb } from '@lingshu/db';
import type { StoreQueryPort } from '../store/store-query.port.js';
import type { TenantQueryPort } from '../tenant/tenant-query.port.js';
import type { TeamDataStorePort } from './domain/team.types.js';
import { createPgTeamInviteStore } from './team-invite.store.js';
import { createPgTeamMemberStore } from './team-member.store.js';

export type {
  PublicInviteMeta,
  TeamDataStorePort,
  TeamInviteEntity,
  TeamJoinRequestEntity,
  TeamMemberEntity,
  TeamMembersFilter,
} from './domain/team.types.js';

export function createPgTeamDataStore(
  db: LingShuDb,
  deps: { tenantQuery: TenantQueryPort; storeQuery: StoreQueryPort },
): TeamDataStorePort {
  return {
    ...createPgTeamMemberStore(db, deps),
    ...createPgTeamInviteStore(db, deps),
  };
}
