import { desc, eq, notLike } from 'drizzle-orm';
import { IdFactory, type FileId, type TenantId } from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { storageFileParseCaches, type FileParseSource } from '../schema/storage.js';
import { createTenantScope } from '../tenant-scope.js';

export type FileParseCacheRecord = typeof storageFileParseCaches.$inferSelect;

export interface UpsertFileParseCacheInput {
  readonly fileId: FileId;
  readonly modality: 'image' | 'audio' | 'document' | 'video';
  readonly bridgeStrategyVersion: string;
  readonly parseSource: FileParseSource;
  readonly parsedText: string;
  readonly charCount: number;
  readonly durationMs?: number | null;
  readonly pageCount?: number | null;
  readonly summaryPreview: string;
}

/** 文件多模态解析缓存仓储：全部方法强制走 createTenantScope(tx, tenantId) 保障租户绝对隔离 */
export const fileParseCacheRepository = {
  async findByFileAndVersion(
    tx: AnyDbTx,
    tenantId: TenantId,
    fileId: FileId,
    bridgeStrategyVersion: string,
  ): Promise<FileParseCacheRecord | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(
        storageFileParseCaches,
        eq(storageFileParseCaches.fileId, fileId),
        eq(storageFileParseCaches.bridgeStrategyVersion, bridgeStrategyVersion),
      )
      .limit(1);
    return row ?? null;
  },

  async findLatestByFile(
    tx: AnyDbTx,
    tenantId: TenantId,
    fileId: FileId,
  ): Promise<FileParseCacheRecord | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(storageFileParseCaches, eq(storageFileParseCaches.fileId, fileId),
        notLike(storageFileParseCaches.bridgeStrategyVersion,'asset:%'))
      .orderBy(desc(storageFileParseCaches.updatedAt))
      .limit(1);
    return row ?? null;
  },

  async upsertCache(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: UpsertFileParseCacheInput,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    await scope.tx
      .insert(storageFileParseCaches)
      .values({
        id: IdFactory.fileParseCache(),
        tenantId,
        fileId: input.fileId,
        modality: input.modality,
        bridgeStrategyVersion: input.bridgeStrategyVersion,
        parseSource: input.parseSource,
        parsedText: input.parsedText,
        charCount: input.charCount,
        durationMs: input.durationMs ?? null,
        pageCount: input.pageCount ?? null,
        summaryPreview: input.summaryPreview,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          storageFileParseCaches.tenantId,
          storageFileParseCaches.fileId,
          storageFileParseCaches.bridgeStrategyVersion,
        ],
        set: {
          parseSource: input.parseSource,
          parsedText: input.parsedText,
          charCount: input.charCount,
          durationMs: input.durationMs ?? null,
          pageCount: input.pageCount ?? null,
          summaryPreview: input.summaryPreview,
          updatedAt: now,
        },
      });
  },

  async deleteByFileId(tx: AnyDbTx, tenantId: TenantId, fileId: FileId): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.deleteFrom(storageFileParseCaches, eq(storageFileParseCaches.fileId, fileId));
  },
};
