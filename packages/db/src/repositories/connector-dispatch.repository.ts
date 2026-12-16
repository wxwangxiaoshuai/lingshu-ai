import type { TenantId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { connectorWriteDispatches } from '../schema/connector-dispatch.js';

export const connectorDispatchRepository = {
  async claim(tx: TenantTx, tenantId: TenantId, actionId: string, holdId: string | null) {
    const claims = await tx.insert(connectorWriteDispatches)
      .values({ tenantId, actionId, holdId }).onConflictDoNothing()
      .returning({ actionId: connectorWriteDispatches.actionId });
    return claims.length === 1;
  },
};
