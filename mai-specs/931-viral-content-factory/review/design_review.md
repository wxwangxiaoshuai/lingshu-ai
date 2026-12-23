# Feature 931 技术方案设计评审报告（L4 独立三方评审与复评）

> **评审对象**：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（v1.2）· [CODE_DESIGN.md](../design/CODE_DESIGN.md)（v1.2）· [TECH_DESIGN.html](../design/TECH_DESIGN.html)  
> **有效需求来源**：[PRD v1.0（已冻结 · 2026-12-22）](../spec/PRD.md) · [静态高保真原型](../spec/prototype/index.html)  
> **代码基线**：`main @ 8508a78` | **风险分级**：**L4** | **最新复评日期**：2026-12-22  
> **最新总体评审结论（第二轮 L4 复评 → 条件全量落盘）**：**通过**（**0 项 P0 阻断**；第二轮 L4 复评提出的 5 项 P1 生效条件 `R2-P1-1 ~ R2-P1-5` 与 4 项 P2 建议已全部写入方案 v1.2，满足 L4 实施前置要求）

---

## 1. 第二轮 L4 独立三方复评结论（v1.1 · 2026-12-22）

### 1.1 复评组织与独立裁决

按 `.agents/rules/sdd-governance.md` 与 `risk-review.md` 的 L4 治理契约，针对修订后的 `TECH_DESIGN.md`（v1.1）与 `CODE_DESIGN.md`（v1.1），主审再次并行派发 **3 位只读独立 `architecture-review` 评审者** 对照真实源码逐项反证核查：

| 评审职责 | 实际执行者（独立子 Agent） | 独立复评结论 | 复评摘要 |
|---|---|---|---|
| **职责 1：业务契约、需求覆盖与 UI/A2UI/导航合规** | `Business & UI Contract Re-reviewer` (`1af74db5`) | **有条件通过**（0 P0 / 1 P1 / 1 P2） | P0-6、P0-7、P1-1、P1-9、P2-3 及 `/content` 下线 + `/growth→/geo`（10 文件）全部闭环；D4 独立 `viral_approvals` 引入 1 项 `HITL_DECISION` 分发条件 |
| **职责 2：多租户隔离、权限边界、并发状态机与故障恢复** | `Isolation & Recovery Re-reviewer` (`feee7c7b`) | **有条件通过**（0 P0 / 3 P1 / 3 P2） | P1-2、P1-5、P1-6 已闭环，P0-4/P0-5 主体架构闭环；反证发现空素材重复送审、空素材/驳回路径 DB 实时鉴权与 935 超时断层 3 项条件 |
| **职责 3：架构复用、跨模块契约、计费/性能规模与测试可信度** | `Architecture & Verification Re-reviewer` (`4e9cc4ff`) | **有条件通过**（0 P0 / 2 P1 / 1 P2） | P0-1/P0-2/P0-3 核心架构与 P1-4/P1-7/P1-8/P2-1/P2-2 全部闭环；反证发现 935 截止时间写入侧漏改（与职责 2 交叉印证）及 977 TTS 2 处字段名笔误 |

**裁决一致性**：3 位独立评审者均给出 **0 P0、有条件通过**，且职责 2 与职责 3 独立交叉印证了 935 `desktop_executions` 超时写入与回调缺口；去重合并为 **5 项 P1 生效条件** 与 **4 项 P2 建议**。

### 1.2 有条件通过的 5 项 P1 生效条件（已全部写入方案 v1.2 · 核销完成）

| 条件编号 | 缺陷摘要与证据 | 触发条件与影响 | 必须落实的修正动作与验证方式 |
|---|---|---|---|
| **R2-P1-1** | **`viral_draft_card` 的 `HITL_DECISION` 契约与 `agent-hitl.service.ts` 路由断层**（`CODE_DESIGN.md:721` vs `a2ui-actions.ts:139-149`、`useWorkbenchController.ts:976-986`） | 工作台点击审批会因 `decision` 枚举（需 `'APPROVED'\|'REJECTED'`）及缺必填 `idempotencyKey` 校验失败，且 `vapp_*` ID 进 `hitl_approvals` 查无记录报 404 | ① `viral_draft_card` 改用 `decision: 'APPROVED'\|'REJECTED'` + 必填 `idempotencyKey`；<br>② T5 在 `agent-hitl.service.ts` 按 `approvalId.startsWith('vapp_')` 路由分发至 `decideViralApproval` 并显式拒绝 `APPROVED_WITH_EDITS`。<br>**验证**：T5/T7 单测 + 工作台审批集成测试。 |
| **R2-P1-2** | **`viral_approvals` 缺防重复送审唯一约束，空素材冷启动重复送审可致双帖**（`TECH_DESIGN.md:130`、`CODE_DESIGN.md:327`） | 运营对同一 `(draft_id, account_slot_id)` 重复送审生成多张 `PENDING` 单；若 932 空素材无素材占位冲突，误批两单会发双帖 | ① `0057` 为 `viral_approvals` 补部分唯一索引 `UNIQUE(tenant_id, draft_id, account_slot_id) WHERE status = 'PENDING'` 及 `idempotency_key`；<br>② 明确运营送审仅做只读预检，不提前写素材占位或体验预占。<br>**验证**：T3 空素材重复送审并发集成测试。 |
| **R2-P1-3** | **935 `desktop_executions` 超时写入侧漏改 + 931 状态机漏 `DISPATCHING → NEEDS_RECONCILE` 与取消通道**（`desktop.repo.ts:586-648,856-858`、`desktop-sweeper.handler.ts:189,232-275`） | 935 sweeper 比较的是写入 DB 的 `humanDeadlineAt`/`runningDeadlineAt`，仅改 sweeper 不改写入侧仍会按 10m/15m 误杀 931；且 `DISPATCHING` 超 30s 标 `RECONCILE_REQUIRED` 在 931 状态机无对应转移 | ① T4/T5 同步修改写入 `humanDeadlineAt`/`runningDeadlineAt` 的 935 网关/派发服务（对 931 写入 15m/30m），并在 `desktop-sweeper.handler.ts` 新增 `enqueueViralDesktopSettled` 回调；<br>② 931 状态机补齐 `DISPATCHING → NEEDS_RECONCILE`，935 `NEED_HUMAN` 超时回调对 931 一律保守转 `NEEDS_RECONCILE` 并经 WSS 补发 `cancelExecution`。<br>**验证**：T4/T5 12m/18m 不误杀与 15m/30m 转 `NEEDS_RECONCILE` 集成测试。 |
| **R2-P1-4** | **空素材或 `REJECT` 路径漏 DB 级实时 `verifyActor` 与租户冻结校验**（`CODE_DESIGN.md:288-306,415-429` vs `distribution.ts:144`、`write-context.ts:7-22`） | 932 空素材时 `syncAssetReferencesInTx` 早返回跳过 `lockAssetWriter`，`REJECT` 不走 932；刚被撤权/禁用/冻结的旧会话在 Token 过期前仍可越权操作 | 在 `decideViralApproval` 与 `reserveAndEnqueuePublishItemInTx` 事务开头显式查 DB 核验用户 `ACTIVE` + 双权限 + 门店归属及租户非冻结，不依赖 932 附带校验。<br>**验证**：T3 撤权旧会话审批/发布 403 集成测试。 |
| **R2-P1-5** | **`CODE_DESIGN.md` 中 977 TTS 入参/回包 2 处字段名与源码不匹配且 `durationMs` 可选未兜底**（`model-runtime.ts:1375-1405`、`types.ts:363-367,815`） | 照搬 `target: { alias }` 与 `billingSummary.actualPoints` 会编译失败；部分供应商未返 `durationMs` 会写库报错 | T4 编码严格采用 `{ mode: 'profile', profileKey: 'speech.tts' }` 与 `tts.billingSummary.points`，`tts.durationMs === undefined` 时用 `ffprobeLocalFile` 回填时长。<br>**验证**：T4 `tsc --noEmit` + 计费真机集成测试。 |

### 1.3 第二轮 P2 建议（实施时顺手收敛 — 共 4 项）

1. **`pre-submit-check` Fail-Closed**：桌面端调用 `pre-submit-check` 遇网络超时或 5xx 时严禁点击发布按钮，直接中止并上报 `PRE_SUBMIT_ABORTED`。
2. **签名与表名对齐**：业务代码使用真实 `assertPermission(ctx, permission)`（`permissions.ts:157`）；932 真实汇总表名为 `media_assets`（`schema/assets.ts:6`），`syncWorkAttributionContributionInTx` 遵循宪章第 11 条合并为批量 `SELECT` + 批量 `UPSERT`，并与系统级释放统一按 `uniqueAssetIds.sort()` 固定锁序。
3. **桌面补报队列 ACK 契约**：本地持久化未确认终态补报队列同时覆盖 `COMPLETED` 与明确未发 `FAILED`（`PRE_SUBMIT_ABORTED`/`PLATFORM_REJECTED`），仅收到云端 ACK 后移除。
4. **`/geo` 路由与枚举整洁**：`<Route path="/geo" />` 直接挂载 `<GrowthGeoPage />` 避免 `/geo/geo`；`GEO_RESERVED_SLUGS` 补充 `'geo'`/`'viral'`；`/api/v1/viral/approvals/:approvalId/decide` 统一采用 `'APPROVED' | 'REJECTED'` 枚举。

---

## 2. 首轮评审问题闭环追踪表（2026-12-22 第一轮 → 第二轮复核）

> 历史记录保留：第一轮 L4 三方独立评审（`d02145d9` / `6ea00e35` / `1cb94482`）结论为 **需要修改（7 P0 / 9 P1 / 3 P2）**，负责人已同步确认下线 `/content`、上线 `/viral`、`/growth` 迁至 `/geo` 并更名「AI 搜索获客」的导航重构决策。

| 首轮编号 | 首轮缺陷摘要 | 第二轮复评状态 | 复核依据（v1.1 方案与代码附录） |
|---|---|---|---|
| **P0-1** | 977 TTS 漏传 `billingContext` 致双扣 + `audioBuffer` 崩溃 + 978 结算签名失配与非原子恢复 | **已闭环**（留 2 处字段笔误 `R2-P1-5`） | `TECH_DESIGN.md §2.3.3`、`CODE_DESIGN.md §4` 已补齐 `AGGREGATE_TO_PARENT`、`saveToCos: true` 复用 `tts.fileId`、`failureReason` 与产物落库/结算解耦 + 补结任务 |
| **P0-2** | 932 引用/指标契约错、`verifyActor` 阻断释放、嵌套事务死锁 | **已闭环** | `TECH_DESIGN.md §2.3.5`、`CODE_DESIGN.md §3/§5` 对齐 `.strict()` `AssetReferenceSchema`、哈希修复 `batchKey`、新增系统上下文释放与同事务 `syncWorkAttributionContributionInTx` + `asset_work_contributions` |
| **P0-3** | 944 漏 `PAGE_PARAM`、污染 GEO、静默吞错、缺 `touchedAt`/索引/冲正闭环 | **已闭环** | `TECH_DESIGN.md §2.3.5/T2`、`CODE_DESIGN.md §5` 修正文件清单，补齐 `PAGE_PARAM`、`VIRAL_WORK`、冲突 `409`、`touchedAt`、`0058` 复合索引与 `lead.attribution.changed` 冲正闭环 |
| **P0-4** | 复用 `hitl_approvals` 架构断层、并发改稿竞态、`APPROVED_WITH_EDITS` 绕过与单权限 | **主体闭环**（留 `R2-P1-1/2/4` 3 项条件） | `TECH_DESIGN.md §2.3.2`、`CODE_DESIGN.md §3` 拆分两层哈希、独立 `viral_approvals`、固定锁序先锁草稿再原子转出并禁用 `APPROVED_WITH_EDITS` |
| **P0-5** | 桌面超时误判致双帖、缺 `accountSlotId` 跨店校验与提交前撤权阻断 | **主体闭环**（留 `R2-P1-3` 条件） | `TECH_DESIGN.md §2.1.2/§2.3.4`、`CODE_DESIGN.md §3` 确立超时/断网保守转 `NEEDS_RECONCILE`、935 门店/平台/授权校验与同步 `pre-submit-check` |
| **P0-6** | BR-16 差异化表字段断层、大小写与 1 字绕过及发布入口漏拦 | **已闭环** | `TECH_DESIGN.md §2.1.1/§2.3.2`、`CODE_DESIGN.md §2/§3` 新增 `sections_json`、先小写再剥离 + `bigramJaccard <= 0.85`、联动重算与发布硬拦 |
| **P0-7** | 946 `VIRAL_BENCHMARK_SWEEP` 未豁免 50 积分门槛且漏改 `getRoutineKindByType` | **已闭环** | `TECH_DESIGN.md §2.3.1`、`CODE_DESIGN.md §1` 补齐 `SCHEDULED`、`skipCreditGate` 与仅 `newHighPotentialCount > 0` 播报 |
| **P1-1 ~ P1-9** | A2UI 冲突 / 配额锁 / 935 sweeper / FFmpeg 边界 / `store_id` 唯一索引 / 桌面清理流式下载 / 音轨缓存 / 稀疏索引防 N+1 / 高潜与管理端入口 | **8 项已闭环，P1-3 留写入侧条件 `R2-P1-3`** | 全部 3 位复评者逐项对照源码核验通过，导航重构（下线 `/content`、上线 `/viral`、`/growth→/geo` 10 文件）完整覆盖 |
| **P2-1 ~ P2-3** | 文档命名收敛 / 测试边界与零残留夹具 / 管理端 `manual-activate-diff.ts` | **已闭环** | 删除幽灵锁表与二阶段字段、修正 `createWorkflowAssetArchive`、补 `viral-fixture-cleanup.ts` 与 `manual-activate-diff.ts` |

---

## 3. 下一步建议

- **方案评审结论已正式转绿（通过）**：第二轮 L4 独立三方复评提出的全部 5 项 P1 生效条件与 4 项 P2 建议已 100% 落盘至 `TECH_DESIGN.md`（v1.2）、`CODE_DESIGN.md`（v1.2）与 `TECH_DESIGN.html`。
- **测试规划缺口回传**：本 Feature 为 L4 且覆盖 33 条 AC（含 5 项 P1 条件的并发/撤权/超时故障注入与真实外网抖音/视频号人工验收），建议按顺序先调用 `/my-create-test-plan` 补齐 931 业务测试计划，或在落实 5 项 P1 条件的同时启动 `/my-implement-code` 按 T1→T9 顺序实施。
