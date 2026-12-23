# 业务测试计划：一键追爆内容工厂与多平台矩阵发布闭环（931）

> Profile：`standard` | 模板来源：`mai-specs/_templates/TEST_PLAN.tmpl.md` | 有效需求来源：[PRD v1.0（已冻结 · 2026-12-22）](../spec/PRD.md)（AC-01～AC-33） | 技术方案基线：[TECH_DESIGN.md v1.2](../design/TECH_DESIGN.md) · [design_review.md（L4 复评通过）](../review/design_review.md) | 风险分级：**L4** | 当前成熟度：`Phase: draft`（仅完成业务测试规划，尚未进入编码实施与测试执行）

[返回需求简报](../BRIEF.md)

---

## 范围与依据

- **本次工作说明**：Feature 931 处于 `draft`（PRD 已冻结、L4 方案复评通过、尚未编码），本次任务**仅规划并产出业务测试计划**，明确 AC-01～33 与 L4 核心不变量（INV-01～07）的验收映射、已有前置模块测试复用与实施阶段开发测试缺口、可执行的业务用例（TC-01～TC-22）、真机人工验收边界以及真实 PG/Redis 测试数据零残留清理方案；本次不启动服务、不执行测试、不修改生产代码或前置文档。
- **有效需求与设计依据**：
  - 需求与验收真源：[spec/PRD.md](../spec/PRD.md)（FR-01～15、CHG-01～06、UI-01～03、BR-01～18、INV-01～07、NFR-01～03、COPY-01～10、AC-01～33）与静态高保真原型 [spec/prototype/index.html](../spec/prototype/index.html)。
  - 技术方案与 L4 评审收敛：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（含下线 `/content`、上线 `/viral`、`/growth → /geo` 导航重构决策）、[design/CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [review/design_review.md](../review/design_review.md)（含第二轮复评 5 项 P1 生效条件 `R2-P1-1 ~ R2-P1-5`）。
- **风险定级依据（L4）**：涉及 978 聚合算分与最前置只读余额预检、四档套餐配额并发防超配与 TRIAL 体验周期竞争、多租户与多门店 RBAC 隔离、桌面端新增 `douyin.video` / `wechat_channels.video` 真实发布与 `viral.benchmark_sweep` / `viral.metrics_collect` 协议、异步 FFmpeg 轻量成片状态机、新增独立一级页面 `/viral`、`/growth → /geo` 迁移与 3 张 A2UI 卡片。

### AC-01～AC-33 覆盖映射索引

| AC 编号 | 核心验收主题 | 关联不变量 / 评审条件 | 实施阶段开发测试（单测/集成/门禁） | 业务验收用例 |
|---|---|---|---|---|
| AC-01 | 多租户与跨门店绝对隔离 | INV-01 | T2/T3/T5 PG+RLS 集成 + `pnpm check:constraints` (T1–T4) | TC-01 |
| AC-02 | 双模定时巡检与四档套餐配额防超配 | INV-02 | T1/T3 PG 咨询锁并发 + 946 免费巡检集成 | TC-03, TC-04 |
| AC-03 | 手动投喂反爬兜底与余额最前置预检 | INV-03 | T3/T5 预检与 978 聚合结算集成 | TC-05 |
| AC-04 | 品牌上下文融合、932 7 天冷却与空库降级 | INV-04, INV-07 | T3 932 Port 集成 | TC-06, TC-07 |
| AC-05 | 零时间轴轻量自动成片 3 路径出片与 NFR-01 | INV-03 | T4 `job-worker` FFmpeg + `ffprobe` 压测集成 | TC-08, TC-22 |
| AC-06 | 分镜微调「免重跑 TTS」省分与失败零净扣 | INV-03, R2-P1-5 | T4 音频缓存复用 + `model_invocation_logs` 核对 | TC-09 |
| AC-07 | 980 合规硬闸门与分级 HITL 审批红线 | INV-04, R2-P1-1/2/4 | T3/T5 合规与审批 API 集成 | TC-10, TC-11 |
| AC-08 | 抖音短视频 & 视频号桌面发布与临时文件清零 | INV-05 | T6 Driver DOM 契约单测 + 流式/双清测试 | TC-21, TC-22 |
| AC-09 | 桌面端 `NEED_HUMAN` 续跑与 `NEEDS_RECONCILE` 防重发 | INV-05, R2-P1-3 | T4/T5/T6 15m/30m 超时与 WSS 断网故障注入 | TC-14, TC-21 |
| AC-10 | 衰减窗口回采、2h 冷却与 944/932 双向反哺 | INV-06 | T2/T3/T4 固定时钟回采与归因集成 | TC-15, TC-16, TC-17, TC-22 |
| AC-11 | 总管家 `sys_viral` 对话流 3 张 A2UI 卡片闭环 | INV-07, R2-P1-1 | T1/T5/T7 组件单测 + U7/U8 门禁 + 工作台集成 | TC-18 |
| AC-12 | TRIAL 体验版边界、单店折叠与升单指引 | INV-02 | T3/T8 权限与配额集成 + 前端单测 | TC-03, TC-13 |
| AC-13 | 多门店 RBAC 权限矩阵与冻结态只读保护 | INV-01, INV-04, R2-P1-4 | T3/T5 DB 实时鉴权集成 + 前端角色单测 | TC-01, TC-02 |
| AC-14 | 数据库零物理外键、中文 COMMENT、RLS 与零残留 | INV-01, INV-07 | T2 SQL 检查 + `pnpm check:constraints` + `viral-fixture-cleanup` | TC-20 |
| AC-15 | 双 UI 门禁、零紫色、零 Drawer、去研发化文案 | INV-07 | T7/T8/T9 `pnpm check:constraints`(U1–U8) + `web-design-guidelines` | TC-19 |
| AC-16 | 手动入口零余额零外调与越权直调 403 | INV-03 | T3/T5 预检与鉴权集成 | TC-05 |
| AC-17 | 批准版本不可复用（改词/换图/换号/撤权阻断） | INV-04, R2-P1-4 | T3/T5 两层快照与 `pre-submit-check` 集成 | TC-10, TC-11 |
| AC-18 | 同账号同素材并发占位冲突与释放 | INV-05 | T3 `viral_asset_reservations` 部分唯一索引并发测试 | TC-12 |
| AC-19 | 部分成功汇总、15m/30m 超时与迟到回执 | INV-05, R2-P1-3 | T3/T4/T6 状态机单测 + 超时/迟到回执故障注入 | TC-14 |
| AC-20 | 跨窗口乱序/重放/下修与 932 绝对贡献冲正 | INV-06 | T2/T3 `syncWorkAttributionContributionInTx` 集成 | TC-16 |
| AC-21 | 作品级多钩子归因与同店去重/防伪造 | INV-06 | T2/T3 944 `PAGE_PARAM`/`VIRAL_WORK` 集成 | TC-17 |
| AC-22 | TRIAL 体验 3 次并发竞争与跨期归原期 | INV-02 | T3 `pg_advisory_xact_lock` + 跨期时钟集成 | TC-13 |
| AC-23 | 效果口径（互动率/零曝光排除/A 级/30 天整/分转元） | INV-06 | T3 固定时钟与样本复算集成 | TC-17 |
| AC-24 | 对标账号高潜判定边界（5 样本 1.5x/2x/3x） | INV-02 | T3 整数乘法纯函数单测 + 巡检集成 | TC-04 |
| AC-25 | 页面与对话一致性、枚举映射与去内部编号 | INV-07 | T8/T9 浏览器走查 + 离线逐行审计 | TC-05, TC-13, TC-18, TC-19 |
| AC-26 | 审批并发互斥、核实防误解锁与双成功告警 | INV-04, INV-05, R2-P1-2 | T3/T5 固定锁序竞争集成 + 核实审计测试 | TC-11, TC-14 |
| AC-27 | 带修改审批（禁直通、旧卡失效、复检重审） | INV-04, R2-P1-1 | T3/T5 改稿联动与审批集成 | TC-10, TC-11 |
| AC-28 | 运营与门店隔离、旧深链与切店迟到响应拒收 | INV-01 | T5/T8 API 裁剪 + 前端 `AbortController`/切店重置测试 | TC-01, TC-02 |
| AC-29 | 空库纯脚本可用、成片就绪门槛与零余额免扣发布 | INV-03, INV-04 | T3/T4/T5 空库与零余额成片发布集成 | TC-06, TC-08, TC-09 |
| AC-30 | 944 线索统计兼容（`qualifiedCount` vs `intentACount`）与迟到冲正 | INV-06 | T2/T3 944 查询与 `lead.attribution.changed` 集成 | TC-17 |
| AC-31 | 双模发现（行业词热榜/独立印证与账号巡检去重） | INV-02 | T3 行业词规则单测 + 跨渠道去重集成 | TC-04 |
| AC-32 | 离线补采宽限 24h 合并、在途合并与 192h 停采 | INV-06 | T3/T4 固定时钟回采调度集成 | TC-15 |
| AC-33 | 多平台差异化（2/3 段 bigram 门禁）与纯脚本零副作用 | INV-04, INV-07 | T3 `checkCrossPlatformDifferentiation` 单测 + 联动集成 | TC-07 |

---

## 已有测试覆盖

> **成熟度诚实声明**：Feature 931 当前处于 `Phase: draft`，**931 新增模块（`packages/core-domains/src/viral`、`apps/api/src/modules/viral`、`apps/job-worker` 追爆处理器、`apps/desktop-agent` 4 个新 Driver、`packages/ui/src/viral`、`apps/web-merchant/src/pages/viral`）尚无源码与开发测试**。下表严格区分“项目中已存在可复用的前置模块基线测试（本轮未重跑）”与“931 实施阶段（T1～T9）必须补齐的开发测试缺口”。

| 需求 / 业务行为 | 已有测试或入口（前置基线） | 覆盖范围及结果依据 | 仍需补验的部分（931 实施阶段开发测试缺口） |
|---|---|---|---|
| 套餐权益与积分最前置预检 / 978 聚合结算（FR-13, CHG-01, BR-02） | `packages/billing/src/domain/quota.test.ts`、`packages/billing/src/credit-gate.pg-redis.integration.test.ts`、`apps/api/test/agent-reconcile-billing-and-hands.pg-redis.integration.test.ts` | 覆盖既有套餐配额域函数、积分闸门预检与 978 Hold/Settle 基线逻辑（已有文件，本次未对 931 变更执行） | 补齐 `PLAN_CATALOG[*].viral` 与企业覆写单测（T1）；补齐 931 拆解/成稿/成片 `AGGREGATE_TO_PARENT` 聚合结算、全命中缓存 `RELEASED_ZERO_USAGE`、产物落库与补结任务真机 PG+Redis 集成测试（T3/T4，含 `R2-P1-5`） |
| 946 主动托管定时巡检与管家播报（FR-02, CHG-02） | `packages/core-domains/src/agent-ops/proactive-routine.pg-redis.integration.test.ts`、`packages/core-domains/src/agent-ops/proactive-schedule.domain.test.ts` | 覆盖既有 `GEO_PERIODIC_PROBE` 等例行任务调度与播报入库基线（本次未针对 931 重跑） | 补齐 `VIRAL_BENCHMARK_SWEEP` 归属 `SCHEDULED`、`skipCreditGate` 零余额免费巡检、委托人撤权停派、高潜整数阈值与仅 `newHighPotentialCount > 0` 播报集成测试（T1/T3） |
| 932 素材库取材、引用、冷却与效果回流（FR-04, FR-08, FR-10, CHG-06） | `packages/core-domains/src/assets/domain/policy.test.ts`、`packages/core-domains/src/assets/media-probe.integration.test.ts` | 覆盖 932 既有策略与探测逻辑（未覆盖 931 新增同事务贡献表与系统级释放） | 补齐 `0058` `asset_work_contributions`、`batchKey` 哈希修复、系统上下文释放引用/冷却、以及 `syncWorkAttributionContributionInTx` 同事务绝对贡献 UPSERT（重放/下修/不截底）真机 PG 集成测试（T2/T3） |
| 944 统一线索归因与规则同步（FR-04, FR-10, CHG-05） | `packages/core-domains/src/lead/lead.pg-redis.integration.test.ts`、`apps/api/test/lead-center.http.test.ts`、`packages/shared/src/lead.test.ts` | 覆盖 944 既有 `GEO_PAGE/GEO_CONTENT` 归因与线索入库基线（未覆盖 `VIRAL_CONTENT`/`PAGE_PARAM`/`intentACount`） | 补齐 `PAGE_PARAM`、`VIRAL_WORK` 独立前缀与冲突 409、`touchedAt` 迟到重算、`queryViralAttributionMetrics`（`qualifiedCount` vs `intentACount`）、`lead.attribution.changed` 冲正及 934 GEO 回归测试（T2/T3） |
| 980 合规闸门与 HITL 审批路由（FR-07, BR-04, BR-15） | `packages/compliance/src/compliance.test.ts`、`apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts`、`apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` | 覆盖 980 词库检测与既有 `hitl_approvals` 审批流基线 | 补齐独立 `viral_approvals` 部分唯一索引防重复送审（`R2-P1-2`）、`agent-hitl.service.ts` 按 `vapp_` 前缀分发并拒 `APPROVED_WITH_EDITS`（`R2-P1-1`）、DB 实时鉴权（`R2-P1-4`）与并发改稿/审批竞争集成测试（T3/T5） |
| 桌面端执行协议、WSS 与超时扫描（FR-08, FR-09, CHG-04） | `apps/desktop-agent/src/drivers/drivers.test.ts`、`apps/desktop-agent/src/drivers/geo-933-drivers.test.ts`、`packages/db/src/repositories/desktop.repo.integration.test.ts`、`apps/job-worker/src/handlers/desktop-sweeper.pg-redis.integration.test.ts` | 覆盖既有图文/GEO Driver 契约与 935 10m/15m sweeper 基线 | 补齐 4 个新 Driver（`douyin.video`/`wechat_channels.video`/`viral.benchmark_sweep`/`viral.metrics_collect`）契约单测、935 15m/30m 截止时间写入与 `enqueueViralDesktopSettled` 回调（`R2-P1-3`）、`pre-submit-check` Fail-Closed、流式落盘与启动双清及断网终态补报队列测试（T4/T5/T6） |
| 轻量自动成片（FFmpeg + 977 TTS/ASR）（FR-05, FR-06, NFR-01） | 无 931 对应已有测试 | — | 补齐 `viral_media_render` 独立队列 3 条成片路径端到端集成测试、`ffprobe` 1080×1920/15–60s 校验、`tts.durationMs` 缺失兜底（`R2-P1-5`）、BGM 缺失静音降级、超时 180s/取消清理与 P95 ≤ 45s 压测（T4） |
| A2UI 契约、导航重构（`/growth → /geo`）与双 UI 门禁（FR-11, FR-12, CHG-03, UI-01/02） | `packages/shared/src/a2ui-actions.test.ts`、`packages/shared/src/system-capability-pack.test.ts`、`packages/shared/src/geo.test.ts`、`apps/agent-worker/src/system-packs/open-web.pack.test.ts`、`apps/web-merchant/src/App.test.tsx`、`apps/web-merchant/src/layout/merchant-nav.test.ts`、`apps/web-admin/src/pages/tenants/manual-activate-diff.test.ts` | 覆盖既有 A2UI 白名单、GEO `/growth` 深链、侧栏导航与管理端 Diff 审计（本次变更将同步迁移 `/growth → /geo` 并下线 `/content`） | 更新上述既有测试适配 `/content` 下线与 `/growth → /geo`；补齐 `sys_viral` 能力包、3 张 A2UI 卡 4 态与历史回放、`packages/ui/src/viral/*` 键盘与状态矩阵、画廊 `registry.ts` 登记、管理端企业配额覆写 Diff，及 `pnpm check:constraints`(U1–U8/T1–T4) + `web-design-guidelines` 离线逐行审计（T1/T5/T7/T8/T9） |

---

## 待验业务用例

> 下列用例按“不重复翻译单元断言、聚焦端到端业务契约与 L4 关键不变量”的原则编写，覆盖 AC-01～33 的正常、边界、失败与恢复路径。其中 TC-01～TC-20 可在真实本地 PG + Redis + 完整应用服务环境中由自动化集成/AI 浏览器完成；TC-21～TC-22 为真机人工验收用例（详见「真机人工验收边界」）。

### TC-01：多租户与跨门店绝对隔离及切店/撤权防串态

- 关联需求：AC-01, AC-13, AC-28（FR-14, BR-03, BR-15, INV-01）
- 前提与数据：真实 PG（开启 `FORCE RLS`）+ Redis；准备租户 A（多店：静安店 M1、陆家嘴店 M2，含 `tenant_owner`、M1 `store_manager`、M1 `store_operator`，以及各自对标配置、追爆任务、发布账号、`STORE_ONLY` 与 `BRAND_SHARED` 基因）和租户 B（独立数据）。
- 操作步骤：
  1. 以租户 B 身份持租户 A 的 `monitorId`/`taskId`/`draftId`/`geneId`/`publishItemId` 依次调用 `/api/v1/viral/*` 读写接口及 `sys_viral` 工具。
  2. 以租户 A 的静安店（M1）运营/店长身份，显式传入 `storeId=M2` 或携带陆家嘴店（M2）任务深链 `/viral?tab=tasks&taskId=<M2_TASK>`，分别访问页面、REST 接口与总管家 `sys_viral`。
  3. 静安店店长读取全品牌 `BRAND_SHARED` 基因并尝试编辑/删除该基因，再点击「复用此基因创作」。
  4. 老板在 `/viral` 选中 M1 发起慢查询请求，在响应返回前立即切换顶部门店至 M2（或模拟当前会话被撤权）。
- 预期结果：
  1. 租户 B 所有跨租户请求一律返回 404/403，响应体零泄露租户 A 任何字段。
  2. M1 店长/运营无法查询、修改、发布或统计 M2 任何对标、任务、账号、素材及 ROI 数据（强制裁剪为 M1 或返回 403/404）；缺 `storeId` 的写操作返回 403。
  3. M1 店长可只读查看并「复用创作」`BRAND_SHARED` 基因，编辑/删除该共享基因被拒绝（403）。
  4. 切店或撤权瞬间清空旧视图，M1 迟到响应被 `AbortController` 丢弃，页面不出现 M1 数据闪回或串店展示。
- 验证方式与证据：真实 PG+Redis 集成测试（开启 RLS）+ AI 浏览器网络限速切店验证；保留 HTTP 状态码日志、切店前后网络请求取消记录与截图。
- 清理：通过 `viral-fixture-cleanup.ts` 清除租户 A/B 全部测试记录与 `ls:{tenantId}:viral:*` 缓存。

### TC-02：多门店 RBAC 权限矩阵、运营裁剪与租户冻结只读保护

- 关联需求：AC-13, AC-28（FR-14, BR-03, BR-14, BR-15, INV-01, INV-04, R2-P1-4）
- 前提与数据：多店租户 A（`store_operator` 仅具 `content.generate`，无 `content.publish`/`desktop.operate`；分别构造有/无 `lead.view` 两种角色），以及处于 `FROZEN_READONLY` 状态的租户 C。
- 操作步骤：
  1. `store_operator` 登录 `/viral`，检查顶部操作区、Tab 2 任务操作列、分镜弹窗底部主按钮及审批操作入口。
  2. `store_operator` 绕过前端直接调用 `PUT /monitors`、`POST /approvals/:id/decide`、`POST /publish-items/:id/retry`、`POST /publish-items/:id/resume`、`POST /publish-items/:id/reconcile`、`POST /roi/works/:id/refresh`。
  3. 无 `lead.view` 权限账号访问 `GET /roi/summary` 与 `GET /roi/works` 及「效果与 ROI」页面。
  4. 在审批/驳回/直接发布（含 932 空素材场景）前，后台将操作者权限撤销或账号禁用，使用旧未过期 Token 发起 `POST /approvals/:id/decide`（含 `REJECTED`）与 `POST /tasks/:id/publish`。
  5. `FROZEN_READONLY` 租户 C 依次访问列表/详情/ROI 只读接口，并尝试投喂、拆解、保存草稿、配置监控与审批发布。
- 预期结果：
  1. 运营端界面隐藏「监控配置」、隐藏继续发布/核实/批准/退回按钮，发布主按钮文案固定为「提交审批」（COPY-07）。
  2. 所有越权直调均返回 403，零副作用。
  3. 无 `lead.view` 时服务端剥离线索数、高意向数、成交数与成交金额字段，前端同步隐藏对应 KPI 与列。
  4. 即使空素材或 `REJECTED` 路径，事务内 DB 级实时鉴权立即拦截刚被撤权/禁用的旧会话返回 403（验证 `R2-P1-4`）。
  5. 租户 C 全部只读复盘正常返回 200，全部写操作一律返回 403 且无数据变更。
- 验证方式与证据：真机 API 集成测试 + AI 浏览器角色走查；保留接口响应断言与角色界面截图。
- 清理：恢复/清理测试租户、用户角色与缓存。

### TC-03：四档套餐监控配额 N-1/N/N+1 并发防超配与降级超配暂停保护

- 关联需求：AC-02, AC-12（FR-02, FR-13, CHG-01, BR-01, INV-02）
- 前提与数据：真实 PG + Redis；`LITE` 套餐多店租户（上限 5 词 / 5 对标号），跨门店已配置 4 个 `ACTIVE` 关键词（N-1）与 4 个 `ACTIVE` 对标号。
- 操作步骤：
  1. 针对关键词上限，同时并发发起 2 个 `PUT /monitors` 新增第 5 个不同关键词的请求（分别在 M1、M2 门店），验证 N-1 → N → N+1 边界；对标号执行同样并发测试。
  2. 在已达上限（5/5）状态下打开「监控配置」弹窗，检查新增控件状态与文案。
  3. 将该租户套餐从 `LITE`（5 词/5 号）降级为 `TRIAL`（2 词/2 号），查询数据库监控项列表、历史基因、任务与 ROI，再检查「监控配置」弹窗展示。
  4. 商家在降级后停用 1 个处于 `ACTIVE` 的关键词，尝试启用 1 个 `PAUSED_OVER_QUOTA` 关键词。
- 预期结果：
  1. 并发 2 次请求在 PG 事务咨询锁下严格串行：至多 1 个成功（全租户 `ACTIVE` 总数 = 5），另 1 个返回 `409 PLAN_QUOTA_EXCEEDED`，绝不出现 6 个 `ACTIVE`。
  2. 达上限时弹窗禁用新增入口并展示升级套餐引导。
  3. 降级后超出上限的 3 个关键词与 3 个对标号按 `created_at DESC` 自动置为 `PAUSED_OVER_QUOTA`（保留配置不物理删除），历史基因库、追爆任务与 ROI 数据 100% 完整保留。
  4. 停用 1 个后可自主启用 1 个暂停项替换，全租户 `ACTIVE` 始终 ≤ 2。
- 验证方式与证据：真机 PG+Redis 并发集成测试 + 前端弹窗核对；保留并发响应汇总与 DB 行状态快照。
- 清理：删除测试租户监控配置与套餐记录。

### TC-04：双模定时巡检、高潜判定边界与 946 零余额免费播报

- 关联需求：AC-02, AC-24, AC-31（FR-02, CHG-02, BR-01, BR-13, BR-17, INV-02, INV-03）
- 前提与数据：真实 PG + Redis；零积分余额租户（验证免费巡检不被 946 的 50 积分门槛拦截），已配置行业关键词与精准对标账号；准备固定时钟与可控样本数据（云端 `open_web` Stub 与桌面 `viral.benchmark_sweep` Stub）。
- 操作步骤：
  1. **对标号高潜边界（AC-24）**：构造同账号近 7 天 5 条完整赞藏评样本（均值 100），分别注入互动为 199/200（标准 2x）、150（宽松 1.5x）、299/300（严格 3x）的新作品；再注入仅 4 条样本、均值为 0、匿名账号、缺评论字段的样本。
  2. **行业词双模发现（AC-31）**：分别注入近 7 天命中公开热榜、无榜仅 2 条同源转载、无榜 2 家独立来源印证、超过 7 天、行业不符、发布时间不可核实的样本；再注入与对标号巡检命中的同一作品（同 `canonical_dedup_key`）。
  3. **零余额触发 946 `VIRAL_BENCHMARK_SWEEP`**：连续触发 2 次定时巡检（第 1 次有新增高潜，第 2 次无新增高潜），观察 946 管家播报、积分扣减与雷达列表。
  4. **撤权与手动刷新冷却**：撤销监控委托人 `desktop.operate` 后触发对标号巡检；有权人连续点击「立即刷新雷达」2 次（间隔 < 30 分钟）。
- 预期结果：
  1. 标准档 199 不推/200 推、宽松档 150 推、严格档 299 不推/300 推；4 条样本/均值 0/匿名/缺字段均仅列普通候选不推高潜播报。
  2. 近 7 天公开热榜与 2 家独立印证可推高潜，同源转载/过期/行业不符/无核验日期不推；行业词与对标号命中同作品合并去重，只播报 1 次。
  3. 零余额租户正常完成巡检并扣除 **0 积分**；第 1 次产出高潜时写入 946 管家播报卡（带 `draft_chat` / 深链），第 2 次空跑不重复刷屏播报。
  4. 委托人撤权后停止派发桌面对标巡检并发出撤权告警；30 分钟内重复手动刷新返回 `429` 并展示剩余分钟倒计时。
- 验证方式与证据：真机 PG+Redis 集成测试（固定时钟与样本）；保留雷达表、946 播报记录、积分账本（0 扣分）与去重断言。
- 清理：清除测试租户雷达项、946 例行任务/播报记录及 `radar_cd` Redis Key。

### TC-05：手动投喂三入口、反爬兜底与余额/冻结最前置零外调拦截

- 关联需求：AC-03, AC-16, AC-25（FR-01, FR-03, BR-02, BR-14, NFR-02, INV-03）
- 前提与数据：真实 PG + Redis；准备①零余额租户、②余额充足但仅具 `content.generate`（无 `desktop.operate`）的运营账号、③余额充足且具双权限但桌面端离线的老板账号。
- 操作步骤：
  1. **零余额最前置拦截（AC-16）**：在 `/viral` 发起追爆弹窗与 `/workbench` 总管家对话流，分别以零余额提交对标链接、3 张截图、口播纯文本。
  2. **SSRF 与输入校验（NFR-02）**：提交指向内网 IP（如 `http://127.0.0.1` / `169.254.169.254`）的链接、超 6 张或超 10MB 截图、超 5000 字文本。
  3. **反爬降级与不借槽位（AC-03/16）**：模拟云端 `open_web` 返回反爬受限；分别由无 `desktop.operate` 的运营（即使本店老板桌面端在线）和桌面端离线的老板提交链接。
  4. **拆解聚合结算与失败释冻（AC-03）**：余额充足下完成一次正常拆解（含多模态识图 + 拆解），并模拟一次模型超时失败。
- 预期结果：
  1. 零余额下页面与对话流均在最前置返回 402 与 COPY-10（含等宽预估积分），**抓取、识图、模型调用、桌面探测、审批、Hold 冻结与扣费记录全部为 0**。
  2. 内网链接被 `createSsrfSafeFetch` 拦截；超限文件/文本在本地校验阶段直接拒绝。
  3. 反爬受限时：运营绝不借用老板在线槽位（桌面请求 = 0），离线老板同样直接原位提示 COPY-02 并提供零断点的切截图/粘贴口播文入口，不建 Hold、不扣分。
  4. 三种最终有效输入严格落库为 `MANUAL_LINK` / `MANUAL_IMAGE` / `MANUAL_TEXT`；成功拆解在 978 账本仅产生 1 笔聚合结算流水；失败时执行 `releaseHold`，净扣分为 0，且支持幂等重试。
- 验证方式与证据：真机 PG+Redis 集成测试 + Stub 调用计数器断言 + AI 浏览器核对文案；保留 `model_invocation_logs`、计费账本与界面截图。
- 清理：清理测试任务、Hold/流水测试数据与缓存。

### TC-06：品牌上下文融合、932 真素材 7 天冷却防撞车与空素材库冷启动降级

- 关联需求：AC-04, AC-29（FR-04, BR-04, BR-05, BR-16, INV-04, INV-07）
- 前提与数据：真实 PG + Redis；租户 A 配置 976 品牌知识库、947 门店画像，并在 932 素材库预置同门店 4 条素材：A1（在目标抖音账号 7 天冷却期内）、A2（`PASS` 且未冷却）、A3（`BLOCKED`）、A4（`UNCHECKED`）；另准备 932 素材库为空的租户 D。
- 操作步骤：
  1. 租户 A 确认爆款基因，选择抖音短视频 + 小红书图文 + 口播脚本，勾选 944 归因钩子触发 `POST /tasks/:id/generate`。
  2. 租户 D（空素材库）执行相同成稿流程，分别尝试查看/复制纯口播脚本、保存图文笔记、以及在未传图也未授权 AI 补图时尝试提交短视频成片/发布。
- 预期结果：
  1. 租户 A 成稿融合 976/947 品牌信息，优先自动匹配未冷却的合规素材 A2，**绝不选中 `BLOCKED`（A3）或 `UNCHECKED`（A4）**，同账号冷却中的 A1 被降权且在选择器显式标出冷却提示；多平台产出独立归因钩子。
  2. 租户 D 不报错阻断：顶部展示 COPY-04 冷启动横幅与直达素材库入口；图文与纯口播脚本正常生成且脚本可独立编辑/保存/复制；缺素材状态下禁止提交短视频合成与视频发布，提示补传 3 张实拍图或预检后授权 AI 补图。
- 验证方式与证据：真机集成测试（接入真实 932 Port）+ 前端弹窗走查；保留生成草稿 JSON、素材绑定断言与冷启动截图。
- 清理：清理租户 A/D 的测试素材、任务与草稿记录。

### TC-07：跨平台文案差异化门禁与纯口播脚本独立零副作用编辑

- 关联需求：AC-04, AC-33（FR-04, FR-06, BR-16, INV-04, INV-07）
- 前提与数据：同一追爆任务下已生成抖音短视频与小红书图文两份草稿，以及一份纯口播脚本（`SPOKEN_SCRIPT`）。
- 操作步骤：
  1. 将两份跨平台草稿正文改为仅替换平台名、话题标签、引流暗号、大小写或首尾增加 1 个语气词后保存，尝试送审/发布。
  2. 仅实质修改其中一份的开场钩子（其余主体论据与行动引导保持高相似度 > 0.85），保存并尝试送审/发布。
  3. 同时实质改写开场钩子与主体论据（至少 2/3 段 `bigramJaccard <= 0.85`），保存查看差异标示并提交。
  4. 切换至纯口播脚本 Tab，修改脚本正文、保存并点击复制，核查系统日志与状态。
- 预期结果：
  1. 仅改平台名/标签/暗号/大小写或 1 个语气词时，`diff_check_status = 'BLOCKED'`，送审与发布均被硬拦截。
  2. 仅改 1 段（开场）仍被拦截，提示至少 2 段实质变化。
  3. 2 段实质改写后同事务联动重算同任务关联草稿状态为 `PASS`，预览高亮差异并允许继续。
  4. 纯口播脚本编辑、保存、复制内容完全一致，且**不触发**成片失效、审批作废、发布派发或任何积分扣减。
- 验证方式与证据：真机 API 集成测试 + 前端分镜弹窗核对；保留 `sections_json`、`diff_check_status` 与审计日志。
- 清理：清理测试任务与草稿。

### TC-08：零时间轴轻量自动成片 3 条路径端到端渲染与 15–60s / NFR-01 性能边界

- 关联需求：AC-05, AC-29（FR-05, NFR-01, BR-16, INV-03）
- 前提与数据：真实 PG + Redis + `job-worker`（含独立队列 `viral_media_render` 与本机 FFmpeg/`ffprobe`）+ 可用 COS（或约定存储适配器）；932 备齐 3–6 张实拍图、3–5 段碎毛片与 1 段真人口播原片。
- 操作步骤：
  1. 分别按路径① `PHOTO_KEN_BURNS`、路径② `CLIPS_MONTAGE`、路径③ `TALKING_HEAD_WRAP` 发起轻量自动成片（选用内置免版权 BGM 与无紫色字幕样式）。
  2. 边界 A：提交预估口播时长 > 60 秒的文案尝试发起渲染；边界 B：提交极短口播（如 8 秒）执行渲染；边界 C：模拟所选 BGM COS 对象缺失执行渲染。
  3. 渲染进行中尝试直接发起视频发布；模拟渲染失败后尝试发布；待渲染成功后用 `ffprobe` 检查成片，并统计 30 秒典型路径渲染耗时。
- 预期结果：
  1. 3 条路径均成功输出 `1080×1920`（9:16）MP4 成片与封面图，时长落于 `15–60s`，含有效音轨与字幕烧录，已受控归档 COS 并可在线播放；978 仅落 1 笔聚合结算流水（`settlement_status = 'SETTLED'`）；`job-worker` `/tmp/lingshu-viral/{jobId}` 目录 100% 清理。
  2. 边界 A 前置 422 阻断不扣分；边界 B 自动尾帧定格补齐至 ≥15s；边界 C 自动降级静音完成渲染并打结构化告警，不阻塞出片。
  3. 渲染中/失败/已取消/旧版本成片均无法提交视频发布；30s 典型合成耗时满足 NFR-01（P95 ≤ 45s）。
- 验证方式与证据：`job-worker` 真机集成测试 + `ffprobe` 元信息断言；保留 `ffprobe` 输出、耗时记录、978 账本与临时目录清零检查日志。
- 清理：删除测试 COS 成片/封面对象与 DB/Redis 记录。

### TC-09：分镜卡片流微调、「免重跑 TTS」零扣分复用与渲染失败/取消零净扣

- 关联需求：AC-06, AC-29（FR-05, FR-06, BR-02, BR-16, INV-03, R2-P1-5）
- 前提与数据：承接 TC-08 已生成 1 版轻量短视频（`version = 1`，已落库 `viral_audio_tracks` 音频缓存），租户余额充足。
- 操作步骤：
  1. **场景 A（仅换图/调字幕/换 BGM）**：在居中大弹窗仅替换第 2 张分镜的 932 实拍图并切换字幕样式与 BGM，不改口播词与音色，点击「重新合成预览」。
  2. **场景 B（修改单卡口播词）**：修改第 1 张分镜口播词（含 1 个违规极限词再修正），保存观察 980 复检与扣费，再重新合成。
  3. **场景 C（容灾音色防污染）**：模拟 977 TTS 返回 `voiceFallbackApplied = true` 且 `durationMs = undefined`，执行一次合成。
  4. **场景 D（取消/超时/结算重试）**：在渲染中调用 `POST /render-jobs/:jobId/cancel`；再模拟一次产物落库后 `settleAggregatedCommit` 网络超时，触发 `viral-settlement-recovery` 定时补结。
  5. **场景 E（零余额免费发已有成片）**：将当前租户余额归零，尝试发布上述已就绪合规成片，并尝试再发起一次新渲染。
- 预期结果：
  1. 场景 A 全命中 `viral_audio_tracks` 缓存，`synthesizedTtsCount = 0`，无新增 TTS 调用，走 `RELEASED_ZERO_USAGE` **扣除 0 积分**，页面明确展示 COPY-03。
  2. 场景 B 保存即时触发 0 积分 980 文本复检并高亮违规词；修正后重合成仅对变更分镜调用 TTS，其余分镜复用缓存并按实聚合结算。
  3. 场景 C 用 `ffprobeLocalFile` 正常回填时长不报错，且 `voiceFallbackApplied = true` 不写入 `viral_audio_tracks` 防音色污染。
  4. 场景 D 取消/失败释放 Hold 零净扣；落库后结算超时不丢成片、不误释冻，补结任务幂等收敛至 `SETTLED`。
  5. 场景 E 零余额下**已有合规成片可正常免费发布**，发起新收费合成则在最前置被 402 拦截。
- 验证方式与证据：真机 PG+Redis+`job-worker` 集成测试；核对 `model_invocation_logs`、`viral_audio_tracks`、978 扣费账本与 `viral_render_jobs.settlement_status`。
- 清理：删除测试成片/音轨 COS 文件与 DB/Redis 记录。

### TC-10：980 合规硬闸门拦截、原位改写 0 积分复检与关联违规素材阻断

- 关联需求：AC-07, AC-17, AC-27（FR-06, FR-07, BR-04, BR-08, INV-04）
- 前提与数据：真实 PG + Redis + 980 合规服务；准备老板账号（含 `content.publish` + `desktop.operate`）。
- 操作步骤：
  1. 构造标题或口播词含 980 高危极限词（判定 `BLOCKED`）的草稿，由老板在前端点击发布，并绕过前端直接调用 `POST /tasks/:id/publish`。
  2. 构造正文合规但关联了 932 状态变更为 `BLOCKED` 或 `UNCHECKED` 素材的草稿，尝试直接发布或审批通过。
  3. 在分镜弹窗按提示执行原位合规改写并保存，核对复检结果与积分变化，再发起发布。
- 预期结果：
  1. 即使老板直调发布 API 仍被 422 硬拦截，任何角色不可跳过高危 `BLOCKED`。
  2. 关联违规/未检素材同样硬拦截，零派发。
  3. 原位改写保存即时触发 **0 积分** 980 复检，合规灯转 `PASS`/`WARNING` 后方可进入发布确认。
- 验证方式与证据：真机 API 集成测试 + 前端编辑器核对；保留 422 响应、合规复检结果与 0 扣分账本。
- 清理：清理测试草稿与合规日志夹具。

### TC-11：独立 `viral_approvals` 并发互斥、两层快照防旧版复用与带修改重审闭环

- 关联需求：AC-07, AC-17, AC-26, AC-27（FR-07, FR-08, BR-08, BR-15, INV-04, R2-P1-1, R2-P1-2, R2-P1-4）
- 前提与数据：真实 PG + Redis；多店租户 M1 下准备运营账号与 2 位具双权限的审批人（老板、M1 店长），以及 932 空素材与有素材两类草稿。
- 操作步骤：
  1. **防空素材重复送审（R2-P1-2）**：运营对同一 `(draftId, accountSlotId)`（空素材图文）并发发起 2 次送审请求，验证 `viral_approvals` 唯一约束且不提前写素材占位或体验预占。
  2. **审批双入口与并发互斥（AC-26, R2-P1-1）**：老板在 `/workbench` A2UI 卡片、店长在 `/approvals` 审批中心同时并发提交「批准 vs 批准」「批准 vs 退回」；再重放赢家请求；并尝试传 `APPROVED_WITH_EDITS` 直通。
  3. **审批中/批准后改稿与旧卡失效（AC-17, AC-27）**：批准前或排期后分别修改口播词、替换素材、切换发布账号，观察旧审批单与未发排期状态；尝试对旧审批 ID 发起批准或触达旧排期。
  4. **撤权阻断（AC-17, AC-26）**：批准排期后、派发前撤销批准人 `content.publish` 或 `desktop.operate`（或账号授权），到达排期时间触发派发。
- 预期结果：
  1. 空素材并发送审仅建 1 张 `PENDING` 审批单（`vapp_*`），不提前占素材或体验次数。
  2. 并发竞争中仅首次决策原子生效（先锁 `viral_drafts` 再条件转出 `viral_approvals`）；退回胜出零派发且记录原因、旧卡只读；批准胜出每目标仅 1 条发布明细；重放赢家返回原结果不重复建单；`APPROVED_WITH_EDITS` 被明确拒绝（需走改稿保存 → 复检/重合成 → 新版确认）。
  3. 改词/换图/换号后 `version` 与 `target_snapshot_hash` 变更，旧审批立即置 `SUPERSEDED`、旧未发排期置 `CANCELLED` 并释放占位，旧批准与旧排期外发次数均为 0。
  4. 撤权后派发被阻断并明确提示原因，确认未提交后释放占用，须由另一有权人重新确认，不继承旧授权。
- 验证方式与证据：真机 PG+Redis 并发集成测试（覆盖 `/approvals` 与 `agent-hitl.service.ts` `vapp_` 路由）；保留并发事务结果与 DB 状态快照。
- 清理：清理测试审批单、草稿、排期与占位记录。

### TC-12：多任务并发排期素材原子占位冲突、取消释放与不同账号不互锁

- 关联需求：AC-18（FR-08, BR-09, CHG-06, INV-05）
- 前提与数据：真实 PG + Redis；同门店准备 2 个追爆任务（T1、T2）均绑定同一 932 素材 A2，以及同一平台的 2 个不同账号槽位（Acc1、Acc2）。
- 操作步骤：
  1. T1 与 T2 同时并发为 **同一账号 Acc1** 排期/确认发布包含素材 A2 的稿件。
  2. 核查冲突失败的一方是否留下部分占位或 932 引用，前端是否展示冲突任务与换素材入口。
  3. 取消尚未提交的 T1 排期，重新为 T2 排期至 Acc1；再使 T2 进入 `NEEDS_RECONCILE`，尝试为 T1 排期同一素材至 Acc1，并尝试取消 `NEEDS_RECONCILE`。
  4. 核实 T2 已发布成功，检查 932 冷却写入次数；同时验证 T1 排期同一素材 A2 至 **不同账号 Acc2**。
- 预期结果：
  1. 并发下 `viral_asset_reservations` 联合部分唯一索引确保仅 1 条入队，另 1 条冲突拒绝且**无任何残留占位或 932 活跃引用**。
  2. 取消未发排期后立即释放占用与引用（系统上下文不受操作者撤权/冻结阻断），T2 可成功重排。
  3. `NEEDS_RECONCILE` 持续保留占用保护且禁止取消解锁；核实成功后仅写入 1 次 `(tenantId, assetId, platform, accountId)` 7 天冷却。
  4. 不同账号（Acc2）不与 Acc1 互锁，可正常排期。
- 验证方式与证据：真机 PG+Redis 并发集成测试；保留唯一约束冲突日志、932 引用表与冷却表断言。
- 清理：清理测试任务、占位记录与 932 测试素材引用/冷却。

### TC-13：TRIAL 体验版 3 次周期并发竞争、跨期归原期、禁自动矩阵与单店折叠

- 关联需求：AC-12, AC-22, AC-25（FR-13, FR-14, BR-01, BR-10, INV-02）
- 前提与数据：真实 PG + Redis；单店 `TRIAL` 租户，当前体验周期 `[periodStart, periodEnd)` 内已消耗 2 次手动单条发布。
- 操作步骤：
  1. 检查单店 `/viral` 界面是否全程隐藏门店选择器与列表门店列。
  2. 尝试一次性提交 2 个目标或带 `scheduledAt` 的自动矩阵定时排期。
  3. 并发提交 2 个合法单目标立即发布请求（第 3 次额度竞争）。
  4. 体验 3/3 用尽后关闭页面横幅提示，分别从任务列表、分镜编辑器弹窗与工作台 `sys_viral` 对话卡尝试发起第 4 次发布。
  5. 模拟第 3 次预占失败（明确未发释放）后补发 1 次；再模拟期末前预占成功但回执在 `periodEnd` 之后跨期到达，以及恰在 `now === periodEnd` 时提交新发布。
- 预期结果：
  1. 单店界面全程折叠门店概念，数据默认落默认门店。
  2. 多目标或定时排期直接拒绝并提示 COPY-09。
  3. PG 咨询锁保证并发 2 单仅 1 单预占成功，另 1 单在外发前被拒；未知回执持续占用，明确未发释放后可补 1 次。
  4. 体验耗尽后即使关闭提示横幅，页面、编辑器与对话卡全部禁用/拦截发布（COPY-09），爆款拆解与轻量成片预览仍正常可用。
  5. 跨期成功回执仅记入原期不挤占新周期；恰在 `periodEnd` 边界（左闭右开）提交不得沿用旧权益。
- 验证方式与证据：真机 PG+Redis 并发与固定时钟集成测试 + AI 浏览器多入口核对；保留 `viral_trial_publish_ledgers` 记录与截图。
- 清理：清理测试体验租户与账本记录。

### TC-14：桌面端 `pre-submit-check` Fail-Closed、15m/30m 超时与断网保守 `NEEDS_RECONCILE` 状态机

- 关联需求：AC-09, AC-19, AC-26（FR-08, BR-06, BR-08, BR-09, BR-15, INV-05, R2-P1-3）
- 前提与数据：真实 PG + Redis + `job-worker`（含修改后的 `desktop-sweeper` 与 `viral-publish-timeout`）+ WSS 故障注入桌面端模拟客户端；父任务包含 3 个目标明细 A、B、C。
- 操作步骤：
  1. **15m/30m 截止时间与不误杀（R2-P1-3）**：A 进入 `NEED_HUMAN` 达 12 分钟、C 进入 `PUBLISHING` 上传达 18 分钟，运行 935 sweeper，核查不被旧 10m/15m 规则误杀。
  2. **部分成功与双超时（AC-19）**：A 发布成功；B 在 `NEED_HUMAN` 满 15 分钟且桌面端返回明确提交前中止回执（`PRE_SUBMIT_ABORTED`）；C 在 `PUBLISHING` 满 30 分钟且断网回执未知（并验证 `DISPATCHING` 30s 无 ACK 同样转 `NEEDS_RECONCILE` 且下发 `cancelExecution`）。再交换 B/C 的提交证据复测。
  3. **超时后旧续跑与 `pre-submit-check` Fail-Closed**：B/C 超时后发起旧 `resume` 请求；另构造一条在点击发布前遭遇撤权或 `pre-submit-check` 5xx/超时的执行。
  4. **核实防误解锁与迟到回执（AC-19, AC-26）**：对 C 仅以「创作者作品列表为空」尝试人工确认未发；再向 C 依次投递 2 次迟到 `PUBLISHED`（同/不同作品证据）与 1 次旧 `FAILED`；最后单独重试明确未发的 B 至成功。
- 预期结果：
  1. 12m 与 18m 均不被 935 sweeper 误杀；超过 15m/30m 后超时判定严格锚定云端 `stage_started_at`（重连不重置）。
  2. 父任务优先汇总显示 `NEEDS_RECONCILE` 及各子态计数（成功 1 / 失败 1 / 待核实 1）；**仅明确未发的 B 允许单行重试**，**仅 C 允许核实**，A/C 禁止重发；交换提交证据后仍严格以「是否收到明确未发证据」而非超时类型判定。
  3. 超时后旧续跑返回 409 无效；`pre-submit-check` 返回 `allowed: false` 或超时/5xx 时桌面端 Fail-Closed 严禁点击发布，立即中止并上报 `PRE_SUBMIT_ABORTED`、清理本地临时文件。
  4. 仅列表为空不足以解锁 `NEEDS_RECONCILE`（仍维持保护，可归档隐藏但不解锁）；C 收到同作品迟到成功与旧失败后仅形成 1 份留证且旧失败不覆盖 `PUBLISHED`；若出现双成功冲突证据则保留双份 `duplicate_evidence_json`、发告警、停止再发且同逻辑明细只计 1 次体验；重试 B 成功后父态收敛为 `PUBLISHED`，A/C 零重发。
- 验证方式与证据：真机 PG+Redis+WSS 故障注入集成测试；保留状态迁移轨迹、`viral_reconcile_audits`、桌面取消指令与临时目录清理日志。
- 清理：清理测试发布明细、桌面执行记录与 Redis 锁。

### TC-15：衰减窗口（24h/72h/7d）离线积压合并、2 小时手动刷新冷却与下架 `UNAVAILABLE` 停采

- 关联需求：AC-10, AC-32（FR-09, BR-06, BR-17, INV-06）
- 前提与数据：真实 PG + Redis + 固定时钟控制；准备已发布作品 W1、W2、W3（均绑定在线/离线可控桌面槽位）。
- 操作步骤：
  1. **离线积压合并（AC-32）**：W1 对应桌面端持续离线至发布后 80h 恢复上线；W2 持续离线至 96h 恢复上线；W3 持续离线至 192h 后恢复上线，依次触发回采调度。
  2. **在途合并与 2h 冷却（AC-10, AC-32）**：W1 到达自动回采窗口且在途时，商家同时点击「刷新数据」；采集完成后 10 分钟内商家再次点击「刷新数据」。
  3. **下架停采（AC-10）**：模拟 W1 在 72h 窗口回采返回 `visibility: 'UNAVAILABLE'`（作品被删/私密），推进时钟至 168h 窗口触发调度。
- 预期结果：
  1. W1 在 80h 仅派发 72h 窗口 1 次，24h 标 `SKIPPED`；W2 在 96h（72h 宽限 `[72h, 96h)` 已过）不补前两次，正常调度 168h；W3 超过 192h 不再补自动窗口。
  2. 自动与手动同时触发经 `viralMetricsInflight` 合并仅派发 1 次；2 小时内再次手动刷新被 `viralMetricsManualCooldown` 拦截返回 429 并展示 COPY-08（含等宽剩余分钟）。
  3. 作品不可见后置 `metrics_status = 'UNAVAILABLE'`，保留历史 24h 快照，168h 不再派发自动回采。
- 验证方式与证据：真机 PG+Redis+`job-worker` 固定时钟集成测试；保留 `viral_metrics_snapshots`、调度派发计数与 Redis TTL 检查。
- 清理：清理测试作品、快照与 Redis 冷却 Key。

### TC-16：跨窗口累计快照乱序/重放/下修与 932 同事务绝对贡献 UPSERT 冲正

- 关联需求：AC-10, AC-20（FR-09, FR-10, CHG-06, BR-11, INV-06）
- 前提与数据：真实 PG + Redis；已发布作品 W1 绑定 932 素材 A2（初始 `impressions = 0`）。
- 操作步骤：
  1. 按序投递 24h 快照（播放 100），再投递 72h 快照（播放 150）。
  2. 重复投递 72h 快照（150），再迟到乱序投递 48h 快照（120）。
  3. 手动回采修正播放量为 140（下修），模拟首次确认后重放该回流事件。
  4. 投递 7d 快照时故意缺失播放字段（`plays: null`）；随后再投递明确归零（`plays: 0`）。
- 预期结果：
  1. 24h 后 932 `media_assets` 与 `asset_work_contributions` 累计为 100；72h 后增量 +50，累计为 150。
  2. 重放 72h 与迟到 48h（120）不回退当前有效值（仍为 150），48h 仅补历史轨迹，932 净贡献保持 150 零双加。
  3. 下修至 140 后经 `syncWorkAttributionContributionInTx` 同事务绝对贡献 UPSERT 精确冲正为 140，重放幂等不变、无 409 错误、无截底漂移。
  4. 7d 缺失字段保留 140 不覆盖；明确为 `0` 时按有效值归零，932 净贡献同步冲正为 0。
- 验证方式与证据：真机 PG 集成测试；核对 `viral_metrics_snapshots`、`viral_publish_items.latest_metrics_json`、`asset_work_contributions` 与 `media_assets` 汇总列。
- 清理：清理测试作品、快照与 932 素材贡献记录。

### TC-17：944 作品级多钩子归因、效果口径、A 级独立去重与迟到冲正

- 关联需求：AC-10, AC-21, AC-23, AC-30（FR-04, FR-10, CHG-05, BR-12, BR-18, INV-06）
- 前提与数据：真实 PG + Redis；同门店同稿发布至 2 个账号生成独立作品 W_A、W_B（分别配置暗号、活码参数、托管页 `PAGE_PARAM` 归因规则），且 W_A/W_B 关联不同 932 素材与基因。
- 操作步骤：
  1. **多钩子与末次归因（AC-21）**：分别通过暗号、活码、`PAGE_PARAM` 上报触达；使同一线索依次触达 W_A → W_B → W_B 后在 30 天窗内成交；再尝试重复上报、跨店同码、跨租户伪造、未匹配编码及模拟规则同步失败后补同步。
  2. **A 级独立去重与迟到冲正（AC-30）**：为 W_A 构造 3 条线索（A 级未跟进、B 级已成交、A 级已成交），分别核对全量与单查第一条的 `intentACount` 与旧 `qualifiedCount`；在首次 `WON` 之后新增触达 W_B；再补报一条带 `touchedAt` 的「成交前更晚有效触达 W_B」迟到事件。
  3. **效果口径（AC-23）**：构造视频（100 播放/10 互动）、图文（300 曝光/10 互动）、零曝光作品、全无分母样本、同 A 级线索重复咨询、恰在第 30 天整成交、窗口内成交 12345 分；核对「效果与 ROI」API 与页面展示，并验证高转化作品一键沉淀进「爆款基因库」。
- 预期结果：
  1. 3 类钩子均追溯至唯一 `VIRAL_WORK` 且不污染 934 GEO；线索依次触达 A→B→B 后仅 W_B 计 1 条线索与 1 次成交，W_A 不重复计；重放/跨店/跨租户/未匹配均 0 增加，同步失败显待同步且补同步后仅计 1 次。
  2. 全量 `intentACount = 2`、成交 = 2；单查第一条（A 级未跟进）时 `intentACount = 1`、`qualifiedCount = 0`（严禁互代）；首次成交后新增触达不迁移；成交前迟到触达仅迁移 1 次，触发 `lead.attribution.changed` 同步冲正 W_A（撤销）与 W_B（补计）的 932 贡献与基因库基线，新旧合计不变。
  3. 互动率 = `(10+10)/(100+300) = 5%`；加入零曝光作品比例不变；无有效分母显「—」；重复咨询 A 级仍为 1；第 30 天整（左闭右开）不计入；12345 分显示 `¥123.45`；绝不展示虚构财务回报倍数；一键沉淀基因库成功并统计复用与转化。
- 验证方式与证据：真机 PG+Redis 固定时钟集成测试 + ROI 页面走查；保留归因明细、冲正前后对比与页面截图。
- 清理：清理测试线索、归因规则、作品、基因与 932 贡献记录。

### TC-18：总管家 `sys_viral` 对话流 3 张 A2UI 卡片闭环与审批双入口一致

- 关联需求：AC-11, AC-25（FR-12, CHG-03, UI-02, BR-07, INV-07, R2-P1-1）
- 前提与数据：本地 `api` + `agent-worker` + `web-merchant` 启动；具备有效测试租户（含老板与运营账号）。
- 操作步骤：
  1. 在 `/workbench` 向总管家发送一条可解析爆款链接（或点击 946 爆款播报卡 `draft_chat`），推进「拆解 → 生成 → 微调 → 审批/发布」。
  2. 依次检查 `viral_deconstruct_card`、`viral_draft_card`、`viral_publish_card` 4 态展示与刷新页面后的历史回放 `resolvedState`。
  3. 点击 `viral_draft_card` 的「分镜微调」按钮（`INSPECT_NAV` `modalKind: 'viral_storyboard_editor'`），以及点击运营送审卡片的 `HITL_DECISION` 批准/退回按钮。
  4. 点击 `viral_deconstruct_card` / `viral_publish_card` 的深链（`/viral`、`/viral?tab=roi`），以及异常发布行的 `DIRECT_API`（`viral.retry_publish` / `viral.reconcile_publish`）。
- 预期结果：
  1. 对话流原生渲染 3 张卡片，全部按钮严格落入五类动作契约（U7/U8），无裸内部 ID、无研发编号/裸枚举、无动作名黑名单冲突。
  2. 分镜微调以居中大弹窗（`Modal size="xl"`，零 Drawer）打开；刷新后历史卡片正确保留已决终态不可重复点击。
  3. 工作台 `HITL_DECISION` 经 `agent-hitl.service.ts` `vapp_` 路由正确落盘，与 `/approvals` 审批中心状态实时一致。
  4. 所有深链均通过白名单校验正确跳转目标 Tab/任务。
- 验证方式与证据：工作台集成测试 + AI 浏览器端到端走查 + `pnpm check:constraints`（U7/U8）；保留对话流与弹窗截图。
- 清理：清理测试会话、追爆任务与审批记录。

### TC-19：`/viral` 1:1 原型多态交互、`/content` 下线、`/growth → /geo` 导航重构与双 UI 门禁

- 关联需求：AC-15, AC-25（FR-11, UI-01, NFR-03, BR-07, INV-07）
- 前提与数据：本地 `web-merchant` + `web-admin` 构建并启动；对照静态原型 [spec/prototype/index.html](../spec/prototype/index.html) 与设计稿真源 `docs/design/lingshu-design-v4.html`。
- 操作步骤：
  1. 检查商家端侧栏「经营工具」分组：确认 `/content`（「内容增长」）已下线，`/viral`（「追爆中心」）已上线，原 `/growth` 已更名「AI 搜索获客」并迁至 `/geo`（直接挂载无 `/geo/geo` 嵌套），验证 934 GEO 深链与工作台跳转正常。
  2. 依次在 **1440px / 1280px / 820px** 视口走查 `/viral` 4 个 Tab 及居中弹窗（发起追爆、分镜微调、监控配置、ROI 趋势）的全部 9 种场景态（多店/单店/运营/体验用尽/零余额已有成片/空素材库/桌面异常/空态/弹窗），并测试键盘 `Tab`/`Esc`/`ArrowLeft`/`ArrowRight` 导航与单层聚焦环。
  3. 访问管理端 `/ui-preview` 画廊核验新增 `packages/ui/src/viral/*` 与 A2UI 卡片已登记 `registry.ts`。
  4. 执行静态门禁 `pnpm check:constraints`（U1–U8/T1–T4/S1–S2/C3）并离线直读 `.agents/skills/web-design-guidelines/references/command.md` 对全部新增/变更前端文件做逐行审计。
- 预期结果：
  1. 导航重构无死链、无 `/growth` 残留引用，GEO 核心页面与深链回归通过。
  2. 1:1 复刻原型布局与状态反馈，三视口均无横向溢出；零紫色/任意值色类、零裸原生表单控件、零 `Drawer`、零裸内部 ID、零研发黑话。
  3. 画廊 U5 与约束检查全绿；`web-design-guidelines` 离线逐行审计输出 `file:line` 报告且 P0/P1 清零。
- 验证方式与证据：AI 浏览器多视口走查 + 命令门禁 + 离线逐行审计报告；保留三视口截图、命令输出与审计清单。
- 清理：无持久化副作用（若产生演示任务按夹具清理）。

### TC-20：数据库零物理外键、全表 FORCE RLS、中文 COMMENT 与真实中间件零残留核验

- 关联需求：AC-14（BR-07, INV-01, INV-07）
- 前提与数据：本地真实 PG 16 + Redis；`0057_viral_content_factory.sql` 与 `0058_lead_assets_viral_ext.sql` 迁移已执行。
- 操作步骤：
  1. 静态检查 `0057`/`0058` SQL 文件与 PG 系统目录（`pg_constraint`、`pg_class.relforcerowsecurity`、`pg_description`、`pg_indexes`）。
  2. 执行 `pnpm check:constraints` 验证 T1–T4、S1–S2 等约束。
  3. 记录测试前本地共享 PG 业务表行数与 Redis Key 集合，运行 931 全量真机集成测试套件后复查 PG 与 Redis。
- 预期结果：
  1. 零 `FOREIGN KEY`/`REFERENCES`；全部新增表（含 `asset_work_contributions`）均开启 `FORCE ROW LEVEL SECURITY`、逻辑外键全建索引、表与业务字段 100% 带中文 `COMMENT`。
  2. `pnpm check:constraints` 退出 0 无新增违规。
  3. 测试结束后 `viral-fixture-cleanup.ts` 彻底清除测试租户、追爆表、932/944/946 关联记录、积分流水及 `ls:{tenantId}:viral:*` Redis Key，本地共享中间件零脏数据残留。
- 验证方式与证据：SQL 查询脚本 + `pnpm check:constraints` + 测试前后快照比对；保留命令退出码与前后差分证据。
- 清理：本用例本身即为清理核验。

### TC-21（真机人工验收）：抖音短视频 & 微信视频号桌面端真实外网发布、风控接管与本地临时文件清零

- 关联需求：AC-08, AC-09（FR-08, CHG-04, UI-03, BR-06, INV-05）
- 前提与数据：真实桌面端 `desktop-agent`（Electron）已登录测试专用抖音账号与微信视频号账号；本地后端与 COS 联通；已生成合规 9:16 竖屏短视频成片（建议先设私密/仅自己可见或测试专用号发布后即时删除）。
- 操作步骤：
  1. 在 `/viral` 选中合规竖屏短视频，分别向抖音短视频（`douyin.video`）与微信视频号（`wechat_channels.video`）发起真实桌面端发布。
  2. 观察 Electron `400×580` 托盘窗口中文任务名（「发布抖音短视频」「发布微信视频号」）与上传进度条；若触发滑块/二次验证（或人工在浏览器模拟暂停），验证 `NEED_HUMAN` 提示（COPY-05）、一键唤起浏览器窗口、完成人工验证后点击继续发布。
  3. 发布完成后核查创作者后台真实作品、`/viral` 回填的真实作品链接与留证截图、932 账号 7 天冷却标记。
  4. 检查桌面端 `os.tmpdir()/lingshu-exec-*` 与 `{userData}/tmp-viral/` 目录文件残留；再模拟一次上传中途强制强杀 Electron 进程后重启，验证启动双清临时目录与未确认终态补报队列。
- 预期结果：
  1. 两大新 Driver 均成功完成真实外网上传与发表，回链与留证截图准确可用，绝不出现重复发帖。
  2. 风控验证暂停与人工接管续跑顺滑，文案准确无技术报错。
  3. 无论发布成功、取消或强杀重启后，本地临时视频目录均 100% 清零无大文件堆积。
- 验证方式与证据：**真机人工验收**；保留抖音/视频号创作者后台发布成功截图、桌面端托盘截图、回链留证与本地临时目录 `ls` 零残留截图。
- 清理：删除测试账号在抖音/视频号发布的测试作品，清理本地 DB/Redis/COS 测试数据。

### TC-22（真机人工验收）：真实创作者后台互动回采、轻量短视频主观观感与管理端企业配额覆写

- 关联需求：AC-05, AC-08, AC-10, FR-15（FR-05, FR-09, FR-15, INV-05, INV-06）
- 前提与数据：承接 TC-21 已发布的测试作品（或测试账号既有真实作品）；平台 5 首免版权 BGM 已上传 COS；测试管理端账号（具 `admin.tenants.manage` 与 `admin.overview.read`）。
- 操作步骤：
  1. **真机互动回采**：在「效果与 ROI」对真实已发作品触发「刷新数据」，观察桌面端 `viral.metrics_collect` 拉取创作者后台真实曝光/播放/点赞/收藏/评论并核对页面数值一致性。
  2. **成片主观观感**：分别在桌面端与移动端真机播放 3 条成片路径（实拍图动态口播、碎毛片一键混剪、真人原片包装）合成的 1080×1920 MP4，人工检验音画同步、TTS 口播停顿自然度、3 款无紫色字幕可读性/防遮挡位置、BGM 音量压低不盖人声、首尾无爆音黑屏。
  3. **管理端运维闭环（FR-15）**：在 `web-admin` 分别对「新开通企业租户」与「存量企业租户」配置 `customEntitlementsOverride.viral`（自定义词/号上限与巡检频次），核查中文 Diff 审计记录与商家端生效配额；在管理端 `/overview` 核查 4 类新 Driver 近 24h 成功率与异常分类展示。
- 预期结果：
  1. 桌面端回采数值与创作者后台真实数据一致。
  2. 3 条成片路径视频音画同步、字幕清晰无紫粉系、人声与 BGM 层次自然，达到中小商家直接外发可用水准。
  3. 管理端新开通与存量企业覆写均正确落库并即时生效，Diff 审计可读，监控概览准确透出 4 类 Driver 指标。
- 验证方式与证据：**真机人工验收**（结合 AI 浏览器核验管理端）；保留创作者后台与 ROI 对比截图、3 条成片样片留档、管理端覆写与监控截图。
- 清理：恢复测试企业租户默认配置，清理测试作品、成片 COS 文件及 DB/Redis 测试数据。

---

## 真机人工验收边界

> 明确划分自动化可验证范围与**不可由自动化/Mock 替代的真机人工验收边界**，避免拿 Mock 结果替代真实外网与主观观感验收。

| 验收域 | 本地自动化 / 真机 PG+Redis / AI 浏览器覆盖范围 | 必须真机人工验收的边界 | 不可自动替代的原因 | 前置条件与必留证据 |
|---|---|---|---|---|
| **真实外网平台发布与风控（AC-08, AC-09, TC-21）** | Driver DOM 契约单测、`pre-submit-check` Fail-Closed、15m/30m 超时与断网 `NEEDS_RECONCILE` WSS 故障注入、临时目录双清自动化测试 | 真实登录态下抖音短视频与微信视频号创作者后台实际上传、真实滑块/短信二次验证人工接管续跑、真实作品回链抓取与防重发 | 外部商业平台存在动态反爬、人机滑块/实名校验与随时改版的真实页面 DOM，严禁且无法由自动化脚本绕过验证码（遵循平台安全与防绕过红线） | 需准备测试专用抖音/视频号实名账号与本机 Electron 客户端；留存发布前后创作者后台截图、作品 URL、桌面端托盘与临时目录清零证据 |
| **真实创作者后台互动回采与对标巡检（AC-02, AC-10, TC-22）** | 固定时钟 24h/72h/7d 衰减窗调度、离线合并、2h 冷却、`UNAVAILABLE` 停采、932/944 冲正真机 PG+Redis 集成测试 | 桌面端指纹浏览器在真实抖音/视频号/小红书后台执行 `viral.metrics_collect` 与 `viral.benchmark_sweep` 的数据提取准确性与低频防风控表现 | 真实创作者后台登录态、页面结构与反爬策略需真实账号环境验证 | 需测试账号下至少 1 条真实可见作品及 1 个公开对标主页；留存后台真实数值与平台入库数值对照截图 |
| **轻量自动成片视听主观质量（AC-05, TC-22）** | `job-worker` FFmpeg 3 路径端到端渲染、`ffprobe` 1080×1920/15–60s/音轨校验、P95 ≤ 45s 压测、TTS 缓存复用与计费断言 | 实拍图 Ken Burns 动效流畅度、碎毛片剪辑节奏、真人原片去静音自然度、977 TTS 语调停顿、3 款字幕排版防遮挡与 BGM 人声混音比例 | `ffprobe` 仅能校验容器与轨元信息，无法替代人类对音画同步、字幕美感与营销可用性的主观判断 | 需 932 真实门店实拍图/碎毛片/真人原片及 COS 上 5 首免版权 BGM 音频到位；留存 3 路径成片样片与人工检视记录 |
| **商业三方付费供应商真机联调边界（FR-01, FR-05）** | 977/945/COS 可插拔适配器契约与 978 聚合计费真机 PG+Redis 集成测试（可用受控 `mock` 供应商测逻辑与账本） | 真实商用 977 TTS/ASR 音色（含容灾降级）、945 `open_web`/`open_media` 真实外网与前 3 秒 AI 钩子生成效果、真实 COS 预签名大文件流式上传下载 | 付费三方 API 的真实网络延迟、音色质量、生成画质与配额限流特性需在真实供应商密钥下抽检确认 | 需配置预发/测试环境有效三方 API Key 与 COS 桶权限；留存真实联调 `traceId`、耗时与成片抽检记录 |

---

## 真实中间件数据隔离与零残留清理方案

1. **真实中间件连接契约**：所有涉及数据库、仓储、缓存、队列、鉴权与后端接口的集成测试，实施与验收阶段必须直连本地真实中间件，严禁使用内存假库或静默跳过：
   - `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`
   - `TEST_RLS_DATABASE_URL`（受 RLS 约束的应用连接串）
   - `TEST_REDIS_URL=redis://localhost:6379/0`
2. **租户级数据隔离规范**：
   - 每个测试套件/用例必须创建唯一隔离的测试租户（如 `tnt_test_931_<runId>`）、门店、用户与测试账号槽位，**严禁使用 `TRUNCATE` 整库清理（门禁 S1）或污染开发演示租户数据**。
   - 所有 931 Redis Key 强制使用 `ls:{tenantId}:viral:*` 前缀，确保清理边界精确无误伤。
3. **自动清理夹具（`packages/db/src/testing/viral-fixture-cleanup.ts`）**：
   - 所有真机集成测试必须在 `afterAll` / `finally` 中调用 `viral-fixture-cleanup.ts`，按依赖逆序彻底删除该测试租户产生的全部数据：
     - **PG 931 表**：`viral_reconcile_audits`、`viral_metrics_sync_baselines`、`viral_metrics_snapshots`、`viral_trial_publish_ledgers`、`viral_asset_reservations`、`viral_publish_items`、`viral_approvals`、`viral_render_jobs`、`viral_audio_tracks`、`viral_drafts`、`viral_tasks`、`viral_genes`、`viral_radar_items`、`viral_monitors`；
     - **PG 关联跨域表**：该测试租户在 932（`asset_work_contributions`、`media_assets` 及引用/冷却）、944（`lead_touchpoints`/归因规则/测试线索）、946（测试例行任务与播报）、935（测试桌面执行记录）、978/977（测试 Hold/计费流水/`model_invocation_logs`）及测试租户/门店/用户本身；
     - **Redis 缓存与队列**：精准扫描删除 `ls:{tenantId}:viral:*`（冷却锁、在途锁、派发锁）及该测试租户的计费/权限缓存 Key，移除测试残留 BullMQ 任务；
     - **COS 与本地临时文件**：删除测试上传的截图、音轨、成片与留证截图对象；校验 `/tmp/lingshu-viral/` 与桌面端 `lingshu-exec-*` / `tmp-viral/` 零残留。
4. **人工验收清理动作**：TC-21/TC-22 真机人工验收结束后，须手动删除抖音/视频号测试账号上的演示作品，并运行测试租户清理脚本或恢复管理端测试配额覆写。

---

## 待确认与补齐事项

1. **平台内置 5 首免版权 BGM 音频资产（RES-04 / R5）**：PRD 与技术设计已锁定 5 首 BGM 清单及 COS 公共路径 `platform/viral/bgm/{id}.mp3`，但**音频文件尚未由运维上传至测试/生产 COS**。实施 T4 前需确认音频文件到位情况（未到位前自动测试需同时覆盖“音频缺失静音降级”与“有效测试音频混音”两类路径）。
2. **932 AI 创意素材库同步进度依赖**：931 的取材、引用、7 天冷却及 `0058` 新增的 `asset_work_contributions` / `syncWorkAttributionContributionInTx` 依赖 `packages/core-domains/src/assets` 与 `media_assets` 表基线；实施 T2 前需核对当前主干 932 代码基线是否与 `TECH_DESIGN.md v1.2` 一致。
3. **开发阶段必补测试清单（T1～T9）**：当前 Feature 931 尚无源码与开发测试，实施阶段必须按本计划「已有测试覆盖」右列补齐全部单测、真机 PG+Redis 集成测试（重点覆盖 `R2-P1-1 ~ R2-P1-5` 5 项复评生效条件）、934 GEO `/growth → /geo` 回归、以及 `pnpm check:constraints` + `web-design-guidelines` 离线逐行审计。
4. **真机人工验收环境与账号准备**：在进入验收阶段前，需提前确认：① 可用的测试专用抖音号与微信视频号（具备视频发布权限且允许发后删帖）；② 本机可运行的 Electron `desktop-agent` 最新构建包；③ 如需验证真实商用 977 TTS/ASR 与 945 `open_media` 联调，需提前确认测试环境供应商 API Key 与额度预算。
5. **既有书签与外部文档 `/growth → /geo` 兼容确认**：`TECH_DESIGN.md §4` 明确站内全量重构 `/growth → /geo`，旧书签由 SPA 兜底引导至工作台；若存在外部投放或运营文档硬编码 `/growth`，需确认是否需要保留短期重定向或同步更新外部链接。
