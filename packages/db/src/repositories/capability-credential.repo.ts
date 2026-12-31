import { AppError } from '@lingshu/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type {
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorCredentialId,
  ConnectorCredentialStatus,
  ConnectorId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { connectorCredentials } from '../schema/capability.js';

export type ConnectorCredentialRow = typeof connectorCredentials.$inferSelect;

export interface UpsertConnectorCredentialInput {
  readonly expected?: Pick<ConnectorCredentialRow, 'id' | 'encryptedPayload'>;
  readonly id: ConnectorCredentialId;
  readonly connectorId: ConnectorId;
  readonly authScope: Exclude<ConnectorAuthScope, 'NONE'>;
  readonly authType: Exclude<ConnectorAuthType, 'NONE'>;
  readonly userId?: UserId | null;
  readonly encryptedPayload: string;
  readonly keyVersion: string;
  readonly maskedHint: string;
  readonly grantedScopes?: readonly string[];
  /** 为 true 时直接覆盖已有 grantedScopes（用于 OAuth 重授/降权，避免保留已撤销的旧 scope） */
  readonly replaceScopes?: boolean;
  readonly oauthClientId?: string | null;
  readonly oauthTokenEndpoint?: string | null;
  readonly oauthResource?: string | null;
  readonly expiresAt?: Date | null;
  readonly actorUserId: UserId;
}

/** 多租户四级加密凭证仓储（USER_PERSONAL 强制按 tenantId + userId 双键隔离） */
export const capabilityCredentialRepository = {
  async findActive(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly connectorId: ConnectorId;
      readonly authScope: Exclude<ConnectorAuthScope, 'NONE'>;
      readonly userId?: UserId | null;
    },
  ): Promise<ConnectorCredentialRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const userCond =
      input.authScope === 'USER_PERSONAL'
        ? eq(connectorCredentials.userId, input.userId ?? '__MISSING_USER__')
        : isNull(connectorCredentials.userId);
    const rows = await scope
      .selectFrom(
        connectorCredentials,
        eq(connectorCredentials.connectorId, input.connectorId),
        eq(connectorCredentials.authScope, input.authScope),
        userCond,
        eq(connectorCredentials.status, 'ACTIVE'),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async listActiveForUser(
    tx: AnyDbTx,
    tenantId: TenantId,
    userId: UserId,
  ): Promise<ConnectorCredentialRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(connectorCredentials, eq(connectorCredentials.status, 'ACTIVE'))
      .orderBy(desc(connectorCredentials.updatedAt));
    return rows.filter(
      (r) => r.authScope !== 'USER_PERSONAL' || r.userId === userId,
    );
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    credId: ConnectorCredentialId,
  ): Promise<ConnectorCredentialRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(connectorCredentials, eq(connectorCredentials.id, credId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 幂等写入或轮换生效凭证（若已有 ACTIVE 记录则原位更新密文与合并作用域） */
  async upsertActive(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: UpsertConnectorCredentialInput,
  ): Promise<ConnectorCredentialRow> {
    const existing = await this.findActive(tx, tenantId, {
      connectorId: input.connectorId,
      authScope: input.authScope,
      userId: input.userId,
    });
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    if (input.expected && existing?.id !== input.expected.id) throw AppError.conflict('授权已变更');
    if (existing) {
      const mergedScopes = input.replaceScopes
        ? Array.from(new Set(input.grantedScopes ?? []))
        : Array.from(new Set([...(existing.grantedScopes ?? []), ...(input.grantedScopes ?? [])]));
      const rows = await scope
        .update(
          connectorCredentials,
          {
            authType: input.authType,
            encryptedPayload: input.encryptedPayload,
            keyVersion: input.keyVersion,
            maskedHint: input.maskedHint,
            grantedScopes: mergedScopes,
            oauthClientId: input.oauthClientId ?? existing.oauthClientId,
            oauthTokenEndpoint: input.oauthTokenEndpoint ?? existing.oauthTokenEndpoint,
            oauthResource: input.oauthResource ?? existing.oauthResource,
            expiresAt: input.expiresAt !== undefined ? input.expiresAt : existing.expiresAt,
            status: 'ACTIVE',
            updatedBy: input.actorUserId,
            updatedAt: now,
          },
          eq(connectorCredentials.id, existing.id),
          eq(connectorCredentials.status, 'ACTIVE'),
          eq(connectorCredentials.encryptedPayload, input.expected?.encryptedPayload ?? existing.encryptedPayload),
        )
        .returning();
      if (!rows[0]) throw AppError.conflict('授权已变更');
      return rows[0];
    }
    const rows = await scope.tx
      .insert(connectorCredentials)
      .values({
        id: input.id,
        tenantId,
        connectorId: input.connectorId,
        authScope: input.authScope,
        authType: input.authType,
        userId: input.authScope === 'USER_PERSONAL' ? (input.userId ?? input.actorUserId) : null,
        encryptedPayload: input.encryptedPayload,
        keyVersion: input.keyVersion,
        maskedHint: input.maskedHint,
        grantedScopes: [...(input.grantedScopes ?? [])],
        oauthClientId: input.oauthClientId ?? null,
        oauthTokenEndpoint: input.oauthTokenEndpoint ?? null,
        oauthResource: input.oauthResource ?? null,
        expiresAt: input.expiresAt ?? null,
        status: 'ACTIVE',
        createdBy: input.actorUserId,
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async updateStatus(
    tx: AnyDbTx,
    tenantId: TenantId,
    credId: ConnectorCredentialId,
    status: ConnectorCredentialStatus,
    actorUserId: UserId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        connectorCredentials,
        {
          status,
          revokedAt: status === 'REVOKED' ? now : null,
          updatedBy: actorUserId,
          updatedAt: now,
        },
        eq(connectorCredentials.id, credId),
      )
      .returning({ id: connectorCredentials.id });
    return rows.length > 0;
  },

  async revokeByTarget(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly connectorId: ConnectorId;
      readonly authScope: Exclude<ConnectorAuthScope, 'NONE'>;
      readonly userId?: UserId | null;
      readonly actorUserId: UserId;
    },
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const userCond =
      input.authScope === 'USER_PERSONAL'
        ? eq(connectorCredentials.userId, input.userId ?? '__MISSING_USER__')
        : isNull(connectorCredentials.userId);
    const rows = await scope
      .update(
        connectorCredentials,
        {
          status: 'REVOKED',
          revokedAt: now,
          updatedBy: input.actorUserId,
          updatedAt: now,
        },
        and(
          eq(connectorCredentials.connectorId, input.connectorId),
          eq(connectorCredentials.authScope, input.authScope),
          userCond,
          eq(connectorCredentials.status, 'ACTIVE'),
        )!,
      )
      .returning({ id: connectorCredentials.id });
    return rows.length;
  },
};
