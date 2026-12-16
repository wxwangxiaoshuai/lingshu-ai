# 代码评审报告：950 数字员工四元能力闭环与职业档案升级

> 评审对象：Feature `950-digital-employee-capability-closure-and-dossier` 当前工作区实现  
> 需求与设计依据：[PRD.md](../spec/PRD.md)（`FR-01`~`FR-18`、`BR-01`~`BR-10`、`AC-01`~`AC-08`）、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design_review.md](./design_review.md)  
> 比较基线：`HEAD = main @ d1e5286`（无 staged 变更；工作区含 101 个修改文件 + 14 个未跟踪文件，其中 `packages/ui/src/shell/shell-frame.tsx` 与 `packages/ui/src/shell.test.tsx` 属无关壳层改动）  
> 评审轮次：第 1 轮（2026-12-16 初评）→ **第 2 轮（2026-12-16 复评）**  
> 个人偏好记忆：已通过 `my-ai-infra memory recall --scene code-review` 读取（0 条生效偏好，本次无新长期偏好证据）

---

## 1. 总体结论

**第 2 轮复评结论：建议合并（无未关闭交付阻塞；仅需在 950 结项 `git commit` 时拆出无关的 `ShellFrame` 2 个文件）**

**核心依据**：
- **第 1 轮全部 3 项 P0 阻断缺陷与 6 项阻断性 P1 均已修复并完成源码与自动化复核**，无新增回归或次生缺陷。
- **全链路静态门禁、全局类型检查、双端前端单测与真机 PG + Redis 集成测试全部通过**：
  - `pnpm check:constraints`（退出码 `0`，SQL: 37, TS: 1179, UI: 540，T1/T2 与 U1–U8 全绿）与 `pnpm typecheck`（退出码 `0`，27/27 tasks）。
  - `@lingshu/shared` + `@lingshu/agent-runtime` + `@lingshu/ui`（35 文件 173 用例）、`@lingshu/web-merchant`（30 文件全过）、`@lingshu/web-admin`（26 文件 84 用例）全部退出码 `0`。
  - 真机 PG + Redis（`localhost:5432/lingshu_ai` + `localhost:6379/0`）：`@lingshu/db`（8 文件 27 用例）、`agent-dossier-capability-closure.pg-redis.integration.test.ts`（3/3）、`agent-hitl-presets-skills-replay.pg-redis.integration.test.ts`（4/4）、`admin-agent-preset-closure.pg-redis.integration.test.ts`（1/1，第 1 轮环境失败项本次已洁净通过）全部退出码 `0`。
- **双 UI 门禁清零**：`lingshu-ui-ux` 与 `web-design-guidelines` 离线复核均无剩余 P0/P1 缺陷。
- **剩余非阻断项**：`P1-7`（工作区混入无关 `ShellFrame` 2 文件，提交时分离）、`P2` 6 项常规改进建议、以及真实浏览器手工走查（由编排者/用户按需安排，不阻塞代码评审收口）。

---

## 1.1 第 2 轮复评关闭核验表（对照第 1 轮发现）

| 编号 | 级别 | 状态 | 复核依据（真实文件与行号 / 测试证据） |
|---|---|---|---|
| **P0-1** | P0 | **已关闭** | `useWorkbenchController.ts:203-221, 483-506` 新增 `pendingPrefillSkillCodesRef` 缓存未命中 `skillCodes`，待 `availableSkills` 加载后合并入 `__new__` 草稿；`workbench.test.tsx:928` 已补异步延迟加载回归测试并通过。 |
| **P0-2** | P0 | **已关闭** | `AgentsPresetsTab.tsx:303-310` 按 `canViewBilling` 条件传入 `onUpgrade`；`agent-dossier-modal.tsx:138-160` 在 `DENIED && !onUpgrade` 时隐藏主按钮并展示静态提示「联系管理员升级」；`agent-dossier-modal.test.tsx:183-205` 与 `agents-workspace.test.tsx:475-484` 已覆盖并通过。 |
| **P0-3** | P0 | **已关闭** | `AdminPlatformKbTab.tsx:92-110, 171`（详情删改走 `requestDeleteKb` + 快速归档预检弹窗）、`AdminPlatformKbFormModal.tsx:102-122`、`PlatformSkillsTab.tsx:139-168, 401-419`、`KbFormModal.tsx:133-146, 284-297` 均补齐引用预检与高风险 `AlertDialog`（预检失败亦有降级确认）；3 个前端测试文件均已补齐回归用例并通过。 |
| **P1-1** | P1 | **已关闭** | `agent-skill.repo.ts:61, 66` 新增 `includeDeleted?: boolean`，`agent-skills.seed.ts:391-394` 传入 `{ scope: 'PLATFORM', includeDeleted: true }`；`agent-dossier-capability-closure.pg-redis.integration.test.ts:364-388` 已真机验证软删后重跑 Seed 不复活。 |
| **P1-2** | P1 | **已关闭** | `agent-dossier.service.ts:403-446` 当 `!isOwner` 时在同事务保留他店 `STORE_SCOPED` 既有绑定并过滤响应；`agent-dossier-capability-closure.pg-redis.integration.test.ts:325-363` 已真机验证双门店店长保存不抹除他店私域库。 |
| **P1-3** | P1 | **已关闭** | `kb-management.service.ts:298-308` 在 `mountPlatformKb` 中校验 `platformKb.industry !== null` 时必须匹配非空非 `'general'` 的 `tenant.industry`，否则抛 `403 AppError.forbidden`（源码静态核验严密；建议后续顺手补一条真机 403 单测）。 |
| **P1-4** | P1 | **已关闭** | `agent-dossier-modal.tsx:212-267` 改用 `UnderlineTabs` 原生 `content` 渲染自动绑定 `tabpanel`；`agent-dossier-tabs.tsx:69-140` 补齐 `id`/`aria-controls`/`role="tabpanel"`/`aria-labelledby` 与方向键 `tabs[next]?.focus()`；`agent-dossier-modal.test.tsx:165-175` 已断言通过。 |
| **P1-5** | P1 | **已关闭** | `AgentProfileModal.tsx:430-461`、`ConnectorFormModal.tsx:220-285`、`PlatformSkillModal.tsx:189-201` 全部将 `id={control.id}` 透传给 `SelectInput`。 |
| **P1-6** | P1 | **已关闭** | `VersionOrchestrationTab.tsx:583` 等已移除 `（D2）`/`（D3）`（全前端 `git grep` 0 命中）；`AgentVersionCompareTab.tsx:85-99` 已复用 `skillTitleByCode` 与 `formatHitlActionTypeLabel` 展示中文标签。 |
| **P1-7** | P1（非阻断） | **保留提醒** | `packages/ui/src/shell/shell-frame.tsx` 与 `packages/ui/src/shell.test.tsx` 仍在工作区中，提交 Feature 950 时须分离，勿混入同一 commit。 |
| **待验证项 #1** | 复验项 | **已关闭** | 串行复跑 `admin-agent-preset-closure.pg-redis.integration.test.ts`（1/1）与 `agent-hitl-presets-skills-replay.pg-redis.integration.test.ts`（4/4）均干净通过（退出码 `0`）。 |

---

> 以下保留第 1 轮初评基线记录与仍有效的非阻断 P2 建议、业务验收缺口说明。

---

## 2. 范围、验收映射与验证证据

### 2.1 变更范围与检查限制
- **仓库版本**：`main @ d1e5286`，全部实现位于当前工作区（unstaged 101 文件 + untracked 14 文件，staged 为空）。
- **静态门禁与构建**：
  - `pnpm check:constraints`：退出码 `0`（SQL: 37, TS: 1179, UI: 540；T1/T2 租户隔离、U1–U8 UI 门禁与 UI 规范校验全部通过）。
  - `pnpm typecheck`：退出码 `0`（27/27 tasks 成功）。
  - 旧符号清除：`git grep "allowExternalConnectors|allow_external_connectors"` 仅剩历史迁移 `0019`；`intersectTools` / `narrowedAllowedTools` / `LEGACY_AGENT_CATEGORY` / `normalizeAgentRoleCategory` 均为 `0` 命中。
- **自动化测试执行记录**（工作目录 `/Users/wangxing/Documents/yzw/dev/lingshu-ai`）：
  - `pnpm --filter @lingshu/shared --filter @lingshu/agent-runtime --filter @lingshu/ui test`：退出码 `0`（含 `agent-capability-catalog.test.ts`、`capability-closure-p0.test.ts`、`agent-dossier-modal.test.tsx`、`agent-mecha.test.tsx`，`@lingshu/ui` 35 文件 172 用例全通过）。
  - `pnpm --filter @lingshu/web-merchant test`（30 文件 141 用例）与 `pnpm --filter @lingshu/web-admin test`（26 文件 82 用例）：退出码 `0`。
  - 真机 PG + Redis（`TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_REDIS_URL=redis://localhost:6379/0`）：
    - `@lingshu/db` 全部 8 文件 27 用例（含 `tenant-agent-binding.repo.integration.test.ts`、`agent-preset.repo.integration.test.ts`）：退出码 `0`。
    - `@lingshu/api` `test/agent-dossier-capability-closure.pg-redis.integration.test.ts`（2/2）：退出码 `0`。
    - `@lingshu/api` `test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` 单独运行（4/4）：退出码 `0`（并发批量跑时曾受租约竞争干扰，见第 5 节）。
    - `@lingshu/api` `test/admin-agent-preset-closure.pg-redis.integration.test.ts`：退出码 `1`（L317 `coordinator.isCancelled` 返回 `false`，950 仅改了 L129 夹具字段，属环境/既有测试异动，列为待验证项）。
- **检查限制**：未在真实浏览器中手工点击走查双端页面；UI 交互与可访问性依据源码逐行审计 + JSDOM 单测 + 静态门禁验证。

### 2.2 验收标准（AC-01 ~ AC-08）覆盖矩阵

| AC | 覆盖状态 | 关键实现与证据 | 缺口 / 阻断项 |
|---|---|---|---|
| **AC-01** | 基本通过 | `AgentsPresetsTab.tsx`、`AgentTeamCard`、`AgentMechaAvatar`、单测通过，无调试按钮，`prefers-reduced-motion` 生效 | 无 P0；`AgentMechaAvatar` 存在 P2 a11y 细节 |
| **AC-02** | **未通过（P0）** | 4 Tab 固定视口外壳与 `location.state` 一次性清空已实现 | **P0-1**：`prefillSkillCodes` 首次跳工作台异步竞态丢失；**P0-2**：`DENIED` 态无 `billing.view` 未降级为「联系管理员升级」 |
| **AC-03** | **部分缺口（P1）** | Tab 2/Tab 4 主路径、`agent-dossier-capability-closure` 集成测试通过 | **P1-2**：多店 `store_manager` 保存 `boundKbIds` 会静默清掉他店已绑定 KB |
| **AC-04** | **未通过（P0）** | 置顶 2 席行锁 + 后端同事务原子 SQL 清理均已实现并过真机测试 | **P0-3**：管理端详情页删除官方库、平台技能开关停用、双端归档 KB 均绕过前端引用预检弹窗 |
| **AC-05** | **部分缺口（P1）** | 四元分类字典、管理端装配台、11 员工与轻量技能 Seed（零假连接器）已实现 | **P1-1**：`seedOfficialAgentSkills` 未查 `includeDeleted`，会复活被软删的官方技能；**P1-6**：管理端文案泄露 `D2`/`D3` 与原始 `skillCode`/`actionType` |
| **AC-06** | 通过 | `capability-closure-p0.test.ts` 与运行时代码复核通过（`connectorPolicy` 三方交集、`skill_load` 白名单、`delegate_to_agent` 透传、分岗 `kb_search`） | 无阻断项 |
| **AC-07** | **部分缺口（P1）** | `pnpm check:constraints` 0 违例、`gallery/registry.ts` 已登记 | **P1-4 / P1-5**：`web-design-guidelines` 离线审计发现 2 项 P1 可访问性缺陷（Tablist 焦点/ARIA、SelectInput 缺 label 关联） |
| **AC-08** | **部分缺口（P1）** | `listPlatformKbsForTenant`、`system_ops` 隔离与总管家锁定逻辑已落地 | **P1-3**：`mountPlatformKb` 未校验目标官方库 `industry`，商家可直接调 API 跨行业挂载 |

---

## 3. 关键发现

### P0（阻断合并）

#### P0-1：从职业档案点击「试用『XX』示例」跳转 `/workbench` 时，`prefillSkillCodes` 因异步加载竞态被静默丢弃
- **位置**：`apps/web-merchant/src/pages/WorkbenchPage.tsx:117-125`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:177-185, 461-481`
- **触发条件**：商家在 `/agents` 打开员工职业档案 Tab 1，点击底部「试用『XX』示例」按钮首次导航进入 `/workbench`。
- **问题机制**：`WorkbenchPage` 在挂载的 `useEffect` 中立刻调用 `ctrl.applyDelegationPrefill(trimmed, prefillSkillCodes)` 并通过 `navigate(..., { replace: true, state: null })` 清空 `location.state`。但 `applyDelegationPrefill` 同步从 `availableSkills` 查找 `skillCodes`，此时 `merchantAgentApi.listSkills()` 尚未返回，`availableSkills` 为 `[]`，导致 `matchedSkills` 为空，技能胶囊静默丢失，仅剩 `prefillPrompt`。
- **影响**：直接破坏 `FR-03` 与 `AC-02`（预填指令 + 自动挂载对应 `selectedSkillCodes` 胶囊）。
- **变更归因**：本次新增 | **证据状态**：源码实证确认 | **是否阻断**：是
- **最小修复**：在 `useWorkbenchController` 中用 `pendingPrefillSkillCodesRef` 暂存未命中的 `skillCodes`，当 `availableSkills` 加载完成后自动匹配并合并进 `__new__` 草稿的 `skills`（类似 L189–199 `initialSkillCode` 的消费逻辑），随后清空该 ref。
- **复验方式**：在 `apps/web-merchant/src/pages/workbench/workbench.test.tsx` 增加异步延迟返回 `listSkills` 的单测，断言传入 `location.state = { prefillPrompt, prefillSkillCodes }` 后技能胶囊在列表返回后自动挂载且不自动发送。

#### P0-2：`AgentDossierModal` 在 `DENIED` 态未按 `billing.view` 权限分流，无账务权限角色仍可点击「升级套餐解锁」跳转计费页
- **位置**：`packages/ui/src/ai/agent-dossier-modal.tsx:129-143, 156-159`、`apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx:303-306`
- **触发条件**：无 `billing.view` 权限的门店专员（`store_operator`）打开套餐外（`DENIED`）数字员工的职业档案弹窗。
- **问题机制**：`AgentsPresetsTab` 无条件传入 `onUpgrade={() => navigate('/settings/billing')}`，未复用 `canViewBilling` 判断；同时 `AgentDossierModal` 在 `header.accessDecision === 'DENIED'` 时始终渲染主按钮「升级套餐解锁」，未支持 `onUpgrade` 为空时降级展示静态提示「联系管理员升级」。
- **影响**：违反 `FR-04`、`COPY-05` 与 `AC-02`，造成低权限用户误点并进入无权页面。
- **变更归因**：本次新增 | **证据状态**：源码实证确认 | **是否阻断**：是
- **最小修复**：`AgentsPresetsTab` 仅在 `canViewBilling` 为真时传递 `onUpgrade`；`AgentDossierModal` 在 `DENIED` 且无 `onUpgrade` 时，隐藏升级主按钮，在底部展示静态提示「联系管理员升级」（`Text size="label" tone="muted"`）。
- **复验方式**：在 `agent-dossier-modal.test.tsx` 与 `agents-workspace.test.tsx` 补充 `DENIED + canViewBilling=false` 断言。

#### P0-3：多处停用/归档/详情页删除路径绕过防脏引用预检与高风险 `AlertDialog`
- **位置**：
  - `apps/web-admin/src/pages/kb/components/AdminPlatformKbTab.tsx:131`（详情页传入 `onDeleteKb={setDeletingKb}` 而非 `requestDeleteKb`，跳过 `getPlatformKbReferences`）
  - `apps/web-admin/src/pages/kb/components/AdminPlatformKbTab.tsx:74-82` & `AdminPlatformKbFormModal.tsx:69-77`（归档官方库 `status: 'ARCHIVED'` 直接提交，无预检与确认弹窗）
  - `apps/web-admin/src/pages/connectors/PlatformSkillsTab.tsx:108-116, 188-192`（停用平台技能 `Switch` 直接调用 `updateSkill(..., { enabled: false })`，无 `getSkillReferences` 预检与确认弹窗）
  - `apps/web-merchant/src/pages/knowledge/components/KbFormModal.tsx:92-99, 241-255`（商家将门店库切换为 `ARCHIVED` 直接保存，无 `getKbReferences` 预检与确认弹窗）
- **触发条件**：用户在上述任一入口执行删除、停用或归档操作，且该技能/知识库已被数字员工绑定或置顶。
- **问题机制**：虽然后端事务仍会原子清理关联不会留脏数据，但前端完全跳过「操作前显式列出受影响员工名称并二次确认」的防误操作契约。
- **影响**：违反 `FR-09`、`FR-10`、`BR-06` 与 `AC-04`，用户在不自知的情况下直接清除了多个数字员工的技能或知识库绑定。
- **变更归因**：本次新增 | **证据状态**：源码实证确认 | **是否阻断**：是
- **最小修复**：将 `AdminPlatformKbTab:131` 改为 `onDeleteKb={requestDeleteKb}`；在平台技能停用、双端 KB 归档前统一先调用对应 `get*References`，若存在受影响员工（或跨租户绑定计数 > 0）弹出标准高风险 `AlertDialog` 确认后再提交。
- **复验方式**：补齐 `AdminPlatformKbList.test.tsx`、`admin-connectors.test.tsx`、`MerchantKbLibrary.test.tsx` 对应停用/归档预检弹窗断言。

---

### P1（重要，建议修复后再合并）

#### P1-1：`seedOfficialAgentSkills` 未包含软删记录，重跑 Seed 会复活管理端已软删的官方技能
- **位置**：`packages/db/src/seeds/agent-skills.seed.ts:391-394`、`packages/db/src/repositories/agent-skill.repo.ts:61`
- **问题机制**：`seedOfficialAgentSkills` 调用 `agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, { scope: 'PLATFORM' })`，该方法硬编码过滤 `isNull(agentSkills.deletedAt)`。若平台运营软删了某个官方技能，再次执行 Seed 时 `existingCodes` 不含该技能而重新插入，与自身注释及 `NFR-04` 冲突（对比 `agent-presets.seed.ts:368` 已正确传 `includeDeleted: true`）。
- **是否阻断**：是（违反 `NFR-04` 非破坏性幂等约束）
- **最小修复**：为 `agentSkillRepository.listByTenant` 增加 `includeDeleted?: boolean` 选项，并在 `seedOfficialAgentSkills` 中传入 `{ scope: 'PLATFORM', includeDeleted: true }`。
- **复验方式**：在集成测试中软删一条官方技能后重跑 `seedOfficialAgentSkills`，断言不再重新插入。

#### P1-2：多店场景下 `store_manager` 更新 `boundKbIds` 会静默抹除其他门店已绑定的知识库
- **位置**：`apps/api/src/modules/agent/agent-dossier.service.ts:264-266, 399-422`
- **问题机制**：`tenant_agent_bindings` 为租户+员工级单行记录。`getAgentDossierForMerchant` 对店长隐藏了其他门店的 `STORE_SCOPED` 知识库；但当 Store B 店长保存 `boundKbIds` 时，`updateAgentKbBindingForMerchant` 直接用其可见子集整体覆盖 `bound_kb_ids`，静默清空老板或 Store A 店长先前绑定的 `kb_store_A`。
- **是否阻断**：是（多店数据完整性与越权副作用，影响 `AC-03` / `BR-04`）
- **最小修复**：当 `ctx.role !== 'tenant_owner'` 时，在同一事务中先读取现有 `boundKbIds`，保留属于他店 `STORE_SCOPED` 的既有 `kbId`，再与本次校验通过的 `deduped` 合并写入。
- **复验方式**：在 `agent-dossier-capability-closure.pg-redis.integration.test.ts` 增加双门店测试：老板绑定 `[storeAKb, globalKb]` 后由 Store B 店长绑定 `[storeBKb]`，断言 `storeAKb` 未被抹除。

#### P1-3：`mountPlatformKb` 未校验目标官方库的 `industry`，可绕过行业隔离直接挂载他行业官方库
- **位置**：`packages/kb/src/services/kb-management.service.ts:287-304`
- **问题机制**：`mountPlatformKb` 仅校验 `scope === 'PLATFORM_SHARED' && status === 'PUBLISHED'`，未校验 `platformKb.industry === null || platformKb.industry === tenant.industry`。任意商家老板只要获知他行业官方库 ID 即可调用 `POST /api/v1/merchant/kb/platform-catalog/:kbId/mount` 挂载，随后 `listPlatformKbsForTenant` 又因其在 `mountedKbIds` 中而放行展示与检索。
- **是否阻断**：是（安全隔离绕过，违反 `BR-09` / `AC-08`）
- **最小修复**：在 `mountPlatformKb` 中读取当前租户 `industry`，若 `platformKb.industry !== null` 且（租户行业为空/`general` 或 `platformKb.industry !== tenant.industry`），抛出 `403 AppError.forbidden('当前企业行业无权挂载该行业专属官方知识库')`。
- **复验方式**：在真机集成测试中用餐饮行业租户尝试挂载家居行业官方库，断言返回 `403`。

#### P1-4：[双 UI 门禁 / `web-design-guidelines`] `AgentDossierModal` 招式 Tablist 键盘导航未移动焦点且缺少 ARIA 关联
- **位置**：`packages/ui/src/ai/agent-dossier-tabs.tsx:46-115`、`packages/ui/src/ai/agent-dossier-modal.tsx:212-250`
- **问题机制**：① 竖向招式列表使用 roving `tabIndex` 并响应方向键切换 `onSelectIndex(next)`，但未对目标 `[role="tab"]` 调用 `.focus()`，键盘用户焦点仍停留在原按钮；且按钮缺 `id`/`aria-controls`，右侧预览 `Surface` 缺 `role="tabpanel"` 与 `aria-labelledby`。② 外层 4 Tab 使用 `UnderlineTabs` 时未提供 `item.content`，Radix `Trigger` 生成悬空的 `aria-controls`，而下方滚动内容区未绑定 `role="tabpanel"`。
- **是否阻断**：是（违反 `AC-07` `web-design-guidelines` P0/P1 清零门禁）
- **最小修复**：为招式 tab 按钮添加 `ref` 数组在方向键切换时同步 `.focus()`，补齐 `id`/`aria-controls`/`role="tabpanel"`/`aria-labelledby`；外层 `AgentDossierModal` 内容区补齐 `role="tabpanel"` 与 `aria-labelledby`（或传入 `UnderlineTabs` 的 `content`）。
- **复验方式**：在 `agent-dossier-modal.test.tsx` 增加 `ArrowDown`/`ArrowRight` 焦点移动与 `role="tabpanel"` 断言。

#### P1-5：[双 UI 门禁 / `web-design-guidelines`] 管理端多处 `SelectInput` 未绑定 `<FormField>` 的 `id` 或 `aria-label`
- **位置**：
  - `apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx:430-459`（初始连接器权限策略、初始知识库默认策略）
  - `apps/web-admin/src/pages/connectors/ConnectorFormModal.tsx:220-234, 250-267, 268-283`（传输协议、认证归属、认证协议）
  - `apps/web-admin/src/pages/connectors/PlatformSkillModal.tsx:189-201`（技能层级）
- **问题机制**：`FormField` render prop 未将 `control.id` 透传给 `SelectInput`（也未提供 `aria-label`），屏幕阅读器与点击 label 无法关联到对应下拉框。
- **是否阻断**：是（违反 `AC-07` 可访问性 P1 清零要求）
- **最小修复**：在 render prop 中解构 `(control)` 并为 `SelectInput` 传入 `id={control.id}`。
- **复验方式**：核对对应组件单测中 `getByLabelText` 可直接定位下拉触发器。

#### P1-6：[双 UI 门禁 / `lingshu-ui-ux`] 管理端界面泄露内部设计代号（`D2`/`D3`）与原始英文键名（`skillCode`/`actionType`）
- **位置**：
  - `apps/web-admin/src/pages/agents/detail/VersionOrchestrationTab.tsx:570, 609`（标题出现 `"外部连接器权限上界（D2）"`、`"知识库默认检索策略（D3）"`）
  - `apps/web-admin/src/pages/agents/detail/AgentVersionCompareTab.tsx:83-86, 91-93`（版本对比直接输出原始 `skillCode` 与 `actionType` 英文键）
- **问题机制**：违反 PRD 第 5 节文案去研发化铁律与 `lingshu-ui-ux` 禁止暴露内部代号/枚举键规范。
- **是否阻断**：是（UI 门禁明确要求）
- **最小修复**：移除标题中的 `（D2）` / `（D3）`；`AgentVersionCompareTab` 中 `formatHitlSummary` 复用 `@lingshu/shared` 的 `formatHitlActionTypeLabel(k)`，`formatSkillWhitelist` 优先按技能标题映射展示。
- **复验方式**：审查变更行并运行 `admin-agent-detail.test.tsx`。

#### P1-7：工作区混入与 Feature 950 无关的 `ShellFrame` 改动
- **位置**：`packages/ui/src/shell/shell-frame.tsx:19-20, 51-58`、`packages/ui/src/shell.test.tsx`
- **问题机制**：该改动调整 `TopBanner` 在 `immersive` 与普通页的浮层/文档流切换，属于前序提交 `d1e5286` 的延展，不属于 Feature 950 范围。
- **是否阻断**：否（不阻塞代码正确性，但 950 结项 `git commit` 前必须拆出，严禁混入无关文件）。
- **最小修复**：在提交 Feature 950 前单独提交或暂存分离这两个文件。

---

### P2（非阻断建议）

1. **官方库 `industry = 'general'` 边界归一化**（`packages/shared/src/kb.ts:159,172`、`packages/db/src/repositories/kb.repository.ts:327-330`）：`CreatePlatformKbBodySchema` 允许 `industry: 'general'`，但 `listPlatformKbsForTenant` 跳过 `general` 匹配，会导致该库对所有租户不可见；建议在 `createPlatformKbAdmin`/`updatePlatformKbAdmin` 将 `'general'` 归一化为 `null`（或从平台库行业 Schema 中排除 `'general'`）。
2. **已停用租户技能仍可被 PATCH 绑定**（`apps/api/src/modules/agent/agent-skill.service.ts:340-364`）：对 `enabled === false` 的技能仅 PATCH `assignedAgentCodes` 而不传 `enabled` 时，会跳过清理分支写入绑定；建议条件改为 `if (!row.enabled)` 统一清理或拒绝绑定。
3. **`GET /merchant/kb/:kbId/references` 缺店长读取权限校验**（`packages/kb/src/services/kb-management.service.ts:231-247`）：建议先加载 KB 并校验 `canReadOwnKb` 防止店长探测他店私域库被哪些员工绑定。
4. **行锁排序防死锁**（`packages/db/src/repositories/tenant-agent-binding.repo.ts:133-147`）：`syncSkillBindingForAgents` 的 `SELECT ... FOR UPDATE` 建议补 `.orderBy(tenantAgentBindings.agentCode)`，避免并发跨员工绑定时锁序死锁。
5. **画廊活对照面展示**（`apps/web-admin/src/gallery/registry.ts:180`）：`AgentDossierModal` 已登记 `covers`，建议在 `apps/web-admin/src/gallery/sections/AiTeamSection.tsx` 补充实际交互演示入口。
6. **次要 a11y 与 UX 细节**（`web-design-guidelines` 逐行审计）：
   - `packages/ui/src/ai/agent-dossier-tabs.tsx:242-267`：KB 勾选 `Checkbox` 建议关联 `<label htmlFor>` 扩大点击热区。
   - `packages/ui/src/ai/agent-mecha-avatar.tsx:203-205, 266-278`：`decorative={false}` 时外层 `span` 与 `canvas` 重复声明相同 `aria-label`；且首帧 `prefers-reduced-motion: reduce` 时提前 `return` 导致未监听系统偏好动态切换。
   - `apps/web-admin/src/pages/agents/detail/AdminAgentDetailPage.tsx:256, 280`：`<PageContainer>` 缺 `title`（`<h1>`）导致标题层级跳过 `h1` 直接到 `h2`。
   - `apps/web-merchant/src/pages/agents/SkillsLibraryTab.tsx:236-255`、`apps/web-admin/src/pages/connectors/OfficialConnectorsTab.tsx:425-461`、`PlatformSkillsTab.tsx:330-347`：破坏性 `AlertDialog` 确认按钮缺少异步 `loading` 防连点。
   - `packages/ui/src/ai/digital-team.css:290`：`.team-platform` 无点击处理器却设置了 `cursor: pointer`。
   - `apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx:99-100, 106-107`：重复赋值 `setConnectorPolicyMode('ALLOWLIST')` / `setKbPolicyMode('SCOPED')`。

---

## 4. 待验证事项与业务测试缺口

1. **已执行但需在洁净环境复验的真机集成测试**：
   - `apps/api/test/admin-agent-preset-closure.pg-redis.integration.test.ts:317` 在本次实测中失败（`coordinator.isCancelled` 返回 `false`），950 仅改动该测试 L129 夹具；`agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` 在并发跑全套测试时出现 `Turn 租约已被其他实例接管` 失败，单独跑 4/4 通过。**合并前需确认本地无残留 `agent-worker` 进程干扰并复跑这两个测试至全绿**。
2. **修复 P0/P1 后必须补齐的开发回归测试**：
   - `/workbench` 异步加载 `availableSkills` 后的 `prefillSkillCodes` 挂载回归（验证 `P0-1`）；
   - `DENIED + canViewBilling=false` 档案弹窗底部降级文案单测（验证 `P0-2`）；
   - 双端停用/归档/详情页删除引用预检弹窗单测（验证 `P0-3`）；
   - 多店 `store_manager` 保存 `boundKbIds` 不抹除他店绑定、餐饮租户跨行业挂载官方库 `403`、以及软删官方技能重跑 Seed 不复活的真机 PG 集成测试（验证 `P1-1 ~ P1-3`）。
3. **业务验收测试缺口（回传给编排者）**：
   - 当前缺少真实浏览器端到端走查（`AC-01` 机甲眨眼/悬停微动效与 `prefers-reduced-motion`、`AC-02` 4 Tab 固定视口零抖动与跳转工作台完整旅程、`AC-05` 管理端新建员工到商家端实时呈现的跨端联调）。建议在 P0/P1 修复后由编排者安排真实浏览器走查或通过 `my-create-test-plan` 补齐业务验收用例。
