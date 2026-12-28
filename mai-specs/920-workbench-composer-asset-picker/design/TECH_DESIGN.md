# 工作台输入区直选企业素材库（932 素材库引用闭环）技术方案

> Feature：920 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（承接 [BRIEF.md](../BRIEF.md)） | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@90a9a86b` | 状态：已确认（评审通过）

[返回需求简报](../BRIEF.md) | [查看产品规格 PRD](../spec/PRD.md) | [查看高保真原型](../spec/prototype/index.html)

## 需求依据与验收

本方案严格承接 [PRD](../spec/PRD.md) 的全部需求与验收标准：
- **功能范围**：FR-01（输入坞独立素材胶囊与草稿管理）、FR-02（`sendMessage` 新增 `selectedAssetIds` 与后端多租户/门店/合规校验）、FR-03（`agent-worker` 结构化素材清单注入与前 4 张图片视觉直通）、FR-04（会话历史回放批量投影与失效素材降级）、FR-05（执行中 `steer` 与排队消息编辑防呆）、FR-06（升级居中素材挑选弹窗对接真实 932 接口）。
- **验收映射**：完整覆盖 AC-01 至 AC-08，含 `pnpm check:constraints`（T1/T2、U1–U8）与 `web-design-guidelines` 离线逐行审计（0 P0 / 0 P1）。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **最小闭环（MVP）**：零新建物理表、零 DB 迁移、零新增计费 `MeterKey`、零进程内缓存。复用 `agent_turns.execution_options_json` 持久化 `selectedAssetIds`，复用 `media_assets` 既有表与索引，通过单次批量 `IN` 查询完成校验、执行注入与历史回放。
- **硬约束**：
  1. **多租户四重防线**：所有素材查询经 `@lingshu/db` 显式传入必填 `tenantId: TenantId` + `tenantWhere`，并叠加会话 `storeId` 可见域校验（`BRAND_SHARED` 或同门店 `STORE_ONLY`）。
  2. **积分预检最前置**：`sendMessage` 中积分账户冻结与余额 `<= 0` 只读预检保持在素材查库之前，避免用户被二次打断。
  3. **企业级非 demo UI 质感**：严格对齐 [lingshu-ui-ux](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 [V4 设计稿真源](../../../docs/design/lingshu-design-v4.html)（零紫色、明亮科技蓝 `#0073EB`、白底画布、居中 `Modal size="lg"` 稳态外壳、精致画廊缩略图卡片与等比骨架屏、输入坞与气泡独立缩略图素材胶囊），业务层零原生 `<button>`/`<input>`/`<select>`/`<textarea>` 与零硬编码色值。

### 1.2 整体架构

```mermaid
flowchart LR
  subgraph Web["apps/web-merchant + packages/ui"]
    Picker["WorkbenchAssetPickerModal\n(GET /merchant/assets?limit=24&status=ACTIVE)"]
    Composer["WorkbenchComposer / AiChatComposer\n(独立 asset 胶囊 + steer/编辑防呆)"]
    Bubble["WorkbenchUserBubble\n(历史素材胶囊 + 预览/失效降级)"]
  end

  subgraph Api["apps/api"]
    Route["POST /merchant/agent/sessions/:id/messages\n(selectedAssetIds <= 6)"]
    Service["agent.service.ts\n(积分预检 -> 批量素材校验 -> executionOptionsJson)"]
    Snapshot["agent-session-snapshot.service.ts\n(单次 IN 批量投影 selectedAssets)"]
  end

  subgraph Worker["apps/agent-worker + packages/agent-runtime"]
    Poller["turn-poller.ts\n(透传 selectedAssetIds)"]
    Resolver["SelectedAssetResolverPort\n(实时复核 + 元数据清单 + 前4张视觉URL)"]
    Prepare["engine-prepare.ts\n(写入 user/message + 注入上下文与 nativeParts)"]
  end

  Picker --> Composer --> Route --> Service
  Service -->|PG agent_turns| Poller --> Prepare
  Prepare --> Resolver
  Snapshot --> Bubble
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 状态 | 详情 |
|---|---|---|---|---|
| `selectedAssetIds` 持久化位置 | 存入 `agent_turns.execution_options_json.selectedAssetIds` 并在 `user/message` 事件载荷写入 `selectedAssetIds` | 与 `selectedSkillCodes`、`selectedConnectorIds` 同构，零 DB 迁移；`assertSameTurnIntent` 天然覆盖。备选：加新列或放入 `TurnInputSegment`（需改多处合并逻辑且无必要）。 | 已确定 | 2.1.1 |
| Worker 素材解析解耦 | 在 `packages/agent-runtime` 定义 `SelectedAssetResolverPort`，由 `apps/agent-worker` 注入 DB + `FileQueryPort` 实现 | 保持 `agent-runtime` 内核不直接耦合 `media_assets` 表结构，易于纯单测覆盖（AC-05）。 | 已确定 | 2.3.3 |
| 历史回放失效素材脱敏 | 历史素材已删（`TRASHED`/`PURGED`/`ARCHIVED_REF` 或不存在）或 `BLOCKED` 时，不返回原标题，统一投影为「已移除素材」/「已下线素材」与 `unavailableReason` | 彻底避免违规或跨权限删除素材的标题泄露，前端零裂图、禁预览。 | 已确定 | 2.3.2 |
| 前端弹窗与胶囊质感升级 | 弹窗采用 `Modal size="lg" viewport="stable"` + 单行搜索与 `SegmentedControl` 筛选 + 16:10 精致画廊卡（右上角圆勾、左上角琥珀色「需留意」角标、音频波形占位、满 6 项柔和降透）+ 3×2 骨架屏；胶囊沉淀为 `@lingshu/ui` 原生样式 | 需在 `packages/ui/src/tokens.css` 增补少量语义 `@utility`（严格遵守 U1–U4），确保全站风格与 V4 设计稿高度统一、无 demo 感。 | 已确定 | 2.3.4 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（零物理表变更）

在 `packages/shared/src/agent.ts` 新增公共常量与投影 DTO（SSOT）：
- `WORKBENCH_MAX_SELECTED_ASSETS = 6`
- `WORKBENCH_MAX_VISION_ASSETS = 4`
- `ProjectedMessageSelectedAsset`：
  ```ts
  export interface ProjectedMessageSelectedAsset {
    readonly assetId: AssetId;
    readonly title: string;
    readonly mediaType: AssetMediaType;
    readonly light: AssetComplianceStatus;
    readonly unavailableReason?: 'DELETED' | 'BLOCKED';
  }
  ```
- `ProjectedSessionMessage` 新增可选字段：
  - `readonly selectedAssetIds?: readonly AssetId[];`
  - `readonly selectedAssets?: readonly ProjectedMessageSelectedAsset[];`
- `QueuedTurnViewDto`（`packages/shared/src/agent-durable.ts`）新增可选字段：
  - `readonly selectedAssetCount?: number;`
  - `readonly selectedAssetIds?: readonly AssetId[];`

#### 2.1.2 数据流设计

1. **发消息主链路（`apps/api`）**：
   - `SendMessageBodySchema` 接收 `selectedAssetIds?: AssetId[]`（去重后上限 6 项），允许 `content`、`fileIds`、`selectedAssetIds` 任一非空。
   - 幂等重放：归一化去重（保序）后的 `selectedAssetIds` 纳入 `assertSameTurnIntent` 与 `assertSamePlaceholderIntent` 比较；篡改同一 `clientRequestId` 的素材列表返回 `409 AGENT_TURN_REQUEST_CONFLICT`。
   - 积分预检（FROZEN / 余额 `<= 0`）保持最前置（BR-05）。
   - 单次 `IN` 查询 `findAssetsByIds(tx, ctx.tenantId, uniqueAssetIds)`：
     - 任一 ID 不存在，或会话有 `executionStoreId` 且素材为 `STORE_ONLY` 且 `row.storeId !== executionStoreId` → 抛出 `400 ASSET_NOT_ACCESSIBLE`（`部分所选素材不存在或不属于当前门店，请移除后重试`，`meta.invalidAssetIds`）。
     - 任一素材 `status !== 'ACTIVE'` → 抛出 `400 ASSET_UNAVAILABLE`（`部分所选素材已删除，请移除后重试`，`meta.invalidAssetIds`）。
     - 任一素材 `light === 'BLOCKED'` → 抛出 `400 ASSET_COMPLIANCE_BLOCKED`（`部分所选素材因合规问题已下线，请移除后重试`，`meta.invalidAssetIds`）。
     - 全部合法 → 写入 `executionOptionsJson.selectedAssetIds`，默认标题兜底取首个素材标题，入队并返回 `SendMessageReceiptDto`。
2. **执行注入链路（`apps/agent-worker` + `packages/agent-runtime`）**：
   - `turn-poller.ts` 读取 `opts['selectedAssetIds']` 传入 `executor.executeRun`。
   - `engine-prepare.ts` 将 `selectedAssetIds` 写入 `user/message` 事件载荷；调用 `selectedAssetResolver.resolve(...)` 单次批量复核当前状态：
     - 生成结构化素材清单文本块注入当轮 `inlineAttachmentBlocks`（含 `assetId`、标题、媒体类型、镜头角色、标签、`aiSummary`/OCR/转写摘要、尺寸/时长；`WARNING` 附合规风险提醒；执行前瞬间失效的条目如实标注已删除/已下线）；明确提示 Agent 可直接传 `assetId` 给 `sys_assets` / `sys_wecom` / `sys_viral` / `sys_geo`。
     - 若当前员工视觉能力为 `NATIVE` 或 `PRO_NATIVE`，按勾选顺序取前 4 张合法 `IMAGE` 素材，批量通过 `fileQueryPort` 获取短效签名 URL 合并至 `nativeParts`（单张 URL 获取失败自动降级仅保留元数据，不阻断）。
3. **历史回放链路（`apps/api`）**：
   - `projectDisplayMessages` 从 `user/message` 事件提取 `selectedAssetIds`。
   - `agent-session-snapshot.service.ts` 在 `projectWindowMessages` 中单次批量 `findAssetsByIds` 回填 `selectedAssets`；对不存在/非 `ACTIVE` 投影 `unavailableReason: 'DELETED'`（标题「已移除素材」），对 `BLOCKED` 投影 `unavailableReason: 'BLOCKED'`（标题「已下线素材」）。

#### 2.1.3 接口设计

- **变更接口**：`POST /api/v1/merchant/agent/sessions/:sessionId/messages`
  - 新增请求字段：`selectedAssetIds?: AssetId[]`（每项满足 `AssetIdSchema`，上限 6 项）。
  - 错误码：`422 VALIDATION_FAILED`（超 6 项或全空）、`400 ASSET_NOT_ACCESSIBLE` / `ASSET_UNAVAILABLE` / `ASSET_COMPLIANCE_BLOCKED`（均附 `meta.invalidAssetIds: AssetId[]` 供前端标红失效胶囊并保留草稿）。
- **复用接口**：`GET /api/v1/merchant/assets`
  - 严格对齐 `AssetListSchema.strict()`：传 `limit=24`、`status=ACTIVE`、可选 `cursor`、`q`、`mediaType`、`scope`（`BRAND_SHARED`/`STORE_ONLY`）、`storeId`（当前门店）。前端过滤 `light !== 'BLOCKED'`。

### 2.2 分模块详细设计

#### 2.2.1 `packages/shared` 与 `packages/db`
- `packages/shared/src/agent.ts` & `agent-durable.ts`：新增常量、DTO 类型与 `QueuedTurnViewDto` 字段。
- `packages/db/src/repositories/assets/library.ts`：新增 `findAssetsByIds(tx: TenantTx, tenantId: TenantId, assetIds: readonly AssetId[])`（显式 `tenantId` + `tenantWhere` + `inArray`，返回元数据与 `fileId`、`coverFileId`），并从 `packages/db/src/index.ts` 导出。
- `packages/db/src/repositories/agent-turn-intent.ts`：在 `assertSameTurnIntent` 与 `assertSamePlaceholderIntent` 中新增 `selectedAssetIds` 比较。

#### 2.2.2 `apps/api`
- `apps/api/src/modules/agent/merchant-agent.routes.ts`：更新 `SendMessageBodySchema` 并透传 `selectedAssetIds`。
- `apps/api/src/modules/agent/agent.service.ts`：新增 `selectedAssetIds` 归一化去重、批量查库校验（租户/门店/ACTIVE/非 BLOCKED）、默认标题兜底、写入 `executionOptionsJson`。
- `apps/api/src/modules/agent/agent-session-snapshot.service.ts`：
  - `toQueuedTurnViewDto` 读取 `executionOptionsJson.selectedAssetIds` 填充 `selectedAssetCount` 与 `selectedAssetIds`。
  - `projectWindowMessages` 单次批量查询并投影 `selectedAssets`（含 `DELETED`/`BLOCKED` 脱敏降级）。

#### 2.2.3 `packages/agent-runtime` 与 `apps/agent-worker`
- `packages/agent-runtime/src/core/types.ts`：新增 `SelectedAssetResolverPort` 接口与 `ExecuteAgentRunInput.selectedAssetIds`。
- `packages/agent-runtime/src/core/session-format.ts`：`projectDisplayMessages` 提取 `user/message` 的 `selectedAssetIds`。
- `packages/agent-runtime/src/core/engine-prepare.ts`：
  - `user/message` 持久化 `selectedAssetIds`。
  - 调用 `deps.selectedAssetResolver` 获取 `contextBlock` 与 `visionImageParts`，分别合并入 `inlineAttachmentBlocks` 与 `nativeParts`/`userImages`（保持与现有本地附件 `materialized` 无缝共存）。
- `apps/agent-worker/src/adapters/selected-asset-resolver.adapter.ts`（新增）：实现 `SelectedAssetResolverPort`，使用 `findAssetsByIds` 单次查库、过滤失效条目、格式化结构化上下文块、按顺序取前 4 张 `IMAGE` 调 `fileQueryPort.getDownloadUrl` 构建视觉输入；在 `worker-app.ts` 装配注入 `createAgentRunExecutor`，在 `turn-poller.ts` 透传 `selectedAssetIds`。

#### 2.2.4 `packages/ui` 与 `apps/web-merchant`（高质感 UI 设计）
- **`packages/ui`**：
  1. `tokens.css`：新增精致的语义 `@utility` 类（严格使用现有 `--color-*` / `--ref-*` Token，零硬编码 Hex、零紫色）：
     - `.workbench-asset-chip` / `.workbench-asset-chip-warn` / `.workbench-asset-chip-danger` / `.workbench-asset-chip-dead`：32px 紧凑圆角胶囊（8px 圆角）、24×24 缩略图容器、清晰层次与轻量交互反馈。
     - `.workbench-picker-grid` / `.workbench-picker-card` / `.workbench-picker-card-selected` / `.workbench-picker-card-dimmed` / `.workbench-picker-check`：3 列（`<640px` 2 列）画廊网格、16:10 封面、毛玻璃未选圆环 + 明亮科技蓝选中圆勾、悬停轻抬升边框、满额柔和降透。
  2. `ai-chat-composer.tsx`：`AiChatComposerCapsule` 新增 `kind: 'asset'` 支持缩略图 `thumbUrl`、媒体类型 `mediaType`、`tone: 'default' | 'warning' | 'danger'`、点击预览回调 `onPreview`。
  3. `workbench-liquid-menus.tsx`：`WorkbenchPlusCascadeMenu` 新增 `assetLibraryDisabledReason?: string | null` 与 `assetLibraryHint?: string`，支持在编辑排队消息或已选满 6 项时置灰并显示可读提示。
  4. `workbench-queue-strip.tsx`：当 `(item.fileCount > 0 || (item.selectedAssetCount ?? 0) > 0)` 时禁用「补充到当前任务」按钮，tooltip 明确提示「含素材的消息不支持插入补充，将按顺序执行」，并在队列行展示已选素材数量微标。
  5. `workbench-feed-chrome.tsx`（`WorkbenchUserBubble`）：新增 `selectedAssets?: readonly WorkbenchUserBubbleAsset[]` 与 `onPreviewAsset?: (assetId: AssetId) => void`，展示缩略图 + 可读标题 + 类型/需留意角标；失效素材渲染虚线灰态只读胶囊（「已移除素材」/「已下线素材」）。
- **`apps/web-merchant`**：
  1. `WorkbenchAssetPickerModal.tsx`（全面重构，零原生控件）：
     - `Modal size="lg" viewport="stable"`，打开时回显当前草稿已选素材（支持跨筛选保留已选集合）。
     - 顶部筛选条：`TextInput`（带搜索图标与一键清除，300ms 防抖）+ `SegmentedControl`（全部/图片/视频/音频）；多店时展示范围 `SegmentedControl`（全部可用/品牌共用/当前门店），单店隐藏。
     - 对接真实 `GET /api/v1/merchant/assets`（`limit=24`、`status=ACTIVE`、`cursor`、`q`、`mediaType`、`scope`、`storeId`），过滤 `light !== 'BLOCKED'`。
     - 3×2 精致等比骨架屏、空素材库带「前往素材库」主行动、搜索无结果带「清空筛选」、错误态带内联「重新加载」、满 6 项点击未选卡触发 `toast.info('单次对话最多选用 6 项素材')`。
     - 底栏左侧等宽计数 `已选 N/6` + 「清空已选」，右侧「取消」+「确认选用（N）」。
  2. `useWorkbenchDraft.ts` / `useWorkbenchController.ts` / `WorkbenchComposer.tsx` / `WorkbenchPage.tsx` / `WorkbenchMessageFeed.tsx` / `agent-api.ts`：
     - `ComposerDraft` 新增 `selectedAssets: readonly SelectedWorkbenchAsset[]` 与 `invalidAssetIds?: readonly AssetId[]`（切会话内存保留，发送成功后清空；后端返回失效 ID 时保留草稿并标红对应胶囊）。
     - `WorkbenchComposer`：允许仅选素材直接发送；传入素材胶囊列表、预览回调、`+` 菜单禁用状态（编辑排队态禁用）。
     - `WorkbenchPage`：确认选图直接写入 `draft.selectedAssets`（彻底移除旧版拼接纯文本进输入框的逻辑），点击胶囊缩略图复用 `AssetPreview` 弹窗预览，无抽屉。

### 2.3 供评审的代码设计（for review check）

#### 片段 A：后端 `sendMessage` 批量素材校验核心逻辑（`apps/api/src/modules/agent/agent.service.ts`）

```ts
// 设计示意（待实现）：去重保序 -> 单次 IN 查库 -> 按优先级返回明确错误与失效 ID 列表
const uniqueAssetIds = [...new Set(input.selectedAssetIds ?? [])];
if (uniqueAssetIds.length > WORKBENCH_MAX_SELECTED_ASSETS) {
  throw AppError.validation(
    { selectedAssetIds: [`单次对话最多选用 ${WORKBENCH_MAX_SELECTED_ASSETS} 项素材`] },
    `单次对话最多选用 ${WORKBENCH_MAX_SELECTED_ASSETS} 项素材`,
  );
}
if (uniqueAssetIds.length > 0) {
  const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    findAssetsByIds(tx, ctx.tenantId, uniqueAssetIds),
  );
  const byId = new Map(rows.map((r) => [r.id as AssetId, r]));
  const notAccessible: AssetId[] = [];
  const unavailable: AssetId[] = [];
  const blocked: AssetId[] = [];
  for (const id of uniqueAssetIds) {
    const row = byId.get(id);
    if (!row || (executionStoreId && row.scope === 'STORE_ONLY' && row.storeId !== executionStoreId)) {
      notAccessible.push(id);
      continue;
    }
    if (row.status !== 'ACTIVE') {
      unavailable.push(id);
      continue;
    }
    if (row.light === 'BLOCKED') {
      blocked.push(id);
    }
  }
  if (notAccessible.length > 0) {
    throw AppError.of({
      code: 'ASSET_NOT_ACCESSIBLE',
      httpStatus: 400,
      message: '部分所选素材不存在或不属于当前门店，请移除后重试',
      meta: { invalidAssetIds: notAccessible },
    });
  }
  if (unavailable.length > 0) {
    throw AppError.of({
      code: 'ASSET_UNAVAILABLE',
      httpStatus: 400,
      message: '部分所选素材已删除，请移除后重试',
      meta: { invalidAssetIds: unavailable },
    });
  }
  if (blocked.length > 0) {
    throw AppError.of({
      code: 'ASSET_COMPLIANCE_BLOCKED',
      httpStatus: 400,
      message: '部分所选素材因合规问题已下线，请移除后重试',
      meta: { invalidAssetIds: blocked },
    });
  }
}
```

#### 片段 B：Worker `SelectedAssetResolverPort` 契约（`packages/agent-runtime/src/core/types.ts`）

```ts
// 设计示意（待实现）：解耦 runtime 与 DB，支持视觉按顺序截断至前 4 张且平滑降级
export interface ResolvedSelectedAssetsResult {
  readonly contextBlock: string | null;
  readonly visionImageParts: readonly {
    readonly type: 'image_url';
    readonly image_url: { readonly url: string };
  }[];
}

export interface SelectedAssetResolverPort {
  resolve(params: {
    readonly ctx: TenantContext;
    readonly assetIds: readonly AssetId[];
    readonly supportsVision: boolean;
    readonly maxVisionImages: number;
  }): Promise<ResolvedSelectedAssetsResult>;
}
```

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 弹窗选择后到点击发送期间，协作者将素材删除或合规标为 `BLOCKED` | 发送失败，若清草稿会导致用户输入丢失 | 后端返回明确错误与 `meta.invalidAssetIds`，前端保留草稿并标红对应胶囊，支持一键移除重试 | 真机 PG/Redis 集成测试 + 前端单测 |
| 勾选 5–6 张高清大图导致多模态上下文过重或纯文本模型报错 | 模型报错或耗时激增 | 严格按勾选顺序最多注入前 4 张 `IMAGE` 视觉内容，纯文本模型与取 URL 失败均平滑降级为元数据 | `agent-worker` 单元测试（AC-05） |
| 历史消息引用的素材事后被删或下线 | 历史气泡裂图或泄露违规素材标题 | 后端历史投影统一脱敏为「已移除素材」/「已下线素材」+ `unavailableReason`，前端灰态禁预览 | 真机 PG/Redis 集成测试 + 前端单测（AC-06） |
| 跨门店会话引用其他门店 `STORE_ONLY` 素材 | 串店发错图、越权泄露 | 后端 `sendMessage` 与 Worker 执行前双重校验 `scope === 'BRAND_SHARED' \|\| storeId === sessionStoreId` | 真机 PG/Redis 集成测试（AC-03） |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | 旧端行为 | 是否需配套发版 |
|---|---|---|---|
| 旧前端调用 `sendMessage`（不传 `selectedAssetIds`） | 100% 向后兼容，字段可选 | 原有文本/附件链路完全不变 | 否 |
| 历史旧会话消息（无 `selectedAssetIds`） | 100% 向后兼容 | `selectedAssets` 为 `undefined`，气泡保持原样 | 否 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：共享契约与 DB 批量仓储 | FR-02, FR-04, NFR-01 | `packages/shared/src/agent.ts`, `agent-durable.ts`; `packages/db/src/repositories/assets/library.ts`, `agent-turn-intent.ts`, `index.ts` | 无 | 类型导出完备，`findAssetsByIds` 强制显式 `tenantId`，意图比较覆盖 `selectedAssetIds` |
| T2：API 校验、持久化与历史回放 | FR-02, FR-04, BR-01..06 | `apps/api/src/modules/agent/merchant-agent.routes.ts`, `agent.service.ts`, `agent-session-snapshot.service.ts` | T1 | 真机 PG/Redis 集成测试通过（AC-02, AC-03, AC-04, AC-06） |
| T3：Runtime 与 Worker 上下文及视觉注入 | FR-03, BR-04 | `packages/agent-runtime/src/core/{types,session-format,engine-prepare}.ts`, `adapters/executor-facade.ts`; `apps/agent-worker/src/adapters/selected-asset-resolver.adapter.ts`（新增）, `turn-poller.ts`, `worker-app.ts` | T1 | 单元测试覆盖 5 图截断 4 图、纯文本降级、执行前失效过滤（AC-05） |
| T4：`@lingshu/ui` 胶囊、菜单、队列与气泡增强 | FR-01, FR-04, FR-05, UI-01 | `packages/ui/src/tokens.css`, `ai/ai-chat-composer.tsx`, `ai/workbench-liquid-menus.tsx`, `ai/workbench-queue-strip.tsx`, `ai/workbench-feed-chrome.tsx` | T1 | 零硬编码色值、零原生控件、样式精致对齐 V4 |
| T5：商家端工作台弹窗重构与全链路串联 | FR-01, FR-04, FR-05, FR-06, UI-01 | `apps/web-merchant/src/api/agent-api.ts`, `pages/workbench/{WorkbenchAssetPickerModal,WorkbenchComposer,WorkbenchMessageFeed,useWorkbenchDraft,useWorkbenchController}.tsx/.ts`, `pages/WorkbenchPage.tsx` | T2, T4 | 前端单测通过（AC-01, AC-02, AC-06, AC-07）；无抽屉、无裸 ID、无 demo 视觉 |
| T6：门禁检查、UI 逐行审计与真机验收 | AC-01..08, NFR-01..03 | 受影响测试文件 | T2, T3, T5 | 真机 PG+Redis 集成测试全绿、`pnpm check:constraints` 全绿、`web-design-guidelines` 离线逐行审计 0 P0 / 0 P1 |
