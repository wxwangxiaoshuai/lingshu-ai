# 私域中心、企微侧边栏与工作台卡片 UX 全面重构 技术方案

> Feature：912 | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01～AC-10） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 状态：已评审通过（P0/P1/P2 全关闭，见 [design_review.md](../review/design_review.md)）

## 需求依据与验收

本方案唯一需求维护源为 [PRD.md](../spec/PRD.md)（FR-01～FR-09、BR-01～BR-06、NFR-01～NFR-04、AC-01～AC-10），静态原型见 [prototype/index.html](../spec/prototype/index.html)。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零新建物理表、零破坏既有写契约**：复用 930/928/927 既有数据库表、RLS 策略与权限守卫，仅做增量字段透出与向后兼容的接口增强。
- **单向无环与复用优先**：
  - 实拍素材缩略图批量解析复用既有 `WecomAssetSearchPort` / `mediaAssetRepository` + COS 签名读能力（禁止 N+1 查询，显式传 `tenantId`）；
  - 前端全部交互控件严格复用 `@lingshu/ui`，零原生 `<button>/<input>/<select>/<textarea>`，零紫色/蓝青渐变按钮，非必要不使用 `Drawer`，`apps/*` 零颜色/字阶/圆角/阴影类（U1–U8），单文件 ≤ 300 行；
  - 编码收尾纳入 `web-design-guidelines` 离线逐行审计（`.agents/skills/web-design-guidelines/references/command.md`）与 `pnpm check:constraints`。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["@lingshu/shared"]
        S1["SaveWecomConnectionBodySchema 凭据可选（同 corpId 留空沿用）"]
        S2["A2UI Card Props 扩展可选 assets 缩略图与 sampleQuote"]
    end
    subgraph Core["@lingshu/core-domains/wecom"]
        C1["wecom-connection.service: 留空凭据合并 + reprobeCurrentConnection"]
        C2["wecom-nurture-asset-preview.helper: 批量解析素材缩略图 Map"]
    end
    subgraph Api["apps/api/modules/wecom"]
        A1["POST /scrm/connection/reprobe + callbackUrl 透出"]
        A2["wakeup detail & moments list 附带 assetPreviews"]
    end
    subgraph UI["@lingshu/ui & apps/web-merchant"]
        U1["/scrm 指挥台 + 5 纯净 Tab + 居中大弹窗（自动保存脏态）"]
        U2["/wecom-sidebar 340px 单聊发图/约时间 + 群聊面板二级视图"]
        U3["8 张私域 A2UI 卡片文案/枚举/缩略图/原声收口"]
    end
    Shared --> Core --> Api --> UI
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 |
|---|---|---|---|
| D1：同 `corpId` 更换配置凭据留空策略 | `SaveWecomConnectionBodySchema` 将 `corpSecret`/`callbackToken`/`encodingAesKey`/`kfSecret` 放宽为允许 `undefined` 或 `''`（非空时保持原长度校验）；在 `wecom-connection.service` 内通过 `findBoundByTenant`（及 `saveConnection` 持锁 `lockBoundByTenant` 事务内二次复核 `existing.corpId === input.corpId`）才回填解密原值（`kfSecret` 使用 `trim() \|\| prev?.kfSecret` 防空串清空）；首次接入或跨主体切换留空直接 400 拦截。 | 彻底消除 TOCTOU 与跨主体复用旧密钥风险。 | 已确认 |
| D2：在线重测接口 `POST /scrm/connection/reprobe` 与管理态连接分离 | 新增无参 POST 接口，并在 `wecomConnectionRepository` 新增 `findBoundByTenant` / `lockBoundByTenant`（`status IN ('ACTIVE', 'ERROR')`）供 `/scrm/overview`、`/scrm/connection`、重测、留空更新与解绑使用；Webhook 与后台巡检保持仅查 `ACTIVE`。重测失败回写 `ERROR` 后管理页仍可见并可一键复测恢复。 | 解决原方案重测写 `ERROR` 导致连接消失锁死的 P0 缺陷。 | 已确认 |
| D3：唤醒/朋友圈实拍图缩略图批量解析 | 在 `packages/db/src/repositories/assets/distribution.ts` 新增 `findAssetPreviewsByIds(tx, tenantId, assetIds, storeScope?)`（显式 `tenantWhere`、`inArray`、`a.status <> 'PURGED'`，联查 `storage_files` `status='CONFIRMED'` 且 `deletedAt IS NULL`）；将 `apps/api/src/app.ts` 既有 `signShortStorageUrl`（TTL 900s）注入 `WecomNurtureRoutesDeps`，单次批量查询 + 有界并发签发 `assetPreviews` Map。 | 零 N+1、复用真实资产表与 COS 签名能力、严格多租户与门店隔离。 | 已确认 |
| D4：审批弹窗「批准前自动保存」 | 唤醒与朋友圈弹窗追踪 `isDirty`，用户点「批准并下发」时若 `isDirty` 先执行 `PATCH` 保存（过合规检查），失败则中止审批并展示错误；成功后再 `POST /approve` 并传稳定 `idempotencyKey`。 | 备选：禁用批准按钮逼用户先点保存，多一次点击且易困惑。 | 已确认 |
| D5：340px 侧边栏群聊二级视图 | 群聊「高意向客户名单」与「沉淀好问答」改为 `subView: 'main' \| 'high_intent' \| 'kb_submit'` 面板内切换（带顶部「← 返回群聊」条），彻底摆脱 340px 窄窗弹居中 `Modal` 的挤压问题。 | 无明显代价，完全符合 340px H5 交互直觉。 | 已确认 |

## 2. 详细设计方案

### 2.1 核心结构与接口设计

#### 2.1.1 Shared 契约变更（`packages/shared`）
1. `packages/shared/src/wecom-api.ts`：
   - `WecomConnectionCredentialsInputSchema`：`corpSecret`、`kfSecret`、`callbackToken`、`encodingAesKey` 允许 `undefined` 或 `''`，非空时严格保持原长度校验（`corpSecret >= 8`、`callbackToken >= 4`、`encodingAesKey === 43`）。
   - 新增 `WecomAssetPreviewDto`: `{ readonly assetId: string; readonly title: string; readonly thumbUrl?: string | null }`。
2. `packages/shared/src/wecom-nurture.ts`（`.strict()` Props Schema）：
   - `WecomWakeupConfirmCardPropsSchema.groupSummaries[]` 增加可选 `assets: z.array(WecomAssetPreviewSchema).optional()`；
   - `WecomMomentsConfirmCardPropsSchema` 增加可选 `assets: z.array(WecomAssetPreviewSchema).optional()`；
   - `WecomFeedbackDigestCardPropsSchema.items[]` 增加可选 `sampleQuote: z.string().nullable().optional()`。

#### 2.1.2 后端增强（`packages/db` + `packages/core-domains` + `apps/api` + `apps/agent-worker`）
1. **`packages/db/src/repositories/wecom-connection.repository.ts`**：
   - 新增 `findBoundByTenant(tx, tenantId)` 与 `lockBoundByTenant(tx, tenantId)`（`inArray(wecomConnections.status, ['ACTIVE', 'ERROR'])`）。
2. **`packages/db/src/repositories/assets/distribution.ts`**：
   - 新增 `findAssetPreviewsByIds(tx, tenantId, assetIds, storeScope?)`（显式 `tenantWhere`、`inArray(mediaAssets.id, uniqueIds)`、`ne(mediaAssets.status, 'PURGED')`，内联 `storage_files` `status = 'CONFIRMED'` 且 `isNull(deletedAt)`）。
3. **`packages/core-domains/src/wecom/services/wecom-connection.service.ts`**：
   - 改为在配置查询（`getConnectionSummary`）、探测、保存（持锁 `lockBoundByTenant` 事务内复核 `existing.corpId === input.corpId`）、解绑均使用 `findBoundByTenant` / `lockBoundByTenant`；新增 `reprobeCurrentConnection(ctx)`。
4. **`apps/api/src/modules/wecom/wecom.routes.ts` & `wecom-nurture.routes.ts` & `apps/api/src/app.ts`**：
   - `/scrm/overview` 改用 `findBoundByTenant`；新增 `POST /scrm/connection/reprobe`；
   - `app.ts` 将既有 `signShortStorageUrl` 注入 `WecomNurtureRoutesDeps`；`GET /scrm/wakeup/campaigns/:id` 与 `GET /scrm/moments/tasks` 批量解析并返回 `assetPreviews` Map。
5. **工作台卡片生产者（`apps/agent-worker`）**：
   - 核查并补齐 `wecom_wakeup_confirm`、`wecom_moments_confirm` 的可选 `assets` 与 `wecom_feedback_digest` 的 `sampleQuote` 填充。

### 2.2 前端分模块详细设计

#### 2.2.1 指挥台与 5 大 Tab（`apps/web-merchant/src/pages/scrm/`）
- **新增组件**（全部控制在 ≤ 260 行）：
  - `ScrmOnboardingCanvas.tsx`：付费未接入 3 步迎新画布 + 材料准备清单 + 接入主按钮 + 340px 侧边栏预览入口。
  - `ScrmActionGuideBar.tsx`：唯一动态行动指引条，优先级：`connectionStatus === 'ERROR'` > `overdraftUsedPoints > 0` > `pendingHumanCount > 0` > `pendingApprovalCount > 0`（唤醒/群发待审） > `sidebarUnverified` > `enabledChannelCodeCount === 0`（引导建首码）。
  - `ScrmMembersPanel.tsx`：企微成员完整花名册（展示名称、绑定畅营家账号下拉、归属门店下拉）+ 「按部门批量归属门店」居中弹窗（调用 `listDepartments` + `assignMembersByDepartment`）。
  - `ScrmWakeupDraftModal.tsx`：起草沉默唤醒前的轻量梯队勾选弹窗（默认勾选 `3/7/15 天`，支持按需勾掉不需要的梯队）。
- **重构组件**（均遵守单文件 ≤ 300 行）：
  - `ScrmPage.tsx`：接入 `ScrmOnboardingCanvas`、`ScrmActionGuideBar`、可点击 `ScrmKpiStrip`（支持向 `ScrmHostingTab` 透传 `initialFilter`、向 `ScrmSettingsTab` 透传 `initialSection`）、Tab 自适应右上角主操作。
  - `ScrmKpiStrip.tsx`：4 格升级为可点击语义 `<Button>` / 交互卡片，带清晰焦点环与状态联动回调。
  - `ScrmHostingTab.tsx` / `ScrmHostingRail.tsx` / `ScrmHostingThread.tsx` / `ScrmHostingContext.tsx`：视口锁高三栏独立滚动；30s 自动轮询（`document.hidden` 暂停）+ 手动刷新；精简筛选带计数；中栏去裸 ID 改次行复制、转人工明确去企微回复引导、交回 AI 加 `AlertDialog` 确认；右栏去除硬编码假合规文案。
  - `ScrmChannelCodesTab.tsx` / `ScrmChannelCodeModal.tsx` / `ScrmQrPosterModal.tsx`：补齐 `GROUP_JOIN_WAY` 筛选、类型列、海报标题与扫码文案；列表增搜索、去 `state/scene`、显福利与暗号；额度满禁用新建并带「升级套餐」链接；表单拆基础必填 + 折叠高级归因。
  - `ScrmGroupsTab.tsx`（拆出 `ScrmGroupModals.tsx` 控行数 ≤ 300）：剥离侧边栏统计；顶部分段切换「群列表 / 入群欢迎语 / 群发记录」；接通名称搜索、健康度筛选、每日健康巡检开关、单店隐藏门店列、入群欢迎语 AI 起草/编辑/通知群主、群发 AI 起草与待审驳回（`AlertDialog`）。
  - `ScrmNurtureTab.tsx` / `ScrmWakeupDetailModal.tsx` / `ScrmMomentsModal.tsx` / `ScrmFeedbackPanel.tsx`：去双层 KPI、按钮与子视图同行对齐；唤醒/朋友圈弹窗展示 `assetPreviews` 实拍图缩略图网格、朋友圈用原生日期选择器（`type="date"`）与仿真预览卡片、点批准前自动保存脏态、驳回加 `AlertDialog`；盲区支持 7/30 天切换、类型筛选、已反哺直达 `deepLink` 链接。
  - `ScrmSettingsTab.tsx` / `ScrmConnectionPanel.tsx` / `ScrmConnectModal.tsx` / `ScrmSidebarConfigPanel.tsx` / `ScrmWelcomePanel.tsx`：拆为 3 个子分组（`连接与成员` / `AI 接待规则` / `聊天侧边栏`）；接入弹窗显示并可一键复制回调 URL、同主体更换配置允许密钥留空；检测弹窗增加「重新检测」；侧边栏改为 1-2-3 步大白话向导 + 一键复制 `authorizeUrl` + 近 30 天助攻数据与月度 AI 额度；欢迎语变量改芯片 + 离开未保存提示。

#### 2.2.2 企微侧边栏 H5（`apps/web-merchant/src/pages/wecom-sidebar/`）
- `SingleChatCopilotView.tsx`（按需拆出 `SidebarAssetPicker.tsx` 控行数 ≤ 300）：
  - 新增「发实拍图」按钮与内联选图区（调用 `wecomSidebarApi.listAssets` + `prepareMedia({ kind: 'ASSET', assetId })` + `sendWecomChatMessage`）；
  - 「预约跟进」改为轻量折叠面板（快捷芯片：明天上午 10:00 / 3 天后 / 下周一 / 自定义日期 + 可选备注）；
  - 「暂不考虑」改为轻量确认面板（快捷流失原因芯片：嫌贵 / 距离远 / 已有其他门店 / 暂不需要 + 备注）；
  - 客户档案卡增加可折叠「最近跟进记录」（渲染 `brief.historyDetail.recentActivities`）；AI 帮回结果底部加「换一批」。
- `GroupChatCopilotView.tsx`：
  - 群画像展示 `joins7d`、`leaves7d`、`daysSinceLastBroadcast`；
  - 去除居中 `Modal`，改用 `subView: 'main' | 'high_intent' | 'kb_submit'` 面板内二级视图；高意向名单展示 `followMemberName`、`promisedOffer` 与「已复制」状态反馈，严守零 `sendChatMessage` 红线；
  - AI 群回复卡片新增「沉淀为好问答」按钮，点击直接切到 `kb_submit` 视图并自动预填问题与回复正文。
- `WecomSidebarReminderPage.tsx`：使用 `Intl.DateTimeFormat('zh-CN', ...)` 本地时区格式化预约时间；支持「延后 1 天」「延后 3 天」「延后 1 周」。

#### 2.2.3 工作台 8 张私域 A2UI 卡片（`packages/ui/src/ai/`）
- `wecom-cards.tsx`：`WecomCodeConfirmCard` 修复「来源渠道：」重复前缀，入口类型统一「微信客服入口」。
- `wecom-group-cards.tsx`：`WecomGroupCodeConfirmCard` 用渠道中文映射翻译 `sourceChannel`。
- `wecom-nurture-cards.tsx`：`WecomWakeupConfirmCard`、`WecomMomentsConfirmCard` 支持展示可选 `assets` 实拍图缩略图（与 `WecomGroupBroadcastConfirmCard` 一致），按钮统一为「查看与微调」；`WecomFeedbackDigestCard` 支持展示 `sampleQuote` 脱敏原声，且全部条目均非 `PENDING` 时自动收敛为单行完成回执。

### 2.3 供评审的关键代码设计（for review check）

```ts
// packages/core-domains/src/wecom/services/wecom-connection.service.ts
async function resolveEffectiveCreds(
  ctx: TenantContext,
  input: SaveWecomConnectionBody,
): Promise<WecomDecryptedCredentials> {
  const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
  );
  const reuseExisting = Boolean(existing && existing.corpId === input.corpId);
  const prev = reuseExisting && existing ? decryptCreds(existing) : null;

  const corpSecret = input.corpSecret?.trim() || prev?.corpSecret || '';
  const callbackToken = input.callbackToken?.trim() || prev?.callbackToken || '';
  const encodingAesKey = input.encodingAesKey?.trim() || prev?.encodingAesKey || '';
  if (!corpSecret || !callbackToken || !encodingAesKey) {
    throw AppError.validation({
      corpSecret: !corpSecret ? ['首次接入或更换企业主体时请填写应用密钥'] : [],
      callbackToken: !callbackToken ? ['请填写回调令牌'] : [],
      encodingAesKey: !encodingAesKey ? ['请填写 43 位回调密钥'] : [],
    });
  }
  return { corpId: input.corpId, agentId: input.agentId, corpSecret, kfSecret: input.kfSecret ?? prev?.kfSecret, callbackToken, encodingAesKey };
}
```

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| R1：跨 `corpId` 更换主体时误复用旧主体密钥 | 探测/加密串错乱导致回调验签失败 | 严格校验 `existing.corpId === input.corpId` 才允许留空回填，否则 400 拦截 | 真机 PG 集成测试正反例 |
| R2：实拍图缩略图批量查询漏传 `tenantId` 或触发 N+1 | 跨租户素材泄露或接口慢查询 | 统一调用带显式必填 `tenantId` 的 `mediaAssetRepository.findByIds`，单次批量查询 + `pnpm check:constraints` 门禁 T1/T2 兜底 | 集成测试 + 静态门禁 |
| R3：自动保存脏态后合规拦截但误触发审批 | 违规文案被强行下发 | 批准前 `await PATCH` 失败直接 `return` 中止，不执行 `POST /approve` | 前端单测 |
| R4：单文件超 300 行或引入原生 HTML 表单控件 | 触发工程门禁失败 | 将 `ScrmGroupsTab`、`SingleChatCopilotView` 等合理拆分小组件，全部控件来自 `@lingshu/ui` | `pnpm check:constraints` |

## 4. 兼容性考量

- 所有新增响应字段（`assetPreviews`、`callbackPath`）与 A2UI Props（`assets`、`sampleQuote`）均为向后兼容可选字段，旧端与既有测试完全兼容，零 Breaking Change。
- 零数据库迁移，无需停机或数据回填。

## 5. 任务分解

| 任务 | 关联模块 | 变更文件 | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：Shared 契约扩展 | `packages/shared` | `wecom-api.ts`、`a2ui` 卡片类型 | 无 | 凭据可选校验 + 缩略图/原声 DTO，单测通过 |
| T2：后端连接增强与缩略图批量解析 | `packages/core-domains`, `apps/api` | `wecom-connection.service.ts`、`wecom.routes.ts`、`wecom-nurture.routes.ts` | T1 | 留空密钥合并、`POST /scrm/connection/reprobe`、`assetPreviews` 批量返回；真机 PG+Redis 集成测试通过 |
| T3：工作台 8 张 A2UI 卡片收口 | `packages/ui` | `wecom-cards.tsx`、`wecom-group-cards.tsx`、`wecom-nurture-cards.tsx` 及单测 | T1 | 文案/枚举修复 + 缩略图 + 原声收敛，`packages/ui` 单测全绿 |
| T4：PC `/scrm` 指挥台与 5 大 Tab 重构 | `apps/web-merchant` | `pages/scrm/*`（新增迎新画布/指引条/成员面板/唤醒梯队弹窗，重构 5 Tab 与弹窗） | T1, T2 | AC-01～AC-07 全闭环，单文件 ≤ 300 行 |
| T5：340px 企微侧边栏 H5 体验升级 | `apps/web-merchant` | `pages/wecom-sidebar/*` | T1 | AC-08 全闭环，严守群聊防错发红线 |
| T6：全量单测、门禁、离线 a11y 审计与真机验收 | 全仓受影响包 | 测试文件与评审报告 | T2～T5 | `pnpm check:constraints` 全绿、`typecheck` 全绿、`web-design-guidelines` P0/P1 清零、真机 PG+Redis 零残留 |
