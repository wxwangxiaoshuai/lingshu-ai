import { and, eq } from 'drizzle-orm';
import type { KbDocumentId, KbSourceType, TenantId } from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import { kbDocumentReplayInputs, type KbDocumentReplayInputRow } from '../schema/kb-replay.js';
import { createTenantScope } from '../tenant-scope.js';

export interface UpsertKbReplayInput {
  readonly id: string;
  readonly documentId: KbDocumentId;
  readonly targetVersion: number;
  readonly sourceType: KbSourceType;
  readonly plainText?: string | null;
  readonly qaItemsJson?: readonly Record<string, unknown>[] | null;
  readonly forceOcr?: boolean | null;
  readonly imageParseMode?: string | null;
}

/** 按文档版本读写可重放输入；租户方法强制传入 tenantId */
export const kbReplayRepository = {
  async upsert(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: UpsertKbReplayInput,
  ): Promise<KbDocumentReplayInputRow> {
    const scope = createTenantScope(tx, tenantId);
    const existing = await scope
      .selectFrom(
        kbDocumentReplayInputs,
        eq(kbDocumentReplayInputs.documentId, input.documentId),
        eq(kbDocumentReplayInputs.targetVersion, input.targetVersion),
      )
      .limit(1);
    if (existing[0]) {
      const [updated] = await scope
        .update(
          kbDocumentReplayInputs,
          {
            sourceType: input.sourceType,
            plainText: input.plainText ?? null,
            qaItemsJson: input.qaItemsJson ?? null,
            forceOcr: input.forceOcr ?? null,
            imageParseMode: input.imageParseMode ?? null,
          },
          eq(kbDocumentReplayInputs.id, existing[0].id),
        )
        .returning();
      return updated!;
    }
    const [created] = await scope.tx
      .insert(kbDocumentReplayInputs)
      .values({
        id: input.id,
        tenantId,
        documentId: input.documentId,
        targetVersion: input.targetVersion,
        sourceType: input.sourceType,
        plainText: input.plainText ?? null,
        qaItemsJson: input.qaItemsJson ?? null,
        forceOcr: input.forceOcr ?? null,
        imageParseMode: input.imageParseMode ?? null,
      })
      .returning();
    return created!;
  },

  async findByDocumentVersion(
    tx: AnyDbTx,
    tenantId: TenantId,
    documentId: KbDocumentId,
    targetVersion: number,
  ): Promise<KbDocumentReplayInputRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        kbDocumentReplayInputs,
        eq(kbDocumentReplayInputs.documentId, documentId),
        eq(kbDocumentReplayInputs.targetVersion, targetVersion),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async deleteByDocument(tx: AnyDbTx, tenantId: TenantId, documentId: KbDocumentId): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.deleteFrom(kbDocumentReplayInputs, eq(kbDocumentReplayInputs.documentId, documentId));
  },

  /** 切换回填：跨租户按文档版本查找是否已有重放行 */
  async findByDocumentVersionPlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    documentId: KbDocumentId,
    targetVersion: number,
  ): Promise<KbDocumentReplayInputRow | null> {
    const [row] = await tx
      .select()
      .from(kbDocumentReplayInputs)
      .where(
        and(
          eq(kbDocumentReplayInputs.tenantId, tenantId),
          eq(kbDocumentReplayInputs.documentId, documentId),
          eq(kbDocumentReplayInputs.targetVersion, targetVersion),
        ),
      )
      .limit(1);
    return row ?? null;
  },
};
