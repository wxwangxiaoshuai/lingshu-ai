# 素材库全量体验与视觉升级 技术方案

> Feature：911 | 有效需求来源：[PRD](../spec/PRD.md)（AC-01 ~ AC-08） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@4e5e4865` | 状态：待评审

## 需求依据与验收

本方案严格承接 [PRD](../spec/PRD.md) 的 FR-01 ~ FR-12、BR-01 ~ BR-05、NFR-01 ~ NFR-03 及全部验收标准 AC-01 ~ AC-08，并与已确认交互原型 [prototype/index.html](../spec/prototype/index.html) 及畅营家 V4 视觉真源 `docs/design/lingshu-design-v4.html` 保持一致。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **最小增量扩展后端，全量精修前端体验与视觉**：复用现有 `media_assets`、`asset_anchors`、`asset_refs` 表结构（**零数据库表结构迁移**），仅在共享契约、仓储、领域服务和路由层增量补充 `analysis` 筛选与 4 个幂等批量接口（`batch/edit`、`batch/restore`、`batch/purge`、`trash/empty`）。
- **严格遵守工程红线与 UI 门禁**：
  - 后端所有写接口复用 `lockAssetWriter` + `execute(..., idempotencyKey)` + `tenantWhere` + `revision` 乐观锁；`batch/edit` 追加标签强制过 `ComplianceGuardService` 闸门，严禁绕过合规拦截。
  - 前端所有颜色、圆角、投影收口在 `packages/ui/src/tokens.css` 的 `@layer components` 与语义变量中，`apps/web-merchant` 只写布局类，严禁使用原生 `<button>` / `<input>` / `<select>` / `<textarea>`，全站 AI 按钮统一纯明亮科技蓝（`bg-brand`），零紫色、零 Drawer、零竞品词。
  - 所有新增/修改文件控制在 ≤ 300 行、单函数 ≤ 50 行，完成后执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Web["apps/web-merchant (素材库页面与弹窗)"]
      Page[AssetsPage: URL筛选同步 / 5s轮询 / 页面级拖拽 / 方案A布局]
      Anchors[AssetAnchors + AnchorEditor: 紧凑条记忆 / 缩略图选图]
      Upload[AssetUpload: 局部跳过 / 缩略图队列 / 意向保持]
      Detail[AssetActions: 左右翻页 / 镜头角色 / 胶囊标签 / 合规一键替换]
      Batch[AssetBatchBar + AssetBatchEditModal: 智能过滤理解 / 批量整理 / 回收站清理]
    end
    subgraph UI["packages/ui (@lingshu/ui)"]
      ML[media-library.tsx + media-library-preview.tsx + tokens.css]
    end
    subgraph Backend["apps/api + packages/core-domains + packages/db"]
      Routes[merchant-assets.routes.ts: +analysis筛选 +4个批量接口]
      Domain[manage.ts: batchEdit / batchRestore / batchPurge / emptyTrash]
      Repo[repositories/assets/library.ts & manage.ts]
    end
    Web --> UI
    Web --> Routes --> Domain --> Repo
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 |
| ---- | ---------- | ---------- | -------- |
| 零 DDL 变更 | 现有 `media_assets` 已有 `analysis`、`shot_role`、`tags`、`status`、`store_id` 等全部列，直接复用可零风险上线 | 无 | 已确认 |
| 锚点标识不额外关联列表 SQL | 页面已拉取 `/assets/anchors`，前端直接由已加载锚点构建 `Map<AssetId, string[]>`，避免列表查询额外 Join | 仅显示当前选定范围（全品牌或当前门店）锚点标识，完全匹配用户心智 | 已确认 |
| `batch/edit` 合规校验并发策略 | 单批上限 20 条，逐条或有界并发调用内存 DFA `guard.checkFields`（零网络 I/O，<1ms/条），同一事务内统一写库并触发 `detachAsset` / `onGeoAnchorsBlocked` | 若单条触发 `BLOCKED` 仍成功保存文本并自动摘除锚点（与单条 `edit` 一致），前端 toast 提示已拦截条数 | 已确认 |
| `trash/empty` 分批上限 | 单次事务最多锁定并清理 200 条 `TRASHED` 素材并返回 `{ purgedCount, remainingCount }`，避免长事务锁表 | 超过 200 条时前端提示「已清理 200 项，还有 N 项可继续清空」 | 已确认 |
| 筛选状态同步 URL | `AssetsPage` 直接以 `useSearchParams` 为筛选真源（搜索词内部 debounce 200ms 后同步），刷新/分享/前进后退自然保持，切 Tab 自动清理跨 Tab 无效参数 | 需注意不要在每次按键都 `pushState`，使用 `replace: true` 避免污染历史栈 | 已确认 |

## 2. 详细设计方案

### 2.1 核心结构与契约设计（`packages/shared/src/assets.ts`）

1. **`AssetListSchema` 扩展**：新增 `analysis: AssetUnderstandStatusSchema.optional()`。
2. **`AssetBatchEditSchema`（新增）**：
   ```ts
   export const AssetBatchEditSchema = z.object({
     idempotencyKey: key,
     items: z.array(versioned).min(1).max(20),
     addTags: z.array(key).max(10).optional(),
     shotRole: AssetShotRoleSchema.optional(),
     target: AssetTargetSchema.optional(),
   }).strict().refine(
     ({ items }) => new Set(items.map((i) => i.assetId)).size === items.length,
   ).refine(
     (v) => Boolean(v.addTags?.length || v.shotRole || v.target),
     { message: '至少选择一项需要修改的属性' },
   );
   ```
3. **`AssetEmptyTrashSchema`（新增）**：
   ```ts
   export const AssetEmptyTrashSchema = z.object({
     idempotencyKey: key,
     storeId: StoreIdSchema.optional(),
   }).strict();
   ```
4. **复用既有 `AssetBatchSchema`**：用于 `POST /assets/batch/restore` 与 `POST /assets/batch/purge`。

### 2.2 接口设计（`apps/api/src/modules/assets/merchant-assets.routes.ts`）

| 路由 | 鉴权 | 请求体 / Query | 返回体 | 关键约束 |
| --- | --- | --- | --- | --- |
| `GET /api/v1/merchant/assets` | `requireMerchantAuth()` | 新增可选 `analysis` | `CursorResult<AssetView>` | 兼容全部旧参数 |
| `POST /api/v1/merchant/assets/batch/restore` | `requireMerchantAuth({ isWriteAction: true })` | `AssetBatchSchema` | `{ restoredIds: AssetId[] }` | 需 `asset.manage`；仅限 `TRASHED` / `ARCHIVED_REF` |
| `POST /api/v1/merchant/assets/batch/purge` | `requireMerchantAuth({ isWriteAction: true })` | `AssetBatchSchema` | `{ purgedIds: AssetId[] }` | 需 `asset.manage`；无活动引用且非理解中 |
| `POST /api/v1/merchant/assets/batch/edit` | `requireMerchantAuth({ isWriteAction: true })` | `AssetBatchEditSchema` | `{ updatedIds: AssetId[], blockedIds: AssetId[] }` | 改 `target` 仅 `tenant_owner`；含 `addTags` 必过合规复检 |
| `POST /api/v1/merchant/assets/trash/empty` | `requireMerchantAuth({ isWriteAction: true })` | `AssetEmptyTrashSchema` | `{ purgedCount: number, remainingCount: number }` | 需 `asset.manage`；单次最多 200 条 |

### 2.3 分模块详细设计

#### 2.3.1 数据仓储层（`packages/db/src/repositories/assets/`）
- `library.ts`：`assetFilters` 中补充 `q.analysis && eq(a.analysis, q.analysis)`。
- `manage.ts` 新增：
  - `restoreAssets(tx, tenantId, ids)`：将 `TRASHED`/`ARCHIVED_REF` 批量置回 `ACTIVE`、`trashUntil: null`、`revision + 1`。
  - `purgeAssets(tx, tenantId, rows)`：逐项调用 `releaseAssetFiles(tx, tenantId, row)` 并批量将状态置为 `PURGED`、清空 `embedding`/`transcript`/`aiSummary`/`ocrText`/`semanticTags`、`revision + 1`。
  - `lockTrashedAssets(tx, tenantId, storeId, limit)`：按 `tenantWhere(a, tenantId, eq(a.status, 'TRASHED'), storeId ? eq(a.storeId, storeId) : undefined)` 锁定前 `limit + 1` 条（`for('update')`）以计算 `remainingCount`。

#### 2.3.2 领域服务层（`packages/core-domains/src/assets/manage.ts`）
- 拆分或保持单文件 ≤ 300 行：将新增批量逻辑提取至同目录 `packages/core-domains/src/assets/batch-manage.ts`（高内聚，避免 `manage.ts` 超过 300 行上限！），由 `createAssetManagement` 统一装配导出。
- `batchEdit` 关键不变量：
  1. 事务前先锁读校验全部 `items` 权限（`canAccessAsset(ctx, row, 'edit')`、`status === 'ACTIVE'`、`!row.currentAttempt`、`revision` 匹配；若传 `target` 必须 `ctx.role === 'tenant_owner'` 且目标门店 `ACTIVE`）。
  2. 若传 `addTags`，事务外批量执行 `guard.checkFields`（内存 DFA，零外部 IO），得到每条的新 `textLight` / `light` / `ruleVersion`。
  3. 写事务内 `lockAssetWriter` + 复验 `revision` + `execute(tx, ctx, 'batchEdit', idempotencyKey, ...)`：批量更新每条 `tags`（合并去重）、`shotRole`、`target`、`light`；对新变 `BLOCKED` 的资产调用 `detachAsset` 并收集 GEO 品牌名片下线钩子（事务提交后执行）；对改门店专属的资产调用 `detachAsset(tx, tenantId, id, target.storeId)`。
- `batchRestore` / `batchPurge` / `emptyTrash` 均强制 `assertPermission(ctx, 'asset.manage')`、门店范围校验、`lockAssetWriter` 与 `execute(..., idempotencyKey)`。

#### 2.3.3 共享 UI 组件层（`packages/ui/src/`）
- **`packages/ui/src/tokens.css`**：
  - 精修 `.library-page`、`.library-anchors`（新增 `.library-anchors-strip` 白底轻边框紧凑条、`.library-anchor-pill` 胶囊）、`.library-card`（通透柔和阴影与 1.48 封面比、悬停轻抬）、`.library-card-actions`（悬停快捷按钮组）、`.library-drop-overlay`（页面级拖拽蒙层）、`.library-tag-input`（胶囊标签输入框）、`.library-queue`（高度提升至 `208px` 带缩略图行）。
  - 严格复用现有 `--ref-*` 与 `--color-*` 语义变量，零紫粉、零硬编码 Hex。
- **拆分为 2 个 ≤ 300 行文件并由 `media-library.tsx` 统一 re-export**（对外导出符号零破坏）：
  - `media-library.tsx`：`LibraryCapacity`（新增点击弹出空间明细 Popover）、`LibraryCard`（新增 `anchorLabel`/`storeName`/`shotRoleLabel`/`quickActions`、区分手动/AI 标签与 `+N`）、`LibraryAnchor`（支持紧凑胶囊态 + 展开大图态）、`LibraryTitle`、`LibraryDrop`。
  - `media-library-preview.tsx`：`LibraryPreview`（新增 `stepIndex`/`stepTotal`/`onPrev`/`onNext` 顶栏连续翻页与键盘 `← / →` 监听、合规命中项 `onAdoptReplacement` 一键替换按钮、顶部/右侧清晰分区）。

#### 2.3.4 商家端页面层（`apps/web-merchant/src/pages/`）
- **`AssetsPage.tsx`**（拆分 `AssetFilterBar.tsx` 保持每文件 ≤ 300 行）：
  - 筛选参数与 `useSearchParams` 双向同步（`replace: true`），切换 Tab 时自动移除跨 Tab 无效参数（`anchorSlot`/`analysis`/`compliance`）并清空选中项。
  - 5 秒可见性感知轮询：当 `page?.items.some(i => i.analysis === 'QUEUED' || i.analysis === 'PROCESSING')` 且页面可见时，每 5 秒静默触发刷新（不重置滚动位置、不闪屏）。
  - 页面级拖拽监听（`dragenter` / `dragover` / `drop`）：当拖拽包含文件且无弹窗打开时显示柔和蓝色虚线蒙层，释放后直接以 `initialFiles` 打开 `AssetUpload`。
  - 画廊底部展示 `已展示 X / 共 Y 条`；回收站顶部展示占用空间提示 + `全选本页` + `一键清空回收站`。
- **`AssetAnchors.tsx`** + **`AssetAnchorEditor.tsx`**（拆分保持 ≤ 300 行）：
  - 方案 A 默认紧凑条 + `localStorage` 记忆展开/收起状态（key：`ls:assets:anchors-expanded`）。
  - `AssetAnchorEditor`：打开即自动加载候选素材，顶部已绑定缩略图卡 + 主视觉徽章，下方实时搜索 + 4 列带缩略图勾选网格，底部「取消 / 保存锚点」及未保存改动提醒（切去上传前确认）。
- **`AssetUpload.tsx`**：
  - 接收 `initialFiles?: File[]`，选择/拖入文件时局部校验分流（合法入队，非法写入 `rejected: { name, reason }[]` 顶部红条展示，可关闭）。
  - 为图片生成 `URL.createObjectURL` 缩略图并在卸载/移除时 `revokeObjectURL` 防内存泄漏；队列区分「待上传 / 上传中 / 已入库 / 失败」图标与状态文案。
  - 保留用户 AI 理解开关意向（`aiIntent: boolean`，默认 `true`），追加/移除文件自动重算报价而不重置开关，仅在余额不足时自动关闭并显示充值引导。
  - 部分失败后按钮文案自动切换为 `重试失败项（N）`。
- **`AssetActions.tsx`**：
  - 接入 `items` 上下文实现 `← / →` 翻页；补齐 `shotRole` 下拉、可见「归属门店」`<label>`、回车添加的胶囊标签编辑器、锚点绑定状态展示；实现 `dirty` 检测控制保存按钮；实现 `onAdoptReplacement` 将合规建议词一键替换进 `title` / `description` / `tags`。
- **`AssetBatchBar.tsx` + `AssetBatchEditModal.tsx` + `AssetUnderstand.tsx`**：
  - `AssetUnderstand` 改为自动过滤 `eligible = assets.filter(a => a.status === 'ACTIVE' && ['STORED_ONLY','FAILED'].includes(a.analysis))`，有可处理项即展示 `批量 AI 理解（${eligible.length} 项待处理）`，不再因混合勾选消失。
  - `AssetBatchBar` 支持 `ACTIVE`（全选本页、批量 AI 理解、批量整理、移入回收站）与 `TRASHED`/`ARCHIVED_REF`（全选本页、批量恢复、批量彻底清除）。
  - `DesktopSyncCapsuleModal.tsx` 新增「查看桌面同步素材」按钮，触发父级筛选 `source=DESKTOP_SYNC` 并关闭弹窗。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| `batch/edit` 追加敏感词绕过合规检查 | 违规素材被 AI 创作或线上品牌名片引用 | 强制与单条 `edit` 共享 `ComplianceGuardService.checkFields` 与 `detachAsset` / `onGeoAnchorsBlocked` | PG+Redis 集成测试覆盖敏感标签触发 `BLOCKED` |
| 上传缩略图 `ObjectURL` 未释放 | 长时间批量上传造成浏览器内存增长 | 每个文件卸载或移除时调用 `URL.revokeObjectURL` | 代码审查 + 单测 |
| 轮询导致正在勾选/编辑时闪屏或重置 | 用户操作被打断 | 静默刷新不清空旧列表，不清空 `selectedIds` 中仍存在的 ID，弹窗打开或页面不可见时暂停轮询 | 前端单测 |
| 静态门禁 U4/U5 或文件行数超 300 行 | `pnpm check:constraints` 失败 | 按模块拆分 `AssetFilterBar`、`AssetAnchorEditor`、`AssetBatchEditModal`、`media-library-preview.tsx`、`batch-manage.ts`；样式全收口 `tokens.css` | 执行 `pnpm check:constraints` |

## 4. 兼容性考量

- 全部后端改动为**纯增量向后兼容**（`GET /assets` 新增可选参数 `analysis`，新增 4 个独立 POST 端点），不破坏任何现有客户端或测试。
- `@lingshu/ui` 原有导出名称与必选 Props 全部向后兼容，新增 Props 均为可选。

## 5. 任务分解

| 任务 | 关联模块 | 变更文件 | 前置依赖 | 交付物与验收条件 |
| ---- | -------- | -------- | -------- | ---------------- |
| T1 | `packages/shared` | `src/assets.ts` | 无 | 新增 `analysis` 筛选与批量编辑/清空回收站 Schema，编译通过 |
| T2 | `packages/db`, `packages/core-domains`, `apps/api` | `repositories/assets/library.ts`, `repositories/assets/manage.ts`, `assets/batch-manage.ts`, `assets/manage.ts`, `merchant-assets.routes.ts` | T1 | 4 个批量接口 + `analysis` 筛选，通过真实 PG + Redis 集成测试（AC-02, AC-07） |
| T3 | `packages/ui` | `src/tokens.css`, `src/media-library.tsx`, `src/media-library-preview.tsx`, `src/media-library.test.tsx` | T1 | V4 通透视觉与共享组件升级，`pnpm check:constraints` 全绿 |
| T4 | `apps/web-merchant` | `AssetsPage.tsx`, `AssetFilterBar.tsx`, `AssetAnchors.tsx`, `AssetAnchorEditor.tsx`, `AssetUpload.tsx`, `AssetActions.tsx`, `AssetBatchBar.tsx`, `AssetBatchEditModal.tsx`, `AssetUnderstand.tsx`, `DesktopSyncCapsuleModal.tsx` | T2, T3 | 全量交互升级与前端单测（AC-01 ~ AC-06） |
| T5 | 审计与验收 | `web-design-guidelines` 离线逐行审计 + 全量门禁 + 真实 PG/Redis 集成测试 + 前端单测 | T4 | AC-01 ~ AC-08 全部通过，P0/P1 缺陷清零 |
