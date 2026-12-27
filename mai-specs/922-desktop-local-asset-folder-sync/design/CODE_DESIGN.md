# 922 供评审的代码设计附录（CODE_DESIGN）

> 归属方案：[TECH_DESIGN.md](./TECH_DESIGN.md) ｜ 状态：**设计示意（尚未写入生产源码，未执行编译/测试）**
> 用途：聚焦本次高风险与核心正确性逻辑（`DEVICE_LOCAL` 安全守卫、端云分片预检防 429 与硬配额防穿仓、WSS 派发、商业机会纯函数诊断与 A2UI 防漂移契约），供研发与架构评审判断设计质量。

---

## 1. Electron 路径安全守卫与写稳防抖

> 拟新增文件：`apps/desktop-agent/src/sync/path-guard.ts`、`apps/desktop-agent/src/sync/sync-engine.ts`
> 审查重点：
> 1. 是否彻底拦截 `/`、`C:\`、`~` 等系统根目录及父子目录重叠；
> 2. `realpath` 校验能否 100% 阻断指向授权目录外部的符号链接；
> 3. 写稳防抖是否只读不改文件且对持续写入文件不阻塞其余队列。

```ts
// [设计示意] apps/desktop-agent/src/sync/path-guard.ts
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const MAX_SCAN_DEPTH = 5;
export const MAX_SCAN_FILES = 2_000;

const MAC_FORBIDDEN_ROOTS = new Set(['/', '/System', '/Library', '/Applications', '/Users', '/private', '/etc', '/var']);

/** 校验待授权目录是否安全且不与已有白名单父子重叠 */
export async function validateAuthorizableFolder(
  candidatePath: string,
  existingRealRoots: readonly string[],
): Promise<{ ok: true; realPath: string } | { ok: false; reasonZh: string }> {
  const realPath = await fs.realpath(candidatePath).catch(() => null);
  if (!realPath) return { ok: false, reasonZh: '文件夹不存在或无法访问，请重新选择' };

  const stat = await fs.stat(realPath).catch(() => null);
  if (!stat?.isDirectory()) return { ok: false, reasonZh: '请选择文件夹而不是单个文件' };

  const normalized = path.resolve(realPath);
  const home = path.resolve(os.homedir());
  const parsed = path.parse(normalized);

  // 禁止系统盘根（/ 或 C:\）、用户主目录根、macOS/Windows 系统目录
  if (normalized === parsed.root || normalized === home) {
    return { ok: false, reasonZh: '为保护电脑隐私，暂不支持授权整个磁盘或用户主目录，请选择具体素材文件夹' };
  }
  if (process.platform === 'darwin' && MAC_FORBIDDEN_ROOTS.has(normalized)) {
    return { ok: false, reasonZh: '不支持授权系统目录，请选择门店实拍文件夹' };
  }
  if (process.platform === 'win32') {
    const lower = normalized.toLowerCase();
    if (/^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\|$)/.test(lower)) {
      return { ok: false, reasonZh: '不支持授权系统目录，请选择门店实拍文件夹' };
    }
  }

  // 禁止与已授权目录父子嵌套重叠
  for (const existing of existingRealRoots) {
    const relA = path.relative(existing, normalized);
    const relB = path.relative(normalized, existing);
    const isSubOfExisting = relA === '' || (!relA.startsWith('..') && !path.isAbsolute(relA));
    const isParentOfExisting = relB === '' || (!relB.startsWith('..') && !path.isAbsolute(relB));
    if (isSubOfExisting || isParentOfExisting) {
      return { ok: false, reasonZh: '该目录与已授权目录存在包含关系，请勿重复添加' };
    }
  }

  return { ok: true, realPath: normalized };
}

/** 扫描/读取前强制校验真实路径仍在授权根目录下（严禁跟随符号链接越界） */
export async function assertWithinAuthorizedRoot(
  authorizedRealRoot: string,
  targetPath: string,
): Promise<string | null> {
  const realTarget = await fs.realpath(targetPath).catch(() => null);
  if (!realTarget) return null;
  const rel = path.relative(authorizedRealRoot, realTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null; // 符号链接逃逸，静默跳过绝不读取
  }
  return realTarget;
}

/** 批量窗口写稳防抖：老文件（mtime 距今 >= 10s）免等，新近写入文件统一一次 1.5s 窗口批量复核 */
export async function filterStableFilesBatch(
  filePaths: readonly string[],
  nowMs = Date.now(),
  intervalMs = 1_500,
): Promise<{ readonly stable: readonly string[]; readonly pendingRetry: readonly string[] }> {
  const stable: string[] = [];
  const candidates: Array<{ path: string; size: number; mtimeMs: number }> = [];
  const pendingRetry: string[] = [];

  for (const filePath of filePaths) {
    const first = await fs.stat(filePath).catch(() => null);
    if (!first || !first.isFile() || first.size <= 0) {
      pendingRetry.push(filePath);
      continue;
    }
    if (nowMs - first.mtimeMs >= 10_000) {
      stable.push(filePath); // 10 秒前已落盘的老文件直接放行，零等待
    } else {
      candidates.push({ path: filePath, size: first.size, mtimeMs: first.mtimeMs });
    }
  }

  if (candidates.length > 0) {
    await new Promise((r) => setTimeout(r, intervalMs));
    await Promise.all(
      candidates.map(async (c) => {
        const second = await fs.stat(c.path).catch(() => null);
        if (second?.isFile() && second.size === c.size && second.mtimeMs === c.mtimeMs) {
          stable.push(c.path);
        } else {
          pendingRetry.push(c.path);
        }
      }),
    );
  }
  return { stable, pendingRetry };
}

// [设计示意] apps/desktop-agent/src/preload/index.cts（Electron 35 拖拽路径桥接）
// import { contextBridge, ipcRenderer, webUtils } from 'electron';
// getDroppedFilePaths: (files: readonly File[]): string[] =>
//   files.map((f) => webUtils.getPathForFile(f)).filter((p): p is string => p.length > 0),
// dropFiles: (filePaths: readonly string[]) => ipcRenderer.invoke('desktop:drop-files', { filePaths }),
// 注：主进程 desktop:drop-files 对每个路径校验 lstat/realpath 仅接受常规文件（拒绝目录与越界 symlink）。
```

---

## 2. 端云批量去重、短事务预占 + 事务外签名与 `confirm` 降级理解

> 拟修改/新增文件：`packages/core-domains/src/assets/ingest.service.ts`（新增 `presignBatch` + 扩展 `confirm` 可选 `options`）、`apps/api/src/modules/desktop/desktop-asset-sync.service.ts`
> 复用的既有符号：`lockAssetWriter`、`checkAssetFile`、`prepareAssetQuote`、`createAssetSubmission`（`@lingshu/core-domains/assets`）、`withTenantTransaction`、`fileRepository`、`cancelUpload`（`@lingshu/db`）。
> 审查重点：
> 1. **短事务预占与事务外签名分离**：绝不在 `lockAssetWriter` 租户排他锁内调用 COS `presignUpload`；单条签名失败仅对新建预占在独立事务 `cancelUpload` 回收；
> 2. **多门店范围化去重**：`findActiveFingerprints` 按 `folder.scope` / `folder.storeId` 过滤，防止 A 店 `STORE_ONLY` 素材误跳过 B 店同步；
> 3. **幂等键对齐与精准降级**：`ticket` 回传 `presignIdempotencyKey` 供 `confirm` 对齐 932 `assetEvent(presign)`；理解前调 `prepareAssetQuote` 最前置只读预检，仅 `!quote.affordable` 或 `INSUFFICIENT_CREDITS` 降级 `STORED_ONLY`。

```ts
// [设计示意] apps/api/src/modules/desktop/desktop-asset-sync.service.ts（核心片段）
export interface PrecheckItemInput {
  readonly clientItemId: string;
  readonly sha256: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly subFolderTag?: string;
}

export async function precheckBatchForDevice(
  deps: DesktopAssetSyncDeps,
  device: AuthenticatedDesktopDevice,
  input: {
    readonly batchId?: DesktopAssetSyncBatchId;
    readonly idempotencyKey: string;
    readonly folderId: DesktopAssetFolderId;
    readonly triggerSource: DesktopFolderSyncTrigger;
    readonly understandMode: DesktopSyncUnderstandMode;
    readonly items: readonly PrecheckItemInput[];
    readonly maxTickets: number; // 上限硬钳制为 10
  },
): Promise<PrecheckBatchResult> {
  const ticketCap = Math.min(Math.max(1, input.maxTickets), 10);

  // 阶段 1：短事务内原子完成权限复核、范围化查重、硬配额累加与 PENDING 占位（零网络 I/O）
  const reserved = await withTenantTransaction(deps.db, device.tenantId, async (tx) => {
    const folder = await desktopAssetSyncRepo.findActiveFolderById(tx, device.tenantId, input.folderId);
    if (!folder || folder.deviceId !== device.id) {
      throw AppError.forbidden('该授权目录不存在或已解除授权');
    }
    const actorCtx = await resolveDeviceActorContext(tx, device, folder);
    const tenant = await lockAssetWriter(tx, actorCtx);
    const quotaSpec = resolveTenantQuota(tenant.entitlementsSnapshot);

    // 按目录可见范围过滤活跃指纹（避免 A 店私有素材误跳过 B 店同步）
    const existingMap = await desktopAssetSyncRepo.findActiveFingerprints(
      tx,
      device.tenantId,
      input.items.map((i) => i.sha256),
      folder.scope,
      folder.storeId,
    );

    const now = await assetClock(tx);
    const activePending = await fileRepository.countActivePendingByTenant(tx, device.tenantId, now);
    const effectiveTicketCap = Math.min(ticketCap, Math.max(0, 50 - activePending));
    const quotaBytes = BigInt(quotaSpec.freeStorageGb) * 1024n ** 3n;
    let runningUsedBytes = await assetUsedBytes(tx, device.tenantId);

    const target: AssetTarget =
      folder.scope === 'BRAND_SHARED'
        ? { scope: 'BRAND_SHARED', storeId: null }
        : { scope: 'STORE_ONLY', storeId: folder.storeId! };

    const decisions: PrecheckDecision[] = [];
    const toReserve: Array<{ clientItemId: string; presignIdempotencyKey: string; item: PrecheckItemInput }> = [];

    for (const item of input.items) {
      const existingAssetId = existingMap.get(item.sha256);
      if (existingAssetId) {
        decisions.push({ clientItemId: item.clientItemId, action: 'DEDUP_SKIPPED', existingAssetId });
        continue;
      }
      const formatCheck = safeCheckAssetFile(quotaSpec.planCode, item.mimeType, item.sizeBytes);
      if (!formatCheck.ok) {
        decisions.push({ clientItemId: item.clientItemId, action: 'FILTER_SKIPPED', reasonZh: formatCheck.reasonZh });
        continue;
      }
      if (runningUsedBytes + BigInt(item.sizeBytes) > quotaBytes) {
        decisions.push({
          clientItemId: item.clientItemId,
          action: 'QUOTA_BLOCKED',
          reasonZh: '素材空间已满，请清理回收站或升级套餐',
        });
        continue;
      }
      if (toReserve.length >= effectiveTicketCap) {
        decisions.push({ clientItemId: item.clientItemId, action: 'DEFER_NEXT_CHUNK' });
        continue;
      }
      runningUsedBytes += BigInt(item.sizeBytes);
      toReserve.push({
        clientItemId: item.clientItemId,
        presignIdempotencyKey: `dsync:${input.idempotencyKey}:${item.clientItemId}`,
        item,
      });
    }

    // 调用 932 ingest.service.ts 批量短事务占位（写 PENDING + asset_events(presign)）
    const pendingFiles = await deps.assetIngest.reserveBatchInTx(tx, actorCtx, target, toReserve);
    const batchId = await desktopAssetSyncRepo.ensureSyncBatch(tx, device.tenantId, {
      batchId: input.batchId,
      idempotencyKey: input.idempotencyKey,
      deviceId: device.id,
      folderId: folder.id,
      storeId: folder.storeId,
      triggerSource: input.triggerSource,
      understandMode: input.understandMode,
    });

    return {
      batchId,
      decisions,
      pendingFiles,
      quota: { usedBytes: Number(runningUsedBytes), quotaBytes: Number(quotaBytes) },
    };
  });

  // 阶段 2：事务提交后再并发签发 COS 预签名 URL；单条失败仅回收新建预占
  const signedDecisions = await deps.assetIngest.signReservedBatch(device.tenantId, reserved.pendingFiles);
  return {
    batchId: reserved.batchId,
    decisions: [...reserved.decisions, ...signedDecisions], // UPLOAD 项携带 { fileId, presignIdempotencyKey, uploadUrl, headers, expiresAt }
    quota: reserved.quota,
  };
}

/** 单文件直传确认 + 最前置只读余额预检理解（余额不足静默降级 STORED_ONLY，不吞其他异常） */
export async function confirmBatchItemForDevice(
  deps: DesktopAssetSyncDeps,
  device: AuthenticatedDesktopDevice,
  input: {
    readonly batchId: DesktopAssetSyncBatchId;
    readonly presignIdempotencyKey: string;
    readonly fileId: FileId;
    readonly subFolderTag?: string;
    readonly shouldUnderstand: boolean;
  },
): Promise<{ readonly assetId: AssetId; readonly analysis: 'STORED_ONLY' | 'QUEUED' }> {
  const actorCtx = await resolveDeviceActorContextByBatch(deps.db, device, input.batchId);

  // 1. 复用 932 confirm（透传 presignIdempotencyKey 对齐 assetEvent(presign)）
  const assetId = await deps.assetIngest.confirm(
    actorCtx,
    { idempotencyKey: input.presignIdempotencyKey, fileId: input.fileId },
    { source: 'DESKTOP_SYNC', initialTags: input.subFolderTag ? [input.subFolderTag] : [] },
  );

  if (!input.shouldUnderstand) {
    return { assetId, analysis: 'STORED_ONLY' };
  }

  // 2. 事务外最前置只读估价与余额预检（AGENTS.md 铁律 8）
  const { quote } = await prepareAssetQuote(deps.assetQuoteDeps, actorCtx, {
    items: [{ assetId, revision: 1 }],
  });
  if (!quote.affordable) {
    return { assetId, analysis: 'STORED_ONLY' };
  }

  // 3. 放行后以 maxPoints: quote.points 提交 932 理解；仅精准捕获竞态 INSUFFICIENT_CREDITS 降级
  try {
    await deps.assetService.submitUnderstand(actorCtx, {
      idempotencyKey: `dsync_understand:${input.presignIdempotencyKey}`,
      items: [{ assetId, revision: 1 }],
      maxPoints: quote.points,
    });
    return { assetId, analysis: 'QUEUED' };
  } catch (error) {
    if (error instanceof AppError && error.code === 'INSUFFICIENT_CREDITS') {
      return { assetId, analysis: 'STORED_ONLY' };
    }
    throw error; // 权限变更/配置缺失等异常绝不静默吞掉
  }
}
```

---

## 3. WSS 与 `DEVICE_LOCAL` 跨进程指令分发（含 `ASYNC_HANDS` 与终态分流）

> 拟修改/新增文件：`apps/agent-worker/src/system-packs/sys-assets.pack.ts`、`apps/agent-worker/src/adapters/desktop-asset-sync-dispatcher.adapter.ts`、`apps/api/src/modules/desktop/desktop-wss-handlers.ts`、`apps/desktop-agent/src/main/index.ts`
> 审查重点：
> 1. `agent-worker` 经 `DesktopAssetSyncDispatchPort` → `@lingshu/agent-runtime` 跨进程 `DesktopHandsGatewayPort` 派发，严禁直引 `apps/api`；
> 2. 云端 `hands.dispatch` 载荷严格 `.strict()` 禁止路径字段，仅传 `folderId | null`；`slotId` 恒为 `null`；
> 3. 桌面端先调 `batches/:batchId/complete` 落权威统计再发 WSS `hands.result`；`desktop-wss-handlers.ts` 对 `folder.sync` 显式分流写 `cardKind: 'desktop_asset_sync'` 并 `signalTurn`。

```ts
// [设计示意] apps/agent-worker/src/system-packs/sys-assets.pack.ts（跨进程 Port + ASYNC_HANDS 工具）
export interface DesktopAssetSyncDispatchPort {
  dispatchFolderSync(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly folderId?: DesktopAssetFolderId;
      readonly storeId?: StoreId;
      readonly understandMode: DesktopSyncUnderstandMode;
    },
  ): Promise<
    | {
        readonly dispatched: true;
        readonly desktopExecutionId: string;
        readonly batchId: DesktopAssetSyncBatchId;
        readonly deviceName: string;
        readonly folderName: string;
      }
    | { readonly dispatched: false; readonly reasonZh: string }
  >;
}

// sys_assets Pack（executionMode: 'async_hands'）：
// - 既有 sys_assets_search 显式声明 executionMode: 'SYNC', isReadOnly: true（符合 system-capability-pack.ts 校验）；
// - 新增 sys_assets_sync_desktop 声明 executionMode: 'ASYNC_HANDS'：
//   - !res.dispatched：直接返回 ToolA2uiResultMarker（OFFLINE_GUIDANCE 卡片），不挂起 Turn；
//   - res.dispatched：返回 AsyncHandsDispatchMarker（__asyncDispatched: true, externalJobId: res.desktopExecutionId,
//     a2uiCard: buildDesktopAssetSyncCard({ state: 'SYNCING', executionId: execCtx.executionId, batchId: res.batchId, ... })）。

// [设计示意] 下发载荷契约（packages/shared/src/desktop.ts）
export const DesktopFolderSyncDispatchArgsSchema = z
  .object({
    actionScope: z.literal('DEVICE_LOCAL'),
    actionCode: z.literal('folder.sync'),
    batchId: DesktopAssetSyncBatchIdSchema,
    /** 仅允许传脱敏目录 ID 或 null（同步本设备全部已授权目录），严禁出现任何路径字段 */
    folderId: DesktopAssetFolderIdSchema.nullable(),
    understandMode: DesktopSyncUnderstandModeSchema.default('LATEST_20'),
    triggerSource: z.enum(['WEB_REMOTE', 'AGENT_CHAT']),
  })
  .strict(); // .strict() 强制拒绝任何未知键（如 path / dir / glob）

// [设计示意] apps/api/src/modules/desktop/desktop-wss-handlers.ts 终态分流
// if (exec.actionCode === 'folder.sync') {
//   // 桌面端已先调 batches/:batchId/complete，此处直接读取权威批次记录构建补丁
//   const batch = await desktopAssetSyncRepo.findBatchByExecutionId(tx, tenantId, exec.id);
//   committed = await appendDesktopAssetSyncCardUpdate(tx, tenantId, exec.turnId, payload.executionId, terminalStatus, buildPatchFromBatch(batch));
// } else {
//   committed = await appendDesktopCardUpdate(tx, tenantId, exec.turnId, payload.executionId, terminalStatus, ...);
// }

// [设计示意] apps/desktop-agent/src/main/index.ts 中 onDispatch 分流
onDispatch: (payload) => {
  if (paused) {
    return { accepted: false, errorCode: 'DESKTOP_PAUSED', errorMessage: '桌面端已暂停接单' };
  }
  const args = (payload['args'] as Record<string, unknown>) ?? {};
  if (args['actionScope'] === 'DEVICE_LOCAL' && args['actionCode'] === 'folder.sync') {
    const parsed = DesktopFolderSyncDispatchArgsSchema.safeParse(args);
    if (!parsed.success) {
      // 安全红线：非法载荷（如夹带路径字段）直接拒绝
      return { accepted: false, errorCode: 'INVALID_DEVICE_LOCAL_ARGS', errorMessage: '同步指令参数不合法' };
    }
    return syncEngine.acceptRemoteDispatch({
      executionId: String(payload['executionId'] ?? ''),
      ...parsed.data,
    });
  }
  // 原有 BROWSER_SLOT 路径 100% 保持不变
  return slotManager.acceptDispatch({ /* ... */ });
}
```

---

## 4. 商业机会确定性诊断引擎

> 拟新增文件：`packages/core-domains/src/assets/domain/opportunity-diagnosis.ts`（零 I/O 纯函数，可直接单测）
> 审查重点：
> 1. 严格只消费 `light === 'PASS'` 的合规素材，`BLOCKED` / `UNCHECKED` 绝不进入推荐；
> 2. 单批最多输出 2 条高价值机会，排序稳定可预期；
> 3. 零 LLM 调用与零额外积分消耗，点击后仅通过 `draft_chat` 带入总管家走 L2 确认。

```ts
// [设计示意] packages/core-domains/src/assets/domain/opportunity-diagnosis.ts
export interface SyncedAssetSignal {
  readonly assetId: AssetId;
  readonly mediaType: AssetMediaType;
  readonly shotRole: AssetShotRole;
  readonly light: AssetComplianceStatus;
  readonly semanticTags: readonly string[];
  readonly tags: readonly string[];
}

export interface StoreGrowthGapContext {
  readonly missingAnchorSlots: readonly BrandAnchorSlot[];
  readonly geoEnabled: boolean;
  readonly viralEnabled: boolean;
  readonly wecomBound: boolean;
}

export interface DiagnosedOpportunity {
  readonly type: AssetGrowthOpportunityType;
  readonly titleZh: string;
  readonly reasonZh: string;
  readonly ctaLabel: string;
  readonly matchedAssetIds: readonly AssetId[];
  readonly draftPrompt: string;
}

const GEO_ANCHOR_KEYWORDS = ['门头', '门店', '环境', '招牌', '菜品', '产品', '资质', '证书', '团队'];

export function diagnoseAssetGrowthOpportunities(
  assets: readonly SyncedAssetSignal[],
  gap: StoreGrowthGapContext,
): readonly DiagnosedOpportunity[] {
  // 硬约束 BR-05：仅合规 PASS 素材可进入扩客机会推荐
  const passAssets = assets.filter((a) => a.light === 'PASS');
  if (passAssets.length === 0) return [];

  const opportunities: DiagnosedOpportunity[] = [];

  // 1. GEO 品牌视觉锚点缺口机会
  const geoMatched = passAssets.filter((a) => {
    const text = [...a.semanticTags, ...a.tags].join(' ');
    return GEO_ANCHOR_KEYWORDS.some((kw) => text.includes(kw));
  });
  if (gap.geoEnabled && gap.missingAnchorSlots.length > 0 && geoMatched.length > 0) {
    const ids = geoMatched.slice(0, 6).map((a) => a.assetId);
    opportunities.push({
      type: 'GEO_ANCHOR_GAP',
      titleZh: '补齐品牌视觉锚点并更新 GEO 推广',
      reasonZh: `新入库 ${geoMatched.length} 份门店/产品实拍，正好补齐品牌名片视觉缺口`,
      ctaLabel: '一键补齐锚点并更新 GEO',
      matchedAssetIds: ids,
      draftPrompt: `请使用我刚从电脑同步并通过合规体检的 ${ids.length} 份实拍素材（assetIds: ${ids.join(', ')}），先帮我核对并建议补齐空缺的品牌视觉锚点，再起草一轮 GEO 品牌名片更新方案。`,
    });
  }

  // 2. 同城追爆高潜实拍机会
  const viralMatched = passAssets.filter(
    (a) => a.mediaType === 'VIDEO' || a.shotRole === 'HOOK' || a.shotRole === 'DEMO' || a.shotRole === 'PROOF',
  );
  if (gap.viralEnabled && viralMatched.length > 0) {
    const ids = viralMatched.slice(0, 6).map((a) => a.assetId);
    opportunities.push({
      type: 'VIRAL_CONTENT_READY',
      titleZh: '用这批高潜实拍生成同城追爆内容',
      reasonZh: `识别到 ${viralMatched.length} 份适合做钩子展示/过程演示的新实拍`,
      ctaLabel: '一键生成追爆内容',
      matchedAssetIds: ids,
      draftPrompt: `请基于我刚同步并通过合规体检的 ${ids.length} 份实拍素材（assetIds: ${ids.join(', ')}），帮我策划并生成一篇小红书/抖音同城追爆种草内容。`,
    });
  }

  // 3. 企微朋友圈私域种草机会
  if (opportunities.length < 2 && gap.wecomBound) {
    const ids = passAssets.slice(0, 6).map((a) => a.assetId);
    opportunities.push({
      type: 'WECOM_MOMENTS_READY',
      titleZh: '起草一条门店实拍朋友圈种草',
      reasonZh: `已就绪 ${passAssets.length} 份合规实拍，适合触达企微老客提升复购`,
      ctaLabel: '起草朋友圈种草',
      matchedAssetIds: ids,
      draftPrompt: `请用我刚同步并通过合规体检的 ${ids.length} 份门店实拍（assetIds: ${ids.join(', ')}），起草一条合规的企微朋友圈种草文案，确认后再发。`,
    });
  }

  return opportunities.slice(0, 2);
}

// [设计示意] 946 播报收件人解析与 ProactiveBriefProps 最小适配（desktop-asset-opportunity.handler.ts）
// 1. 收件人（proactive_broadcast_items.user_id NOT NULL）：
//    - 租户内 ACTIVE 的 tenant_owner；
//    - 若聚合批次归属 storeId，额外纳入该门店 ACTIVE 的 store_manager（按 userId 去重）。
// 2. 夜间静默顺延至次晨 08:30：
//    - 投递 BullMQ 延迟任务使用固定合并键 jobId = `desktop_sync_morning:${tenantId}:${storeKey}:${yyyyMMdd}`，防止晨间多发。
// 3. ProactiveBriefProps 组装（向后兼容既有 ProactiveBriefCard）：
//    - top1 = opportunities[0] → draftChatLabel: top1.ctaLabel, draftPrompt: top1.draftPrompt, allowDraftChat: true；
//    - 其余机会与合规 BLOCKED 避坑提示写入 bullets。
```

---

## 5. A2UI 卡片契约、SSE 原地刷新补丁与五类动作定义

> 拟修改文件：`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/agent-durable.ts`、`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`
> 拟新增文件：`packages/ui/src/ai/desktop-asset-sync-card.tsx`
> 审查重点：
> 1. 严格收口在 `LiquidSurfaceFrame` 单卡单态单操作栏与五类 `LiquidActionKind`；
> 2. `CardStateEventKind` 注册 `'desktop_asset_sync'`，SSE reducer 按 `executionId`/`batchId` 原地合并 `desktopAssetSyncPatch`；
> 3. 严禁出现任何裸设备 ID、本机绝对路径或底层 `fetch`（门禁 U7/U8）。

```ts
// [设计示意] packages/shared/src/agent-durable.ts 新增卡片补丁类型
export interface DesktopAssetSyncCardPatch {
  readonly state: 'SYNCING' | 'COMPLETED' | 'PARTIAL_BLOCKED' | 'OFFLINE_GUIDANCE' | 'FAILED';
  readonly batchId?: DesktopAssetSyncBatchId;
  readonly stats?: {
    readonly uploaded: number;
    readonly dedupSkipped: number;
    readonly filterSkipped: number;
    readonly quotaBlocked: number;
    readonly complianceBlocked: number;
  };
  readonly previewAssets?: readonly {
    readonly assetId: AssetId;
    readonly title: string;
    readonly mediaType: AssetMediaType;
    readonly light: AssetComplianceStatus;
  }[];
  readonly passAssetIds?: readonly AssetId[];
  readonly summaryZh?: string;
}

// [设计示意] apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts 新增分支
// if (
//   payload.cardKind === 'desktop_asset_sync' &&
//   comp.component === 'desktop_asset_sync_card' &&
//   payload.desktopAssetSyncPatch &&
//   (comp.props.executionId === payload.refId || comp.props.batchId === payload.refId)
// ) {
//   surfaceChanged = true;
//   return { ...comp, props: { ...comp.props, ...payload.desktopAssetSyncPatch } };
// }

// [设计示意] packages/shared/src/a2ui-catalog.ts 新增业务卡 Schema
export const DesktopAssetSyncCardPropsSchema = z
  .object({
    batchId: DesktopAssetSyncBatchIdSchema.optional(),
    executionId: z.string().min(1).max(128).optional(),
    state: z.enum(['SYNCING', 'COMPLETED', 'PARTIAL_BLOCKED', 'OFFLINE_GUIDANCE', 'FAILED']),
    deviceName: z.string().trim().min(1).max(80).optional(),
    folderName: z.string().trim().min(1).max(80).optional(),
    folderId: DesktopAssetFolderIdSchema.optional(),
    stats: z
      .object({
        uploaded: z.number().int().nonnegative(),
        dedupSkipped: z.number().int().nonnegative(),
        filterSkipped: z.number().int().nonnegative(),
        quotaBlocked: z.number().int().nonnegative(),
        complianceBlocked: z.number().int().nonnegative(),
      })
      .optional(),
    /** 仅传最多 6 张预览摘要（缩略图经受控 preview 路由加载，不裸露 COS 签名） */
    previewAssets: z
      .array(
        z.object({
          assetId: AssetIdSchema,
          title: z.string().min(1).max(120),
          mediaType: AssetMediaTypeSchema,
          light: AssetComplianceStatusSchema,
        }),
      )
      .max(6)
      .default([]),
    /** 仅传合规 PASS 的资产 ID，供 AGENT_CONTINUE 续聊按钮直接透传 */
    passAssetIds: z.array(AssetIdSchema).max(50).default([]),
    summaryZh: z.string().trim().min(1).max(300),
    guidanceActionPath: z.string().refine(isAllowedMerchantPath, '必须是白名单站内路由').optional(),
  })
  .strict();
```

**底部 `footerActions` 动作映射（100% 遵守五类契约）**：
- `COMPLETED` / `PARTIAL_BLOCKED`（且 `passAssetIds.length > 0`）：
  - 主动作：`{ kind: 'AGENT_CONTINUE', actionName: 'assets.create_viral_from_sync', readableIntent: '用这批刚同步并通过体检的实拍素材生成同城追爆内容', formValues: { syncedAssetIds: passAssetIds } }`
  - 次动作：`{ kind: 'INSPECT_NAV', target: { routePath: '/assets?source=DESKTOP_SYNC' } }`
- `OFFLINE_GUIDANCE`：
  - 主动作：`{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }`
- `FAILED`：
  - 主动作：`{ kind: 'DIRECT_API', handlerKey: 'desktop.trigger_folder_sync', payload: { folderId }, idempotencyKey }`
