import {
  AppError,
  AssetIdSchema,
  assertPermission,
  type AssetBatch,
  type AssetBatchEdit,
  type AssetEmptyTrash,
  type AssetId,
  type TenantContext,
} from '@lingshu/shared';
import {
  activeAssetRefs,
  batchAssetRefs,
  detachAsset,
  lockAssets,
  lockTrashedAssets,
  purgeAssets,
  restoreAssets,
  storeRepository,
  updateAsset,
  withTenantTransaction,
  type AssetRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { ComplianceGuardService } from '@lingshu/compliance';
import { assetLight, canAccessAsset } from './domain/policy.js';
import { lockAssetWriter } from './write-context.js';
import { execute, type OnGeoAnchorsBlockedHook } from './manage.js';

const EMPTY_TRASH_LIMIT = 200;

function changed() {
  return AppError.conflict('素材或引用已变化，请刷新后重试', 'ASSET_REVISION_CONFLICT');
}

function missing() {
  return AppError.of({ code: 'ASSET_NOT_FOUND', httpStatus: 404, message: '素材不可用' });
}

function assertBatchManageRows(
  ctx: TenantContext,
  input: AssetBatch,
  rows: readonly AssetRow[],
  allowedStatuses: readonly AssetRow['status'][],
) {
  if (rows.length !== input.items.length || rows.some((r) => !canAccessAsset(ctx, r, 'manage'))) {
    throw missing();
  }
  const byId = new Map<string, number>(input.items.map((i) => [i.assetId, i.revision]));
  if (
    rows.some(
      (r) =>
        !allowedStatuses.includes(r.status)
        || r.currentAttempt
        || ['QUEUED', 'PROCESSING'].includes(r.analysis)
        || r.revision !== byId.get(r.id),
    )
  ) {
    throw changed();
  }
}

/** 批量恢复回收站/归档保护素材至全部素材。 */
export async function batchRestore(db: LingShuDb, ctx: TenantContext, input: AssetBatch) {
  const { tenantId } = ctx;
  return withTenantTransaction(db, tenantId, async (tx) => {
    await lockAssetWriter(tx, ctx);
    assertPermission(ctx, 'asset.manage');
    const ids = input.items.map((i) => i.assetId);
    const rows = await lockAssets(tx, tenantId, ids);
    if (rows.length !== ids.length || rows.some((r) => !canAccessAsset(ctx, r, 'manage'))) throw missing();
    return execute(tx, ctx, 'batchRestore', input.idempotencyKey, input, async () => {
      assertBatchManageRows(ctx, input, rows, ['TRASHED', 'ARCHIVED_REF']);
      const restoredIds = await restoreAssets(tx, tenantId, ids);
      return { restoredIds };
    });
  });
}

/** 批量彻底清除无有效引用的非活跃素材，仍被线上引用者归入 protectedIds 保护不删。 */
export async function batchPurge(db: LingShuDb, ctx: TenantContext, input: AssetBatch) {
  const { tenantId } = ctx;
  return withTenantTransaction(db, tenantId, async (tx) => {
    await lockAssetWriter(tx, ctx);
    assertPermission(ctx, 'asset.manage');
    const ids = input.items.map((i) => i.assetId);
    const rows = await lockAssets(tx, tenantId, ids);
    if (rows.length !== ids.length || rows.some((r) => !canAccessAsset(ctx, r, 'manage'))) throw missing();
    return execute(tx, ctx, 'batchPurge', input.idempotencyKey, input, async () => {
      assertBatchManageRows(ctx, input, rows, ['TRASHED', 'ARCHIVED_REF']);
      const refs = await batchAssetRefs(tx, tenantId, ids);
      const protectedSet = new Set(refs.map((r) => r.assetId));
      const purgeRows = rows.filter((r) => !protectedSet.has(r.id));
      const purgedIds = await purgeAssets(tx, tenantId, purgeRows);
      return { purgedIds, protectedIds: [...protectedSet] };
    });
  });
}

/** 一键清空当前可见范围的回收站（单次最多清理 200 项，避免长事务锁表）。 */
export async function emptyTrash(db: LingShuDb, ctx: TenantContext, input: AssetEmptyTrash) {
  const { tenantId } = ctx;
  return withTenantTransaction(db, tenantId, async (tx) => {
    await lockAssetWriter(tx, ctx);
    assertPermission(ctx, 'asset.manage');
    const scopeStoreId = ctx.role === 'tenant_owner' ? input.storeId : ctx.storeId ?? undefined;
    if (ctx.role !== 'tenant_owner' && !scopeStoreId) throw AppError.forbidden('账号尚未关联门店');
    if (ctx.role !== 'tenant_owner' && input.storeId && input.storeId !== scopeStoreId) {
      throw AppError.forbidden('仅可清理本店回收站');
    }
    return execute(tx, ctx, 'emptyTrash', input.idempotencyKey, { scopeStoreId }, async () => {
      const locked = await lockTrashedAssets(tx, tenantId, scopeStoreId, EMPTY_TRASH_LIMIT);
      const slice = locked.slice(0, EMPTY_TRASH_LIMIT);
      const remainingCount = Math.max(0, locked.length - slice.length);
      if (!slice.length) return { purgedCount: 0, remainingCount: 0 };
      const refs = await batchAssetRefs(tx, tenantId, slice.map((r) => AssetIdSchema.parse(r.id)));
      const protectedSet = new Set(refs.map((r) => r.assetId));
      const purgeable = slice.filter((r) => !protectedSet.has(r.id));
      const purgedIds = await purgeAssets(tx, tenantId, purgeable);
      return { purgedCount: purgedIds.length, remainingCount };
    });
  });
}

function mergeTags(existing: readonly string[], addTags?: readonly string[]) {
  if (!addTags?.length) return [...existing];
  const seen = new Set(existing);
  const next = [...existing];
  for (const tag of addTags) {
    const trimmed = tag.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      next.push(trimmed);
    }
  }
  return next;
}

/** 批量整理活跃素材（追加标签 / 改镜头角色 / 改归属门店）；追加标签强制过合规复检闸门。 */
export async function batchEdit(
  db: LingShuDb,
  ctx: TenantContext,
  input: AssetBatchEdit,
  guard?: ComplianceGuardService,
  onGeoAnchorsBlocked?: OnGeoAnchorsBlockedHook,
) {
  const { tenantId } = ctx;
  const ids = input.items.map((i) => i.assetId);
  const readAccessible = async (tx: TenantTx) => {
    assertPermission(ctx, 'asset.manage');
    if (input.target) {
      if (ctx.role !== 'tenant_owner') throw AppError.forbidden('仅企业主可调整素材归属门店');
      const storeId = input.target.storeId;
      if (storeId && (await storeRepository.findById(tx, tenantId, storeId, 'share'))?.status !== 'ACTIVE') {
        throw missing();
      }
    }
    const rows = await lockAssets(tx, tenantId, ids);
    if (rows.length !== ids.length || rows.some((r) => !canAccessAsset(ctx, r, 'manage'))) throw missing();
    return rows;
  };

  // 阶段 1：读快照并校验权限（不提前校验 revision，以允许同幂等键重放）。
  const sources = await withTenantTransaction(db, tenantId, async (tx) => {
    await lockAssetWriter(tx, ctx);
    return readAccessible(tx);
  });

  // 阶段 2：若追加标签，在事务外执行内存 DFA 合规检查，严禁绕过合规闸门。
  const complianceById = new Map<
    AssetId,
    { tags: string[]; textLight: AssetRow['textLight']; light: AssetRow['light']; ruleVersion: string }
  >();
  if (input.addTags?.length) {
    if (!guard) throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 503, message: '合规体检暂不可用' });
    await Promise.all(
      sources.map(async (row) => {
        const tags = mergeTags(row.tags, input.addTags);
        const res = await guard.checkFields(ctx, {
          channel: 'GENERAL',
          fields: {
            title: row.title,
            description: row.description,
            tags,
            semanticTags: row.semanticTags,
            summary: row.aiSummary ?? '',
            ocr: row.ocrText ?? '',
            transcript: row.transcript ?? '',
          },
        });
        const textLight = res.decision === 'BLOCK' ? 'BLOCKED' : res.decision === 'WARN' ? 'WARNING' : 'PASS';
        const light = assetLight(row.mediaComplete, row.visualLight, textLight);
        const assetId = AssetIdSchema.parse(row.id);
        complianceById.set(assetId, { tags, textLight, light, ruleVersion: res.snapshotVersion });
      }),
    );
  }

  // 阶段 3：写事务内先经 execute 幂等去重，再校验版本并原子落库，必要时摘除锚点与下线线上 GEO 名片。
  const postCommitTasks: Array<() => Promise<void>> = [];
  const sourceRevById = new Map(sources.map((r) => [r.id, r.revision]));
  const result = await withTenantTransaction(db, tenantId, async (tx) => {
    await lockAssetWriter(tx, ctx);
    const rows = await readAccessible(tx);
    return execute(tx, ctx, 'batchEdit', input.idempotencyKey, input, async () => {
      assertBatchManageRows(ctx, input, rows, ['ACTIVE']);
      const updatedIds: AssetId[] = [];
      const blockedIds: AssetId[] = [];
      for (const row of rows) {
        const assetId = AssetIdSchema.parse(row.id);
        if (sourceRevById.get(row.id) !== row.revision) throw changed();
        const checked = complianceById.get(assetId);
        const nextLight = checked?.light ?? row.light;
        if (nextLight === 'BLOCKED') {
          blockedIds.push(assetId);
          await detachAsset(tx, tenantId, assetId);
          if (onGeoAnchorsBlocked) {
            const refs = await activeAssetRefs(tx, tenantId, assetId);
            const geoAnchorIds = [
              ...new Set(
                refs
                  .filter((r) => r.refType === 'GEO_ANCHOR_COVER' || r.refType === 'GEO_ANCHOR_QR')
                  .map((r) => r.refId),
              ),
            ];
            if (geoAnchorIds.length > 0) {
              const hook = await onGeoAnchorsBlocked(tx, ctx, geoAnchorIds);
              if (hook) postCommitTasks.push(hook);
            }
          }
        } else if (input.target?.storeId) {
          await detachAsset(tx, tenantId, assetId, input.target.storeId);
        }
        await updateAsset(tx, tenantId, assetId, row.revision, {
          ...(checked ? { tags: checked.tags, light: checked.light, textLight: checked.textLight, ruleVersion: checked.ruleVersion } : {}),
          ...(input.shotRole ? { shotRole: input.shotRole } : {}),
          ...(input.target ? input.target : {}),
        });
        updatedIds.push(assetId);
      }
      return { updatedIds, blockedIds };
    });
  });

  await Promise.all(postCommitTasks.map((fn) => fn()));
  return result;
}
