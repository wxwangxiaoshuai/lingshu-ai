import type { InMemoryDatabaseState } from '../../infra/in-memory-db.js';
import type { StoreQueryPort } from '../store/store-query.port.js';
import type { TenantQueryPort } from '../tenant/tenant-query.port.js';
import type { TeamDataStorePort } from './domain/team.types.js';
import { createInMemoryTeamInviteStore } from './team-invite.in-memory.store.js';
import { createInMemoryTeamMemberStore } from './team-member.in-memory.store.js';

export function createInMemoryTeamDataStore(
  state: InMemoryDatabaseState,
  deps: { tenantQuery: TenantQueryPort; storeQuery: StoreQueryPort },
): TeamDataStorePort {
  return {
    ...createInMemoryTeamMemberStore(state, deps),
    ...createInMemoryTeamInviteStore(state, deps),
  };
}
