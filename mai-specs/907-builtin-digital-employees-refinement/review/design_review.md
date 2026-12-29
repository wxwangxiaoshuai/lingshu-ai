# 技术方案评审报告：Feature 907 内置数字员工精修、原生能力装配与入口收口

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main@169c1a1a`） | 有效需求来源：[PRD.md](../spec/PRD.md)（FR-01~FR-10, BR-01~BR-08, AC-01~AC-09） | 复评日期：2026-12-29 | 评审轮次：第 2 轮（复评） | 评审结论：**通过**

[返回需求简报](../BRIEF.md) · [查看技术方案](../design/TECH_DESIGN.md) · [查看 HTML 审阅版](../design/TECH_DESIGN.html)

---

## 1. 总体结论与依据

**第 2 轮复评结论：通过（0 项 P0、0 项 P1，首轮 3 项 P0、5 项 P1 及 3 项 P2 建议全部对照真实源码闭环核验，新增 2 项源码核查中发现的关联细节也已同步收口，建议进入实施阶段）**

**复评核心依据**：
1. **3 项 P0 阻断缺陷已全部闭环**：
   - **P0-1**：`DEFAULT_CATALOG_SKUS` 与 `seedCatalogAndPricing` 已同步覆盖 `payload.enabledAgents`、`payload.features`、`payload.tempHireableAgents: []`、`payload.allowTempHire: false`；§2.4.4 严格匹配 `CatalogPricingStorePort.updateSkuWithSnapshot`（[catalog-pricing.types.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts#L75-L82)）的 `{ next, changeNote, actorId }` 签名（完整覆盖 `CatalogSkuEntity` 全部非省略字段）；并增加可选 `cache?: Pick<CatalogPricingCachePort, 'invalidateActiveSkus'>` 在变更落库后主动清空 Redis 目录热缓存，同步更新 `apps/api/scripts/seed-catalog.ts`。
   - **P0-2**：Schema 路径已纠偏为 `packages/shared/src/agent-preset.ts`（`.strict()`），`resolveHarnessRunPolicy()`（[agent.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/agent.ts#L139-L160)）透传保留 `systemPackBindings` 且未传时保持 `undefined`；`agent-preset.service.ts` 在 `createVersion` 与 `updateDraftVersion` 两处同时默认继承既有版本的 `systemPackBindings`；并在 `agent-preset-helpers.ts` 拆分 `areSystemPackBindingsEqual` 语义深比较，规避 `areRecordsEqual` 对数组做 `===` 引用比较导致误递增 `configRevision` 与作废试跑审批的隐蔽缺陷。
   - **P0-3**：`resolveToolForContext` 已改为合并检索 `preloadedTools` 与 `onDemandPacks` 双桶，彻底消除 `pack.preload=false` + `binding.preload=true` 必现 `TOOL_NOT_FOUND` 的缺陷；调用链完整贯通 `turn-poller.ts`（`meta.agentCode` + `meta.presetVersion`）→ `turn-recovery.ts` → `turn-recovery-signals.ts`（L101 & L170）→ `worker-app.ts`（L1694 按 `pinnedVersion` 解析 `packBindings`）；同时新增 `PrunedPackView.preloadedPackCodes` 避免 `step-loop-tools.ts` 对 `skill_load` 引用已预载能力包误报无权。
2. **5 项 P1 重要缺口与 3 项 P2 建议已全部闭环**：真实工具名与 `isReadOnly: true` 补标清单已 1:1 对齐源码；`agentSkillRepository` 补齐 `requiredSystemPacks` 读写；商家端一级导航移除 `reach`、`App.tsx` 显式单跳重定向 `/workbench` 并清理 `/settings` 守卫 `'kyb.submit'` 与 `openKybPrompt`；多轮对练改由扫描未压缩 `deps.loadedEvents`（核实精确字段为 `evt.data`）注入续态与收官尾注，抗压缩防漂移；Preset Zero-Overwrite 升级落地四重保护与一次性 `SEED_907_HIDE_NOTE` 审计版本标记（并复用 `listPresetsPlatform({ includeDeleted: true })` 零 N+1 与已有 `listVersionsPlatform`）。
3. **UI 门禁与测试覆盖完备**：对齐 `.agents/rules/12-ui-gate.md` 与 `lingshu-ui-ux`，零新增页面/抽屉/原生 HTML 控件；首轮提出的 4 条高风险真机集成测试均已并入 T2 / T4 / T6 交付验收条件。

---

## 2. 第 2 轮复评闭环核验表（保留首轮历史记录）

| 编号 | 首轮级别 | 涉及模块 / 方案位置 | 首轮问题摘要 | 第 2 轮复核依据（方案位置 & 源码对照） | 复核状态 |
|---|---|---|---|---|---|
| **P0-1** | **P0** | `catalog-pricing.seed.ts`、`catalog-seed-data.ts`、`seed-catalog.ts` | 漏刷 `enabledAgents`/`tempHireableAgents`、Store 签名不匹配、缺 Redis 缓存失效 | 方案 §2.1.3、§2.3.3、§2.4.4、T1/T4 已对齐 `plan-agent-policy.ts:64-72` 与 `CatalogPricingStorePort.updateSkuWithSnapshot`（`catalog-pricing.types.ts:75-82`）真实签名，并补入 `cache.invalidateActiveSkus()` 与真机缓存失效用例 | **已关闭** |
| **P0-2** | **P0** | `agent-preset.ts`、`agent.ts`、`agent-preset.service.ts`、`agent-preset-helpers.ts` | `resolveHarnessRunPolicy()` 清空 `systemPackBindings`；Schema 文件路径有误 | 方案 §2.1.1、§2.4.1、T1 已纠偏至 `agent-preset.ts`，`resolveHarnessRunPolicy()` 保留透传；`createVersion` & `updateDraftVersion` 均做默认继承；新增 `areSystemPackBindingsEqual` 解决 `areRecordsEqual`（`agent-preset-helpers.ts:200-207`）浅比较隐患 | **已关闭** |
| **P0-3** | **P0** | `system-capability-pack.ts`、`turn-recovery.ts`、`turn-recovery-signals.ts`、`turn-poller.ts`、`worker-app.ts` | `resolveToolForContext` 按 `pack.preload` 查错桶必现 `TOOL_NOT_FOUND`；调用链漏透传 `agentCode` | 方案 §2.1.3、§2.4.2、T2 已改为双桶合并查找，全链透传 `agentCode` + `presetVersion`（核实 `turn-poller.ts:390` 已有 `meta.presetVersion`），并补 `preloadedPackCodes` 消除 `step-loop-tools.ts:107-115` 误拒 | **已关闭** |
| **P1-1** | **P1** | `apps/agent-worker/src/system-packs/*.pack.ts` | 工具名与源码不符，`sys_wecom_daily_brief`、`sys_lead_*` 缺 `isReadOnly: true` | 方案 §2.3.1、T2 已按源码逐一核对 1:1 真实工具名，精确列出需补标 `isReadOnly: true` 的 4 个只读工具，并消除 `acquisition` 的 `open_desktop` 括号歧义 | **已关闭** |
| **P1-2** | **P1** | `packages/db/src/repositories/agent-skill.repo.ts`、`agent-skills.seed.ts` | `agentSkillRepository` 未支持 `requiredSystemPacks` 读写 | 方案 §2.1.1、§2.1.3、§2.3.3、T3 已显式扩展 `CreateAgentSkillInput`/`UpdateAgentSkillInput`/`create`/`update` 与 `OfficialSkillSeedSpec` | **已关闭** |
| **P1-3** | **P1** | `apps/web-merchant/src/router/routes.tsx`、`App.tsx`、`MerchantAppShell.tsx`、`merchant-session.tsx` | 一级导航漏删 `reach`；`App.tsx` 漏显式 `/reach` 重定向与清 `'kyb.submit'` | 方案 §2.3.4、T5 已完整补齐移除 `reach` 菜单、显式 `/reach` & `/settings/kyb` 单跳重定向 `/workbench`、清理 `/settings` 守卫 `'kyb.submit'` 与 `openKybPrompt` | **已关闭** |
| **P1-4** | **P1** | `packages/agent-runtime/src/core/engine-prepare.ts` | AI 销冠教练多轮实战对练第 2~N 轮及压缩后易漂移 | 方案 §2.1.2、§2.3.2、§2.4.2、T2/T6 新增 `detectSalesRoleplayState` 扫描未压缩完整 `deps.loadedEvents`（核实 `LingshuSessionEvent.data` 字段匹配 `types.ts:255`），注入 `CONTINUE`/`WRAP_UP` 尾注并配 12 轮安全上限 | **已关闭** |
| **P1-5** | **P1** | `packages/db/src/seeds/agent-presets.seed.ts` | Zero-Overwrite 未防“仅改主表状态/元信息不发版”的覆盖 | 方案 §2.3.3、§2.4.3、T4 落地 `deletedAt`/`createdBy`/`status !== 'DISABLED'`/`updatedAt` 偏移四重保护 + 一次性 `SEED_907_HIDE_NOTE` 审计版本标记，并复用 `listPresetsPlatform({ includeDeleted: true })`（核实 `agent-presets.seed.ts:352`）零 N+1 | **已关闭** |
| **P2-1** | **P2** | `engine-prepare.ts` | 建议总管家与专项员工共用同一段能力包挂载与 `webSearchMode` 逻辑 | 方案 §2.3.1、T2 已收敛为统一挂载与续载路径，仅 `!isOrchestrator` 时追加精简包目录 | **已采纳** |
| **P2-2** | **P2** | `sys-nav.pack.ts`、历史临时雇佣测试边界 | 清理 `sys-nav`「企业认证」文案；明确保留底层 `TEMP_HIRE` 回归测试边界 | 方案 §2.3.1、§2.3.4、R4、T2/T6 已同步纳入 | **已采纳** |
| **P2-3** | **P2** | `agent-preset.repo.ts` | `listVersionsPlatform` 已存在，无需在 T4 重复新增 | 方案 §2.3.3、§2.4.3、T4 已删除冗余任务，直接复用已有方法 | **已采纳** |

---

## 3. 复评阶段额外核实与实施注意事项（非阻断）

以下 2 项在复评核查中确认无阻塞，作为实施期（`my-implement-code`）精确对齐提示记录：

1. **管理端前端表单序列化校验（对应 P0-2）**：`HarnessRunPolicyInputSchema` 保留 `.strict()` 且 `systemPackBindings` 为 `.optional()`（非 `.nullable()`）。实施 T1 时需快速核查 `apps/web-admin` 编辑 Preset 版本表单提交载荷，确认其仅提交 11 个标量字段而不会发送 `systemPackBindings: null`（避免被 Zod 400 拒绝）。
2. **`isPresetVersionConfigEqual` 键集合拆分（对应 P0-2）**：[agent-preset-helpers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-preset-helpers.ts#L257-L263) 改造时，将 `currentResolved` / `nextResolved` 拆为 `{ systemPackBindings: curBindings, ...curScalars }` 与 `{ systemPackBindings: nextBindings, ...nextScalars }` 后分别调用 `areRecordsEqual(curScalars, nextScalars)` 与 `areSystemPackBindingsEqual(curBindings, nextBindings)`，确保 11 项标量与能力包数组均准确比较且无草稿保存短路径失效。

---

## 4. 增减与保持清单（终版确认）

| 分类 | 具体事项 |
|---|---|
| **已补齐并确认纳入本次交付** | ① `catalog_skus` 全字段同步刷新（`enabledAgents` + `features` + `tempHireableAgents: []` + `allowTempHire: false`）+ 真实 `updateSkuWithSnapshot` 签名 + Redis 缓存失效（T1/T4）；② `agent-preset.ts` Schema、`resolveHarnessRunPolicy()` 透传保留、`createVersion`/`updateDraftVersion` 继承保护与 `areSystemPackBindingsEqual` 深比较（T1）；③ `resolveToolForContext` 双桶合并查找 + `preloadedPackCodes` 防误拒 + `turn-poller`/`turn-recovery`/`turn-recovery-signals`/`worker-app` 全链透传 `(agentCode, presetVersion)`（T2）；④ 4 个只读工具补标 `isReadOnly: true` 与 1:1 真实工具白名单（T2）；⑤ `agent-skill.repo.ts` 支持 `requiredSystemPacks` 读写（T3）；⑥ `MERCHANT_PRIMARY_ROUTES` 移除 `reach` + `App.tsx` 显式 `/reach` & `/settings/kyb` 单跳重定向 `/workbench` + 清 `'kyb.submit'` 与 `openKybPrompt`（T5）；⑦ `detectSalesRoleplayState` 抗压缩多轮对练续态（T2/T6）；⑧ 四重保护 Zero-Overwrite 与一次性 `SEED_907_HIDE_NOTE`（T4）。 |
| **已简化删除** | ① 删除 T4 中多余的 `listVersionsPlatform` 开发项；② 合并 `engine-prepare.ts` 总管家与专项员工能力包挂载分支；③ 复用 `listPresetsPlatform({ includeDeleted: true })` 避免循环查询。 |
| **保持现状** | ① 零建表、零 SQL 迁移；② 复用既有 L2 审批卡与单总管家 Hub；③ UI 零新增页面/抽屉/原生表单控件；④ 保留管理端 KYB 历史审核只读能力、后端 `/kyb/verification-check` 与显式 `allowTempHire: true` 引擎回归测试。 |

---

## 5. 测试与验证覆盖确认

首轮评审指出的 4 条高风险验证缺口已全部纳入 T2 / T4 / T6 交付验收条件（无需额外阻塞，可在实施前/实施期按需补充独立业务测试计划）：
1. 跨 Worker 恢复双桶映射正反例（`pack.preload=false` + `binding.preload=true` 恢复通过；`READ_ONLY` 包写工具恢复返回 `null`）→ 已纳入 T2 / T6；
2. 管理端 `createVersion` / `updateDraftVersion` 不传 `systemPackBindings` 时完整保留能力包配置 → 已纳入 T1 / T6；
3. 真机 PG + Redis 预置旧 `enabledAgents`/`tempHireableAgents` 与 Redis 热缓存后执行 `seedCatalogAndPricing`，立即调用 `loadPlanAgentAccessPolicy` 实时生效 → 已纳入 T4；
4. AI 销冠教练连续 3 轮对练（含第 2~3 轮无 `selectedSkillCodes` 与历史压缩场景）+ 退出对练收官 → 已纳入 T2 / T6。
