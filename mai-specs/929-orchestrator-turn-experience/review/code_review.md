# 929: AI 总管家对话体验与审批续跑修复 代码评审报告
## 929 修复后代码复评 · 浏览器验收前

本节覆盖下方旧复审结论。工作区从 fe92312 推进到 a99c780，已检查暂存、未暂存与新增文件。未纳入其他任务的修改。核心文件按 workbench-timeline.ts、WorkbenchMessageFeed.tsx、useWorkbenchController.ts、system-op-confirm-card.tsx、agent-session-snapshot.service.ts、invite-redaction.ts、agent-run.repo.ts 的内容顺序拼接，SHA-256 为 `1bc04b53b80b4c9aeb33443565185e4840a385998813b1de3b32426fbe01532e`。

### 最新截图与修复

- workbench-timeline.ts:23、56 和 WorkbenchMessageFeed.tsx:178 按同轮消息顺序放置正文和卡片。先归并同画布增量，再按审批编号原位替换。旧邀请要求唯一匹配已批准的门店与角色，关联不清时保留原卡。历史坏帧交给共享渲染器处理。组件测试覆盖前置正文、审批、回执、后续正文、单一复制入口、迟到更新与多笔审批。
- system-op-confirm-card.tsx:62、132、150 采用紧凑邀请回执、弱化已处理状态、分列核对明细，保留高风险提示和原有五类动作授权。WorkbenchPage.tsx:168 与 WorkbenchMessageFeed.tsx:179 聚焦实际审批卡并尊重减少动态效果偏好。已核对 V4 语义控件、播报、焦点与换行代码，未做本版视觉验收。
- useWorkbenchController.ts:336–365、467–492、900、1828 防旧响应覆盖、恢复订阅、保护已加载历史与跨会话草稿。sse-stream.test.ts 覆盖连续 200 空响应耗尽重试。失败轮次从持久化状态恢复，复制只取最终正文。
- agent-session-snapshot.service.ts:516、658、1055 校验文档与切片归属、版本和生效期，移除同标题回退与商家端原始工具消息，补内嵌卡片投影。引用采用情况在终态拉取核对。邀请凭证清理覆盖排队、标题和跨帧预览。turn-poller.ts 与 turn-recovery-signals.ts 重新核对执行人、审批人及门店范围。
- agent-run.repo.ts:205–227 按租户和任务核对冻结状态与中断实扣，两个模型管线在失败终态前等待观测写入。PG 用例覆盖多次运行共 15 分、其后冻结、释放及额外实扣 3 分。租约夹具和聊天附件转存门店已修正。

### 验证结果与边界

主审已处理三路独立只读审查反馈。权限审查完结，交互及恢复审查分别返回具体问题后因额度中止，未取得两路最终签核。不能声明 L4 完整通过。

- 本机 PG 和 Redis 显式传参。按各套件最近结果去重，商家工作台及 SSE 63、API 7、Worker 32、shared 154、model-runtime 120、agent-runtime 19、UI 5、KB 20 均通过。KB 使用隔离数据库补齐审核候选链和独立 Redis，共享库路由未变。core-domains 74 通过、1 失败。合计 494 通过、1 失败。
- 930 wecom-resilience-and-billing.pg-redis.integration.test.ts:466 静默到期预期 1 条提醒实际 0，单独重跑仍失败，未改变 930 业务逻辑。pnpm check:constraints 退出 0。API 类型检查尚有 44 项测试错误，商家端 growth/geo-page-helpers.ts:77 尚有 1 项，均在本轮改动文件之外。
- 用户暂停前，仅在临时环境进行了注册和零余额发送等初步检查。隔离进程、数据库及 Redis 已清理。新增卡片的真机排版、双窗口断线恢复、实际模型邀请与知识库业务链路未验收。正式验收前保留原有阶段和路线图。

---

## 2026-12-24 结项后复审 · 修改后重新审查

以下保留修复前的复审记录。对照 d306437 → fb2c3bc（128 个文件）、PRD AC-01～15、context/WALKTHROUGH.md。复审中工作区由并行提交推进到 fe92312，其增量为网关和管理端等 10 个文件，不归入 929。未修改业务、阶段或路线图。L4 主审核对源码与测试，独立只读评审 scope 负责权限与凭证、stream 负责恢复与性能、coverage 负责账本、知识库与测试可信度。未重新执行全套浏览器和真实模型业务验收。

### 阻断项

|级别及归因|触发条件与影响|最小修复与回归|
|---|---|---|
|P0 · F04 共享凭证，旧出口漏改及新增流式缺陷|apps/api/src/modules/agent/agent-session-snapshot.service.ts:95–108、754–761、1165 和 agent.service.ts:559 把排队输入原文返回给共享读者，editable=false 仍保留完整路径。packages/shared/src/invite-redaction.ts:219 在判断保留尾部前先替换，邀请路径分帧后仍输出后段。独立评审用合成数据分别复现。|对快照、队列事件、标题和流式输出共用读者投影。对路径每一切分点及共享用户验证，无完整凭证和后段。|
|P0 · F11 原始资料绕过引用卡，既有消息出口漏改|packages/agent-runtime/src/adapters/builtin-tools.ts:236–246 包含原文和附件，core/session-format.ts:443–452 将工具输出写入消息。agent-session-snapshot.service.ts:685–710、1064–1093 将工具消息下发，仅卡片按资料权限过滤。前端隐藏工具行无法撤回已发送内容。静态证据，未对真实账户读取受限资料。|服务端内部保留溯源，商家 DTO 只投影可见字段。删文档、撤权、跨店共享后在详情、历史和 SSE 完整响应上断言无测试原文及附件。|
|P1 · F01 门店变更，新的执行上下文校验不完整|apps/agent-worker/src/turn-poller.ts:247–257、301–333 改为绑定任务门店，但实时只验账号、工作台权限和门店状态。调店或老板降为他店店长后仍可携原店上下文进入执行。packages/agent-runtime/src/core/turn-recovery-signals.ts:425–438 需同查。未实测实际越权写入。|保留原店，重新核对当前授权范围，失权则终止。覆盖排队期间调店、审批后降权，以及老板合法切店。|
|P1 · F03 快照回退，旧逻辑被新调用放大|apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:343–348、460、546、1209 仅校验会话 ID。审批触发的旧详情 seq 39 若晚于完成事件 50 返回，界面回退，游标仍为 50，后续重放不能修复。|拒绝过期快照，按请求代际及已应用序号合并。人为延迟详情响应验证完成态、回执和权限不倒退。|
|P1 · F03 重连仍失效|同文件:354–356、463–474、741–745 重试耗尽未释放订阅标记，手动重连命中同会话早退。apps/web-merchant/src/api/sse-stream.ts:158–168、200–210 收到 HTTP 200 即重置次数，连续空流无法耗尽重试。|退出时仅释放所属连接，收到有效数据后再复位。测连续 200 空流和网络恢复后点击重连实际产生新请求。|
|P1 · F09 刷新后重试仍丢失|workbench-turn-grouping.ts:256–278 只补 CANCELLED。实际调用分组函数，首条助手消息前失败只得到 user。WorkbenchMessageFeed.tsx:94、176–178 重试依赖临时错误。|从持久化失败状态恢复原轮次和可重试标记，测试中途失败、无助手消息和刷新重试。|
|P1 · F08 结算状态推断错误|packages/db/src/repositories/agent-run.repo.ts:209 以 RUNNING 推断未结算。workbench-turn-grouping.ts:92–100 在前段已扣分、后段仍冻结时给最终费用，已确认零费用停止也显示待核算。|使用可核实的结算状态，覆盖部分实扣加冻结、已解冻零费用、延迟结算。无重复扣款证据。|
|P1 · F11 引用依据及实时状态|agent-session-snapshot.service.ts:516–555 缺切片时仍能返回旧片段，按标题回退混淆同名材料。:723–731 实时分支缺终态正文，刷新后才可能从 CITED 变成 HIT_UNUSED。|按唯一来源、当前版本和有效期校验，缺证据隐藏原文；终态同步采用情况。测试同名、切片移除和命中未采用。|
|P1 · F09/F12 草稿隔离|useWorkbenchController.ts:953–964 在已有会话发送也清空 __new__ 未发送草稿。:1797–1808 重试只比较文本，会清除同文但新增附件的草稿。|只清理来源会话与同版输入。验证新对话留稿→打开旧对话发送→返回，以及重试时新增附件。|

### 其他缺口和已见改善

- F01/F02 正常二店选择、有效期、邀请幂等已有实现和服务级回归。F03 增加审批回执、静默看门狗与恢复补卡。F04 已有按权限复制及普通消息脱敏。F05 计划画布前缀已改且测试通过。F07 零余额文案、F12 单轮聚合和用户企业级偏好、F13 跨店提示、F14 控制条和发送模式均有实现。上述不能替代真人链路复验。
- P2 · F12。WorkbenchMessageFeed.tsx:62–79 仍用步骤数概括完成，workbench-turn-grouping.ts:49–62、178–183 用整轮状态猜测部分步骤，实测复制文本合并前置说明和最终回答。应按业务结果呈现零命中、失败和部分完成，最终正文可单独复制。V4 及离线交互检查见 WorkbenchMessageFeed.tsx:105–118 已有 aria-expanded，workbench-turn-control-bar.tsx:150 已有播报。390px、键盘定位、上滚与长卡片仍需浏览器验证。
- P2 · 规模。agent-sse.gateway.ts:50–52、agent-session.service.ts:364–368 和 agent-session-snapshot.service.ts:1316 对卡片反复加载整租户邀请并聚合申请计数。建议每批按需查询，回归长对话与多窗口查询次数。
- F10/F15、AC-12/13 提示与权限路径有变更，待真实模型重复验证运营意图、同事申请与通用审批、一次确认、无权限费用和既有功能。AC-14/15 已见工具预算、审批、协议测试，不能据此认定全部工具的实际调用和跨端回放已验收。

### 本次测试与交付条件

项目根运行 pnpm check:constraints 退出 0。pnpm --dir 各包 exec vitest run，显式传本机 TEST_DATABASE_URL、TEST_RLS_DATABASE_URL 和 TEST_REDIS_URL。首组按变更选取商家端 44、API 7、Runtime 29、UI 13 均通过。第二组因并行提交改变 HEAD，实际执行五包全套，shared 153、model-runtime 120、core-domains 68 通过，agent-worker 30/32、kb 19/20。总计去重 483 通过、3 失败，失败包退出非零。串行 45 秒复验消除了知识库基础套件首次 5 秒超时。测试清理后已复核 929 与超时知识库测试租户前缀，清除该次超时遗留的单个 Redis 锁。

1. AC-11 · packages/kb/src/services/kb-moderation-routing.pg-redis.integration.test.ts:208 两次失败。当前 PG 的 safety.moderation 为 ACTIVE、fixed，fixed_chain_json 为空，文本 updateChunk 无候选模型。此为当前环境阻塞，未认定为代码分流错误。测试替代外部供应商及计费，需恢复有效候选后再测标准问答、纯图、图文完整入库与检索。
2. apps/agent-worker/src/adapters/pg-delegation-handoff.pg-redis.integration.test.ts:217 报任务执行权已结束。src/system-packs/orchestrator-write-packs.pg-redis.integration.test.ts:297 报原聊天附件不存在或无权访问。单独串行复跑仍失败。未做旧版对照，不归因为 929 新增。
3. 上述 P0/P1 修复后补反例，重跑失败用例，再以双窗口、受限成员、切店、审批和刷新实测。当前结论不支持沿用上轮零阻断表述。

---

## 以下为此前评审记录

> Feature：929 | 评审对象：全量三批（Batch 1 T1～T6 + Batch 2 T7～T9 + Batch 3 FR-12～FR-13 / T10～T11）工作区代码实现 | 有效需求来源：[PRD.md](../spec/PRD.md)（FR-01～FR-15 / AC-01～AC-15）· [TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design_review.md](design_review.md) | 比较基线：`main@d306437` + 当前工作区（Batch 1 二轮 diff SHA-256：`36e4b309990fc4706fb962bcf6beaeb048cb3336e71b0461cffcf16690267359`；Batch 2 二轮闭环 diff SHA-256：`60acc0d52552220b4f16feae5841f31976f2522acdda6c344b61f5b36823db23`；Batch 3 初评 diff SHA-256：`6bc9fc470244552f5226f142a30704704fe13395d53497a185a76dfc9a39cb64`；Batch 3 闭环 diff SHA-256：`2504b73b380c80fb03d9a3e5cc1c350fe62098dbce28201abcec867592523451`） | 评审日期：2026-12-24 | 风险：L4

---

## B3. 第三批（Batch 3：FR-12～FR-13 / T10～T11）及 Feature 929 全量复评结论（2026-12-24 · 全量三批闭环）

- **面向第三批（Batch 3：FR-12～FR-13 / T10～T11）**：**建议合并（Approve；保留提交前剥离工作区非 929 脏改动及真机/浏览器业务验收待验项显式跟踪的常规条件）**。
- **面向 Feature 929 全量交付（Batch 1 + Batch 2 + Batch 3 / FR-01～FR-15）**：**代码级合并就绪（0 未闭环 P0 / 0 未闭环 P1）**。
- **闭环总览**：3 位独立 L4 代码评审者并行完成第三批与全量收口复评，识别出的 **1 项阻断级 P0（`B3-P0-01`：`geo_draft_anchor_page` 降为 `L1_AUTO` 后缺失多店作用域与冻结/跨租户门店校验）**、**1 项阻断级 P1（`B3-P1-01`：`HitlApprovalCard` 收敛态漏传 `convergedTone` 导致驳回/过期/取消显绿勾）** 及 **6 项 P2 建议（`[总管家交互准则]` 前置防截断、`draftAnchorTool` 补 `actionType: 'geo.draft'`、`hitl-approval-card.tsx` `aria-live="polite"`、`workbench-feed-chrome.tsx` `motion-reduce:transition-none`、极限 10 员工 + 64 字门店名预算单测、`db-hitl-gate.test.ts` mock 对齐）** 已**全部即时修复并补齐真机 PG 集成测试与 UI 单测复验全绿**。

### B3.1 L4 独立复评调度与主审裁决

| 职责 | 实际执行者 | 独立结论 | 主审复核与裁决 |
|---|---|---|---|
| FR-12/FR-13 契约与全量 14 个 UI 文件双 UI 门禁终审（`lingshu-ui-ux` + `web-design-guidelines` 离线逐行审计） | 独立 `code-review` #1（`Batch 3 Contract & Dual UI Gate Reviewer`） | 有条件合并（FR-12 0 遗漏；Batch 2 14 项 UI 缺陷 100% 清零；新发现 1 项 P1 `HitlApprovalCard` 收敛态绿勾 + 2 项 P2） | **全部采纳并即时闭合**。已修复 `hitl-approval-card.tsx:222-230, 528` 与 `workbench-feed-chrome.tsx:135`，补齐 `orchestrator-write-cards.test.tsx` `HitlApprovalCard` 4 态收敛断言（5/5 全绿） |
| 提示词多层注入、存量租户覆盖、Prompt Cache 稳定性与 GEO 单层审批安全性 | 独立 `code-review` #2（`Batch 3 Prompt, Routing & GEO Security Reviewer`） | 修改后重新审查（提示词/缓存/无人值守隔离通过；发现 1 项 P0 `geo_draft_anchor_page` 降 `L1_AUTO` 后缺门店作用域与冻结/跨租户校验 + 2 项 P2） | **全部采纳并即时闭合**。在 `geo-anchor.service.ts` `upsertAnchorPage` 补齐非老板跨店/null 403 拦截与同事务 `storeRepository.findById` 404/422 `STORE_FROZEN` 校验；新增真机 PG 集成测试 `geo-anchor-store-isolation.pg.integration.test.ts`（2/2 全绿 + `afterAll` 三表归零断言）；顺手闭合 2 项 P2 |
| 架构复用、3200 字静态自省预算核算、跨包构建产物同步与测试可信度 | 独立 `code-review` #3（`Batch 3 Arch, Budget & Test Credibility Reviewer`） | 有条件合并（0 P0 / 0 P1 / 3 P2；精确核算极限最坏态 `2,116 <= 3,200` 余量 `33.9%`，`packages/*/dist` 全量同步） | **全部采纳并闭合**。已补齐极限 10 位官方员工 `TEMP_HIRE_REQUIRED` + 64 字店名预算测试与 `db-hitl-gate.test.ts` mock 对齐；在 §B3.4 明确登记非 929 脏改动剥离与真机/浏览器待验项 |

### B3.2 第三批缺陷关闭清单（B3-P0-01、B3-P1-01 + P2）

| 编号 | 级别 | 状态 | 修复落点与复验实证 |
|---|---|---|---|
| **B3-P0-01** | **P0（阻断）** | **已关闭** | [`packages/core-domains/src/geo/services/geo-anchor.service.ts:95-134`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/geo/services/geo-anchor.service.ts#L95-L134) 在 `upsertAnchorPage` 入口强制非老板仅能操作 `ctx.storeId`（跨店或 `null` 抛 403），并在主事务内经 `storeRepository.findById` 校验目标门店归属本租户且非 `FROZEN`（404 / 422 `STORE_FROZEN`）；新增真机 PG 集成测试 [`geo-anchor-store-isolation.pg.integration.test.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/geo/services/geo-anchor-store-isolation.pg.integration.test.ts) 2/2 全绿，既有 `geo-sandwich.pg-redis.integration.test.ts` 1/1 全绿 |
| **B3-P1-01** | **P1（阻断）** | **已关闭** | [`packages/ui/src/ai/hitl-approval-card.tsx:212-222`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/hitl-approval-card.tsx#L212-L222) 按 `APPROVED`/`APPROVED_WITH_EDITS` 传 `convergedTone="success"`，其余 `REJECTED`/`EXPIRED`/`CANCELLED` 传 `convergedTone="neutral"`；[`orchestrator-write-cards.test.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/orchestrator-write-cards.test.tsx) 新增 4 态收敛断言 5/5 全绿 |
| **B3-P2-01～05** | **P2** | **已关闭** | `orchestrator-introspection.plugin.ts` 将 `[总管家交互准则]` 移至 `packCatalogLines` 之前；`sys-geo.pack.ts` 为 `draftAnchorTool` 补 `actionType: 'geo.draft'`；`hitl-approval-card.tsx:530` 补 `role="status" aria-live="polite"`；`workbench-feed-chrome.tsx:135` 补 `motion-reduce:transition-none`；`orchestrator-introspection-budget.test.ts` 升级为 10 位官方员工 `TEMP_HIRE_REQUIRED` + 64 字门店名极限预算护栏；`db-hitl-gate.test.ts` 对齐 `trustState` mock 结构 |

### B3.3 第三批及全量终审实测命令汇总（均退出码 `0`）

| 命令（工作目录：仓库根） | 退出码 | 实测结果 |
|---|---|---|
| `pnpm check:constraints` | `0` | **全绿**（SQL: 61, TS: 1745, UI: 689；30/30 门禁单测 + UI 规范校验通过） |
| `pnpm --filter @lingshu/shared --filter @lingshu/ui --filter @lingshu/db --filter @lingshu/web-merchant typecheck` | `0` | **4 包零类型错误** |
| `pnpm --filter @lingshu/api build` | `0` | **生产构建通过** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/geo/services/geo-anchor-store-isolation.pg.integration.test.ts` | `0` | **1/1 文件（2/2 用例，真机 PG 零跳过 + `afterAll` 三表归零断言）全绿** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/geo/geo-sandwich.pg-redis.integration.test.ts` | `0` | **1/1 文件（1/1 用例，真机 PG+Redis 全链路 GEO 回归）全绿** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/agent/` | `0` | **7/7 文件（18/18 用例，含真机 PG+Redis 零跳过）全绿** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/kb test` | `0` | **7/7 文件（含真机 PG+Redis 审核分流）全绿** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/model-runtime test` | `0` | **22/22 文件（120/120 用例）全绿** |
| `pnpm --filter @lingshu/shared test` | `0` | **32/32 文件（153/153 用例）全绿** |
| `pnpm --filter @lingshu/ui test src/ai/orchestrator-write-cards.test.tsx src/ai/kb-citations-card.test.tsx src/ai/workbench-session-controls.test.tsx` | `0` | **3/3 文件（13/13 用例，含 `HitlApprovalCard` 收敛态断言）全绿** |
| `pnpm --filter @lingshu/agent-runtime test src/plugins/orchestrator-introspection.test.ts src/adapters/db-hitl-gate.test.ts` | `0` | **2/2 文件（9/9 用例）全绿** |
| `pnpm --filter @lingshu/agent-worker test src/system-packs/orchestrator-introspection-budget.test.ts src/system-packs/geo-approvals.test.ts src/system-packs/sys-lead.pack.test.ts src/system-packs/open-media.pack.test.ts src/system-packs/open-web.pack.test.ts` | `0` | **5/5 文件（13/13 用例，含极限 17 包 + 10 员工 + 64 字店名预算与 FR-12 契约）全绿** |
| `pnpm --filter @lingshu/web-merchant test src/api/sse-stream.test.ts src/pages/workbench/ src/pages/approvals/approvals.test.tsx src/pages/knowledge/components/MerchantKbLibrary.test.tsx` | `0` | **9/9 文件（65/65 用例，覆盖工作台、审批中心、知识库回归）全绿** |

### B3.4 合并前常规条件与真机/浏览器待验项

1. **提交前剥离非 929 工作区脏改动**：`apps/web-admin/src/pages/llm-gateway/*`（含 2 个未跟踪测试文件）、`apps/api/src/modules/model-gateway/{model-gateway-contract.helpers.ts,model-gateway.pg-redis.integration.test.ts}`、`docs/planning/phase1-sdd-roadmap.md` 不属于 Feature 929，提交前需剥离。
2. **真机/浏览器业务验收待验项（不得以单测替代）**：
   - **AC-12 真机 LLM 端到端**：在真实工作台发送「给二店生成运营邀请，有效期 1 天」验证直出审批卡（不先文字追问）、发送「查一下有没有待处理的团队加入申请」核对 `agent_events` `payload_json->>'toolName'` 仅调用 `sys_team_list_join_requests`、店长/运营实测直接回复 COPY-12；
   - **AC-13 真机既有能力与 390px/键盘走查**：按 `test/TEST_PLAN.md` TC-20 在真实浏览器勾选全部既有能力项与 390px 窄屏/键盘/输入法组合态主路径；
   - 若以编译产物启动 `agent-worker`，需先重新编译 `apps/agent-worker/dist/`。

---

## B2-R2. 第二批（Batch 2：FR-06～FR-10 / T7～T9）二轮复评结论（2026-12-24 · 第二批修复闭环）

- **面向第二批（Batch 2：FR-06～FR-10 / T7～T9）**：**建议合并（Approve；保留提交前剥离工作区非 929 脏改动的常规操作条件）**。
- **闭环总览**：首轮识别的 **全部 8 项阻断级 P1 缺陷（`B2-P1-01`～`B2-P1-08`）、3 项 P2 建议及 14 项 `web-design-guidelines` / `lingshu-ui-ux` 双 UI 门禁缺陷已全部修复闭环**；3 位独立 L4 代码评审者逐行复评，其中评审者 #1 直接给出 Approve（0 P0/P1），评审者 #2 与 #3 在二轮复评中额外发现的 3 项深水边界问题（`kb_citations` 读路径跨批次/异常 Fail-Open、平台共享知识库 `PLATFORM_TENANT_ID` 挂载核验、新增真机集成测试仓储入参签名与 `WorkbenchPage` 能力降级→恢复单测）均已即时补齐并通过全量真机 PG+Redis 集成测试与类型检查复验。
- **面向第一批（Batch 1：T1～T6）**：保持二轮复评结论 **建议合并（Approve）**，未见回退。
- **面向 Feature 929 全量交付（AC-01～AC-15）**：第一批与第二批均已达到合并就绪度；第三批（FR-12～FR-13 / T10～T11）按分批计划尚未进入实施。

### B2-R2.1 L4 独立复评调度与主审裁决

| 职责 | 实际执行者 | 独立结论 | 主审复核与裁决 |
|---|---|---|---|
| 业务契约、UI-01 与双 UI 门禁（`B2-P1-01`、`B2-P1-07`、B2.4 P2、B2.5 逐行审计） | 独立 `code-review` #1（`Batch 2 R2 Contract & UI Audit Re-Reviewer`） | **建议合并（Approve，0 P0 / 0 P1）** | **采纳并闭合**。全部 UI 语义与可访问性审计点全绿 |
| 状态一致性、上下文隔离与权限恢复（`B2-P1-02`～`B2-P1-06`） | 独立 `code-review` #2（`Batch 2 R2 State & Isolation Re-Reviewer`） | B2-P1-02/03/05/06 闭合；指出 B2-P1-04 平台共享库误杀与跨批次 Fail-Open（2 P1） | **采纳并即时闭合**。已补齐 `projectKbCitationsSurfaceForReader` Fail-Closed、SSE 跨分页回扫 `tool/result`、`PLATFORM_TENANT_ID` 挂载核验，并顺手采纳 P2（`flushDeltas` `nextTurnId \|\| prev?.turnId`、`pendingCrossStoreOpen` 清理） |
| 架构复用、批量 I/O、多租户隔离与测试可信度（`B2-P1-08`） | 独立 `code-review` #3（`Batch 2 R2 Arch & Test Credibility Re-Reviewer`） | 批量查询与隔离达标；指出 Fail-Open、新增真机测试仓储入参类型失配与 `WorkbenchPage` B2-P1-01 单测缺口 | **采纳并即时闭合**。已补齐全部仓储必填入参、拆出嵌套事务、补测实时 SSE 跨分页 `kb_citations` 权限拦截、`afterAll` 4 表 + 双租户 Redis 归零断言，以及 `WorkbenchPage` 能力受限→恢复集成单测 |

### B2-R2.2 第二批缺陷关闭清单（B2-P1-01～B2-P1-08 + P2 + 双 UI 门禁）

| 编号 | 状态 | 修复落点与复验实证 |
|---|---|---|
| **B2-P1-01** | **已关闭** | `WorkbenchPage.tsx:221-228, 474-484, 536-541` 改为纯派生 `effectiveThinkingMode` / `effectiveWebSearchMode`，`useWorkbenchController.ts:212-235` 为 `updateDraft` 补 `persistPrefs?: boolean`；`workbench.test.tsx` `WorkbenchPage` 级“能力受限→恢复”单测全绿 |
| **B2-P1-02** | **已关闭** | `useWorkbenchController.ts:696-749` 先校验跨店再 `stopSse` 与切换 `activeSessionIdRef`（含 `selectRequestIdRef` 防乱序），`WorkbenchPage.tsx:212-224, 734-741` 以 `pendingCrossStoreOpen` 等待切店生效后打开；`workbench.test.tsx` 覆盖「返回」不断流与切店打开 |
| **B2-P1-03** | **已关闭** | `useWorkbenchController.ts:369-400, 455-465` 在 `subscribeSession` 缓存 `pendingTurnId` 并在 `flushDeltas` 透传 `nextTurnId \|\| prev?.turnId \|\| ''`；`workbench-batch2.test.tsx` 断言同轮流式 + A2UI DOM 仅 1 管家头像 |
| **B2-P1-04** | **已关闭** | `builtin-tools.ts:174-240` 用 `executionId` 隔离 `surfaceId`/`citationKey` 并截断标题 ≤ 200 字；`kb-document.repository.ts:747-814` 新增批量 `findCitationAccessStates`；`agent-session-snapshot.service.ts` 在快照与实时 SSE 均按读者门店权限/文档软删/过期重投影（含 `PLATFORM_TENANT_ID` 挂载核验、缺映射/异常 Fail-Closed、SSE 跨分页回扫）、同轮合并去重及 `HIT_UNUSED` 区分；`workbench-sse-reducer.ts` 同步同轮合并去重；真机 PG+Redis 集成测试全绿 |
| **B2-P1-05** | **已关闭** | `packages/shared/src/agent.ts` / `agent-durable.ts` 补 `turnCreditSettling` / `consumedCredits` / `creditSettling`；`agent-run.repo.ts:199-235` 新增 `summarizeCreditsByTurnIds`；`agent-session-snapshot.service.ts` 快照与实时 `turn.state` 统一透传权威费用与结算态；`workbench-turn-grouping.ts` 补「费用结算中…」、权威 `0` 不被 fallback 覆盖、0 助手消息 `CANCELLED` 补 COPY-09 |
| **B2-P1-06** | **已关闭** | `useWorkbenchController.ts` `sendMessage` 全分支返回 `Promise<boolean>`，`retryLast` 仅返回 `true` 时清理同版草稿；`draftsRef` / `lastSubmittedRef` 全面改用 `makeScopedMemoryKey`；`workbench-submit-snapshot.ts` 按 `tenantId:userId:storeId` 隔离 |
| **B2-P1-07** | **已关闭** | `WorkbenchMessageFeed.tsx:86-123, 165-169` 过程展开移除 `<AiReasoningBlock>` 原始推理文本并补 `tabIndex={-1}`；`WorkbenchPage.tsx:174-186, 496` 改为当前会话未收敛审批数 `sessionPendingApprovalCount`；`a2ui-business-cards.tsx:100-114` `TempHireConfirmCard` 按 `status` 传 `convergedTone` |
| **B2-P1-08** | **已关闭** | 新增真机 PG+Redis 集成测试 `session-turn-credits-kb-citations.pg-redis.integration.test.ts`（覆盖 AC-06/07/10 含实时 SSE 与 4 表归零断言）、补齐 `runtime-hardening.test.ts` AC-10 用例、`workbench-batch2.test.tsx` 与 `workbench.test.tsx` 控制器/页面测试 |
| **B2.4 P2 + B2.5 双 UI 门禁** | **已关闭** | 全部 3 项 P2 与 14 项 `web-design-guidelines` 逐行审计缺陷清零（`min-w-0`、`role="progressbar"`、`autoComplete="off"`、`aria-hidden`、异步剪贴板与 timer 卸载清理、`aria-live="polite"`、`Intl.DateTimeFormat`、`motion-reduce:transition-none`、`aria-activedescendant`、`formatBeijingDateTime`、`overscroll-contain`、文案统一「补充当前任务」与 390px `flex-wrap`） |

### B2-R2.3 二轮复评实测命令汇总（均退出码 `0`）

| 命令（工作目录：仓库根） | 退出码 | 实测结果 |
|---|---|---|
| `pnpm check:constraints` | `0` | **全绿**（SQL: 61, TS: 1744, UI: 689；30/30 门禁单测 + UI 规范校验通过） |
| `pnpm --filter @lingshu/shared --filter @lingshu/ui --filter @lingshu/db --filter @lingshu/web-merchant typecheck` | `0` | **4 包零类型错误** |
| `pnpm --filter @lingshu/api build` | `0` | **生产构建通过** |
| `pnpm --filter @lingshu/shared test` | `0` | **32/32 文件（153/153 用例）全绿** |
| `pnpm --filter @lingshu/ui test src/ai/kb-citations-card.test.tsx src/ai/workbench-session-controls.test.tsx` | `0` | **2/2 文件（8/8 用例）全绿** |
| `pnpm --filter @lingshu/agent-runtime test src/core/runtime-hardening.test.ts src/adapters/plan-board-tools.test.ts src/adapters/db-hitl-gate.test.ts src/core/turn-recovery.test.ts` | `0` | **4/4 文件（22/22 用例）全绿** |
| `pnpm --filter @lingshu/web-merchant test src/api/sse-stream.test.ts src/pages/workbench/workbench-sse-reducer.test.ts src/pages/workbench/workbench.test.tsx src/pages/workbench/workbench-batch2.test.tsx src/pages/workbench/workbench-submit-snapshot.test.ts` | `0` | **5/5 文件（48/48 用例）全绿** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/agent/` | `0` | **7/7 文件（18/18 用例，含真机 PG+Redis 零跳过与 `afterAll` 4 表归零断言）全绿** |

---

## B2. 第二批（Batch 2：FR-06～FR-10 / T7～T9）首轮代码评审结论（2026-12-24 · 历史存档）

- **面向第二批（Batch 2：FR-06～FR-10 / T7～T9）**：**修改后重新审查（Request Changes）**。
  - **肯定项**：
    - `turnId` 后端主链路（`agent-event.repo.ts`、`session-format.ts`、`agent-session-snapshot.service.ts` 的 `message.committed` 与 `a2ui.surface` 3 条分支统一 `{ message, turnId }` 信封、实时 `hitl-suspended` 重算 `canDecide`）与 Batch 1 脱敏投影无冲突、无回退；
    - `sumConsumedCreditsByTurnIds` 强制 `tenantId` 隔离、命中 `idx_agent_runs_tenant_turn` 索引（`0022_durable_agent_runtime_core.sql:32`）且并入主事务 `Promise.all`，无 N+1 或新增事务回退；
    - `kb_citations` Schema（`.strict()`）、`kb_citation_snippet` `INSPECT_NAV` 动作、画廊 `registry.ts` 登记、全量工具中文标签、`pnpm check:constraints`（30/30 门禁单测 + UI 规范校验）与相关类型检查/单测均全绿。
  - **阻断原因**：经 3 位独立 L4 评审者并行审查与主审逐行核实，存在 **8 项阻断级 P1 缺陷**（含能力契约临时不可用永久篡改 `localStorage` 偏好、跨店历史「切换门店并打开」闭包竞态与「返回」断流、预览轨丢 `turnId` 导致续跑闪现双头像、`kb_citations` 静态固化原文缺读者权限/删文重校验且同轮多次检索覆盖、实时与刷新费用口径不一致且缺「费用结算中…」与 0 消息停止 COPY-09、`retryLast` 重试失败误清草稿与 `lastSubmit` 跨主体未隔离、过程展开仍露原始推理/控制条待确认计数混用全局数/焦点跳转缺 `tabIndex={-1}`/`TempHireConfirmCard` 驳回绿勾，以及 AC-06～AC-10 后端真机 PG 与核心用户旅程测试缺口）。
- **面向第一批（Batch 1：T1～T6）**：保持二轮复评结论 **建议合并（Approve）**，未见回退。
- **面向 Feature 929 全量交付（AC-01～AC-15）**：**尚未完工**（第三批 FR-12～FR-13 / T10～T11 尚未实施；工作区仍混有非 929 脏改动，提交前需剥离）。

### B2.1 L4 独立评审调度与主审裁决

| 职责 | 实际执行者 | 独立结论 | 主审复核与裁决 |
|---|---|---|---|
| 业务契约、UI-01 交互矩阵与双 UI 门禁（FR-06～FR-10、`lingshu-ui-ux` + `web-design-guidelines` 离线逐行审计） | 独立 `code-review` #1（`Batch 2 Contract & UI Audit Reviewer`） | 修改后重新审查（1 P0 + 5 P1 + 4 P2） | **采纳并裁决级别**：核实全部 6 项核心发现命中源码；其中「能力契约临时不可用覆写 `localStorage` 偏好」#1 定 P0、#2 定 P2，主审裁决为 **P1（阻断）**（破坏 FR-09/AC-09 持久契约，但不涉资金/越权，归入 B2-P1-01 阻断修复） |
| 状态一致性、上下文隔离、权限与异常恢复（`turnId` 全链路、D6/D7/D15、跨店 COPY-14、`kb_citations` 隐私、费用状态机） | 独立 `code-review` #2（`Batch 2 State & Isolation Reviewer`） | 修改后重新审查（5 P1 + 1 P2） | **全部采纳**。主审核实 `onPreviewEvent` 丢 `turnId`、`selectSession` 先 `stopSse` 再判跨店、`workbench-submit-snapshot.ts` 未按主体隔离、0 助手消息停止缺 COPY-09 均为源码级实证缺陷 |
| 架构复用、性能与批量 I/O、代码质量与测试可信度（`agent_runs` 聚合、契约收口、AC-06～AC-10 缺口） | 独立 `code-review` #3（`Batch 2 Arch & Test Reviewer`） | 修改后重新审查（3 P1 + 1 P2 + 测试缺口） | **采纳缺陷并核销索引疑虑**。主审核实 `0022_durable_agent_runtime_core.sql:32` 已存在 `idx_agent_runs_tenant_turn`；其余 3 项 P1、1 项 P2 及 AC-06～AC-10 测试缺口全部实证成立 |

### B2.2 本轮实测命令与门禁启发式核对

| 命令（工作目录：仓库根） | 退出码 | 实测结果 |
|---|---|---|
| `pnpm check:constraints` | `0` | **全绿**（SQL: 61, TS: 1743, UI: 689；30/30 门禁单测 + UI 规范校验通过）。新增启发式 `[R1]`：`workbench-storage.ts:75, 101`（隐私模式/配额满静默降级，可接受）、`workbench-feed-chrome.tsx:189`（复制剪贴板 `.catch(() => {})`，建议改为失败不置 `已复制`） |
| `pnpm --filter @lingshu/shared --filter @lingshu/ui --filter @lingshu/db --filter @lingshu/web-merchant typecheck` | `0` | **4 包零类型错误** |
| `pnpm --filter @lingshu/api build` | `0` | **生产构建通过** |
| `pnpm --filter @lingshu/shared test` | `0` | **32/32 文件（153/153 用例）全绿** |
| `pnpm --filter @lingshu/ui test src/ai/kb-citations-card.test.tsx src/ai/workbench-session-controls.test.tsx` | `0` | **2/2 文件（8/8 用例）全绿** |
| `pnpm --filter @lingshu/web-merchant test src/api/sse-stream.test.ts src/pages/workbench/workbench-sse-reducer.test.ts src/pages/workbench/workbench.test.tsx src/pages/workbench/workbench-batch2.test.tsx` | `0` | **4/4 文件（37/37 用例）全绿** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/agent/` | `0` | **6/6 文件（16/16 用例，含真机 PG+Redis）全绿** |
| `pnpm --filter @lingshu/agent-runtime test src/core/runtime-hardening.test.ts src/adapters/plan-board-tools.test.ts src/adapters/db-hitl-gate.test.ts src/core/turn-recovery.test.ts` | `0` | **4/4 文件（21/21 用例）全绿** |

### B2.3 关键发现（P1 阻断与 P2 建议）

#### [B2-P1-01 · 阻断] 能力契约临时不可用时 `useEffect` 经 `updateDraft` 永久覆写 `localStorage` 持久化偏好（FR-09 / AC-09）
- **位置**：[`apps/web-merchant/src/pages/WorkbenchPage.tsx:208-221`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L208-L221)、[`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:232-238`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L232-L238)
- **触发条件与机制**：用户已开启深度思考（`DEEP`）或联网（`ON`），当 `agentCapabilities` 临时返回 `webSearch.enabled === false` 或 `thinkingControl === 'HIDDEN' | 'LOCKED_ON'` 时，两个 `useEffect` 直接调用 `ctrl.updateDraft(...)`，触发 `writeWorkbenchPrefs` 永久改写 `localStorage`；能力恢复后原偏好丢失。
- **最小修复与复验**：能力限制仅在渲染与发送请求时派生有效值（或给 `updateDraft` 增加 `{ persistPrefs?: boolean }` 且此处传 `false`），不覆写 `localStorage` 原始偏好；补单测覆盖“能力受限→恢复”后偏好仍保持。

#### [B2-P1-02 · 阻断] 跨店历史「切换门店并打开」闭包捕获旧 `currentStoreId` 导致无法打开，且「返回」破坏原会话 SSE（FR-08 / AC-08 / COPY-14）
- **位置**：[`apps/web-merchant/src/pages/WorkbenchPage.tsx:715-734`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L715-L734)、[`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:680-725`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L680-L725)
- **触发条件与机制**：① 点击「切换门店并打开」同步调用 `setCurrentStoreId(targetStoreId)` 与 `ctrl.selectSession(targetSessionId)`，后者闭包内 `currentStoreId` 仍为旧门店，`detail.storeId !== currentStoreId` 再次命中并重新弹出 `crossStoreNotice` 阻断打开；② `selectSession` 在判跨店前即执行 `stopSse()` 并改写 `activeSessionIdRef.current`，用户点「返回」后原门店会话 SSE 永久断开。
- **最小修复与复验**：`selectSession` 先校验跨店再 `stopSse()` 与切 `activeSessionIdRef`；「切换门店并打开」写入待打开 `{ sessionId, targetStoreId }`，待 `useEffect` 观测到 `currentStoreId === targetStoreId` 后再调 `ctrl.selectSession`。补单测覆盖切店打开与返回保活。

#### [B2-P1-03 · 阻断] 预览轨 `text.delta`/`thinking.delta` 丢弃 `payload.turnId`，续跑或 A2UI 先到时同轮闪现双管家头像（FR-06 / AC-06）
- **位置**：[`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:375-391, 448-455`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L375-L391)、[`apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx:246-252, 346`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx#L246-L252)
- **触发条件与机制**：`onPreviewEvent` 提取了 `turnId` 但未传给 `flushDeltas`，`flushDeltas` 写死 `turnId: prev?.turnId ?? ''`。当审批恢复或 A2UI 先到达且 `streaming` 曾被置空后，首条 `text.delta` 到达时 `streaming.turnId === ''`，`streamingMergedIntoTurnId` 返回 `null`，独立渲染第二个 `<WorkbenchAssistantTurn>`。
- **最小修复与复验**：在 `subscribeSession` 中缓存 `pendingTurnId`，`flushDeltas` 写入 `prev?.turnId || nextTurnId` 并在 `clearPreviewBuffers` 清零；补单测断言“A2UI 先到 + 同轮 `text.delta`”DOM 仅 1 个管家头像。

#### [B2-P1-04 · 阻断] `kb_citations` 原文静态固化进 WAL 缺读者权限与文档删除/过期重校验，且同轮多次 `kb_search` 互相覆盖、缺 `HIT_UNUSED` 区分（FR-10 / AC-10）
- **位置**：[`packages/agent-runtime/src/adapters/builtin-tools.ts:160, 186-225`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/builtin-tools.ts#L160-L225)、[`apps/api/src/modules/agent/agent-session-snapshot.service.ts:670-710`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-session-snapshot.service.ts#L670-L710)、[`apps/web-merchant/src/pages/WorkbenchPage.tsx:419-437`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L419-L437)
- **触发条件与机制**：① `snippet` 静态写入 WAL 后，读路径未对 `kb_citations` 按当前读者权限与文档/切片存活状态重投影（`excerptUnavailableReason` 全仓从未赋值），共享无权成员或删文后仍可在居中 Modal 读到原文；② 同轮第二次 `kb_search` 复用固定 `surfaceId = sfc_kbc_${safeKey}` 整卡覆盖前次有效命中；③ 全仓仅发射 `CITED` / `ZERO_HIT` / `SEARCH_ERROR`，未区分 `HIT_UNUSED`。
- **最小修复与复验**：服务端读路径（或点击「查看片段」走受权只读接口）按当前读者权限与文档存活重校验，无权/已删/过期时清空 `snippet` 并填 `excerptUnavailableReason`（绝不向卡片 props 暴露 `documentId`/`chunkId`）；同轮多次 `kb_search` 累积合并去重；补齐真机跨店共享无权与删文拦截测试。

#### [B2-P1-05 · 阻断] 费用状态机实时态与刷新态口径不一致、缺失「费用结算中…」态，且 0 助手消息停止时无 COPY-09（FR-07 / AC-07）
- **位置**：[`apps/web-merchant/src/pages/workbench/workbench-turn-grouping.ts:62-110`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/workbench-turn-grouping.ts#L62-L110)、[`apps/api/src/modules/agent/agent-session-snapshot.service.ts:421-443, 624-627`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-session-snapshot.service.ts#L421-L443)
- **触发条件与机制**：① 实时 SSE `message.committed` / `turn.state(COMPLETED)` 不携带权威 `turnConsumedCredits`，含工具扣费/检索扣费时实时与刷新数值跳变；② `resolveTurnCreditSummaryText` 完全缺失「费用结算中…」分支，且 `turnConsumedCredits === 0` 会被 `fallbackUsagePoints` 反向覆盖；③ 首条助手消息落盘前点击「停止」，`groupMessagesIntoTurns` 不产出 `assistant_turn`，界面无停止状态也无 COPY-09。
- **最小修复与复验**：`turn/state_changed` 终态与快照统一透传权威 `consumedCredits` 与结算/未释冻结状态，区分「本轮消耗 N 积分」「费用结算中…」「已停止，费用待核算」；对无助手消息的 `CANCELLED` 轮次补充展示 COPY-09。

#### [B2-P1-06 · 阻断] `retryLast` 重试失败误清草稿 + `draftsRef` 裸 key 写入 + `lastSubmit` 跨主体未隔离（FR-08 / FR-09 / AC-08 / AC-09 / D6）
- **位置**：[`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:1798-1816`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L1798-L1816)、[`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:307`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L307)、[`apps/web-merchant/src/pages/workbench/workbench-submit-snapshot.ts:26-28`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/workbench-submit-snapshot.ts#L26-L28)
- **触发条件与机制**：① `sendMessage` 内部 `catch` 吞错恒 resolve，`retryLast` 的 `.then(() => clearMatchingDraft(...))` 在重试再次失败时仍清空用户刚恢复的草稿；② `sendMessage` 非 402 失败分支与职业档案异步预填技能写裸 key 且漏调 `writeWorkbenchDraftText`（后者还会把偏好重置为 `AUTO`）；③ `ls.workbench.lastSubmit:__new__` 未纳入 `tenantId:userId:storeId`，同标签页换账号/切店可能读取旧主体快照。
- **最小修复与复验**：`sendMessage` 返回 `Promise<boolean>`，`retryLast` 仅返回 `true` 时清理同版草稿；统一改用 `makeScopedMemoryKey` / `readScopedDraft` / `writeWorkbenchDraftText`；`workbench-submit-snapshot.ts` 键名纳入 `tenantId:userId:storeId`。

#### [B2-P1-07 · 阻断] 展开过程暴露原始推理文本、控制条待确认计数混用全局数且焦点跳转失效、`TempHireConfirmCard` 驳回显绿勾（FR-06 / FR-08 / UI-01）
- **位置**：[`apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx:120-128, 177`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx#L120-L128)、[`apps/web-merchant/src/pages/WorkbenchPage.tsx:166-171, 557`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L166-L171)、[`packages/ui/src/ai/a2ui-business-cards.tsx:101-110`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/a2ui-business-cards.tsx#L101-L110)
- **触发条件与机制**：① `TurnProcessDisclosure` 展开后仍渲染 `<AiReasoningBlock>` 原始推理文本，违反 FR-06/AC-06「不展示原始推理」；② `WorkbenchTurnControlBar` 接收全租户 `pendingApprovalCount` 而非当前会话未收敛审批数，且 `[data-pending-approval="true"]` 缺少 `tabIndex={-1}` 导致 `el.focus()` 静默失效；③ `TempHireConfirmCard` 驳回/取消态未传 `convergedTone="neutral"`，仍显示绿勾。
- **最小修复与复验**：过程展开区仅展示业务事实步骤轨；控制条传当前会话未收敛审批卡数并补 `tabIndex={-1}`；`TempHireConfirmCard` 按 `status` 传 `convergedTone`。

#### [B2-P1-08 · 阻断] 第二批 L4 真机 PG 集成测试与核心用户旅程测试缺口（AC-06～AC-10）
- **缺口清单**（对照 `TECH_DESIGN.md`《测试缺口》）：
  1. **AC-06 / AC-07 后端真机 PG 集成测试缺失**：需补真机 PG 测试覆盖 `buildSessionSnapshot` / `listSessionHistoryPage` / `loadCommittedFramesAfterSeq`（含 `a2ui/surface`、`hitl-suspended`、`auth-suspended` 3 分支）透传 `turnId`，以及 `sumConsumedCreditsByTurnIds` 与真实 `agent_runs.consumed_credits` 账本对齐与跨租户隔离，`afterAll` 零残留。
  2. **AC-08 / AC-09 控制器与交互测试缺失**：需补测试覆盖重试失败保留草稿/成功清同版草稿、跨店 COPY-14 切店打开与返回保活、能力受限→恢复不覆写 `localStorage` 偏好、换账号/企业隔离偏好与 `lastSubmit`。
  3. **AC-10 协议与权限测试缺失**：`runtime-hardening.test.ts` 补 `validateA2UIMessage(..., { allowServerBusinessCatalog: true })`、同轮多次 `kb_search` 不覆盖、超 200 字标题；补真机共享无权/删文拦截原文测试。

#### B2.4 非阻断建议（P2）
1. `packages/agent-runtime/src/adapters/builtin-tools.ts:192`：`documentTitle` 截断至 `.slice(0, 200)` 避免超长文件名撞 `KbCitationItemSchema`。
2. `packages/ui/src/ai/kb-citations-card.tsx:83-91`：`status === 'CITED'` 且 `items` 为空时徽章落入 `'未采用'`，建议兜底文案一致。
3. `apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:550, 582`：Tooltip 残留「插入纠偏模式」，统一为「补充当前任务」；390px 窄屏优化发送模式胶囊排布。

### B2.5 第二批双 UI 门禁审计清单（lingshu-ai）

- **`lingshu-ui-ux` 复核**：零紫色、业务层零原生控件、U4 仅布局类、零抽屉（居中 Modal）、U5 画廊登记均通过；存在 2 处视觉/文案缺陷（`TempHireConfirmCard` 驳回绿勾见 **B2-P1-07**、`WorkbenchComposer.tsx:550, 582`「插入纠偏模式」见 P2）。
- **`web-design-guidelines` 离线逐行审计（Batch 2 变更文件）**：

```text
## packages/ui/src/ai/kb-citations-card.tsx
packages/ui/src/ai/kb-citations-card.tsx:100 - querySummary span in flex header lacks min-w-0
packages/ui/src/ai/kb-citations-card.tsx:120 - inner flex row wrapping documentTitle lacks min-w-0

## packages/ui/src/ai/a2ui-business-cards.tsx
packages/ui/src/ai/a2ui-business-cards.tsx:101 - TempHireConfirmCard missing convergedTone="neutral" for REJECTED/CANCELLED (B2-P1-07)
packages/ui/src/ai/a2ui-business-cards.tsx:271 - credit progress bar uses role="img" instead of role="progressbar"

## packages/ui/src/ai/ai-chat.tsx
packages/ui/src/ai/ai-chat.tsx:268 - non-auth textarea missing autoComplete="off"

## packages/ui/src/ai/workbench-feed-chrome.tsx
packages/ui/src/ai/workbench-feed-chrome.tsx:97 - Unicode arrows (↑/↓) missing aria-hidden="true"
packages/ui/src/ai/workbench-feed-chrome.tsx:108 - optimistic setCopied(true) without awaiting writeText; timer not cleaned up; missing aria-live="polite"
packages/ui/src/ai/workbench-feed-chrome.tsx:191 - optimistic setCopied(true) without awaiting writeText; timer not cleaned up; missing aria-live="polite"

## packages/ui/src/ai/workbench-turn-control-bar.tsx
packages/ui/src/ai/workbench-turn-control-bar.tsx:23 - formatTimerDeadline hardcodes HH:MM instead of Intl.DateTimeFormat
packages/ui/src/ai/workbench-turn-control-bar.tsx:148 - transition-colors missing motion-reduce:transition-none

## apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx
apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:516 - slash menu options lack aria-activedescendant linkage
apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:550 - tooltip copy "插入纠偏模式" → "补充当前任务"
apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:582 - tooltip copy "插入纠偏模式" → "补充当前任务"

## apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx
apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx:177 - [data-pending-approval="true"] focus target missing tabIndex={-1} (B2-P1-07)

## apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx
apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx:175 - Date#toLocaleString('zh-CN') → Intl.DateTimeFormat / formatBeijingDateTime
apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx:203 - Date#toLocaleString('zh-CN') → Intl.DateTimeFormat / formatBeijingDateTime

## apps/web-merchant/src/pages/WorkbenchPage.tsx
apps/web-merchant/src/pages/WorkbenchPage.tsx:888 - scrollable excerpt container missing overscroll-contain
```

---

## 0. 第一批（Batch 1）第二轮复评结论（2026-12-24 · 第一批修复闭环）

- **面向第一批（Batch 1：FR-01～FR-05、FR-11、FR-14、FR-15 / T1～T6）**：**建议合并（Approve；仅保留提交前剥离工作区非 929 脏改动的常规操作条件）**。
- **闭环总览**：首轮识别的 **1 项 P0（`P0-01`）与 11 项 P1（`P1-01`～`P1-11`）以及 3 项 UI a11y 缺陷、`sys-wecom.pack.ts:196` 类型报错已全部修复闭环**；3 位独立 L4 代码评审者逐行复核确认无残留 P0/P1（独立评审者 #3 在复评中发现的 `P1-08` `renewHold` 返回 `{ renewed: false }` 漏判已即时补齐并加测复验通过）。
- **面向 Feature 929 全量交付（AC-01～AC-15）**：第一批已达到合并就绪度；第二批（FR-06～FR-10 / T7～T9）与第三批（FR-12～FR-13 / T10～T11）按分批计划尚未进入本批实施。

### 二轮 L4 独立复评调度与裁决

| 职责 | 实际执行者 | 独立结论 | 主审复核与裁决 |
|---|---|---|---|
| 契约、UI 双门禁与 12 卡/17 包回归（`P1-09`～`P1-11`、UI a11y、§6 单测） | 独立 `code-review` #1（`Contract & Regression Re-Reviewer`） | 全部闭合 / 有条件合并（待全量实跑确认） | **采纳并闭合**。主审已实跑全部 4 份单测及 `pnpm check:constraints` 全绿 |
| 隔离、恢复、脱敏与并发幂等（`P1-04`～`P1-07`、AC-01～04/14 真机测试） | 独立 `code-review` #2（`Isolation & Recovery Re-Reviewer`） | 建议合并（Approve） | **采纳并闭合**。`orchestrator-hitl-invite-isolation.pg-redis.integration.test.ts` 真机 PG+Redis 3/3 全绿且 `afterAll` 零残留 |
| 架构复用、性能、审核 Fail-Close 与测试可信度（`P0-01`、`P1-01`～`P1-03`、`P1-08`） | 独立 `code-review` #3（`Architecture & Test Credibility Re-Reviewer`） | 有条件合并（补齐 `renewHold` `{ renewed: false }` 后通过） | **采纳并即时闭合**。已补齐 `kb-management.service.ts:1006-1024` `.then((res) => { if (!res.renewed) ... })` 与对应单测，并将集成测试查询收口为 `withPlatformAdminTransaction`，复跑 `@lingshu/kb` 7/7 全绿 |

### 首轮缺陷关闭清单（P0-01 & P1-01～P1-11）

| 编号 | 状态 | 修复落点与复验实证 |
|---|---|---|
| **P0-01** | **已关闭** | 补齐全部 §6 防复发单测（`invite-redaction.test.ts` 全 12 卡 + >256 截断 + `formatBeijingDateTime`、`workbench-sse-reducer.test.ts` 全 12 卡 + `RECEIPT` 保护 + `QUEUED` 清 `WAITING`、`agent-session-snapshot.test.ts` 全 12 卡 `mergeReplayCardStates` + 双轨防串文、`db-hitl-gate.test.ts` 14 工具/跨店/事务外、`orchestrator-introspection-budget.test.ts` 真实 17 包、`moderation.test.ts` 端到端路由/Fail-Close、`kb-ingest.pipeline.test.ts` 2000/2001/Emoji/`IMAGE_DESC`/429/Hold 心跳、`turn-recovery.test.ts` P1-04）与 2 份真机 PG+Redis 集成测试（`orchestrator-hitl-invite-isolation.pg-redis.integration.test.ts`、`kb-moderation-routing.pg-redis.integration.test.ts`，本地 PG `safety.moderation.fixed_chain_json` 已补齐 `mod.qianwen.text_img_security_check`，零跳过，`afterAll` 零残留清理） |
| **P1-01** | **已关闭** | `packages/agent-runtime/src/adapters/db-hitl-gate.ts:255-299` 将 `approvalId`、只读 `customBuilder` 与 `resolveHitlStoreId` 移至 `withTenantTransaction` 之外；`db-hitl-gate.test.ts` 2/2 通过 |
| **P1-02** | **已关闭** | `apps/api/src/modules/agent/agent-session-snapshot.service.ts:565-570, 825-877` 合并 `projectWindowMessages` 的 `team_invites` 查询进主事务，且 `loadCommittedFramesAfterSeq` 纯控制帧批次整体跳过 `team_invites`；真机集成测试 `spy` 断言 0 次调用 |
| **P1-03** | **已关闭** | `packages/model-runtime/src/capabilities/moderation.ts:112-128` 候选过滤内对 `resolveCandidateModalities` 加 `try/catch` + `logger.warn` 跳过坏候选；`moderation.test.ts` 6/6 通过 |
| **P1-04** | **已关闭** | `packages/agent-runtime/src/core/turn-recovery.ts:138-145, 323-339, 569-576` 向 `recoverDispatchedToolCall` 透传 `persistedSurfaceIds` 并幂等补发 `emittedA2uiCards`；`turn-recovery.test.ts` 8/8 通过 |
| **P1-05** | **已关闭** | `apps/api/src/modules/agent/agent-sse.gateway.ts:53-59, 116-123, 154-169, 216, 244` 拆分为独立 `textPreviewRedactor` / `thinkingPreviewRedactor` 并在 `message.committed` / `turn.state` / 关流时清空尾巴 |
| **P1-06** | **已关闭** | `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:363-368, 1343-1402` `onReconnected` 刷新恢复合法读者入口；`team.copy_invite_link` 仅在 401/403/404 时执行 `stripOnAuthFailure`（含 `streaming.a2uiSurfaces`） |
| **P1-07** | **已关闭** | `packages/kb/src/services/kb-ingest.pipeline.ts:579-582` 审核主循环首行增加 `if (params.assertLeaseFn) await params.assertLeaseFn()` |
| **P1-08** | **已关闭** | `packages/kb/src/services/kb-management.service.ts:2, 986-1025, 1047, 1086, 1101` 复用 `splitModerationTextWindows`、排除 `IMAGE_DESC` 与非 `IMAGE` 资产、拦截 `renewHold` 抛错与 `{ renewed: false }` 触发 `LEASE_LOST` Fail-Close；`kb-ingest.pipeline.test.ts` 5/5 通过 |
| **P1-09** | **已关闭** | `packages/agent-runtime/src/core/system-pack-governance.ts:629` 统一为 `'media.generate_video'`，`packages/shared/src/agent-labels.ts:87` 补中文标签 |
| **P1-10** | **已关闭** | `packages/shared/src/agent-labels.ts:97-110` 新增 `formatBeijingDateTime`，`apps/agent-worker/src/system-packs/sys-store-team.pack.ts:251` 改为北京时间无 `UTC` 后缀 |
| **P1-11** | **已关闭** | `apps/agent-worker/src/system-packs/sys-geo.pack.ts:12, 138-141` 复用 `UpsertGeoAnchorPageBodySchema`；`geo-approvals.ts:244` 与 `open-desktop.pack.ts:263` 改为 `hasPermission(...)` |
| **UI a11y + TS** | **已关闭** | `system-op-confirm-card.tsx:48-56, 118` 补 `aria-live="polite"` 与 timer 卸载清理；`kb-chunk-edit-confirm-card.tsx:177-182` 迁入正文 `InlineCallout`；`ApprovalInspectModal.tsx:78-82` 补 `aria-live="polite"`；`sys-wecom.pack.ts:196` 补齐 `idempotencyKey` |

### 二轮复评实测命令汇总（均退出码 `0`）

| 命令（工作目录：仓库根） | 退出码 | 实测结果 |
|---|---|---|
| `pnpm check:constraints` | `0` | **全绿**（SQL: 61, TS: 1738, UI: 684；30/30 门禁单测 + UI 规范校验通过） |
| `pnpm --filter @lingshu/shared --filter @lingshu/ui --filter @lingshu/db --filter @lingshu/model-runtime --filter @lingshu/kb --filter @lingshu/web-merchant typecheck` | `0` | **6 包零类型错误** |
| `pnpm --filter @lingshu/api build` | `0` | **生产构建通过** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/shared test` | `0` | **32/32 文件全绿**（含 `invite-redaction.test.ts` 7/7） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/model-runtime test` | `0` | **22/22 文件全绿**（含真机 Redis 套件、`moderation.test.ts` 6/6） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/kb test` | `0` | **7/7 文件全绿**（含真机 PG+Redis `kb-moderation-routing.pg-redis.integration.test.ts`、`kb-ingest.pipeline.test.ts` 5/5） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/agent/` | `0` | **6/6 文件全绿**（含真机 PG+Redis `orchestrator-hitl-invite-isolation.pg-redis.integration.test.ts` 3/3、`agent-session-snapshot.test.ts` 2/2） |
| `pnpm --filter @lingshu/web-merchant test src/api/sse-stream.test.ts src/pages/workbench/workbench-sse-reducer.test.ts` | `0` | **2/2 文件（11/11 用例）全绿** |
| `pnpm --filter @lingshu/agent-runtime test src/adapters/db-hitl-gate.test.ts src/core/turn-recovery.test.ts src/plugins/orchestrator-introspection.test.ts` | `0` | **3/3 文件（17/17 用例）全绿** |
| `pnpm --filter @lingshu/agent-worker test src/system-packs/orchestrator-introspection-budget.test.ts` | `0` | **1/1 文件（真实 17 包预算验证）全绿** |

---

## 1. 首轮评审记录（历史存档）

- **面向第一批（Batch 1：FR-01～FR-05、FR-11、FR-14、FR-15 / T1～T6）**：**修改后重新审查（Request Changes）**。
  - **肯定项**：设计评审第三轮条件 **R3-01～R3-04 均已在源码落实**；执行门店钉死与 `STORE_FROZEN` fencing 早退、14 个门店级工具审批归属与跨店渐进授权拦截、邀请幂等迁移（无物理外键 + 中文 COMMENT + 部分唯一索引）、`DIRECT_API` 复制权限校验、12 张审批卡 `.strict()` Schema 与 `HITL_CONVERGEABLE_CARD_COMPONENTS` 收口、全量 A2UI v1.0 协议修复、`pnpm check:constraints`（30/30 门禁单测 + UI 规范校验）均已达标。
  - **阻断原因**：经 3 位独立 L4 评审者并行审查与主审逐行复核，存在 **1 项 P0 阻断（L4 真机 PG+Redis 硬否证与关键防复发测试严重缺失）**、**11 项经核实的 P1 缺陷**（其中 7 项阻断合并，含 PG 事务内嵌套事务死锁风险、SSE/快照每批全表扫 `team_invites`、审核过滤单条坏配置阻断整链、`updateChunk` Hold 心跳未 Fail-Close、自动放行崩溃恢复丢回执、SSE 预览轨 `thinking`/`text` 串文、SSE 重连与 5xx 误抹合法老板复制入口、KB 长审核循环失权未停外调等），以及工作区混入非 929 未提交改动需在提交前剥离。
- **面向 Feature 929 全量交付（AC-01～AC-15）**：**尚未完工**。第二批（FR-06～FR-10 / T7～T9：单轮 `turnId` 聚合、5 态控制条与发送模式重构、费用汇总、偏好草稿隔离、`kb_citations`）与第三批（FR-12～FR-13 / T10～T11：总管家提示词优化与既有能力全量回归）尚未实施。

### L4 独立评审调度与主审裁决

| 职责 | 实际执行者 | 独立结论 | 主审复核与裁决 |
|---|---|---|---|
| 业务契约与回归（AC-01～AC-15、12 卡协议、R3-01～R3-04） | 独立 `code-review` #1（`Contract & Regression Reviewer`） | 一批有条件合并 / 全量修改后重审 | **全部采纳**。主审核实：`media_generate_video` `actionType` 漂移（P1-08）、回执卡 `UTC` 时间硬编码（P1-09）、`geo_draft_anchor_page` Schema 漂移未闭合（P1-10）、2 处残留硬编码 `canDecide: true`（P1-11）均在源码实证命中 |
| 多租户/门店隔离、权限脱敏、并发幂等与异常恢复 | 独立 `code-review` #2（`Isolation & Recovery Reviewer`） | 有条件合并（修 4 项 P1 后合入） | **全部采纳**。主审核实：`recoverDispatchedToolCall` 丢 `emittedA2uiCards`（P1-04）、SSE 预览轨 `thinking`/`text` 共用缓冲串文（P1-05）、SSE 闪断/5xx 误抹老板复制按钮（P1-06）、KB 审核循环漏租约 `checkpoint`（P1-07）均为真实边界缺陷，列为阻断项 |
| 架构复用、性能与批量 I/O、代码质量与测试可信度 | 独立 `code-review` #3（`Architecture & Test Credibility Reviewer`） | 修改后重新审查 | **全部采纳**。主审核实：`db-hitl-gate` 事务内嵌套 `customBuilder` 死锁风险（P1-01）、`agent-session-snapshot` 每批全表扫 `team_invites`（P1-02）、`moderation.ts` 单条坏配置抛错炸整链（P1-03）、`updateChunk` Hold 心跳未 Fail-Close（P1-07 并入/单列 P1-04b）及 L4 测试硬否证缺口（P0-01）全部实证命中 |

---

## 2. 评审范围、基线与验证证据

### 2.1 比较基线与文件归属

- **HEAD**：`d306437`（`main`）
- **暂存区**：空（`git diff --cached --stat` 无变更）
- **Feature 929 工作区变更**：涉及 `apps/agent-worker/`、`apps/api/src/modules/agent/`、`apps/api/src/modules/model-gateway/model-gateway.routes.ts`、`apps/web-merchant/`、`packages/agent-runtime/`、`packages/core-domains/`、`packages/db/`、`packages/kb/`、`packages/model-runtime/`、`packages/shared/`、`packages/ui/`（核心 diff SHA-256：`d7183362cbb89a932139f6122d43121d5f6b1b8d6194e6068a1eeb21ba8aef17`），及 4 个未跟踪文件：
  - `packages/db/migrations/0060_team_invites_idempotency_key.sql`
  - `packages/shared/src/invite-redaction.ts`
  - `packages/shared/src/invite-redaction.test.ts`
  - `packages/model-runtime/src/capabilities/moderation.test.ts`
- **工作区混入的非 Feature 929 脏改动（提交前必须剥离，不纳入本评审通过范围）**：
  - `apps/web-admin/src/pages/llm-gateway/*`（含 2 个未跟踪测试文件）
  - `apps/api/src/modules/model-gateway/model-gateway-contract.helpers.ts`、`model-gateway.pg-redis.integration.test.ts`
  - `docs/planning/phase1-sdd-roadmap.md`

### 2.2 已执行命令与实测结果

| 命令（工作目录：仓库根） | 退出码 | 实测结果与归因 |
|---|---|---|
| `pnpm check:constraints` | `0` | **全绿**（SQL: 61, TS: 1732, UI: 684；30/30 门禁单测通过；UI 规范校验通过）。启发式 `[待评审]`（R1/P2）已逐条核对见 §2.3 |
| `pnpm --filter @lingshu/shared --filter @lingshu/ui --filter @lingshu/db --filter @lingshu/model-runtime --filter @lingshu/kb --filter @lingshu/web-merchant typecheck` | `0` | **全部通过**（6 包零类型错误） |
| `pnpm --filter @lingshu/api build` | `0` | **通过**（生产源码零类型错误；`apps/api` `typecheck` 仅 8 个既有测试文件含基线 TS 报错） |
| `pnpm --filter @lingshu/agent-runtime build` | `2` | 生产源码无报错；2 处基线既有测试文件报错（`compliance-fail-closed.test.ts:164`、`engine-prepare.test.ts:4`） |
| `pnpm --filter @lingshu/agent-worker typecheck` | `2` | 2 处既有类型报错：`sys-wecom.pack.ts:196` 缺 `idempotencyKey`（930 遗留，但在本次修改文件内，建议顺手修复）与 `worker-app.ts:865` |
| `pnpm --filter @lingshu/shared test` | `0` | **32/32 文件通过**（含 `invite-redaction.test.ts` 6/6、`a2ui-actions.test.ts` 5/5） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/model-runtime test` | `0` | **22/22 文件（117/117 用例）通过**（含真机 Redis 套件、`moderation.test.ts` 3/3） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/kb test` | `0` | **5/5 文件通过**（含真机 PG+Redis 套件） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/agent/` | `0` | **4/4 文件（11/11 用例）通过**（含真机 PG+Redis 套件） |
| `pnpm --filter @lingshu/web-merchant test src/api/sse-stream.test.ts` | `0` | **1/1 文件（4/4 用例）通过** |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime test` | `1` | 18/19 通过；1 处基线测试失败（`multimodal-engine.test.ts:375` `getSignedReadUrl` 4 参断言，非 929 引入） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-worker test` | `1` | 8/11 通过；`pg-delegation-handoff.pg-redis.integration.test.ts:217`、`orchestrator-write-packs.pg-redis.integration.test.ts:297` 独立复跑稳定复现为既有基线失败；`worker-app.pg-redis.integration.test.ts` 为并发资源竞争超时 |

### 2.3 门禁启发式 `[待评审]`（R1/P2）逐条核对

| 提示位置 | 类型 | 主审核对结论 |
|---|---|---|
| `apps/api/src/modules/agent/agent-session.service.ts:389` | `[R1]` | 可接受降级：可见性变更 Redis `publish` 失败后，SSE 仍有 15s keepalive `verifyAccess` 兜底且复制走实时 `team.manage` 鉴权；建议补 `warn` 日志替代静默 `.catch(() => {})` |
| `apps/api/src/modules/agent/agent-sse.gateway.ts:50, 223` | `[R1][P2]` | `onSurfaceCommitted` 仅刷新单连接内存 token 缓存，失败保留旧缓存；但同路径每批全表查 `team_invites` 已列为 **P1-02** 阻断 |
| `apps/web-merchant/src/api/sse-stream.ts:134, 168` | `[P2]` | SSE 流读取与指数退避重连循环，受 `AbortController` 与 30s 看门狗有界控制，无问题 |
| `packages/agent-runtime/src/core/turn-recovery.ts:444` | `[P2]` | 按单轮账本条目顺序应用，单轮工具数有上限且具顺序依赖，合理 |
| `packages/kb/src/services/kb-ingest.pipeline.ts:579` | `[P2]` | 串行送审按 PRD/设计要求禁止混批；但循环首行漏 `assertLeaseFn()` 已列为 **P1-07** |
| `packages/kb/src/services/kb-management.service.ts:1035, 1064` | `[P2]` | 单切片最坏 60 次同步调用且遇 429 快速返回；但 Hold 心跳失败未 Fail-Close 与 `IMAGE_DESC` 误判已列为 **P1-08** |
| `packages/model-runtime/src/core/async-job-helpers.ts:315, 317, 325` | `[P2]` | 单次异步媒资任务输出图数极小（≤10），逐图按序号幂等复检，合理 |

---

## 3. 关键发现（按 P0 / P1 / P2 排序）

### P0（阻断合并）

#### [P0-01] L4 交付严重缺失真机 PG+Redis 硬否证集成测试与关键防复发单测
- **位置**：
  - [`packages/shared/src/invite-redaction.test.ts:102-276`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/invite-redaction.test.ts#L102-L276)
  - [`packages/agent-runtime/src/plugins/orchestrator-introspection.test.ts:108-147`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/plugins/orchestrator-introspection.test.ts#L108-L147)
  - [`packages/model-runtime/src/capabilities/moderation.test.ts:1-60`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/moderation.test.ts#L1-L60)
  - [`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.test.ts:1-167`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/workbench-sse-reducer.test.ts#L1-L167)
- **问题机制与证据**：
  1. `invite-redaction.test.ts` 宣称覆盖 12 张审批卡，实际 `sampleCards` **仅 6 张卡**，且未经过真实的 `mergeReplayCardStates` / `applyCardStateEvent`（含 `cardKind: 'hitl_approval'` 超时兜底）后再做 `validateA2UIMessage`；也未测 `createStreamingInviteRedactor` 超过 256 字符丢弃尾巴。
  2. `orchestrator-introspection.test.ts` 使用 17 行约 20 字的假短占位文本测试 `<= 3200`，未导入真实 17 个能力包生成 `catalogSummaryLines`，无法否证真实 17 包拼接后是否超长被截断。
  3. `moderation.test.ts` 仅测 3 个纯函数；`modality-pipeline.test.ts` 与 `workbench-sse-reducer.test.ts` 零新增 929 用例；`db-hitl-gate` 14 工具与跨店渐进授权、`kb-ingest` 2000/2001 字拆窗与 `updateChunk` 均无对应单测。
  4. 缺少注入真机 PG+Redis（`TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL`）且带 `afterAll` 归零断言的 AC-01 / AC-02 / AC-03 / AC-04 / AC-11（查真实 `model_invocation_logs.model_key`） / AC-14 集成测试。
- **归因 / 证据状态 / 是否阻断**：929 新增缺口 / 已静态实证 / **阻断**（违背 `AGENTS.md` 铁律 3、`.agents/rules/10-testing-reliability.md` 与 `TECH_DESIGN.md`《测试缺口》硬否证要求）。
- **最小修复与复验**：补齐 §6 清单中的防复发单测与真机 PG+Redis 集成测试并全绿通过，清理归零。

---

### P1（重要问题）

#### [P1-01 · 阻断] `db-hitl-gate.ts` 在 PG 事务内调用自开事务的 `customBuilder`，存在连接池死锁风险
- **位置**：[`packages/agent-runtime/src/adapters/db-hitl-gate.ts:261-285`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L261-L285)；[`apps/agent-worker/src/system-packs/sys-wecom.pack.ts:271-274, 349-351`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom.pack.ts#L271-L274)
- **触发条件与反例**：并发请求触发 `sys_wecom_prepare_channel_code` 或 `sys_wecom_prepare_handback` 进入 HITL 门禁，连接池接近上限时，外层 `withTenantTransaction` 持有连接，内部 `customBuilder` 再次调用 `withTenantTransaction(deps.db, ...)` 向同一连接池借连接导致死锁。
- **归因 / 证据状态 / 是否阻断**：929 新增（落实 R3-03 引入）/ 已源码核实 / **阻断**。
- **最小修复与复验**：将 `approvalId = IdFactory.hitlApproval()` 与只读 `customBuilder` 调用移至 `withTenantTransaction` **之前**执行，拿到 `customCard` / `checkpointRefExtra` / `resolvedStoreId` 后再开启事务执行 `findProgressiveTrust` 与 `replacePendingAndCreate`。补 `db-hitl-gate` 单测断言 `customBuilder` 在事务外执行。

#### [P1-02 · 阻断] `agent-session-snapshot.service.ts` 在每次快照、分页及每批 SSE 事实推送中无条件全表扫描 `team_invites`
- **位置**：[`apps/api/src/modules/agent/agent-session-snapshot.service.ts:688-691, 845`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-session-snapshot.service.ts#L688-L691)
- **触发条件与机制**：`loadCommittedFramesAfterSeq`（L845）在每批 SSE 推送（即使仅含 `turn.state` / `card.state` 控制帧）均无条件执行 `teamInviteRepository.listInvitesByTenant(tx, ctx.tenantId)` 全量拉取该租户所有历史邀请；`projectWindowMessages`（L689）额外多开第 3 次独立事务全量查表。
- **归因 / 证据状态 / 是否阻断**：929 新增 / 已源码核实 / **阻断**（严重 DB 读放大，违背规则 07）。
- **最小修复与复验**：`loadCommittedFramesAfterSeq` 仅在本批包含 `user/message` / `assistant/message` / `tool/result` / `a2ui/surface` 时才查询；`projectWindowMessages` 合并进 L540 同一事务的 `Promise.all` 中。

#### [P1-03 · 阻断] `moderation.ts` 候选过滤器内单条未配置模态的自定义模型会直接抛错阻断整条审核链
- **位置**：[`packages/model-runtime/src/capabilities/moderation.ts:28-46, 102-109`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/moderation.ts#L28-L46)
- **触发条件与反例**：`safety.moderation` 策略链首部是合法内置文本审核模型，尾部挂载了一条未配置 `supportedModalities` 的自定义备选模型。`candidates.filter(...)` 遍历到尾部时 `resolveCandidateModalities(c)` 直接 `throw AppError('MODERATION_MODALITY_UNKNOWN')`，中断整次审核。
- **归因 / 证据状态 / 是否阻断**：929 新增 / 已源码核实 / **阻断**。
- **最小修复与复验**：在 `candidateFilter` 内对 `resolveCandidateModalities(c)` 加 `try/catch`，解析失败记录 `warn` 日志并返回 `false` 跳过该坏候选；整链过滤为空再由 `modality-pipeline.ts:290-297` 统一 Fail-Close 抛 `MODERATION_NO_CANDIDATE`。补单测覆盖“合法首候选 + 坏尾候选”仍成功路由。

#### [P1-04 · 阻断] 自动放行（渐进授权 / override）邀请工具崩溃恢复时 `recoverDispatchedToolCall` 丢弃 `emittedA2uiCards`
- **位置**：[`packages/agent-runtime/src/core/turn-recovery.ts:321-338`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/turn-recovery.ts#L321-L338)
- **触发条件与反例**：`sys_team_create_invite` 经渐进授权/override 自动放行，在 `DISPATCHED` 阶段 Worker 崩溃，接管 Worker 走 `recoverDispatchedToolCall` 幂等重放拿到原邀请与 `emittedA2uiCards`（`sfc_inv_${inviteId}`），但 `commitMilestone` 仅写 `events: [evt]`，永久丢失回执卡；因正文脱敏不含链接，老板无法复制。
- **归因 / 证据状态 / 是否阻断**：929 新增缺口（对照 `turn-recovery-signals.ts:469-476` 漏同步）/ 已源码核实 / **阻断**。
- **最小修复与复验**：传入 `persistedSurfaceIds`，在 `outcome.ok && outcome.emittedA2uiCards?.length` 时按 `surfaceId` 去重追加 `{ type: 'a2ui/surface', payload: { message: card }, ignorable: true }`。补恢复单测。

#### [P1-05 · 阻断] SSE 预览轨 `text.delta` 与 `thinking.delta` 共用同一脱敏缓冲且轮次结束未清尾巴，导致思考内容串入正文
- **位置**：[`apps/api/src/modules/agent/agent-sse.gateway.ts:108, 149-162`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-sse.gateway.ts#L108)
- **触发条件与反例**：`thinking.delta` 结尾命中 `/` 或任意已知邀请 token 首字符被 `previewRedactor.pending` 滞留；紧接着输出 `text.delta` 时，滞留的思考片段被拼入 `text.delta` 下发到正文区；且 `discardPending()` 未在轮次/助手消息提交时调用，会跨轮串文。
- **归因 / 证据状态 / 是否阻断**：929 新增 / 已源码核实 / **阻断**。
- **最小修复与复验**：拆分为 `textPreviewRedactor` 与 `thinkingPreviewRedactor` 两个独立实例；在 `flushCommittedFromPg` 写出 `message.committed`（assistant）或 `turn.state` 终态时调用两者 `discardPending()`。

#### [P1-06 · 阻断] SSE 瞬时重连与 `team.copy_invite_link` 非鉴权错误（5xx/超时）永久抹除合法老板的复制入口
- **位置**：[`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:357-366, 1352-1370`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L357-L366)
- **触发条件与反例**：① 老板网络抖动触发 `onReconnecting` → `stripLocalInviteCopy()` 移除 `inviteId` 并把摘要改为无权文案；随后凭 `Last-Event-ID` 增量重连成功（无 `snapshot.reset`），老板复制按钮永久消失需整页刷新。② 点击复制偶发 502/超时，`catch` 无条件调 `stripOnAuthFailure()` 永久清除按钮，且漏清 `streaming.a2uiSurfaces`。
- **归因 / 证据状态 / 是否阻断**：929 新增 / 已源码核实 / **阻断**（违背 BR-04）。
- **最小修复与复验**：`onReconnected` 时只读调用 `refreshSessionDetail(sessionId)` 恢复合法读者视图；`team.copy_invite_link` 仅在 401/403/404 时执行 `stripOnAuthFailure()`（含清理 `streaming.a2uiSurfaces`），5xx/网络错误仅 `toast.error` + `throw`。

#### [P1-07 · 阻断] KB 入库审核循环每次外调前未做租约 `checkpoint`，失权后仍持续发起付费审核调用
- **位置**：[`packages/kb/src/services/kb-ingest.pipeline.ts:555-580`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-ingest.pipeline.ts#L555-L580)
- **触发条件与反例**：大批量 `QA_SET` 审核期间锁/槽失权但当次未遇 429，`for (const call of calls)` 主循环不触发 `assertLeaseFn()`，持续发起付费审核外调（违背规则 06）。
- **归因 / 证据状态 / 是否阻断**：929 新增 / 已源码核实 / **阻断**。
- **最小修复与复验**：在 `for (const call of calls)` 循环首行增加 `if (params.assertLeaseFn) await params.assertLeaseFn();`。

#### [P1-08 · 重要] `kb-management.service.ts` `updateChunk` Hold 心跳失败未 Fail-Close、未复用分窗函数且未排除 `IMAGE_DESC`
- **位置**：[`packages/kb/src/services/kb-management.service.ts:986-1025`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L986-L1025)
- **问题机制**：① L997 `renewHold` 失败仅 `warn` 吞错，未置失效标志阻断后续落库，违背 `TECH_DESIGN.md` §2.3.5「超时或心跳失败则 Fail-Close」；② L1004-1007 重复手写 2000 字分窗，未复用 `kb-ingest.pipeline.ts:52` 的 `splitModerationTextWindows`；③ L1012 仅判 `chunkAssets.length > 0`，未排除 `chunk.chunkType === 'IMAGE_DESC'` 及非图片资产。
- **归因 / 证据状态 / 是否阻断**：929 新增 / 已源码核实 / **建议修复后再合并**。
- **最小修复与复验**：引入 `holdHeartbeatFailed` 在每次审核前与写库前 Fail-Close；复用 `splitModerationTextWindows`；`IMAGE_DESC` 走纯文字窗口，其余仅对 `mediaType === 'IMAGE'` 走图文联合审核。

#### [P1-09 · 重要] `media_generate_video` 的 `actionType` 在工具声明与治理注册表之间漂移
- **位置**：[`apps/agent-worker/src/system-packs/open-media.pack.ts:392`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/open-media.pack.ts#L392)（`'media.generate_video'`）vs [`packages/agent-runtime/src/core/system-pack-governance.ts:635`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/system-pack-governance.ts#L635)（`'open_media.generate_video'`）
- **影响**：导致 `hitlActionOverrides`、渐进授权与动作标签映射错位。
- **最小修复**：统一为 `'media.generate_video'` 并核对 `formatHitlActionTypeLabel`。

#### [P1-10 · 重要] 邀请回执卡到期时间直接拼接 `' UTC'`，违背东八区展示与去研发化规范
- **位置**：[`apps/agent-worker/src/system-packs/sys-store-team.pack.ts:250`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-store-team.pack.ts#L250)
- **代码**：`const expiresDisplay = res.invite.expiresAt.replace('T', ' ').slice(0, 19) + ' UTC';`
- **最小修复**：改用 `@lingshu/shared` 东八区格式化函数，展示北京时间且去除 `UTC` 后缀。

#### [P1-11 · 重要] `geo_draft_anchor_page` Schema 漂移未闭合 & 2 处自定义审批卡残留硬编码 `canDecide: true`
- **位置**：
  - [`apps/agent-worker/src/system-packs/sys-geo.pack.ts:62-70`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-geo.pack.ts#L62-L70) vs [`packages/agent-runtime/src/core/system-pack-governance.ts:610`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/system-pack-governance.ts#L610)（`UpsertGeoAnchorPageBodySchema` 默认值与可选字段不一致）
  - [`apps/agent-worker/src/system-packs/geo-approvals.ts:242`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/geo-approvals.ts#L242) 与 [`apps/agent-worker/src/system-packs/open-desktop.pack.ts:261`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/open-desktop.pack.ts#L261)（硬编码 `canDecide: true`）
- **最小修复**：`sys-geo.pack.ts` 复用 `UpsertGeoAnchorPageBodySchema`；两处 `canDecide` 改为按 `hasPermission(ctx.role, ...)` 计算。

---

### P2（非阻断建议）

1. **剥离非 929 工作区改动**：提交 929 前剥离 `apps/web-admin/src/pages/llm-gateway/*`、`model-gateway-contract.helpers.ts`、`docs/planning/phase1-sdd-roadmap.md`。
2. **顺手修复 `sys-wecom.pack.ts:196` 缺失 `idempotencyKey` 类型错误**：使 `apps/agent-worker` 中本次修改的文件恢复零 TS 报错。
3. **`collectSessionInviteTokens` 补扫历史 WAL `tool/result`**（`packages/agent-runtime/src/core/session-format.ts:163-174`）与 `listSessionRedactionTokens` 对齐历史孤儿事件场景。
4. **体量控制**：`updateChunk`、`evaluateBeforeTool`、`team.copy_invite_link` 建议在后续迭代中拆出独立纯函数/辅助函数，避免持续拉长存量超 300 行文件。

---

## 4. R3-01～R3-04 核验与 AC-01～AC-15 完成度矩阵

- **设计评审第三轮条件**：R3-01（`DIRECT_API` `team.copy_invite_link` + `ACTIVE` 校验 + 1.5s 已复制态 + `system_op_confirm` 补 `'DIRECT_API'`）、R3-02（`p.canDecide` 透传 + `KbChunkEditConfirmCard` 消费 + `referencedApprovalIds` 改用 12 卡常量）、R3-03（`sys_wecom_prepare_handback` 先解析 `targetStoreId` 防跨店绕过，但引入 P1-01 事务嵌套需移出）、R3-04（按真实路径落地）**均已落实**。
- **AC-01～AC-05、AC-11、AC-14、AC-15（第一批）**：主路径代码已实现，但受限于上述 **P0-01** 与 **P1-01～P1-11**，当前不能宣称通过。
- **AC-06～AC-10（第二批）与 AC-12～AC-13（第三批）**：**尚未实施**（属批次边界，非本批回退）。

---

## 5. 项目双 UI 门禁审查结论（lingshu-ai）

### 5.1 `lingshu-ui-ux` 视觉与体验规范复核
- `pnpm check:constraints` UI 规则（U1–U8）全绿：零紫色、无裸原生控件、工作台零抽屉、`packages/ui/src/ai` 零直调底层网络（邀请复制走白名单 `DIRECT_API` `team.copy_invite_link`，遵守 `LOCAL_UI` 零网络请求铁律）。
- 3 张确认卡（`SystemOpConfirmCard`、`BusinessProfileUpdateCard`、`KbChunkEditConfirmCard`）已消除双打勾 `✓ ✓` 与驳回绿勾；`HitlApprovalCard` 已移除非内容审批硬编码合规文案；`ApprovalInspectModal` 已修复徽章色（`EXPIRED`/`CANCELLED` 改为 `gray`）、回调与 props 透传。
- **文案去研发化缺陷**：`sys-store-team.pack.ts:250` 邀请回执卡文案暴露 `' UTC'` 后缀（已列为 **P1-10**）。

### 5.2 `web-design-guidelines` 离线逐行审计（`file:line`）

```text
## packages/ui/src/ai/system-op-confirm-card.tsx
packages/ui/src/ai/system-op-confirm-card.tsx:97 - RECEIPT mode async error InlineCallout missing aria-live="polite" (CONFIRM mode at L227 has it)
packages/ui/src/ai/system-op-confirm-card.tsx:73 - setTimeout for copied state not cleaned up on unmount (P2)

## packages/ui/src/ai/kb-chunk-edit-confirm-card.tsx
packages/ui/src/ai/kb-chunk-edit-confirm-card.tsx:121-125 - when !canDecide without cannotDecideReason, renders no fallback explanation; reason placed in footerActions as plain span instead of warn InlineCallout in body (P2)

## apps/web-merchant/src/pages/workbench/ApprovalInspectModal.tsx
apps/web-merchant/src/pages/workbench/ApprovalInspectModal.tsx:77 - async fetch error Text missing aria-live="polite" (P2)

## packages/ui/src/ai/business-profile-update-card.tsx
✓ pass

## packages/ui/src/ai/hitl-approval-card.tsx
✓ pass

## packages/ui/src/ai/wecom-cards.tsx
✓ pass

## packages/ui/src/ai/a2ui-business-cards.tsx
✓ pass

## apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx
✓ pass (aria-expanded added on toggle button)

## apps/web-merchant/src/pages/WorkbenchPage.tsx
✓ pass
```

---

## 6. 待验证事项与必补测试清单

1. **防复发单测（合并前必补）**：
   - `invite-redaction.test.ts` + `workbench-sse-reducer.test.ts`：覆盖全部 **12 张审批卡**经真实 `mergeReplayCardStates` 与 `applyCardStateEvent`（含 `hitl_approval` 兜底、不误覆 `RECEIPT`）后再跑 `validateA2UIMessage(..., { allowServerBusinessCatalog: true })`；补 `applyTurnStateEvent` 同轮 `QUEUED` 清 `WAITING`；补流式脱敏器 `>256` 字符截断丢弃与 `thinking`/`text` 双流不串文。
   - `orchestrator-introspection.test.ts`：导入真实 17 个能力包定义生成 `catalogSummaryLines`，断言真实拼接长度 `<= 3200` 且无截断。
   - `db-hitl-gate.test.ts`（新建）：覆盖 14 工具 `resolveHitlStoreId`、跨店禁渐进授权（含 `sys_wecom_prepare_handback`）及 `customBuilder` 在外层事务外执行。
   - `modality-pipeline.test.ts` / `moderation.test.ts`：补 `candidateFilter` 端到端用例（`inputModerationOnly` 排 `output`、单条坏配置跳过不炸链、无候选在 `acquireOrThrow` 前 Fail-Close）。
   - `kb-ingest.pipeline.test.ts`（新建）：覆盖 `splitModerationTextWindows` 2000/2001 字、`IMAGE_DESC` 拆审、`assertLeaseFn` 主循环检查、`updateChunk` 查图分流 + 429 快速返回 + Hold 心跳失败 Fail-Close。
2. **真机 PG+Redis 集成测试（注入 `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL`，零跳过，`afterAll` 按租户清理归零）**：
   - **AC-01 / AC-02**：二店 1 天运营邀请 → 断言 `agent_turns`/`agent_runs`/`hitl_approvals`/`team_invites` 四处 `store_id` 一致、`expires_at` 误差 ≤ 5 分钟、重放不双建、`STORE_FROZEN` 早退、降权拦截。
   - **AC-03 / AC-04**：双窗口/断流追平、健康等待 0 次快照轮询、自动放行崩溃恢复补回执、老板复制与已撤销/失权 403 拦截、共享视图 GET/历史/SSE/日志无 token。
   - **AC-11**：确认本地库与种子已将 `mod.qianwen.text_img_security_check` 纳入 `safety.moderation.fixed_chain_json`；真机入库纯文字（2001 字）、纯图片、带图问答与 `updateChunk` 2001 字，直接查 `model_invocation_logs.model_key` 与 `idempotency_key`（`t0`/`t1`），禁止 mock `moderation.check`。
   - **AC-14**：`store_operator` 越权与零余额调用高风险工具断言 `hitl_approvals` 新增行数为 0。

---

## 7. 929 增量（FR-16～20 / AC-16～20）独立代码评审与双 UI 审计复核（2026-12-26）

- **结论**：**通过**（0 未闭环 P0 / 0 未闭环 P1；双 UI 门禁 + `web-design-guidelines` 离线逐行审计清零）。
- **首轮代码评审发现与闭环**：
  - **P1-1（已闭环）**：`useWorkbenchController.ts` 新增 `inFlightApprovalsRef` / `resolvedApprovalsRef` 双锁防重入（切换会话清空，409 锁入终态并追平）；`WorkbenchPage.tsx` 的 `a2uiAdapter.readonlyMode` 叠加 `ctrl.connectionStatus !== 'connected'`，断线态禁用卡片写操作。
  - **P1-2（已闭环）**：`WorkbenchTurnControlBar` 区分 `offscreenTask.kind`，确保 `pending_approval` 优先于在屏控制条，`active_plan` 不遮蔽在屏 `WAITING(HITL)` 待确认控制条。
  - **P1-3（已闭环）**：`plan-board-card.tsx` 与 `ai-markdown.tsx` 的 3 处未定义 `bg-canvas-subtle` 统一修正为既有语义类 `bg-surface-subtle`。
  - **P1-4（已闭环）**：`public-content-intel-card.tsx` 卡片级操作按钮迁入 `LiquidSurfaceFrame.footerActions`。
  - **P1-5（已闭环）**：`a2ui-business-cards.tsx` 为 `wecom_feedback_digest` 补齐 `readonlyMode` 透传。
  - **P1-6（已闭环）**：`WorkbenchMessageFeed.tsx` 接线 `sourcesSummarySlot`（`共 N 处来源` 轻量汇总胶囊）。
  - **P2 顺手优化（已闭环）**：`PlanBoardCard` 单步重试/跳过 `readableIntent` 去除内部 ID（改由 `formValues` 透传）；`ai-markdown.tsx` 摘录区补 `aria-live="polite"`；`system-op-confirm-card.tsx` 跨轮收起按钮补 `aria-expanded={false}`；`ConnectorQuickPicker` 与 `WorkbenchSidebarPanel` 搜索框补 `autoComplete="off"` 与 `spellCheck={false}`。
- **验证证据**：
  - 构建与类型：`@lingshu/shared`、`@lingshu/ui`、`@lingshu/agent-runtime` build 全部通过；`@lingshu/web-merchant`、`@lingshu/agent-worker` typecheck 零错误。
  - 单元测试：`@lingshu/ui`（`ai-markdown-citations`、`orchestrator-system-cards`、`kb-citations-card`、`workbench-session-controls`、`desktop-intel-cards`、`wecom-cards` 6 文件 24/24 全绿）；`@lingshu/web-merchant`（`workbench-liquid-polish`、`workbench`、`workbench-batch2`、`workbench-capabilities` 4 文件 47/47 全绿）；`@lingshu/agent-runtime`（`plan-board-tools` 2/2 全绿）；`@lingshu/agent-worker`（`open-web.pack` 4/4 全绿）。
  - 真机 PG+Redis 集成测试：`apps/api/src/modules/agent/session-turn-credits-kb-citations.pg-redis.integration.test.ts` 2/2 全绿（零残留）。
  - 静态约束门禁：`pnpm check:constraints` 全绿（SQL: 65, TS: 1925, UI: 784；30/30 门禁单测通过；UI 规范校验 U1–U5 / U7 / U8 全部通过）。
