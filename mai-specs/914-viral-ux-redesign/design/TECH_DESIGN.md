# 追爆中心商家端与工作台卡片 UX 全面重构 技术方案

> Feature：914 | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：standard | 模板：mai-specs/_templates/TECH_DESIGN.tmpl.md | 代码基线：main@5ad6a263 | 状态：已修订通过（R-01~R-10 全闭环）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案唯一需求与验收来源为 [PRD.md](../spec/PRD.md)（FR-01～FR-12、BR-01～BR-04、NFR-01～NFR-03、AC-01～AC-06）。核心交付为：零新建物理表、零破坏既有写契约，全面重构商家端 `/viral` 交互与文案体验，并统一工作台 3 张追爆 A2UI 卡片及 `draftId` 秒开定位。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **MVP 最小改动高回报**：复用既有 931/925 全部写接口（`/feed`、`/generate`、`/drafts/:id`、`/render`、`/render-jobs/:jobId/cancel`、`/publish`、`/deconstruct/retry`、`/publish-items/:id/{retry,resume,reconcile,cancel}`、`/genes/from-task/:taskId`、`/roi/works/:itemId/trend`），仅在后端补齐 2 处轻量只读查询字段，消除前端 N+1 与渲染态盲区。
- **单向低耦合、严格 UI 门禁**：业务层（`apps/web-merchant`）仅写布局类，视觉属性经 `@lingshu/ui` 语义原语表达（U4），零原生表单控件、零紫粉色值、零 `Drawer`；交互增强沉淀到既有 `@lingshu/ui` 追爆组件中，不无谓膨胀导出面。
- **不变量保护**：所有写操作（合成预览、矩阵发布）前检测本地脏状态，存在未保存编辑时先自动落盘获取最新 `version` 与 `contentSnapshotHash` 再执行下游动作（BR-03）；多租户隔离严格在 Repository 方法签名中显式传 `tenantId: TenantId`（BR-01）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph UI["@lingshu/ui (增强既有组件)"]
        U1[ViralFeedComposer<br/>拖拽+粘贴+预览]
        U2[ViralRadarCard<br/>loading+已忽略态]
        U3[ViralPhoneStage<br/>渲染进度+版本过期提示]
        U4[ViralTabs<br/>可选角标计数]
        U5[a2ui-viral-cards<br/>大白话收口]
    end

    subgraph WEB["apps/web-merchant/src/pages/viral/"]
        W0[ViralCenterPage + useViralCenterData<br/>迎新画布 / 行动指引条 / 4大白话Tab]
        W1[ViralFeedModal<br/>选平台+形态+模板芯片+分步进度]
        W2[ViralStoryboardModal<br/>平台×形态切换 + 脏状态自动保存 + 渲染轮询]
        W3[ViralAssetPickerPanel<br/>缩略图+筛选+搜索 视/图共用]
        W4[ViralMatrixPublishPane<br/>多草稿勾选+账号槽位+定时排期]
        W5[ViralTasksPanel + ViralPromoteGeneModal<br/>全态筛选+拆解重试+明细展开+沉淀模板]
        W6[ViralRoiPanel + ViralRoiTrendModal<br/>单作品24h/72h/7d真实趋势]
        W7[ViralMonitorModal<br/>回车添加+备注名+行业推荐词]
    end

    subgraph API["apps/api + @lingshu/db (轻量只读增强)"]
        A1["GET /viral/tasks<br/>增补 draftIds & publishItems 精简明细"]
        A2["GET /viral/tasks/:id<br/>增补 renderJobs 最新状态"]
        A3["viralRepository.listRenderJobsByDraftIds<br/>显式 tenantId 批量查"]
    end

    W0 --> W1 & W2 & W5 & W6 & W7
    W2 --> W3 & W4
    WEB --> UI
    WEB --> API
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| D1：消除 `draftId` 深链 N+1 | 在 `GET /viral/tasks` 返回 `draftIds: readonly string[]` 与精简 `publishItems` | 备选新增独立路由 `GET /viral/drafts/:id/task`；直接挂在任务列表省 1 次往返且同时满足任务行发布明细展示，数据量可控 | 已确认 | 2.1.3 |
| D2：图文归因钩子保存 | 复用 `UpdateViralDraftBodySchema.sections.cta` 承载图文行动号召/暗号，无需改动后端写 Schema | 备选扩写 Schema 增加 `attributionHookText`；复用 `sections.cta` 零契约变更且天然参与跨平台差异化比对 | 已确认 | 2.3.3 |
| D3：矩阵发布入口形态 | 在 `ViralStoryboardModal` 内切换为「矩阵发布确认视图」（`view: 'edit' | 'publish'`），不套娃开双层 Modal | 备选双层嵌套 Modal；单 Modal 切换视图聚焦且符合锁高规范，无焦点陷阱冲突 | 已确认 | 2.3.3 |
| D4：真实成片渲染状态查询 | 在 `GET /viral/tasks/:id` 并行查出 `renderJobs` 返回，前端对活跃态（`QUEUED`/`RUNNING`）3 秒轮询至终态 | 备选新建 SSE 通道；轻量轮询仅在弹窗打开且有活跃渲染任务时触发，退出即清理，复杂度最低 | 已确认 | 2.1.3 / 2.3.3 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

零新建表、零改 DDL。仅扩展两个只读响应视图字段：
1. `ViralTaskListItemView`（[viral-task-list.helpers.ts](../../../apps/api/src/modules/viral/viral-task-list.helpers.ts)）：
   - 新增 `draftIds: readonly string[]`（用于 `draftId` 深链 1 次定位）；
   - 新增 `publishItems: ReadonlyArray<{ id: string; platform: ViralPlatform; accountDisplayName: string; status: ViralPublishItemStatus; failureConfirmedUnsubmitted: boolean; scheduledAt: string | null }>`（用于任务表展开查看各平台明细与单条重试/取消排期）。
2. `GET /viral/tasks/:id` 响应新增 `renderJobs: ReadonlyArray<{ id: string; draftId: string; draftVersion: number; status: ViralRenderJobStatus; errorMessage: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null }>`（每个 `draftId` 在服务端去重仅返回最新 1 条，严格对齐 `viralRenderJobs` 真实列，无 `updatedAt` 虚构列，闭环 R-01/R-07）。
3. `GET /viral/roi/summary` 的 `works[]` 增补 `taskId: string`（表 `viralPublishItems` 已有该列，零额外 SQL，闭环 R-04）。

#### 2.1.2 数据流设计

- **工作台 `draftId` 秒开流**：`WorkbenchPage` → `/viral?tab=tasks&draftId=xxx` → `ViralCenterPage` 加载任务列表后直接在内存中 `tasks.find((t) => t.draftIds.includes(draftId))` → 调用 `openEditorForTask(task, draftId)` → 直接选中该 `draftId` 对应的平台草稿；若超出默认 50 条未命中，明确 Toast 提示「未在最近任务中找到该草稿，请前往列表查看」，绝不误开 `tasks[0]`（闭环 R-07）。
- **创作保存 → 合成预览 / 矩阵发布防丢流（闭环 R-02/R-05）**：
  - `ensureDraftSaved()` 必须直接消费 `PUT /viral/drafts/:id` 返回的最新草稿对象（更新本地 `version` / `contentSnapshotHash`），绝不读取旧闭包；
  - 切换草稿或关闭弹窗时若存在未保存修改（`dirty === true`），先提示自动保存或让用户确认；
  - 矩阵发布确认视图除禁用 `complianceStatus === 'BLOCKED'` 外，**同步禁用勾选** `diffCheckStatus === 'BLOCKED'` 与 `contentFormat === 'LIGHT_VIDEO' && renderedForVersion !== version` 的草稿，并提供「去合成预览 / 去调整差异」一键回跳按钮，避免必撞 409；
  - 渲染 `idempotencyKey` 附带单次触发时间戳/序号（`ui_render_${id}_v${version}_${Date.now()}`），避免失败/取消后永远复用旧终态 job；活跃态轮询采用递归 `setTimeout` + `AbortController` 单飞，连续失败 3 次暂停并提示手动刷新，命中 `SUCCEEDED` 后重新调用 `previewUploadedFile` 签发视频/封面 URL。
- **单作品趋势流**：点击「带客效果」任意作品行「看趋势」→ 打开 `ViralRoiTrendModal` → 调用 `GET /viral/roi/works/:itemId/trend` → 展示 `24H` / `72H` / `168H` / `MANUAL` 各窗口快照数据与增量对比。

#### 2.1.3 接口设计

- **新增 Repository 只读方法**（[viral.repository.ts](../../../packages/db/src/repositories/viral.repository.ts)）：
  - `listRenderJobsByDraftIds(tx: TenantTx, tenantId: TenantId, draftIds: readonly ViralDraftId[])`：强制 `tenantId` 必填，`draftIds.length === 0` 早返回 `[]`，使用 `createTenantScope(tx, tenantId).selectFrom(viralRenderJobs, inArray(viralRenderJobs.draftId, [...draftIds]))` 按 `desc(createdAt)` 返回。
- **既有路由增强**（[viral.routes.ts](../../../apps/api/src/modules/viral/viral.routes.ts)）：
  - `GET /viral/tasks`：透传 `draft.id` 与 `publishItem` 精简字段给 `toViralTaskListItems`。
  - `GET /viral/tasks/:id`：在同一 `withTenantTransaction` 内并行查询 `renderJobs` 并返回 `{ task, drafts, publishItems, renderJobs }`。
- **前端 API 补全**（[viral.ts](../../../apps/web-merchant/src/api/viral.ts)）：
  - 新增 `retryDeconstruct(taskId)`（`POST /viral/tasks/:id/deconstruct/retry`）；
  - 新增 `cancelPublishItem(itemId)`（`POST /viral/publish-items/:id/cancel`）；
  - 新增 `cancelRenderJob(jobId)`（`POST /viral/render-jobs/:jobId/cancel`）；
  - 新增 `promoteTaskToGene(taskId, body)`（`POST /viral/genes/from-task/:taskId`）；
  - 新增 `getWorkTrend(itemId)`（`GET /viral/roi/works/:itemId/trend`）；
  - 修正 `listCandidateAssets` 查询参数严格对齐 `.strict()` Schema（`status=ACTIVE&limit=24&mediaType=...&q=...&storeId=...`，彻底移除会被 400 拒收的 `page`/`pageSize`），并通过现网既有 `/api/v1/merchant/assets/:id/preview` 获取安全缩略图（闭环 R-03）。

### 2.3 分模块详细设计

#### 2.3.1 `@lingshu/ui` 既有追爆组件增强
- `ViralFeedComposer`（[viral-feed-composer.tsx](../../../packages/ui/src/viral/viral-feed-composer.tsx)）：
  - 图片拖放区绑定 `onDragOver` / `onDrop`（阻止默认打开，提取图片文件传给 `onFilesSelected`）；
  - 外层容器绑定 `onPaste`（提取剪贴板 `clipboardData.items` 中的图片文件，切到 `mixed` 模式上传）；
  - 保持零原生样式违规，图片预览按钮点击触发 `onPreviewImage`。
- `ViralRadarCard`（[viral-radar-card.tsx](../../../packages/ui/src/viral/viral-radar-card.tsx)）：
  - 新增可选 `chaseLoading?: boolean`、`isIgnored?: boolean`；已忽略项按钮文案改为「恢复推荐」，一键追爆支持 `loading` 态防连点。
- `ViralPhoneStage`（[viral-phone-stage.tsx](../../../packages/ui/src/viral/viral-phone-stage.tsx)）：
  - 新增可选 `renderStatus?: 'IDLE' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'`、`staleVideoNotice?: boolean`、`onCancelRender?: () => void`；存在 `videoUrl` 时自动隐藏底部重叠字幕/BGM 栏，避免遮挡 `<video controls>` 原生播放条（闭环 R-08）。
- `ViralTabs`（[viral-controls.tsx](../../../packages/ui/src/viral/viral-controls.tsx)）：
  - `items` 新增可选 `badge?: number`，用于「创作与发布」Tab 展示待处理任务数角标。
- `a2ui-viral-cards.tsx`（[a2ui-viral-cards.tsx](../../../packages/ui/src/ai/a2ui-viral-cards.tsx)）：
  - 统一 3 张追爆卡片的大白话文案（「按此基因生成」→「按此模板生成本店内容」、「微调分镜与预览」保持直达、「查看效果与 ROI」→「查看带客效果」），严守五类 A2UI 契约不变。

#### 2.3.2 商家端 `/viral` 页面与导航壳层
- `ViralCenterPage.tsx`：
  - 0 数据判定：`!loading && (monitors?.items.length ?? 0) === 0 && radarItems.length === 0 && tasks.length === 0` → 渲染 `ViralOnboardingCanvas`（3 步卡片：贴链接/截图立刻试做、让总管家搜行业爆款、开启免费同行盯盘）。
  - 非迎新态顶部渲染唯一动态 `ViralActionGuideBar`（优先级：待桌面验证/待核实 > 拆解失败可重试 > 待微调草稿 > 未配置盯盘）。
  - 4 个大白话 Tab：`发现爆款`、`创作与发布`（带待处理角标）、`爆款模板库`、`带客效果`。
  - 修复 `draftId` 深链逻辑：直接用 `data.tasks.find((t) => t.draftIds.includes(deepLinkDraftId))` 定位并传 `initialDraftId` 打开编辑器。

#### 2.3.3 创作预览、素材选择器与同窗矩阵发布（核心重构）
- `ViralStoryboardModal.tsx`（逻辑抽离至 `useViralStoryboardEditor.ts` 并拆分视图组件，确保单文件 ≤ 300 行，闭环 R-08）：
  - **顶栏**：替换为「平台 · 形式」草稿切换条（按 `draft.id` 切换，而非仅按 3 形态）；带合规状态点与差异不足提示。
  - **合规全量映射（闭环 R-06）**：解析 `complianceResultJson.hits`（`field: 'title' | 'bodyText' | 'scriptText'`、`matchedText`、`severity`）：标题区展示 `title` 命中词；短视频分镜卡按 `spokenText.includes(hit.matchedText)` 匹配展示；图文/口播正文区展示 `bodyText`/`scriptText` 命中词；其余兜底列在顶部合规摘要条。
  - **图文契约对齐（闭环 R-03）**：图文保存时完整提交 `sections: { opening, body, cta }`（`opening` 取首行/保留原值，`body` 取正文，`cta` 取行动号召/暗号）并同步 `bodyText`；图文 6 格移图时将对应项置 `assetId: null` 并保证非空占位 `spokenText`（如 `图 N`），不传空数组 `[]`。
  - **编辑视图**：
    - 短视频模式：9:16 舞台接入 `renderedVideoFileId` / `renderedCoverFileId` 真实签发预览 URL，接入 `renderJobs` 进度与单飞递归轮询（卸载即清理定时器），支持取消渲染；
    - 图文模式：左侧 6 格每格支持缩略图展示 + 「选图 / 换图 / 移除」；右侧「行动号召与评论区暗号」绑定 `sections.cta` 真实保存与回显；
    - 口播模式：支持复制脚本与保存。
  - **可视化门店素材选择器（`ViralAssetPickerPanel.tsx`）**：短视频与图文共用，调用 `/api/v1/merchant/assets?status=ACTIVE&limit=24` 与 `/preview` 缩略图，支持按「全部 / 图片 / 视频」筛选 + 关键词搜索 + 「去素材库上传」快捷跳转。
  - **同窗矩阵发布确认视图（`ViralMatrixPublishPane.tsx`）**：点击底部唯一主按钮「发布到平台 / 提交审批」切换进入（自动先保存未落盘修改并消费返回的新草稿）；列出当前任务全部可发草稿复选框（`complianceStatus === 'BLOCKED'`、`diffCheckStatus === 'BLOCKED'`、`LIGHT_VIDEO && renderedForVersion !== version` 均禁用勾选并给原位一键修复入口）、每平台对应桌面账号下拉选择（无账号/离线标橙并给去 `/desktop-agent` 绑定入口）、发布时间切换（立即错峰 / 定时排期），一次批量调用 `publishTask({ targets })`。

#### 2.3.4 发现爆款、盯盘配置、任务排障、模板库与带客效果
- `ViralRadarPanel.tsx` + `ViralInspectModal.tsx`：巡检态根据 `hasMonitors` 真实显示「自动盯盘中 / 未开启盯盘」；忽略改为 `showIgnored` 开关筛选，逐条恢复；拆解弹窗展示 `sourceUrl` 安全外链（`https://` 校验 + `rel="noopener noreferrer"`）。
- `ViralMonitorModal.tsx`：输入框绑定 `Enter` 键提交；新增对标账号支持填写/修改备注名；加载 `/api/v1/merchant/tenant/profile` 提取行业关键词推荐列表供一键点选。
- `ViralTasksPanel.tsx` + `ViralPublishItemsModal.tsx` + `ViralPromoteGeneModal.tsx`：全量状态筛选；拆解失败行提供「重新拆解」；点击任务行「发布明细（N）」弹出轻量居中 Modal 查看各平台 `publishItems` 明细并单条重试/继续验证/核实/取消排期（复用 `DataTable`，零手写 `<table>`，闭环 R-10）；已完成任务提供「沉淀为模板」弹窗。
- `ViralGenesPanel.tsx`：从 `gene.structureJson` 提取真实三帧节奏（兜底三步）；点击「用此模板创作」传入 `geneId` + `geneName` 显示为顶部可取消模板芯片。
- `ViralRoiPanel.tsx` + `ViralRoiTrendModal.tsx`：去掉写死首条的顶部趋势按钮，改为每行操作列提供「看趋势」；弹窗真实请求 `/viral/roi/works/:itemId/trend` 展示 24h / 72h / 7 天快照表格，并支持「扫评论找客户」「刷新数据」「沉淀为模板」。

### 2.4 供评审的代码设计（for review check）

#### 关键骨架 1：后端 `renderJobs` 批量查询（`packages/db/src/repositories/viral.repository.ts`）
```ts
// 现有 viralRepository 新增方法（设计示意）
async listRenderJobsByDraftIds(
  tx: TenantTx,
  tenantId: TenantId,
  draftIds: readonly ViralDraftId[],
) {
  if (draftIds.length === 0) return [];
  return createTenantScope(tx, tenantId)
    .selectFrom(viralRenderJobs, inArray(viralRenderJobs.draftId, [...draftIds]))
    .orderBy(desc(viralRenderJobs.createdAt));
}
```
> 审查重点：显式 `tenantId: TenantId` + `createTenantScope` 兜底多租户隔离，空数组早返回避免 `IN ()` SQL 异常。

#### 关键骨架 2：草稿保存前置守卫与矩阵发布提交流（`ViralStoryboardModal.tsx`）
```ts
// 伪代码示意：进入发布确认或提交渲染前，强制先保存脏草稿
const ensureDraftSaved = async (): Promise<ViralDraftView | null> => {
  if (!draft) return null;
  if (!dirty) return draft;
  const saved = await saveCurrentDraft(); // 更新 detail 并清除 dirty
  return saved;
};

const handleStartRender = async () => {
  const latest = await ensureDraftSaved();
  if (!latest) return;
  await viralApi.renderDraft(latest.id, {
    expectedVersion: latest.version,
    idempotencyKey: `ui_render_${latest.id}_v${latest.version}`,
  });
  await props.onReload(); // 立即刷新拿到 QUEUED renderJob 并启动 3s 轮询
};
```
> 审查重点：避免用户改完口播词直接点合成或发布导致丢失编辑或触发 409 乐观锁冲突；`idempotencyKey` 绑定最新 `version`。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `ViralStoryboardModal` 职责过重导致单文件超 300 行 | 违反代码规范、维护困难 | 拆分为 `ViralStoryboardModal`、`ViralStoryboardPanes`、`ViralAssetPickerPanel`、`ViralMatrixPublishPane` 四个低耦合模块 | `wc -l` + `pnpm check:constraints` |
| 轮询渲染进度未在关窗/切草稿时清理 | 后台无效请求泄漏 | `useEffect` cleanup 严格 `clearInterval` + `AbortController`，仅在 `QUEUED`/`RUNNING` 时激活 | 前端单测 |
| 业务层误用颜色/字阶/原生表单控件 | 触发 U4 静态门禁失败 | 严格只用 `@lingshu/ui` 原语组件（`Surface`/`Text`/`Heading`/`ViralButton`/`Checkbox`/`TextInput`/`ViralSelect`/`Textarea`） | `pnpm check:constraints` |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `GET /viral/tasks` 与 `GET /viral/tasks/:id` 新增只读字段 | 向后兼容，仅增量追加 JSON 字段 | 无 breaking change | 无需特殊顺序，建议后端先于前端或同时发布 |
| 桌面端 WSS / pre-submit-check 协议 | 完全未改动 | 无 | 无 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1 | 后端只读增强（D1/D4） | `packages/db/src/repositories/viral.repository.ts`、`apps/api/src/modules/viral/viral-task-list.helpers.ts`、`apps/api/src/modules/viral/viral.routes.ts`、对应单测与真机 PG 集成测试 | 无 | `GET /viral/tasks` 返回 `draftIds` 与精简 `publishItems`；`GET /viral/tasks/:id` 返回 `renderJobs`；单测与真机 PG 测试全绿 |
| T2 | `@lingshu/ui` 增强与 A2UI 文案收口 | `packages/ui/src/viral/viral-feed-composer.tsx`、`viral-radar-card.tsx`、`viral-phone-stage.tsx`、`viral-controls.tsx`、`packages/ui/src/ai/a2ui-viral-cards.tsx`、`viral-components.test.tsx` | 无 | 拖拽/粘贴截图、渲染舞台进度、雷达 loading/已忽略、Tab 角标、A2UI 大白话完成且单测通过 |
| T3 | 商家端 API 与数据 Hook 升级 | `apps/web-merchant/src/api/viral.ts`、`apps/web-merchant/src/pages/viral/useViralCenterData.ts`、`viral-page-helpers.ts` | T1 | 补全 5 个后端接口封装、真实基因节奏解析、违规词提取与 `draftId` 零 N+1 定位 |
| T4 | 迎新画布、指引条、发现与盯盘重构 | `ViralOnboardingCanvas.tsx`、`ViralActionGuideBar.tsx`、`ViralCenterPage.tsx`、`ViralRadarPanel.tsx`、`ViralInspectModal.tsx`、`ViralMonitorModal.tsx`、`ViralFeedModal.tsx` | T2, T3 | AC-01, AC-02, FR-04 全满足 |
| T5 | 创作预览、素材选择器与同窗矩阵发布 | `ViralStoryboardModal.tsx`、`ViralStoryboardPanes.tsx`、`ViralAssetPickerPanel.tsx`、`ViralMatrixPublishPane.tsx` | T2, T3 | AC-03, AC-04 全满足 |
| T6 | 任务排障、模板沉淀与单作品趋势 | `ViralTasksPanel.tsx`、`ViralPromoteGeneModal.tsx`、`ViralGenesPanel.tsx`、`ViralRoiPanel.tsx`、`ViralRoiTrendModal.tsx` | T3 | AC-05 全满足 |
| T7 | 审计、门禁、测试与验收 | `ViralCenterPage.test.tsx`、真机 PG+Redis 集成测试、`pnpm check:constraints`、`web-design-guidelines` 离线逐行审计 | T1–T6 | AC-01～AC-06 全绿、双 UI 门禁 0 违例、0 脏数据残留 |
